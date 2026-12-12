import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InMemoryProblemStore } from '../packages/shared/dist/problem-store.js';
import { InMemoryRoomStore } from '../packages/shared/dist/room-store.js';
import { InMemorySubmissionStore } from '../packages/shared/dist/submission-store.js';
import { assertSafeProductionConfig } from '../apps/api/dist/config.js';
import { createApiServer } from '../apps/api/dist/server.js';
import {
  InMemoryRoomRateLimiter,
  InMemoryStatusBus,
  NoopRateLimiter,
} from '../apps/api/dist/submission-infra.js';
import { InMemoryExecutionLimiter } from '../apps/worker/dist/execution-limiter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

// 1. API must refuse to start in production if BYPASS_RATE_LIMIT_FOR_LOAD_TEST=true
assert.throws(
  () =>
    assertSafeProductionConfig({
      NODE_ENV: 'production',
      BYPASS_RATE_LIMIT_FOR_LOAD_TEST: 'true',
    }),
  /Refusing to start API/i,
);
assert.doesNotThrow(() =>
  assertSafeProductionConfig({
    NODE_ENV: 'production',
    BYPASS_RATE_LIMIT_FOR_LOAD_TEST: 'false',
  }),
);
assert.doesNotThrow(() =>
  assertSafeProductionConfig({
    NODE_ENV: 'development',
    BYPASS_RATE_LIMIT_FOR_LOAD_TEST: 'true',
  }),
);

// 2. Check production compose & env template safety invariants
const prodCompose = await fs.readFile(path.join(repoRoot, 'docker-compose.prod.yml'), 'utf8');
const prodComposeNonComments = prodCompose
  .split(/\r?\n/)
  .filter((line) => !line.trimStart().startsWith('#'))
  .join('\n');
assert.equal(
  /docker\.sock/.test(prodComposeNonComments),
  false,
  'Production compose must NOT mount docker.sock',
);
assert.equal(
  /^\s{2}worker:/m.test(prodComposeNonComments),
  false,
  'Production compose must NOT run worker inside Docker',
);
assert.ok(prodCompose.includes('127.0.0.1:27017:27017'), 'MongoDB must bind to localhost only');
assert.ok(prodCompose.includes('127.0.0.1:6379:6379'), 'Redis must bind to localhost only');
assert.ok(
  prodCompose.includes("BYPASS_RATE_LIMIT_FOR_LOAD_TEST: 'false'"),
  'Production compose must force rate limit bypass off',
);

const prodEnvExample = await fs.readFile(path.join(repoRoot, '.env.prod.example'), 'utf8');
assert.ok(prodEnvExample.includes('BYPASS_RATE_LIMIT_FOR_LOAD_TEST=false'));

// 3. Global execution semaphore caps concurrency across jobs cleanly
{
  const limiter = new InMemoryExecutionLimiter(2);
  let active = 0;
  let peak = 0;
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      await limiter.withSlot(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 25));
        active -= 1;
      });
    }),
  );
  assert.equal(peak, 2, 'Global execution limiter must cap concurrent runs at 2');
}

// 4. Optional ACCESS_CODE gate, per-IP room creation rate limit, and global queued job cap
{
  const roomStore = new InMemoryRoomStore();
  const submissionStore = new InMemorySubmissionStore();
  const statusBus = new InMemoryStatusBus();
  let fakeQueueDepth = 0;

  const apiServer = createApiServer({
    roomStore,
    problemStore: new InMemoryProblemStore(),
    submissionStore,
    submissionQueue: {
      async enqueue() {
        fakeQueueDepth += 1;
      },
      async getMetrics() {
        return { queueDepth: fakeQueueDepth, activeJobs: 0, activeWorkers: 1 };
      },
      async close() {},
    },
    rateLimiter: new NoopRateLimiter(),
    roomCreateRateLimiter: new InMemoryRoomRateLimiter(2, 60_000),
    accessCode: 'ship-it-2026',
    maxQueuedJobs: 2,
    statusPublisher: statusBus,
    statusSubscriber: statusBus,
    corsOrigin: '*',
  });

  await apiServer.start();
  await new Promise((resolve) => apiServer.server.listen(0, '127.0.0.1', resolve));
  const apiUrl = `http://127.0.0.1:${apiServer.server.address().port}`;

  try {
    // /config exposes accessCodeRequired: true
    const cfg = await (await fetch(`${apiUrl}/config`)).json();
    assert.equal(cfg.accessCodeRequired, true);

    // Missing or invalid ACCESS_CODE gets 403
    const noCode = await fetch(`${apiUrl}/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.1' },
      body: JSON.stringify({ language: 'python' }),
    });
    assert.equal(noCode.status, 403);

    const badCode = await fetch(`${apiUrl}/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.1' },
      body: JSON.stringify({ language: 'python', accessCode: 'wrong-code' }),
    });
    assert.equal(badCode.status, 403);

    // Per-IP room creation rate limit allows 2 rooms from IP A, then returns 429 on 3rd
    const r1 = await fetch(`${apiUrl}/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.2' },
      body: JSON.stringify({ language: 'python', accessCode: 'ship-it-2026' }),
    });
    assert.equal(r1.status, 201);
    const room = await r1.json();

    const r2 = await fetch(`${apiUrl}/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-forwarded-for': '198.51.100.2',
        'x-access-code': 'ship-it-2026',
      },
      body: JSON.stringify({ language: 'javascript' }),
    });
    assert.equal(r2.status, 201);

    const r3RateLimited = await fetch(`${apiUrl}/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.2' },
      body: JSON.stringify({ language: 'python', accessCode: 'ship-it-2026' }),
    });
    assert.equal(r3RateLimited.status, 429);

    // Different IP is unaffected
    const rOtherIp = await fetch(`${apiUrl}/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.99' },
      body: JSON.stringify({ language: 'python', accessCode: 'ship-it-2026' }),
    });
    assert.equal(rOtherIp.status, 201);

    // Global queued jobs cap allows up to maxQueuedJobs (2), then rejects with 503
    for (let i = 0; i < 2; i += 1) {
      const subOk = await fetch(
        `${apiUrl}/rooms/${room.roomId}/submissions?token=${encodeURIComponent(room.candidateToken)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ language: 'python', code: 'print(1)' }),
        },
      );
      assert.equal(subOk.status, 201);
    }

    const subCapped = await fetch(
      `${apiUrl}/rooms/${room.roomId}/submissions?token=${encodeURIComponent(room.candidateToken)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ language: 'python', code: 'print(2)' }),
      },
    );
    assert.equal(subCapped.status, 503);
    assert.equal(fakeQueueDepth, 2);

    console.log(
      'Phase 8 deployment & public-demo protection tests passed (prod guard, ACCESS_CODE, IP rate limit, queue cap, exec semaphore)',
    );
  } finally {
    await apiServer.close();
  }
}
