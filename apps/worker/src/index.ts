import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'bullmq';
import dotenv from 'dotenv';
import { Redis } from 'ioredis';
import { MongoClient } from 'mongodb';
import {
  DEFAULT_MAX_GLOBAL_CONCURRENT_EXECUTIONS,
  SUBMISSIONS_QUEUE_NAME,
  SUBMISSION_STATUS_CHANNEL,
  type SubmissionJobPayload,
  type SubmissionResult,
} from '@interviewr/shared';
import { MongoProblemStore } from '@interviewr/shared/problem-store';
import { MongoSubmissionStore } from '@interviewr/shared/submission-store';
import { cleanupOrphanContainers } from './docker-runner.js';
import { RedisExecutionLimiter } from './execution-limiter.js';
import { processSubmissionJob } from './processor.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const concurrency = Math.max(1, Number(process.env.WORKER_CONCURRENCY ?? 2));
const maxGlobalConcurrentExecutions = Math.max(
  1,
  Number(process.env.MAX_GLOBAL_CONCURRENT_EXECUTIONS ?? DEFAULT_MAX_GLOBAL_CONCURRENT_EXECUTIONS),
);
const lockDuration = Math.max(1000, Number(process.env.WORKER_LOCK_DURATION_MS ?? 30_000));
const stalledInterval = Math.max(500, Number(process.env.WORKER_STALLED_INTERVAL_MS ?? 30_000));
const maxStalledCount = Math.max(1, Number(process.env.WORKER_MAX_STALLED_COUNT ?? 1));
const mongoUri = process.env.MONGO_URI ?? 'mongodb://localhost:27017/interviewr';
const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';

// Remove any orphaned sandbox containers left behind if a prior worker crashed.
try {
  const removed = await cleanupOrphanContainers();
  if (removed.length > 0) {
    console.log(`[worker] cleaned up ${removed.length} orphan runner container(s)`);
  }
} catch (err) {
  console.warn('[worker] orphan container cleanup skipped:', err);
}

const mongoClient = new MongoClient(mongoUri);
await mongoClient.connect();
console.log('[worker] connected to MongoDB');

const bullConnection = new Redis(redisUrl, { maxRetriesPerRequest: null });
const statusPublisher = new Redis(redisUrl);
const executionLimiter = new RedisExecutionLimiter(statusPublisher, maxGlobalConcurrentExecutions);
const db = mongoClient.db();
const problemStore = new MongoProblemStore(db);
const submissionStore = new MongoSubmissionStore(db);

async function publishStatus(event: unknown): Promise<void> {
  await statusPublisher.publish(SUBMISSION_STATUS_CHANNEL, JSON.stringify(event));
}

const worker = new Worker<SubmissionJobPayload>(
  SUBMISSIONS_QUEUE_NAME,
  async (job) => {
    console.log(`[worker] processing submission ${job.data.submissionId} (${job.data.language})`);
    await executionLimiter.withSlot(() =>
      processSubmissionJob(job.data, {
        submissionStore,
        problemStore,
        publishStatus,
      }),
    );
    console.log(`[worker] completed submission ${job.data.submissionId}`);
  },
  {
    connection: bullConnection,
    concurrency,
    lockDuration,
    stalledInterval,
    maxStalledCount,
  },
);

worker.on('stalled', (jobId) => {
  console.warn(`[worker] detected stalled job ${jobId}`);
});

worker.on('failed', (job, err) => {
  console.error(`[worker] job ${job?.id ?? 'unknown'} failed:`, err);
  if (!job?.data) return;

  void (async () => {
    try {
      const current = await submissionStore.getSubmission(job.data.roomId, job.data.submissionId);
      if (current && (current.status === 'queued' || current.status === 'running')) {
        const failureResult: SubmissionResult = {
          stdout: '',
          stderr: `Worker failed job: ${err.message}`,
          exitCode: null,
          durationMs: 0,
          timedOut: false,
        };
        const updated = await submissionStore.updateSubmissionStatus(
          job.data.submissionId,
          'failed',
          failureResult,
        );
        await publishStatus({
          type: 'submission.status',
          submissionId: job.data.submissionId,
          roomId: job.data.roomId,
          status: 'failed',
          result: failureResult,
          updatedAt: updated?.updatedAt ?? new Date().toISOString(),
        });
      }
    } catch (syncErr) {
      console.error('[worker] failed to persist terminal failure status:', syncErr);
    }
  })();
});

const workerId = process.env.WORKER_ID ?? `worker-${process.pid}`;
const heartbeatKey = `worker:hb:${workerId}`;

async function refreshHeartbeat(): Promise<void> {
  await statusPublisher.set(
    heartbeatKey,
    JSON.stringify({ workerId, concurrency, pid: process.pid }),
    'EX',
    15,
  );
}

await refreshHeartbeat();
const heartbeatTimer = setInterval(() => {
  void refreshHeartbeat().catch((err) => {
    console.warn(`[worker:${workerId}] heartbeat error:`, err);
  });
}, 5000);

console.log(
  `[worker:${workerId}] booted on queue "${SUBMISSIONS_QUEUE_NAME}" (concurrency=${concurrency}, lockDuration=${lockDuration}ms, redis=${redisUrl})`,
);

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[worker:${workerId}] received ${signal}, draining active jobs`);
  clearInterval(heartbeatTimer);
  await worker.close();
  await statusPublisher.del(heartbeatKey).catch(() => {});
  await statusPublisher.quit();
  await bullConnection.quit();
  await mongoClient.close();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
