import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Redis } from 'ioredis';
import { MongoClient } from 'mongodb';
import { MongoRoomStore } from '@interviewr/shared/room-store';
import { MongoSubmissionStore } from '@interviewr/shared/submission-store';
import { createApiServer } from './server.js';
import { BullMqSubmissionQueue, RedisRoomRateLimiter, RedisStatusBus } from './submission-infra.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const port = Number(process.env.API_PORT ?? 4000);
const corsOrigin = process.env.CORS_ORIGIN ?? 'http://localhost:5173';
const mongoUri = process.env.MONGO_URI ?? 'mongodb://localhost:27017/interviewr';
const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';

const mongoClient = new MongoClient(mongoUri);
await mongoClient.connect();
console.log('[api] connected to MongoDB');

const redisConnection = new Redis(redisUrl, { maxRetriesPerRequest: null });
const statusBus = new RedisStatusBus(redisUrl);
const submissionQueue = new BullMqSubmissionQueue(redisConnection);
const rateLimiter = new RedisRoomRateLimiter(redisConnection);

const db = mongoClient.db();
const apiServer = createApiServer({
  roomStore: new MongoRoomStore(db),
  submissionStore: new MongoSubmissionStore(db),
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
