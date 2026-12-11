import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { MongoClient } from 'mongodb';
import { MongoRoomStore } from '@interviewr/shared/room-store';
import { createApiApp } from './app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const port = Number(process.env.API_PORT ?? 4000);
const corsOrigin = process.env.CORS_ORIGIN ?? 'http://localhost:5173';
const mongoUri = process.env.MONGO_URI ?? 'mongodb://localhost:27017/interviewr';

const client = new MongoClient(mongoUri);
await client.connect();
console.log('[api] connected to MongoDB');

const roomStore = new MongoRoomStore(client.db());
const app = createApiApp(roomStore, corsOrigin);

const server = app.listen(port, () => {
  console.log(`[api] listening on http://localhost:${port}`);
});

async function shutdown(signal: string): Promise<void> {
  console.log(`[api] received ${signal}, shutting down`);
  server.close(async () => {
    await client.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
