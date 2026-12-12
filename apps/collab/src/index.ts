import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { MongoClient } from 'mongodb';
import { MAX_REPLAY_BYTES_PER_ROOM } from '@interviewr/shared';
import { MongoReplayStore } from '@interviewr/shared/replay-store';
import { MongoRoomStore } from '@interviewr/shared/room-store';
import { ReplayRecorder } from './replay-recorder.js';
import { createCollabServer } from './server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const port = Number(process.env.COLLAB_PORT ?? 4001);
const corsOrigin = process.env.CORS_ORIGIN ?? 'http://localhost:5173';
const mongoUri = process.env.MONGO_URI ?? 'mongodb://localhost:27017/interviewr';
const maxReplayBytes = Math.max(
  65_536,
  Number(process.env.MAX_REPLAY_BYTES_PER_ROOM ?? MAX_REPLAY_BYTES_PER_ROOM),
);

const client = new MongoClient(mongoUri);
await client.connect();
console.log('[collab] connected to MongoDB');

const db = client.db();
const roomStore = new MongoRoomStore(db);
const replayRecorder = new ReplayRecorder(new MongoReplayStore(db, maxReplayBytes));
const collab = createCollabServer(roomStore, corsOrigin, replayRecorder);

collab.server.listen(port, () => {
  console.log(`[collab] listening on http://localhost:${port}`);
});

async function shutdown(signal: string): Promise<void> {
  console.log(`[collab] received ${signal}, shutting down`);
  await collab.close();
  await client.close();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
