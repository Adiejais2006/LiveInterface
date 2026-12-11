import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runLoadTest } from './index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const apiUrl = process.env.API_URL ?? 'http://localhost:4000';

const defaultCounts = os.cpus().length >= 8 ? [1, 2, 4, 8] : [1, 2, 4];
const workerCounts = process.env.BENCHMARK_WORKERS
  ? process.env.BENCHMARK_WORKERS.split(',').map((n) => Math.max(1, Number(n.trim())))
  : defaultCounts;

async function waitForWorkers(expectedCount) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${apiUrl}/ops/metrics`);
      if (res.ok) {
        const data = await res.json();
        if (data.activeWorkers >= expectedCount) {
          return;
        }
      }
    } catch {
      // Retry until workers connect
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timed out waiting for ${expectedCount} active worker(s)`);
}

async function stopWorkers(proc) {
  if (!proc || proc.exitCode !== null) return;
  proc.kill('SIGTERM');
  await new Promise((resolve) => {
    proc.once('exit', resolve);
    setTimeout(resolve, 4000);
  });
}

const rows = [];

for (const count of workerCounts) {
  console.log(`\n=== Benchmark run: ${count} worker(s) ===`);
  const workersProc = spawn(
    process.execPath,
    [path.join(repoRoot, 'scripts/start-workers.mjs'), String(count)],
    {
      cwd: repoRoot,
      stdio: 'inherit',
      env: process.env,
    },
  );

  try {
    await waitForWorkers(count);
    const result = await runLoadTest();
    rows.push({ workers: count, ...result });
  } finally {
    await stopWorkers(workersProc);
    // Let Redis heartbeat keys expire before the next run.
    await new Promise((r) => setTimeout(r, 1500));
  }
}

const cpuModel = os.cpus()[0]?.model ?? 'Unknown CPU';
const cpuCores = os.cpus().length;
const totalRamGb = (os.totalmem() / 1024 ** 3).toFixed(1);
const concurrencyPerWorker = Number(process.env.WORKER_CONCURRENCY ?? 2);
const today = new Date().toISOString();

const mdLines = [
  '# Benchmark Results',
  '',
  `Measured on **${today}**`,
  '',
  '## Hardware & Environment',
  '',
  `- **CPU**: ${cpuModel} (${cpuCores} logical cores)`,
  `- **RAM**: ${totalRamGb} GB`,
  `- **OS**: ${os.platform()} ${os.release()} (${os.arch()})`,
  `- **Node.js**: ${process.version}`,
  `- **Concurrency per worker**: ${concurrencyPerWorker}`,
  `- **Submissions per run**: ${rows[0]?.count ?? 1000}`,
  '',
  '## Submission Scaling (1,000-Submission Burst)',
  '',
  '| Workers | Total Concurrency | Throughput (jobs/s) | p50 (ms) | p95 (ms) | p99 (ms) | Failure Rate | Peak Queue Depth |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ...rows.map(
    (r) =>
      `| ${r.workers} | ${r.workers * concurrencyPerWorker} | ${r.throughputJobsPerSec} | ${r.endToEndMs.p50} | ${r.endToEndMs.p95} | ${r.endToEndMs.p99} | ${r.failureRatePct}% | ${r.peakQueueDepth} |`,
  ),
  '',
  '## Live Collab Latency (Idle vs. Under 1,000-Submission Burst)',
  '',
  '| Workers | Idle p50 (ms) | Idle p95 (ms) | Idle max (ms) | Burst p50 (ms) | Burst p95 (ms) | Burst max (ms) | Burst Samples |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ...rows.map(
    (r) =>
      `| ${r.workers} | ${r.idleCollabMs.p50} | ${r.idleCollabMs.p95} | ${r.idleCollabMs.max} | ${r.burstCollabMs.p50} | ${r.burstCollabMs.p95} | ${r.burstCollabMs.max} | ${r.burstCollabMs.count} |`,
  ),
  '',
];

await fs.writeFile(path.join(repoRoot, 'docs/benchmarks.md'), `${mdLines.join('\n')}\n`, 'utf8');
console.log('\n[benchmark] updated docs/benchmarks.md');
