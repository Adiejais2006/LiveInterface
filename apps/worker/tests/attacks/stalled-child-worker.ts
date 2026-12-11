import { Redis } from 'ioredis';
import { Worker } from 'bullmq';

const queueName = process.env.STALL_TEST_QUEUE;
const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';

if (!queueName) {
  throw new Error('STALL_TEST_QUEUE env var is required');
}

const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });

const worker = new Worker(
  queueName,
  async (job) => {
    console.log(`JOB_STARTED:${job.id}`);
    // Stay busy long enough for the parent test to SIGKILL this worker mid-job.
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  },
  {
    connection,
    concurrency: 1,
    lockDuration: 1500,
    stalledInterval: 500,
    maxStalledCount: 1,
  },
);

console.log('CHILD_WORKER_READY');

process.on('SIGTERM', () => {
  void worker
    .close()
    .then(() => connection.quit())
    .then(() => process.exit(0));
});
