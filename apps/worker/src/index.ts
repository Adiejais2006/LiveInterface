import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'bullmq';
import dotenv from 'dotenv';
import { Redis } from 'ioredis';
import { MongoClient } from 'mongodb';
import {
  SUBMISSIONS_QUEUE_NAME,
  SUBMISSION_STATUS_CHANNEL,
  type SubmissionJobPayload,
} from '@interviewr/shared';
import { MongoProblemStore } from '@interviewr/shared/problem-store';
import { MongoSubmissionStore } from '@interviewr/shared/submission-store';
import { processSubmissionJob } from './processor.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const concurrency = Math.max(1, Number(process.env.WORKER_CONCURRENCY ?? 2));
const mongoUri = process.env.MONGO_URI ?? 'mongodb://localhost:27017/interviewr';
const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';

const mongoClient = new MongoClient(mongoUri);
await mongoClient.connect();
console.log('[worker] connected to MongoDB');

const bullConnection = new Redis(redisUrl, { maxRetriesPerRequest: null });
const statusPublisher = new Redis(redisUrl);
const db = mongoClient.db();
const problemStore = new MongoProblemStore(db);
const submissionStore = new MongoSubmissionStore(db);

const worker = new Worker<SubmissionJobPayload>(
  SUBMISSIONS_QUEUE_NAME,
  async (job) => {
    console.log(`[worker] processing submission ${job.data.submissionId} (${job.data.language})`);
    await processSubmissionJob(job.data, {
      submissionStore,
      problemStore,
      publishStatus: async (event) => {
        await statusPublisher.publish(SUBMISSION_STATUS_CHANNEL, JSON.stringify(event));
      },
    });
    console.log(`[worker] completed submission ${job.data.submissionId}`);
  },
  {
    connection: bullConnection,
    concurrency,
  },
);

worker.on('failed', (job, err) => {
  console.error(`[worker] job ${job?.id ?? 'unknown'} failed:`, err);
});

console.log(
  `[worker] booted on queue "${SUBMISSIONS_QUEUE_NAME}" (concurrency=${concurrency}, redis=${redisUrl})`,
);

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[worker] received ${signal}, draining active jobs`);
  await worker.close();
  await statusPublisher.quit();
  await bullConnection.quit();
  await mongoClient.close();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
