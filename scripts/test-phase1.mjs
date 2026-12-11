import assert from 'node:assert/strict';
import http from 'node:http';
import WebSocket from 'ws';
import { InMemoryProblemStore } from '../packages/shared/dist/problem-store.js';
import { InMemoryRoomStore } from '../packages/shared/dist/room-store.js';
import { InMemorySubmissionStore } from '../packages/shared/dist/submission-store.js';
import { createApiApp } from '../apps/api/dist/app.js';
import { InMemoryRoomRateLimiter, InMemoryStatusBus } from '../apps/api/dist/submission-infra.js';
import { createCollabServer } from '../apps/collab/dist/server.js';
import { measureCollabLatency } from './measure-collab-latency.mjs';

const store = new InMemoryRoomStore();
const statusBus = new InMemoryStatusBus();
const apiApp = createApiApp({
  roomStore: store,
  problemStore: new InMemoryProblemStore(),
  submissionStore: new InMemorySubmissionStore(),
  submissionQueue: { async enqueue() {}, async close() {} },
  rateLimiter: new InMemoryRoomRateLimiter(),
  statusPublisher: statusBus,
  corsOrigin: '*',
});
const apiServer = http.createServer(apiApp);
await new Promise((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
const apiPort = apiServer.address().port;
const apiUrl = `http://127.0.0.1:${apiPort}`;

const collab = createCollabServer(store, '*');
await new Promise((resolve) => collab.server.listen(0, '127.0.0.1', resolve));
const collabPort = collab.server.address().port;
const collabWsUrl = `ws://127.0.0.1:${collabPort}`;

try {
  // 1. Create room
  const createRes = await fetch(`${apiUrl}/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ language: 'python' }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.ok(created.roomId);
  assert.ok(created.interviewerToken);
  assert.ok(created.candidateToken);
  assert.notEqual(created.interviewerToken, created.candidateToken);
  assert.equal(created.language, 'python');

  // 2. Validate tokens & roles
  const interviewerRes = await fetch(
    `${apiUrl}/rooms/${created.roomId}?token=${encodeURIComponent(created.interviewerToken)}`,
  );
  assert.equal(interviewerRes.status, 200);
  assert.equal((await interviewerRes.json()).role, 'interviewer');

  const candidateRes = await fetch(`${apiUrl}/rooms/${created.roomId}`, {
    headers: { Authorization: `Bearer ${created.candidateToken}` },
  });
  assert.equal(candidateRes.status, 200);
  assert.equal((await candidateRes.json()).role, 'candidate');

  // 3. Reject invalid/missing tokens and unknown rooms
  const badTokenRes = await fetch(`${apiUrl}/rooms/${created.roomId}?token=wrong`);
  assert.equal(badTokenRes.status, 401);

  const missingTokenRes = await fetch(`${apiUrl}/rooms/${created.roomId}`);
  assert.equal(missingTokenRes.status, 401);

  const missingRoomRes = await fetch(
    `${apiUrl}/rooms/nonexistent?token=${encodeURIComponent(created.interviewerToken)}`,
  );
  assert.equal(missingRoomRes.status, 404);

  // 4. Reject unauthorized WebSocket upgrade on collab
  await assert.rejects(
    () =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`${collabWsUrl}/${created.roomId}?token=invalid`);
        ws.on('open', () => {
          ws.close();
          resolve();
        });
        ws.on('error', reject);
        ws.on('unexpected-response', (_req, res) => {
          reject(new Error(`HTTP ${res.statusCode}`));
        });
      }),
    /HTTP 401|401/,
  );

  // 5. Measure live edit round-trip latency across two Yjs clients
  const latency = await measureCollabLatency({
    apiUrl,
    collabUrl: collabWsUrl,
    iterations: 10,
  });
  assert.equal(latency.samplesMs.length, 10);
  assert.ok(latency.p95 < 250, `Expected p95 < 250ms, got ${latency.p95}`);

  console.log('Phase 1 integration + latency test passed');
} finally {
  await collab.close();
  await new Promise((resolve) => apiServer.close(resolve));
}
