import { performance } from 'node:perf_hooks';
import WebSocket from 'ws';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';

const API_URL = process.env.API_URL ?? 'http://localhost:4000';
const COLLAB_WS_URL = process.env.COLLAB_WS_URL ?? 'ws://localhost:4001';
const TOTAL_SUBMISSIONS = Math.max(1, Number(process.env.LOAD_TEST_COUNT ?? 1000));
const HTTP_CONCURRENCY = Math.max(1, Number(process.env.LOAD_TEST_HTTP_CONCURRENCY ?? 50));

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

function summarizeLatency(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: Number(percentile(sorted, 50).toFixed(2)),
    p95: Number(percentile(sorted, 95).toFixed(2)),
    p99: Number(percentile(sorted, 99).toFixed(2)),
    max: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
  };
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

async function measureOneEdit(textA, textB, marker) {
  const expectedLength = textA.length + marker.length;
  const t0 = performance.now();

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      textB.unobserve(onUpdate);
      reject(new Error(`Timed out waiting for Yjs edit "${marker.trim()}"`));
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

export async function runLoadTest({
  apiUrl = API_URL,
  collabUrl = toWsUrl(COLLAB_WS_URL),
  count = TOTAL_SUBMISSIONS,
  httpConcurrency = HTTP_CONCURRENCY,
} = {}) {
  // 1. Create room and attach a lightweight 1-test problem.
  const roomRes = await fetch(`${apiUrl}/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ language: 'python' }),
  });
  if (!roomRes.ok) {
    throw new Error(`POST /rooms failed with HTTP ${roomRes.status}`);
  }
  const room = await roomRes.json();

  const probRes = await fetch(
    `${apiUrl}/problems?roomId=${encodeURIComponent(room.roomId)}&token=${encodeURIComponent(room.interviewerToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: `Load Test Echo ${Date.now()}`,
        statement: 'Read stdin and print it back.',
        difficulty: 'easy',
        starterCode: { python: '', javascript: '' },
        testCases: [{ input: '42\n', expectedOutput: '42', isHidden: false }],
        timeLimitMs: 3000,
        memoryLimitMb: 128,
      }),
    },
  );
  if (!probRes.ok) {
    throw new Error(`POST /problems failed with HTTP ${probRes.status}`);
  }
  const problem = await probRes.json();

  const attachRes = await fetch(
    `${apiUrl}/rooms/${room.roomId}/problem?token=${encodeURIComponent(room.interviewerToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ problemId: problem.problemId }),
    },
  );
  if (!attachRes.ok) {
    throw new Error(`POST /rooms/:id/problem failed with HTTP ${attachRes.status}`);
  }

  // 2. Connect two Yjs clients and measure idle baseline latency.
  const docA = new Y.Doc();
  const docB = new Y.Doc();
  const providerA = new WebsocketProvider(collabUrl, room.roomId, docA, {
    params: { token: room.interviewerToken },
    WebSocketPolyfill: WebSocket,
  });
  const providerB = new WebsocketProvider(collabUrl, room.roomId, docB, {
    params: { token: room.candidateToken },
    WebSocketPolyfill: WebSocket,
  });

  await Promise.all([waitForSync(providerA), waitForSync(providerB)]);
  const textA = docA.getText('monaco');
  const textB = docB.getText('monaco');

  const idleSamples = [];
  for (let i = 0; i < 30; i += 1) {
    idleSamples.push(await measureOneEdit(textA, textB, `// idle-${i}\n`));
  }
  const idleCollab = summarizeLatency(idleSamples);
  console.log(
    `[load-test] idle collab (30 edits): p50=${idleCollab.p50}ms p95=${idleCollab.p95}ms max=${idleCollab.max}ms`,
  );

  // 3. Connect submission status WebSocket.
  const apiWsUrl = `${toWsUrl(apiUrl)}/ws/submissions?roomId=${encodeURIComponent(room.roomId)}&token=${encodeURIComponent(room.candidateToken)}`;
  const statusWs = new WebSocket(apiWsUrl);
  await new Promise((resolve, reject) => {
    statusWs.on('open', resolve);
    statusWs.on('error', reject);
  });

  const submittedAt = new Map();
  const finished = new Map();
  let peakQueueDepth = 0;
  let activeWorkers = 0;

  let resolveAllDone;
  const allDonePromise = new Promise((resolve) => {
    resolveAllDone = resolve;
  });

  function checkCompletion() {
    if (finished.size >= count) {
      resolveAllDone();
    }
  }

  statusWs.on('message', (raw) => {
    const event = JSON.parse(raw.toString());
    if (event.type !== 'submission.status') return;
    if (event.status !== 'done' && event.status !== 'failed') return;
    if (finished.has(event.submissionId)) return;

    const doneAt = performance.now();
    finished.set(event.submissionId, {
      status: event.status,
      doneAt,
    });
    checkCompletion();
  });

  // Poll /ops/metrics during burst to capture peak queue depth & active workers.
  let burstActive = true;
  const opsPoller = (async () => {
    while (burstActive) {
      try {
        const res = await fetch(`${apiUrl}/ops/metrics`);
        if (res.ok) {
          const metrics = await res.json();
          if (metrics.queueDepth > peakQueueDepth) {
            peakQueueDepth = metrics.queueDepth;
          }
          if (metrics.activeWorkers > activeWorkers) {
            activeWorkers = metrics.activeWorkers;
          }
        }
      } catch {
        // Ignore transient poll errors
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  })();

  // Continuous collab typing during the burst.
  const burstCollabSamples = [];
  const collabLoop = (async () => {
    let idx = 0;
    while (burstActive) {
      try {
        const ms = await measureOneEdit(textA, textB, `// burst-${idx}\n`);
        burstCollabSamples.push(ms);
        idx += 1;
      } catch {
        // Ignore if closing down
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  })();

  // 4. Fire `count` submissions in a burst.
  const burstStart = performance.now();
  const payloadBody = JSON.stringify({
    language: 'python',
    code: 'import sys\nsys.stdout.write(sys.stdin.read())',
  });

  let nextIdx = 0;
  let httpFailures = 0;

  async function submitWorker() {
    while (true) {
      const myIdx = nextIdx;
      nextIdx += 1;
      if (myIdx >= count) return;

      const t0 = performance.now();
      const res = await fetch(
        `${apiUrl}/rooms/${room.roomId}/submissions?token=${encodeURIComponent(room.candidateToken)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payloadBody,
        },
      );

      if (res.status === 429) {
        throw new Error(
          'Hit per-room rate limit (HTTP 429). Start API with BYPASS_RATE_LIMIT_FOR_LOAD_TEST=true for load tests.',
        );
      }

      if (!res.ok) {
        httpFailures += 1;
        continue;
      }

      const sub = await res.json();
      submittedAt.set(sub.submissionId, t0);
    }
  }

  await Promise.all(Array.from({ length: httpConcurrency }, () => submitWorker()));

  // Fallback polling for any late/missed WS events until all submissions settle.
  const fallbackPoller = (async () => {
    while (finished.size < submittedAt.size) {
      await new Promise((r) => setTimeout(r, 1000));
      for (const submissionId of submittedAt.keys()) {
        if (finished.has(submissionId)) continue;
        try {
          const res = await fetch(
            `${apiUrl}/rooms/${room.roomId}/submissions/${submissionId}?token=${encodeURIComponent(room.candidateToken)}`,
          );
          if (!res.ok) continue;
          const body = await res.json();
          if (body.status === 'done' || body.status === 'failed') {
            finished.set(submissionId, { status: body.status, doneAt: performance.now() });
            checkCompletion();
          }
        } catch {
          // Ignore transient poll error
        }
      }
    }
  })();

  if (submittedAt.size > 0) {
    await allDonePromise;
  }
  const burstDurationMs = performance.now() - burstStart;
  burstActive = false;

  await Promise.all([opsPoller, collabLoop, fallbackPoller]);
  statusWs.close();
  providerA.destroy();
  providerB.destroy();
  docA.destroy();
  docB.destroy();

  const e2eLatencies = [];
  let failedCount = httpFailures;

  for (const [submissionId, doneInfo] of finished.entries()) {
    const t0 = submittedAt.get(submissionId);
    if (t0 !== undefined) {
      e2eLatencies.push(Math.max(0, doneInfo.doneAt - t0));
    }
    if (doneInfo.status === 'failed') {
      failedCount += 1;
    }
  }

  const latencySummary = summarizeLatency(e2eLatencies);
  const burstCollab = summarizeLatency(burstCollabSamples);
  const throughputJobsPerSec = Number((count / (burstDurationMs / 1000)).toFixed(2));
  const failureRatePct = Number(((failedCount / count) * 100).toFixed(2));

  const report = {
    count,
    activeWorkers,
    wallTimeSec: Number((burstDurationMs / 1000).toFixed(2)),
    throughputJobsPerSec,
    failureRatePct,
    peakQueueDepth,
    endToEndMs: latencySummary,
    idleCollabMs: idleCollab,
    burstCollabMs: burstCollab,
  };

  console.log('[load-test] results:', JSON.stringify(report, null, 2));
  return report;
}

if (
  process.argv[1] &&
  import.meta.url === new URL(`file:///${process.argv[1].replace(/\\/g, '/')}`).href
) {
  runLoadTest().catch((err) => {
    console.error('[load-test] failed:', err);
    process.exit(1);
  });
}
