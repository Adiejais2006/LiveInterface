import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import {
  RUNNER_LABEL,
  cleanupOrphanContainers,
  listRunnerContainers,
  loadSandboxConfigFromEnv,
} from '../../src/docker-runner.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function execDocker(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn('docker', args, { stdio: 'ignore' });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`docker ${args.join(' ')} exited with ${code}`));
    });
  });
}

export async function testOrphanCleanup(): Promise<void> {
  const config = loadSandboxConfigFromEnv();
  const orphanName = `interviewr-orphan-${Date.now()}`;

  // Spawn a detached container carrying the runner label to simulate a crashed worker.
  await execDocker([
    'run',
    '-d',
    '--name',
    orphanName,
    '--label',
    RUNNER_LABEL,
    '--entrypoint',
    'node',
    config.nodeImage,
    '-e',
    'setTimeout(() => {}, 60000)',
  ]);

  const before = await listRunnerContainers();
  assert.ok(before.length >= 1, 'Expected at least 1 orphan runner container before cleanup');

  const removed = await cleanupOrphanContainers();
  assert.ok(removed.length >= 1, 'Expected cleanupOrphanContainers to remove orphan');

  const after = await listRunnerContainers();
  assert.equal(after.length, 0, `Expected 0 runner containers after cleanup, found: ${after}`);
  console.log('[reliability 1] Orphan container cleanup on worker startup: PASS');
}

export async function testStalledJobHandling(): Promise<void> {
  const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
  const queueName = `submissions-stall-test-${Date.now()}`;
  const childScript = path.resolve(__dirname, 'stalled-child-worker.ts');

  const queueConn = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const worker2Conn = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const queue = new Queue(queueName, { connection: queueConn });

  let childProc: ReturnType<typeof spawn> | null = null;
  let worker2: Worker | null = null;

  try {
    const tsxCli = createRequire(import.meta.url).resolve('tsx/cli');
    childProc = spawn(process.execPath, [tsxCli, childScript], {
      env: { ...process.env, STALL_TEST_QUEUE: queueName, REDIS_URL: redisUrl },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const jobStartedPromise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Child worker did not start job')), 10_000);
      let buf = '';
      childProc!.stdout?.on('data', (chunk: Buffer | string) => {
        buf += chunk.toString();
        if (buf.includes('JOB_STARTED:stall-job-1')) {
          clearTimeout(timer);
          resolve();
        }
      });
      childProc!.on('error', reject);
    });

    await queue.add(
      'stall-test',
      { submissionId: 'stall-job-1' },
      { jobId: 'stall-job-1', attempts: 2, backoff: { type: 'fixed', delay: 100 } },
    );

    await jobStartedPromise;

    // Force-kill the worker mid-job to trigger a BullMQ stall.
    childProc.kill('SIGKILL');
    await new Promise<void>((resolve) => {
      childProc!.once('exit', () => resolve());
      setTimeout(resolve, 1000);
    });

    let stalledDetected = false;
    let retriedCompleted = false;

    const recoveryWorker = new Worker(
      queueName,
      async () => {
        retriedCompleted = true;
        return 'recovered';
      },
      {
        connection: worker2Conn,
        concurrency: 1,
        lockDuration: 1500,
        stalledInterval: 500,
        maxStalledCount: 1,
      },
    );
    worker2 = recoveryWorker;

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('Timed out waiting for BullMQ stalled-job recovery')),
        12_000,
      );

      recoveryWorker.on('stalled', (jobId) => {
        if (jobId === 'stall-job-1') {
          stalledDetected = true;
        }
      });

      recoveryWorker.on('completed', (job) => {
        if (job.id === 'stall-job-1') {
          clearTimeout(timer);
          resolve();
        }
      });

      recoveryWorker.on('failed', (_job, err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    assert.equal(stalledDetected, true, 'Expected BullMQ to emit stalled event');
    assert.equal(
      retriedCompleted,
      true,
      'Expected second worker to retry and complete stalled job',
    );
    console.log('[reliability 2] BullMQ stalled job detected after SIGKILL and retried: PASS');
  } finally {
    if (childProc && !childProc.killed) {
      childProc.kill('SIGKILL');
    }
    if (worker2) {
      await worker2.close();
    }
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    await worker2Conn.quit();
    await queueConn.quit();
  }
}
