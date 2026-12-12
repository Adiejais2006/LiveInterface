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
import { createApiServer } from './server.js';
import {
  BullMqSubmissionQueue,
  NoopRateLimiter,
  RedisRoomRateLimiter,
  RedisStatusBus,
} from './submission-infra.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const port = Number(process.env.API_PORT ?? 4000);
const corsOrigin = process.env.CORS_ORIGIN ?? 'http://localhost:5173';
const mongoUri = process.env.MONGO_URI ?? 'mongodb://localhost:27017/interviewr';
const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';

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
const bypassRateLimit =
  process.env.BYPASS_RATE_LIMIT_FOR_LOAD_TEST === 'true' && process.env.NODE_ENV !== 'production';
if (bypassRateLimit) {
  console.warn(
    '[api] WARNING: per-room submission rate limit bypassed (BYPASS_RATE_LIMIT_FOR_LOAD_TEST=true)',
  );
}
const rateLimiter = bypassRateLimit
  ? new NoopRateLimiter()
  : new RedisRoomRateLimiter(redisConnection);

const apiServer = createApiServer({
  roomStore: new MongoRoomStore(db),
  problemStore,
  submissionStore: new MongoSubmissionStore(db),
  interviewerStore: new MongoInterviewerStore(db),
  replayStore: new MongoReplayStore(db),
  submissionQueue,
  rateLimiter,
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
