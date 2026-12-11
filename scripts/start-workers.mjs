import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const useDev = args.includes('--dev');
const countArg = args.find((arg) => !arg.startsWith('-'));
const workerCount = Math.max(1, Number(countArg ?? process.env.WORKERS ?? 2));

if (!Number.isFinite(workerCount)) {
  console.error('Usage: node scripts/start-workers.mjs <count> [--dev]');
  process.exit(1);
}

const workerEntry = useDev
  ? path.join(repoRoot, 'apps/worker/src/index.ts')
  : path.join(repoRoot, 'apps/worker/dist/index.js');

const children = [];
let shuttingDown = false;

console.log(
  `[workers] starting ${workerCount} worker process(es) (concurrency=${process.env.WORKER_CONCURRENCY ?? 2}, mode=${useDev ? 'dev' : 'dist'})`,
);

for (let i = 1; i <= workerCount; i += 1) {
  const workerId = `worker-${i}`;
  const cmdArgs = useDev ? ['tsx', workerEntry] : [workerEntry];
  const proc = useDev
    ? spawn('npx', cmdArgs, {
        cwd: repoRoot,
        shell: true,
        stdio: 'inherit',
        env: { ...process.env, WORKER_ID: workerId },
      })
    : spawn(process.execPath, cmdArgs, {
        cwd: repoRoot,
        stdio: 'inherit',
        env: { ...process.env, WORKER_ID: workerId },
      });

  proc.on('exit', (code, signal) => {
    if (!shuttingDown) {
      console.error(`[workers] ${workerId} exited unexpectedly (code=${code}, signal=${signal})`);
    }
  });

  children.push(proc);
}

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[workers] received ${signal}, stopping ${children.length} worker(s)`);
  for (const child of children) {
    child.kill('SIGTERM');
  }
  setTimeout(() => {
    process.exit(0);
  }, 1500);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
