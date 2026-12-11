import { performance } from 'node:perf_hooks';
import WebSocket from 'ws';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';

const API_URL = process.env.API_URL ?? 'http://localhost:4000';
const COLLAB_WS_URL = process.env.COLLAB_WS_URL ?? 'ws://localhost:4001';
const ITERATIONS = Number(process.env.LATENCY_SAMPLES ?? 20);

function toWsUrl(url) {
  if (url.startsWith('https://')) return `wss://${url.slice('https://'.length)}`;
  if (url.startsWith('http://')) return `ws://${url.slice('http://'.length)}`;
  return url;
}

function waitForSync(provider) {
  return new Promise((resolve, reject) => {
    if (provider.synced) {
      resolve();
      return;
    }
    const timer = setTimeout(() => reject(new Error('Timed out waiting for Yjs sync')), 5000);
    provider.on('sync', (synced) => {
      if (synced) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}

export async function measureCollabLatency({
  apiUrl = API_URL,
  collabUrl = toWsUrl(COLLAB_WS_URL),
  iterations = ITERATIONS,
} = {}) {
  const res = await fetch(`${apiUrl}/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ language: 'javascript' }),
  });

  if (!res.ok) {
    throw new Error(`POST ${apiUrl}/rooms failed with HTTP ${res.status}`);
  }

  const { roomId, interviewerToken, candidateToken } = await res.json();

  const docA = new Y.Doc();
  const docB = new Y.Doc();

  const providerA = new WebsocketProvider(collabUrl, roomId, docA, {
    params: { token: interviewerToken },
    WebSocketPolyfill: WebSocket,
  });
  const providerB = new WebsocketProvider(collabUrl, roomId, docB, {
    params: { token: candidateToken },
    WebSocketPolyfill: WebSocket,
  });

  try {
    await Promise.all([waitForSync(providerA), waitForSync(providerB)]);

    const textA = docA.getText('monaco');
    const textB = docB.getText('monaco');
    const samplesMs = [];

    for (let i = 0; i < iterations; i += 1) {
      const marker = `// edit-${i}\n`;
      const expectedLength = textA.length + marker.length;

      const t0 = performance.now();
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          textB.unobserve(onUpdate);
          reject(new Error(`Timed out waiting for edit ${i}`));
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
      const elapsed = performance.now() - t0;
      samplesMs.push(elapsed);
      console.log(`[latency] sample ${i + 1}/${iterations}: ${elapsed.toFixed(2)} ms`);
    }

    const sorted = [...samplesMs].sort((a, b) => a - b);
    const avg = samplesMs.reduce((sum, v) => sum + v, 0) / samplesMs.length;
    const min = sorted[0];
    const max = sorted[sorted.length - 1];
    const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];

    console.log(
      `[latency] summary (${iterations} edits in room ${roomId}): min=${min.toFixed(2)}ms avg=${avg.toFixed(2)}ms p95=${p95.toFixed(2)}ms max=${max.toFixed(2)}ms`,
    );

    return { roomId, samplesMs, min, avg, p95, max };
  } finally {
    providerA.destroy();
    providerB.destroy();
    docA.destroy();
    docB.destroy();
  }
}

if (import.meta.url === new URL(`file:///${process.argv[1].replace(/\\/g, '/')}`).href) {
  measureCollabLatency().catch((err) => {
    console.error('[latency] failed:', err);
    process.exit(1);
  });
}
