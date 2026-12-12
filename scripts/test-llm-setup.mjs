import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { InMemoryProblemStore } from '../packages/shared/dist/problem-store.js';
import { InMemoryRoomStore } from '../packages/shared/dist/room-store.js';
import { InMemorySubmissionStore } from '../packages/shared/dist/submission-store.js';
import { GeminiJsonClient, loadLlmConfigFromEnv } from '../apps/api/dist/llm/gemini-client.js';
import { createApiServer } from '../apps/api/dist/server.js';
import { InMemoryStatusBus, NoopRateLimiter } from '../apps/api/dist/submission-infra.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

// 1. Ensure LLM_API_KEY and @google/genai never appear in apps/web
async function scanWebDir(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await scanWebDir(full);
    } else if (/\.(ts|tsx|js|mjs|json)$/.test(entry.name)) {
      const content = await fs.readFile(full, 'utf8');
      assert.equal(
        /LLM_API_KEY|@google\/genai/.test(content),
        false,
        `Found server LLM ref in ${full}`,
      );
    }
  }
}
await scanWebDir(path.join(repoRoot, 'apps/web'));

// 2. Env loader preserves LLM_API_KEY / LLM_MODEL / LLM_PROVIDER
const loaded = loadLlmConfigFromEnv({
  LLM_PROVIDER: 'gemini',
  LLM_API_KEY: 'test-key-123',
  LLM_MODEL: 'gemini-3.7-flash',
});
assert.deepEqual(loaded, {
  provider: 'gemini',
  apiKey: 'test-key-123',
  model: 'gemini-3.7-flash',
  maxOutputTokens: 1024,
});

// 3. Empty LLM_API_KEY reports unavailable and never throws or breaks the server
const unavailableClient = new GeminiJsonClient(
  loadLlmConfigFromEnv({
    LLM_PROVIDER: 'gemini',
    LLM_API_KEY: '   ',
    LLM_MODEL: 'gemini-3.7-flash',
  }),
);
assert.equal(unavailableClient.getStatus().status, 'unavailable');
assert.equal(unavailableClient.getStatus().available, false);

const SampleSchema = z.object({
  summary: z.string().min(1),
  score: z.number().int().min(1).max(4),
});

const unavailResult = await unavailableClient.generateJson({
  prompt: 'Hello',
  schema: SampleSchema,
});
assert.equal(unavailResult.ok, false);
assert.equal(unavailResult.status, 'unavailable');

// 4. Configured GeminiJsonClient enforces responseMimeType: 'application/json' and zod validation
let capturedConfig = null;
const validClient = new GeminiJsonClient(
  { provider: 'gemini', apiKey: 'test-key', model: 'gemini-3.7-flash' },
  async (params) => {
    capturedConfig = params;
    return JSON.stringify({ summary: 'Solid O(n) hash map solution', score: 4 });
  },
);
assert.equal(validClient.getStatus().status, 'available');

const okRes = await validClient.generateJson({
  systemInstruction: 'Evaluate carefully',
  prompt: 'Assess code',
  schema: SampleSchema,
});
assert.equal(okRes.ok, true);
assert.deepEqual(okRes.data, { summary: 'Solid O(n) hash map solution', score: 4 });
assert.equal(capturedConfig.model, 'gemini-3.7-flash');
assert.equal(capturedConfig.config.responseMimeType, 'application/json');

// Reject malformed JSON
const badJsonClient = new GeminiJsonClient(
  { provider: 'gemini', apiKey: 'test-key', model: 'gemini-3.7-flash' },
  async () => '{not valid json',
);
const badJsonRes = await badJsonClient.generateJson({ prompt: 'test', schema: SampleSchema });
assert.equal(badJsonRes.ok, false);
assert.equal(badJsonRes.status, 'error');

// Reject JSON failing zod validation
const badSchemaClient = new GeminiJsonClient(
  { provider: 'gemini', apiKey: 'test-key', model: 'gemini-3.7-flash' },
  async () => JSON.stringify({ summary: 'ok', score: 99 }),
);
const badSchemaRes = await badSchemaClient.generateJson({ prompt: 'test', schema: SampleSchema });
assert.equal(badSchemaRes.ok, false);
assert.equal(badSchemaRes.status, 'error');
assert.match(badSchemaRes.error, /schema validation/i);

// 5. API server boots cleanly with empty LLM_API_KEY; GET /ai/status reports unavailable without leaking key
const statusBus = new InMemoryStatusBus();
const apiServer = createApiServer({
  roomStore: new InMemoryRoomStore(),
  problemStore: new InMemoryProblemStore(),
  submissionStore: new InMemorySubmissionStore(),
  llmClient: unavailableClient,
  submissionQueue: { async enqueue() {}, async close() {} },
  rateLimiter: new NoopRateLimiter(),
  statusPublisher: statusBus,
  statusSubscriber: statusBus,
  corsOrigin: '*',
});

await apiServer.start();
await new Promise((resolve) => apiServer.server.listen(0, '127.0.0.1', resolve));
const apiUrl = `http://127.0.0.1:${apiServer.server.address().port}`;

try {
  const aiRes = await fetch(`${apiUrl}/ai/status`);
  assert.equal(aiRes.status, 200);
  const aiBody = await aiRes.json();
  assert.equal(aiBody.status, 'unavailable');
  assert.equal(aiBody.available, false);
  assert.equal(aiBody.provider, 'gemini');
  assert.equal(aiBody.model, 'gemini-3.7-flash');
  assert.equal('apiKey' in aiBody, false);

  const healthRes = await fetch(`${apiUrl}/health`);
  assert.equal(healthRes.status, 200);
  console.log('Phase 7 Gemini provider setup & Zod validation tests passed');
} finally {
  await apiServer.close();
}
