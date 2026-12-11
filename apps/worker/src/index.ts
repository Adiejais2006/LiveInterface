import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import type { ServiceName } from '@interviewr/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const serviceName: ServiceName = 'worker';
const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 2);
const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';

// Phase 0 scaffold: keeps the worker process alive under `npm run dev`.
// BullMQ job consumption and isolated Docker execution will be wired in later phases.
console.log(
  `[${serviceName}] booted (concurrency=${concurrency}, redis=${redisUrl}) — waiting for jobs`,
);

const heartbeat = setInterval(() => {
  console.log(`[${serviceName}] alive (uptime=${Math.floor(process.uptime())}s)`);
}, 60_000);

function shutdown(signal: string): void {
  console.log(`[${serviceName}] received ${signal}, shutting down`);
  clearInterval(heartbeat);
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
