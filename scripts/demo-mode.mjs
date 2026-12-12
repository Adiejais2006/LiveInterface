import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import WebSocket from 'ws';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';

const API_URL = (process.env.API_URL ?? 'http://localhost:4000').replace(/\/+$/, '');
const COLLAB_WS_URL = toWsUrl(process.env.COLLAB_WS_URL ?? 'ws://localhost:4001').replace(
  /\/+$/,
  '',
);
const ACCESS_CODE = (process.env.ACCESS_CODE ?? '').trim();
// Default 8 burst submissions (+ 1 infinite loop = 9 total) fits inside the
// 10/min per-room rate limit without needing BYPASS_RATE_LIMIT_FOR_LOAD_TEST.
const BURST_COUNT = Math.max(1, Number(process.env.DEMO_BURST_COUNT ?? 8));

function toWsUrl(url) {
  if (url.startsWith('https://')) return `wss://${url.slice('https://'.length)}`;
  if (url.startsWith('http://')) return `ws://${url.slice('http://'.length)}`;
  return url;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: Number(percentile(sorted, 50).toFixed(2)),
    p95: Number(percentile(sorted, 95).toFixed(2)),
    max: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForSync(provider) {
  return new Promise((resolve, reject) => {
    if (provider.synced) {
      resolve();
      return;
    }
    const timer = setTimeout(() => reject(new Error('Timed out waiting for Yjs sync')), 8000);
    provider.on('sync', (synced) => {
      if (synced) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}

async function pollSubmissionUntilDone(roomId, submissionId, token, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(
      `${API_URL}/rooms/${encodeURIComponent(roomId)}/submissions/${encodeURIComponent(submissionId)}?token=${encodeURIComponent(token)}`,
    );
    if (!res.ok) {
      throw new Error(`GET submission failed with HTTP ${res.status}`);
    }
    const body = await res.json();
    if (body.status === 'done' || body.status === 'failed') {
      return body;
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for submission ${submissionId}`);
}

async function measureOneEdit(textA, textB, marker) {
  const expectedLength = textA.length + marker.length;
  const t0 = performance.now();

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      textB.unobserve(onUpdate);
      reject(new Error(`Timed out waiting for collab edit "${marker.trim()}"`));
    }, 5000);

    function onUpdate() {
      if (textB.length >= expectedLength && textB.toString().includes(marker)) {
        clearTimeout(timer);
        textB.unobserve(onUpdate);
        resolve();
      }
    }

    textB.observe(onUpdate);
    textA.insert(textA.length, marker);
  });

  return performance.now() - t0;
}

async function main() {
  console.log(`[demo] target API=${API_URL} collab=${COLLAB_WS_URL} burst=${BURST_COUNT}`);

  // 1. Seed a room and attach a demo problem
  const roomRes = await fetch(`${API_URL}/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      language: 'python',
      ...(ACCESS_CODE ? { accessCode: ACCESS_CODE } : {}),
    }),
  });
  if (!roomRes.ok) {
    const text = await roomRes.text();
    throw new Error(`POST /rooms failed (${roomRes.status}): ${text}`);
  }
  const room = await roomRes.json();
  console.log(`[demo] seeded room ${room.roomId}`);

  const probRes = await fetch(
    `${API_URL}/problems?roomId=${encodeURIComponent(room.roomId)}&token=${encodeURIComponent(room.interviewerToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: `Demo Echo (${Date.now()})`,
        statement: 'Read one line from stdin and print it back verbatim.',
        difficulty: 'easy',
        starterCode: {
          python: 'import sys\nprint(sys.stdin.read().strip())\n',
          javascript:
            'const fs = require("fs");\nconsole.log(fs.readFileSync(0, "utf8").trim());\n',
        },
        testCases: [
          { input: 'hello\n', expectedOutput: 'hello', isHidden: false },
          { input: 'interviewr-42\n', expectedOutput: 'interviewr-42', isHidden: true },
        ],
        timeLimitMs: 1500,
        memoryLimitMb: 128,
      }),
    },
  );
  if (!probRes.ok) {
    throw new Error(`POST /problems failed (${probRes.status}): ${await probRes.text()}`);
  }
  const problem = await probRes.json();

  const attachRes = await fetch(
    `${API_URL}/rooms/${encodeURIComponent(room.roomId)}/problem?token=${encodeURIComponent(room.interviewerToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ problemId: problem.problemId }),
    },
  );
  assert.equal(attachRes.status, 200);
  console.log(`[demo] attached problem "${problem.title}" (${problem.problemId})`);

  // 2. Submit an infinite loop and prove it is killed at the timeout
  console.log('[demo] submitting Python infinite loop to verify sandbox timeout kill...');
  const loopRes = await fetch(
    `${API_URL}/rooms/${encodeURIComponent(room.roomId)}/submissions?token=${encodeURIComponent(room.candidateToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        language: 'python',
        code: 'while True:\n    pass\n',
      }),
    },
  );
  assert.equal(loopRes.status, 201);
  const loopQueued = await loopRes.json();
  const loopDone = await pollSubmissionUntilDone(
    room.roomId,
    loopQueued.submissionId,
    room.interviewerToken,
  );
  assert.equal(loopDone.result?.timedOut, true, 'Expected infinite loop to set timedOut=true');
  assert.equal(loopDone.result?.verdict, 'time_limit_exceeded');
  console.log(
    `[demo] infinite loop killed cleanly: verdict=${loopDone.result.verdict}, timedOut=${loopDone.result.timedOut}, durationMs=${loopDone.result.durationMs}`,
  );

  // 3. Start two scripted Yjs clients typing continuously while firing a submission burst
  const docA = new Y.Doc();
  const docB = new Y.Doc();
  const textA = docA.getText('monaco');
  const textB = docB.getText('monaco');

  const providerA = new WebsocketProvider(COLLAB_WS_URL, room.roomId, docA, {
    params: { token: room.interviewerToken },
    WebSocketPolyfill: WebSocket,
  });
  const providerB = new WebsocketProvider(COLLAB_WS_URL, room.roomId, docB, {
    params: { token: room.candidateToken },
    WebSocketPolyfill: WebSocket,
  });

  await Promise.all([waitForSync(providerA), waitForSync(providerB)]);

  let typingActive = true;
  const collabLatencies = [];
  const typingTask = (async () => {
    let seq = 0;
    while (typingActive) {
      seq += 1;
      const ms = await measureOneEdit(textA, textB, `// edit ${seq}\n`);
      collabLatencies.push(ms);
      await sleep(80);
    }
  })();

  console.log(`[demo] firing burst of ${BURST_COUNT} valid submissions while typing live...`);
  const burstStart = performance.now();
  const validPython = 'import sys\nprint(sys.stdin.read().strip())\n';

  const queuedBurst = await Promise.all(
    Array.from({ length: BURST_COUNT }, async (_, i) => {
      const t0 = performance.now();
      const res = await fetch(
        `${API_URL}/rooms/${encodeURIComponent(room.roomId)}/submissions?token=${encodeURIComponent(room.candidateToken)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ language: 'python', code: validPython }),
        },
      );
      if (!res.ok) {
        throw new Error(`Burst submit #${i + 1} failed (${res.status}): ${await res.text()}`);
      }
      const created = await res.json();
      return { submissionId: created.submissionId, submitStart: t0 };
    }),
  );

  const burstLatencies = await Promise.all(
    queuedBurst.map(async (item) => {
      const done = await pollSubmissionUntilDone(
        room.roomId,
        item.submissionId,
        room.interviewerToken,
      );
      return {
        status: done.status,
        verdict: done.result?.verdict ?? null,
        latencyMs: performance.now() - item.submitStart,
      };
    }),
  );

  const burstDurationMs = performance.now() - burstStart;
  typingActive = false;
  await typingTask;

  providerA.destroy();
  providerB.destroy();
  docA.destroy();
  docB.destroy();

  const acceptedCount = burstLatencies.filter((r) => r.verdict === 'accepted').length;
  const subStats = summarize(burstLatencies.map((r) => r.latencyMs));
  const collabStats = summarize(collabLatencies);

  console.log('\n=== Interviewr Demo Mode Summary ===');
  console.log(`Room ID            : ${room.roomId}`);
  console.log(
    `Infinite Loop Kill : verdict=${loopDone.result.verdict}, timedOut=${loopDone.result.timedOut}, durationMs=${loopDone.result.durationMs}`,
  );
  console.log(
    `Submission Burst   : ${acceptedCount}/${BURST_COUNT} accepted in ${(burstDurationMs / 1000).toFixed(2)}s (p50=${subStats.p50}ms, p95=${subStats.p95}ms, max=${subStats.max}ms)`,
  );
  console.log(
    `Collab Under Burst : ${collabStats.count} live edits (p50=${collabStats.p50}ms, p95=${collabStats.p95}ms, max=${collabStats.max}ms)`,
  );
  assert.equal(acceptedCount, BURST_COUNT, 'Expected all burst submissions to be accepted');
}

main().catch((err) => {
  console.error('[demo] failed:', err);
  process.exit(1);
});
