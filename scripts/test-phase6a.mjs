import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InMemoryInterviewerStore } from '../packages/shared/dist/interviewer-store.js';
import { InMemoryProblemStore } from '../packages/shared/dist/problem-store.js';
import { InMemoryRoomStore } from '../packages/shared/dist/room-store.js';
import { SEED_PROBLEM_INPUTS } from '../packages/shared/dist/seed-problems.js';
import { InMemorySubmissionStore } from '../packages/shared/dist/submission-store.js';
import { createApiServer } from '../apps/api/dist/server.js';
import { InMemoryStatusBus, NoopRateLimiter } from '../apps/api/dist/submission-infra.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

// 1. Verify collab service has zero notes/rubric/summary code paths.
const collabFiles = await fs.readdir(path.join(repoRoot, 'apps/collab/src'));
for (const file of collabFiles) {
  const src = await fs.readFile(path.join(repoRoot, 'apps/collab/src', file), 'utf8');
  assert.equal(/notes|rubric|summary/i.test(src), false, `Unexpected interviewer term in ${file}`);
}

const roomStore = new InMemoryRoomStore();
const problemStore = new InMemoryProblemStore();
await problemStore.seedIfEmpty(SEED_PROBLEM_INPUTS);
const submissionStore = new InMemorySubmissionStore();
const interviewerStore = new InMemoryInterviewerStore();
const statusBus = new InMemoryStatusBus();

const apiServer = createApiServer({
  roomStore,
  problemStore,
  submissionStore,
  interviewerStore,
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
  const room = await (
    await fetch(`${apiUrl}/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language: 'python' }),
    })
  ).json();

  await fetch(
    `${apiUrl}/rooms/${room.roomId}/problem?token=${encodeURIComponent(room.interviewerToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ problemId: 'two-sum' }),
    },
  );

  // Create a submission and mark it done with pass counts for summary/linking.
  const sub = await submissionStore.createSubmission({
    roomId: room.roomId,
    role: 'candidate',
    language: 'python',
    problemId: 'two-sum',
    code: 'print("0 1")',
  });
  await submissionStore.updateSubmissionStatus(sub.submissionId, 'done', {
    stdout: 'Passed 5 / 5 test cases',
    stderr: '',
    exitCode: 0,
    durationMs: 95,
    timedOut: false,
    passedCount: 5,
    totalCount: 5,
    verdict: 'accepted',
  });

  // 2. Candidate token MUST receive 403 on all notes, rubric, finish, and summary routes.
  const candToken = encodeURIComponent(room.candidateToken);
  const intToken = encodeURIComponent(room.interviewerToken);

  const candidateRoutes = [
    ['GET', `/rooms/${room.roomId}/notes?token=${candToken}`],
    ['POST', `/rooms/${room.roomId}/notes?token=${candToken}`, { text: 'Should be blocked' }],
    ['GET', `/rooms/${room.roomId}/rubric?token=${candToken}`],
    [
      'PUT',
      `/rooms/${room.roomId}/rubric?token=${candToken}`,
      { entries: { correctness: { score: 4, evidence: 'nope' } } },
    ],
    ['POST', `/rooms/${room.roomId}/finish?token=${candToken}`],
    ['GET', `/rooms/${room.roomId}/summary?token=${candToken}`],
  ];

  for (const [method, route, body] of candidateRoutes) {
    const res = await fetch(`${apiUrl}${route}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.equal(res.status, 403, `Expected 403 for candidate on ${method} ${route}`);
  }

  // Missing token gets 401.
  const noTokenRes = await fetch(`${apiUrl}/rooms/${room.roomId}/notes`);
  assert.equal(noTokenRes.status, 401);

  // 3. Interviewer notes CRUD + validation
  const badNoteRes = await fetch(`${apiUrl}/rooms/${room.roomId}/notes?token=${intToken}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '   ' }),
  });
  assert.equal(badNoteRes.status, 400);

  const noteRes = await fetch(`${apiUrl}/rooms/${room.roomId}/notes?token=${intToken}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: 'Clean hash map approach and clear complexity explanation.',
      submissionId: sub.submissionId,
    }),
  });
  assert.equal(noteRes.status, 201);
  const createdNote = await noteRes.json();
  assert.equal(createdNote.submissionId, sub.submissionId);
  assert.ok(createdNote.createdAt);

  const listNotesRes = await fetch(`${apiUrl}/rooms/${room.roomId}/notes?token=${intToken}`);
  assert.equal(listNotesRes.status, 200);
  const { notes } = await listNotesRes.json();
  assert.equal(notes.length, 1);

  // 4. Rubric validation, save, finish lock
  const getRubricRes = await fetch(`${apiUrl}/rooms/${room.roomId}/rubric?token=${intToken}`);
  assert.equal(getRubricRes.status, 200);

  const badScoreRes = await fetch(`${apiUrl}/rooms/${room.roomId}/rubric?token=${intToken}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      entries: { correctness: { score: 5, evidence: 'Out of bounds' } },
    }),
  });
  assert.equal(badScoreRes.status, 400);

  const saveRubricRes = await fetch(`${apiUrl}/rooms/${room.roomId}/rubric?token=${intToken}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      entries: {
        correctness: { score: 4, evidence: 'All 5 tests passed.' },
        problemSolving: { score: 4, evidence: 'Used O(n) hash map immediately.' },
        communication: { score: 3, evidence: 'Explained edge cases well.' },
        codeQuality: { score: 4, evidence: 'Readable variable names.' },
      },
    }),
  });
  assert.equal(saveRubricRes.status, 200);
  const savedRubric = await saveRubricRes.json();
  assert.equal(savedRubric.entries.correctness.score, 4);
  assert.equal(savedRubric.finished, false);

  const finishRes = await fetch(`${apiUrl}/rooms/${room.roomId}/finish?token=${intToken}`, {
    method: 'POST',
  });
  assert.equal(finishRes.status, 200);
  assert.equal((await finishRes.json()).finished, true);

  // Editing rubric after interview finished must be rejected with 409.
  const lockedEditRes = await fetch(`${apiUrl}/rooms/${room.roomId}/rubric?token=${intToken}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      entries: { correctness: { score: 1, evidence: 'Late edit' } },
    }),
  });
  assert.equal(lockedEditRes.status, 409);

  // 5. Interviewer summary endpoint returns 200 with full data
  const summaryRes = await fetch(`${apiUrl}/rooms/${room.roomId}/summary?token=${intToken}`);
  assert.equal(summaryRes.status, 200);
  const summary = await summaryRes.json();
  assert.equal(summary.problem.problemId, 'two-sum');
  assert.equal(summary.notes.length, 1);
  assert.equal(summary.rubric.finished, true);
  assert.equal(summary.rubric.entries.problemSolving.score, 4);
  assert.equal(summary.submissions.length, 1);
  assert.equal(summary.submissions[0].result.passedCount, 5);
  assert.equal(summary.submissions[0].result.totalCount, 5);

  console.log('Phase 6A interviewer tools & 403/200 enforcement tests passed');
} finally {
  await apiServer.close();
}
