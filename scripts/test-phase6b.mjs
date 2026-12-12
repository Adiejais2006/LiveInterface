import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';
import { reconstructDocumentAt } from '../packages/shared/dist/index.js';
import { InMemoryProblemStore } from '../packages/shared/dist/problem-store.js';
import { InMemoryReplayStore } from '../packages/shared/dist/replay-store.js';
import { InMemoryRoomStore } from '../packages/shared/dist/room-store.js';
import { InMemorySubmissionStore } from '../packages/shared/dist/submission-store.js';
import { createApiServer } from '../apps/api/dist/server.js';
import { InMemoryStatusBus, NoopRateLimiter } from '../apps/api/dist/submission-infra.js';
import { ReplayRecorder } from '../apps/collab/dist/replay-recorder.js';
import { createCollabServer } from '../apps/collab/dist/server.js';
import { measureCollabLatency } from './measure-collab-latency.mjs';

function waitForSync(provider) {
  return new Promise((resolve, reject) => {
    if (provider.synced) {
      resolve();
      return;
    }
    const timer = setTimeout(() => reject(new Error('Timed out waiting for sync')), 5000);
    provider.on('sync', (synced) => {
      if (synced) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}

// 1. Functional replay reconstruction, 403 enforcement, submission markers, and size cap
{
  const roomStore = new InMemoryRoomStore();
  const submissionStore = new InMemorySubmissionStore();
  const replayStore = new InMemoryReplayStore();
  const statusBus = new InMemoryStatusBus();
  const recorder = new ReplayRecorder(replayStore, {
    flushIntervalMs: 100,
    coalesceWindowMs: 40,
  });

  const apiServer = createApiServer({
    roomStore,
    problemStore: new InMemoryProblemStore(),
    submissionStore,
    replayStore,
    submissionQueue: { async enqueue() {}, async close() {} },
    rateLimiter: new NoopRateLimiter(),
    statusPublisher: statusBus,
    statusSubscriber: statusBus,
    corsOrigin: '*',
  });
  const collab = createCollabServer(roomStore, '*', recorder);

  await apiServer.start();
  await new Promise((resolve) => apiServer.server.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => collab.server.listen(0, '127.0.0.1', resolve));

  const apiUrl = `http://127.0.0.1:${apiServer.server.address().port}`;
  const collabWsUrl = `ws://127.0.0.1:${collab.server.address().port}`;

  try {
    const room = await (
      await fetch(`${apiUrl}/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ language: 'javascript' }),
      })
    ).json();

    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const providerA = new WebsocketProvider(collabWsUrl, room.roomId, docA, {
      params: { token: room.interviewerToken },
      WebSocketPolyfill: WebSocket,
    });
    const providerB = new WebsocketProvider(collabWsUrl, room.roomId, docB, {
      params: { token: room.candidateToken },
      WebSocketPolyfill: WebSocket,
    });
    await Promise.all([waitForSync(providerA), waitForSync(providerB)]);

    const textA = docA.getText('monaco');
    const textB = docB.getText('monaco');
    const metaA = docA.getMap('meta');

    textA.insert(0, 'def solve():\n');
    await new Promise((r) => setTimeout(r, 80));

    metaA.set('language', 'python');
    textB.insert(textB.length, '    return 42\n');
    await new Promise((r) => setTimeout(r, 80));

    textA.insert(textA.length, 'print(solve())\n');
    await new Promise((r) => setTimeout(r, 80));

    const expectedFinalText = textA.toString();
    assert.equal(expectedFinalText, textB.toString());

    // Record a submission event in the room
    const sub = await submissionStore.createSubmission({
      roomId: room.roomId,
      role: 'candidate',
      language: 'python',
      problemId: null,
      code: expectedFinalText,
    });
    await submissionStore.updateSubmissionStatus(sub.submissionId, 'done', {
      stdout: '42\n',
      stderr: '',
      exitCode: 0,
      durationMs: 42,
      timedOut: false,
      passedCount: 1,
      totalCount: 1,
      verdict: 'accepted',
    });

    await recorder.flushAll();

    // Candidate MUST get 403 on replay route
    const candReplayRes = await fetch(
      `${apiUrl}/rooms/${room.roomId}/replay?token=${encodeURIComponent(room.candidateToken)}`,
    );
    assert.equal(candReplayRes.status, 403);

    // Interviewer gets 200 with full replay frames + submission markers
    const intReplayRes = await fetch(
      `${apiUrl}/rooms/${room.roomId}/replay?token=${encodeURIComponent(room.interviewerToken)}`,
    );
    assert.equal(intReplayRes.status, 200);
    const replay = await intReplayRes.json();

    assert.ok(replay.updates.length >= 2);
    assert.equal(replay.submissions.length, 1);
    assert.equal(replay.submissions[0].verdict, 'accepted');
    assert.equal(replay.submissions[0].passedCount, 1);

    // End of replay matches final document content exactly
    const atEnd = reconstructDocumentAt(replay.updates, replay.durationMs);
    assert.equal(atEnd.text, expectedFinalText);
    assert.equal(atEnd.language, 'python');

    // Intermediate scrub returns earlier document state
    const firstFrameOffset = replay.updates[0].offsetMs;
    const atStart = reconstructDocumentAt(replay.updates, firstFrameOffset);
    assert.ok(atStart.text.length > 0 && atStart.text.length < expectedFinalText.length);

    providerA.destroy();
    providerB.destroy();
    docA.destroy();
    docB.destroy();
  } finally {
    await collab.close();
    await apiServer.close();
  }

  // Size cap test (100-byte cap per room)
  const tinyStore = new InMemoryReplayStore(100);
  const firstAppend = await tinyStore.appendUpdates('cap-room', [
    { timestamp: new Date(), update: new Uint8Array(60) },
  ]);
  assert.equal(firstAppend.stored, 1);
  assert.equal(firstAppend.capped, false);

  const secondAppend = await tinyStore.appendUpdates('cap-room', [
    { timestamp: new Date(), update: new Uint8Array(60) },
  ]);
  assert.equal(secondAppend.stored, 0);
  assert.equal(secondAppend.capped, true);

  console.log('Phase 6B replay reconstruction, 403 enforcement, and size-cap tests passed');
}

// 2. Latency comparison: collab without recording vs collab with ReplayRecorder
async function runLatencyBench(withRecorder) {
  const roomStore = new InMemoryRoomStore();
  const statusBus = new InMemoryStatusBus();
  const recorder = withRecorder
    ? new ReplayRecorder(new InMemoryReplayStore(), {
        flushIntervalMs: 250,
        coalesceWindowMs: 50,
      })
    : undefined;

  const apiServer = createApiServer({
    roomStore,
    problemStore: new InMemoryProblemStore(),
    submissionStore: new InMemorySubmissionStore(),
    submissionQueue: { async enqueue() {}, async close() {} },
    rateLimiter: new NoopRateLimiter(),
    statusPublisher: statusBus,
    statusSubscriber: statusBus,
    corsOrigin: '*',
  });
  const collab = createCollabServer(roomStore, '*', recorder);

  await apiServer.start();
  await new Promise((resolve) => apiServer.server.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => collab.server.listen(0, '127.0.0.1', resolve));

  try {
    const apiUrl = `http://127.0.0.1:${apiServer.server.address().port}`;
    const collabWsUrl = `ws://127.0.0.1:${collab.server.address().port}`;
    return await measureCollabLatency({ apiUrl, collabUrl: collabWsUrl, iterations: 20 });
  } finally {
    await collab.close();
    await apiServer.close();
  }
}

const baseline = await runLatencyBench(false);
const withRecording = await runLatencyBench(true);

console.log(
  `[collab-latency-compare] baseline: avg=${baseline.avg.toFixed(2)}ms p95=${baseline.p95.toFixed(2)}ms max=${baseline.max.toFixed(2)}ms`,
);
console.log(
  `[collab-latency-compare] with_replay_recording: avg=${withRecording.avg.toFixed(2)}ms p95=${withRecording.p95.toFixed(2)}ms max=${withRecording.max.toFixed(2)}ms`,
);
assert.ok(
  withRecording.p95 < 250,
  `Expected p95 < 250ms with recording enabled, got ${withRecording.p95.toFixed(2)}ms`,
);
