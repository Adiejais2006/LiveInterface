import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { InMemoryProblemStore } from '../packages/shared/dist/problem-store.js';
import { InMemoryRoomStore } from '../packages/shared/dist/room-store.js';
import { InMemorySubmissionStore } from '../packages/shared/dist/submission-store.js';
import { createApiServer } from '../apps/api/dist/server.js';
import { InMemoryRoomRateLimiter, InMemoryStatusBus } from '../apps/api/dist/submission-infra.js';
import { processSubmissionJob } from '../apps/worker/dist/processor.js';

const roomStore = new InMemoryRoomStore();
const submissionStore = new InMemorySubmissionStore();
const statusBus = new InMemoryStatusBus();
const rateLimiter = new InMemoryRoomRateLimiter(10, 60_000);

const enqueuedJobs = [];
const submissionQueue = {
  async enqueue(payload) {
    enqueuedJobs.push(payload);
    // Simulate async worker pickup cleanly after the HTTP response / queued event.
    setImmediate(() => {
      void processSubmissionJob(payload, {
        submissionStore,
        publishStatus: (event) => statusBus.publish(event),
        executeCode: async (job) => {
          await new Promise((r) => setTimeout(r, 120));
          return {
            stdout: `[stub] ran ${job.language}`,
            stderr: '',
            exitCode: 0,
            durationMs: 120,
            timedOut: false,
          };
        },
      });
    });
  },
  async close() {},
};

const apiServer = createApiServer({
  roomStore,
  problemStore: new InMemoryProblemStore(),
  submissionStore,
  submissionQueue,
  rateLimiter,
  statusPublisher: statusBus,
  statusSubscriber: statusBus,
  corsOrigin: '*',
});

await apiServer.start();
await new Promise((resolve) => apiServer.server.listen(0, '127.0.0.1', resolve));
const port = apiServer.server.address().port;
const apiUrl = `http://127.0.0.1:${port}`;
const wsUrl = `ws://127.0.0.1:${port}`;

try {
  // 1. Create room
  const roomRes = await fetch(`${apiUrl}/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ language: 'python' }),
  });
  assert.equal(roomRes.status, 201);
  const room = await roomRes.json();

  // 2. Reject invalid auth on HTTP and WS
  const noAuthSubmit = await fetch(`${apiUrl}/rooms/${room.roomId}/submissions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ language: 'python', code: 'print(1)' }),
  });
  assert.equal(noAuthSubmit.status, 401);

  await assert.rejects(
    () =>
      new Promise((resolve, reject) => {
        const badWs = new WebSocket(`${wsUrl}/ws/submissions?roomId=${room.roomId}&token=bad`);
        badWs.on('open', () => {
          badWs.close();
          resolve();
        });
        badWs.on('unexpected-response', (_req, res) => {
          reject(new Error(`HTTP ${res.statusCode}`));
        });
        badWs.on('error', reject);
      }),
    /HTTP 401|401/,
  );

  // 3. Input validation (language, code type, max size 64 KB)
  const badLangRes = await fetch(
    `${apiUrl}/rooms/${room.roomId}/submissions?token=${encodeURIComponent(room.candidateToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language: 'ruby', code: 'puts 1' }),
    },
  );
  assert.equal(badLangRes.status, 400);

  const nonStringCodeRes = await fetch(
    `${apiUrl}/rooms/${room.roomId}/submissions?token=${encodeURIComponent(room.candidateToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language: 'python', code: 12345 }),
    },
  );
  assert.equal(nonStringCodeRes.status, 400);

  const oversizedCode = 'x'.repeat(64 * 1024 + 1);
  const oversizedRes = await fetch(
    `${apiUrl}/rooms/${room.roomId}/submissions?token=${encodeURIComponent(room.candidateToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language: 'python', code: oversizedCode }),
    },
  );
  assert.equal(oversizedRes.status, 400);

  // 4. Connect status WebSocket and assert queued -> running -> done live updates
  const ws = new WebSocket(
    `${wsUrl}/ws/submissions?roomId=${encodeURIComponent(room.roomId)}&token=${encodeURIComponent(room.candidateToken)}`,
  );
  await new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
  });

  const receivedEvents = [];
  const donePromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for done event')), 5000);
    ws.on('message', (raw) => {
      const event = JSON.parse(raw.toString());
      receivedEvents.push(event);
      if (event.status === 'done') {
        clearTimeout(timer);
        resolve(event);
      }
    });
  });

  const submitRes = await fetch(
    `${apiUrl}/rooms/${room.roomId}/submissions?token=${encodeURIComponent(room.candidateToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language: 'python', code: 'print("hello")' }),
    },
  );
  assert.equal(submitRes.status, 201);
  const createdSubmission = await submitRes.json();
  assert.equal(createdSubmission.status, 'queued');

  const doneEvent = await donePromise;
  ws.close();

  const statuses = receivedEvents
    .filter((e) => e.submissionId === createdSubmission.submissionId)
    .map((e) => e.status);
  assert.deepEqual(statuses, ['queued', 'running', 'done']);
  assert.equal(doneEvent.result.exitCode, 0);
  assert.equal(doneEvent.result.timedOut, false);
  assert.match(doneEvent.result.stdout, /ran python/);

  // 5. GET /rooms/:id/submissions/:submissionId returns final state
  const getRes = await fetch(
    `${apiUrl}/rooms/${room.roomId}/submissions/${createdSubmission.submissionId}?token=${encodeURIComponent(room.interviewerToken)}`,
  );
  assert.equal(getRes.status, 200);
  const fetched = await getRes.json();
  assert.equal(fetched.status, 'done');
  assert.equal(fetched.result.exitCode, 0);

  // 6. Rate limit enforcement (10 per minute per room; 1 has already been consumed)
  for (let i = 0; i < 9; i += 1) {
    const okRes = await fetch(
      `${apiUrl}/rooms/${room.roomId}/submissions?token=${encodeURIComponent(room.candidateToken)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ language: 'javascript', code: `console.log(${i})` }),
      },
    );
    assert.equal(okRes.status, 201);
  }

  const rateLimitedRes = await fetch(
    `${apiUrl}/rooms/${room.roomId}/submissions?token=${encodeURIComponent(room.candidateToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language: 'javascript', code: 'console.log(10)' }),
    },
  );
  assert.equal(rateLimitedRes.status, 429);
  assert.ok(rateLimitedRes.headers.get('retry-after'));

  // Wait briefly so simulated jobs finish before closing stores
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(enqueuedJobs.length, 10);

  console.log('Phase 2A integration test passed (statuses: queued -> running -> done)');
} finally {
  await apiServer.close();
}
