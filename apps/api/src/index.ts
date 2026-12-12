import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Redis } from 'ioredis';
import { MongoClient } from 'mongodb';
import { MongoInterviewerStore } from '@interviewr/shared/interviewer-store';
import { MongoProblemStore } from '@interviewr/shared/problem-store';
import { MongoReplayStore } from '@interviewr/shared/replay-store';
import { MongoRoomStore } from '@interviewr/shared/room-store';
import { SEED_PROBLEM_INPUTS } from '@interviewr/shared/seed-problems';
import { MongoSubmissionStore } from '@interviewr/shared/submission-store';
import { GeminiJsonClient, RedisAiRateLimiter, loadLlmConfigFromEnv } from './ai/service.js';
import { loadApiRuntimeConfig } from './config.js';
import { createApiServer } from './server.js';
import {
  BullMqSubmissionQueue,
  NoopRateLimiter,
  RedisIpRateLimiter,
  RedisRoomRateLimiter,
  RedisStatusBus,
} from './submission-infra.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const config = loadApiRuntimeConfig(process.env);
const { port, corsOrigin, mongoUri, redisUrl } = config;

const mongoClient = new MongoClient(mongoUri);
await mongoClient.connect();
console.log('[api] connected to MongoDB');

const db = mongoClient.db();
const problemStore = new MongoProblemStore(db);
const seededCount = await problemStore.seedIfEmpty(SEED_PROBLEM_INPUTS);
if (seededCount > 0) {
  console.log(`[api] seeded ${seededCount} problems into MongoDB`);
}

const redisConnection = new Redis(redisUrl, { maxRetriesPerRequest: null });
const statusBus = new RedisStatusBus(redisUrl);
const submissionQueue = new BullMqSubmissionQueue(redisConnection);
const bypassRateLimit = config.bypassSubmissionRateLimit;
if (bypassRateLimit) {
  console.warn(
    '[api] WARNING: per-room submission rate limit bypassed (BYPASS_RATE_LIMIT_FOR_LOAD_TEST=true)',
  );
}
const rateLimiter = bypassRateLimit
  ? new NoopRateLimiter()
  : new RedisRoomRateLimiter(redisConnection);
const roomCreateRateLimiter = bypassRateLimit
  ? new NoopRateLimiter()
  : new RedisIpRateLimiter(
      redisConnection,
      config.roomCreateRateLimitMax,
      config.roomCreateRateLimitWindowMs,
    );

const llmClient = new GeminiJsonClient(loadLlmConfigFromEnv());
if (!llmClient.getStatus().available) {
  console.log('[api] LLM provider unavailable (LLM_API_KEY is empty); core services unaffected');
}

const apiServer = createApiServer({
  roomStore: new MongoRoomStore(db),
  problemStore,
  submissionStore: new MongoSubmissionStore(db),
  interviewerStore: new MongoInterviewerStore(db),
  replayStore: new MongoReplayStore(db),
  llmClient,
  aiRateLimiter: new RedisAiRateLimiter(redisConnection),
  submissionQueue,
  rateLimiter,
  roomCreateRateLimiter,
  accessCode: config.accessCode,
  maxQueuedJobs: config.maxQueuedJobs,
  statusPublisher: statusBus,
  statusSubscriber: statusBus,
  corsOrigin,
});

await apiServer.start();
apiServer.server.listen(port, () => {
  console.log(`[api] listening on http://localhost:${port}`);
});

async function shutdown(signal: string): Promise<void> {
  console.log(`[api] received ${signal}, shutting down`);
  await apiServer.close();
  await submissionQueue.close();
  await statusBus.close();
  await redisConnection.quit();
  await mongoClient.close();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
