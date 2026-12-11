import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InMemoryProblemStore } from '../packages/shared/dist/problem-store.js';
import { InMemoryRoomStore } from '../packages/shared/dist/room-store.js';
import { InMemorySubmissionStore } from '../packages/shared/dist/submission-store.js';
import { createApiServer } from '../apps/api/dist/server.js';
import { InMemoryStatusBus, NoopRateLimiter } from '../apps/api/dist/submission-infra.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const FORBIDDEN_PATTERNS = [
  /child_process/,
  /dockerode/,
  /docker-runner/,
  /@interviewr\/worker/,
  /\bexecSync\b/,
  /\bspawnSync\b/,
  /\bexecFile\b/,
  /node:vm/,
  /\beval\s*\(/,
  /new\s+Function\s*\(/,
  /docker\s+run/,
];

async function collectFiles(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(full)));
    } else if (/\.(ts|tsx|js|mjs|json)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

// 1. Static source & dependency audit on apps/api and apps/collab
for (const appDir of ['apps/api', 'apps/collab']) {
  const files = await collectFiles(path.join(repoRoot, appDir));
  assert.ok(files.length > 0, `Expected source files under ${appDir}`);

  for (const file of files) {
    const content = await fs.readFile(file, 'utf8');
    for (const pattern of FORBIDDEN_PATTERNS) {
      assert.equal(
        pattern.test(content),
        false,
        `Forbidden execution primitive (${pattern}) found in ${path.relative(repoRoot, file)}`,
      );
    }
  }
}

// 2. Runtime proof: submitting process.exit(1) / child_process payload does not execute in api
const roomStore = new InMemoryRoomStore();
const submissionStore = new InMemorySubmissionStore();
const statusBus = new InMemoryStatusBus();
const enqueued = [];

const apiServer = createApiServer({
  roomStore,
  problemStore: new InMemoryProblemStore(),
  submissionStore,
  submissionQueue: {
    async enqueue(payload) {
      enqueued.push(payload);
    },
    async getMetrics() {
      return { queueDepth: enqueued.length, activeJobs: 0, activeWorkers: 1 };
    },
    async close() {},
  },
  rateLimiter: new NoopRateLimiter(),
  statusPublisher: statusBus,
  statusSubscriber: statusBus,
  corsOrigin: '*',
});

await apiServer.start();
await new Promise((resolve) => apiServer.server.listen(0, '127.0.0.1', resolve));
const apiUrl = `http://127.0.0.1:${apiServer.server.address().port}`;

try {
  const room = await (
    await fetch(`${apiUrl}/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language: 'javascript' }),
    })
  ).json();

  const submitRes = await fetch(
    `${apiUrl}/rooms/${room.roomId}/submissions?token=${encodeURIComponent(room.candidateToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        language: 'javascript',
        code: "require('child_process').execSync('echo PWNED'); process.exit(1);",
      }),
    },
  );
  assert.equal(submitRes.status, 201);
  assert.equal(enqueued.length, 1);

  const healthRes = await fetch(`${apiUrl}/health`);
  assert.equal(healthRes.status, 200);

  const opsRes = await fetch(`${apiUrl}/ops/metrics`);
  assert.equal(opsRes.status, 200);
  const ops = await opsRes.json();
  assert.equal(ops.queueDepth, 1);
  assert.equal(ops.activeWorkers, 1);

  console.log('No-code-on-API static & runtime proof + /ops/metrics check passed');
} finally {
  await apiServer.close();
}
