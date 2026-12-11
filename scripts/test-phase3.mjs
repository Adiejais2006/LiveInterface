import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import WebSocket from 'ws';
import { normalizeOutput } from '../packages/shared/dist/index.js';
import { InMemoryProblemStore } from '../packages/shared/dist/problem-store.js';
import { InMemoryRoomStore } from '../packages/shared/dist/room-store.js';
import { SEED_PROBLEMS, SEED_PROBLEM_INPUTS } from '../packages/shared/dist/seed-problems.js';
import { InMemorySubmissionStore } from '../packages/shared/dist/submission-store.js';
import { createApiServer } from '../apps/api/dist/server.js';
import { InMemoryRoomRateLimiter, InMemoryStatusBus } from '../apps/api/dist/submission-infra.js';
import { processSubmissionJob } from '../apps/worker/dist/processor.js';

// 1. Output normalization check
assert.equal(normalizeOutput('0 1  \r\n\r\n'), '0 1');
assert.equal(normalizeOutput('1  \n2\t\nFizz\n\n'), '1\n2\nFizz');

const pythonCmd =
  spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0 ? 'python3' : 'python';

const roomStore = new InMemoryRoomStore();
const problemStore = new InMemoryProblemStore();
await problemStore.seedIfEmpty(SEED_PROBLEM_INPUTS);
const submissionStore = new InMemorySubmissionStore();
const statusBus = new InMemoryStatusBus();
const rateLimiter = new InMemoryRoomRateLimiter(20, 60_000);

let executionCount = 0;

function runLocalProcess(input) {
  executionCount += 1;
  const started = performance.now();
  const proc =
    input.language === 'python'
      ? spawnSync(pythonCmd, ['-c', input.code], { input: input.stdin ?? '', encoding: 'utf8' })
      : spawnSync(process.execPath, ['-e', input.code], {
          input: input.stdin ?? '',
          encoding: 'utf8',
        });

  return Promise.resolve({
    stdout: proc.stdout ?? '',
    stderr: proc.stderr ?? '',
    exitCode: proc.status,
    durationMs: Math.max(1, Math.round(performance.now() - started)),
    timedOut: false,
  });
}

const submissionQueue = {
  async enqueue(payload) {
    setImmediate(() => {
      void processSubmissionJob(payload, {
        submissionStore,
        problemStore,
        publishStatus: (event) => statusBus.publish(event),
        executeCode: runLocalProcess,
      });
    });
  },
  async close() {},
};

const apiServer = createApiServer({
  roomStore,
  problemStore,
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
  const roomRes = await fetch(`${apiUrl}/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ language: 'python' }),
  });
  const room = await roomRes.json();

  // 2. Enforce interviewer-only Problem CRUD in the API
  const candListProblems = await fetch(
    `${apiUrl}/problems?roomId=${room.roomId}&token=${encodeURIComponent(room.candidateToken)}`,
  );
  assert.equal(candListProblems.status, 403);

  const candCreateProblem = await fetch(
    `${apiUrl}/problems?roomId=${room.roomId}&token=${encodeURIComponent(room.candidateToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(SEED_PROBLEM_INPUTS[0]),
    },
  );
  assert.equal(candCreateProblem.status, 403);

  const intListProblems = await fetch(
    `${apiUrl}/problems?roomId=${room.roomId}&token=${encodeURIComponent(room.interviewerToken)}`,
  );
  assert.equal(intListProblems.status, 200);
  const { problems } = await intListProblems.json();
  assert.equal(problems.length, 5);

  // Create, update, and delete a custom problem as interviewer
  const createCustomRes = await fetch(
    `${apiUrl}/problems?roomId=${room.roomId}&token=${encodeURIComponent(room.interviewerToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Echo',
        statement: 'Print stdin',
        difficulty: 'easy',
        starterCode: { python: 'print(input())', javascript: 'console.log()' },
        testCases: [{ input: 'hi\n', expectedOutput: 'hi', isHidden: false }],
        timeLimitMs: 2000,
        memoryLimitMb: 128,
      }),
    },
  );
  assert.equal(createCustomRes.status, 201);
  const customProblem = await createCustomRes.json();

  const patchRes = await fetch(
    `${apiUrl}/problems/${customProblem.problemId}?roomId=${room.roomId}&token=${encodeURIComponent(room.interviewerToken)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ difficulty: 'medium' }),
    },
  );
  assert.equal(patchRes.status, 200);
  assert.equal((await patchRes.json()).difficulty, 'medium');

  const delRes = await fetch(
    `${apiUrl}/problems/${customProblem.problemId}?roomId=${room.roomId}&token=${encodeURIComponent(room.interviewerToken)}`,
    { method: 'DELETE' },
  );
  assert.equal(delRes.status, 204);

  // 3. Enforce interviewer-only room problem attachment + candidate hidden test stripping
  const candAttach = await fetch(
    `${apiUrl}/rooms/${room.roomId}/problem?token=${encodeURIComponent(room.candidateToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ problemId: 'two-sum' }),
    },
  );
  assert.equal(candAttach.status, 403);

  const intAttach = await fetch(
    `${apiUrl}/rooms/${room.roomId}/problem?token=${encodeURIComponent(room.interviewerToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ problemId: 'two-sum' }),
    },
  );
  assert.equal(intAttach.status, 200);

  const candProblemRes = await fetch(
    `${apiUrl}/rooms/${room.roomId}/problem?token=${encodeURIComponent(room.candidateToken)}`,
  );
  assert.equal(candProblemRes.status, 200);
  const candProblem = await candProblemRes.json();
  assert.equal(candProblem.testCases.length, 2);
  assert.ok(candProblem.testCases.every((tc) => tc.isHidden === false));

  const intProblemRes = await fetch(
    `${apiUrl}/rooms/${room.roomId}/problem?token=${encodeURIComponent(room.interviewerToken)}`,
  );
  assert.equal(intProblemRes.status, 200);
  const intProblem = await intProblemRes.json();
  assert.equal(intProblem.testCases.length, 5);

  // 4. Connect both candidate and interviewer status WebSockets and verify per-role masking
  const candWs = new WebSocket(
    `${wsUrl}/ws/submissions?roomId=${room.roomId}&token=${encodeURIComponent(room.candidateToken)}`,
  );
  const intWs = new WebSocket(
    `${wsUrl}/ws/submissions?roomId=${room.roomId}&token=${encodeURIComponent(room.interviewerToken)}`,
  );
  await Promise.all([
    new Promise((resolve) => candWs.on('open', resolve)),
    new Promise((resolve) => intWs.on('open', resolve)),
  ]);

  function createMessageWaiter(ws) {
    const events = [];
    const listeners = new Set();
    ws.on('message', (raw) => {
      const event = JSON.parse(raw.toString());
      events.push(event);
      for (const listener of listeners) {
        listener(event);
      }
    });

    return function waitForDone(submissionId) {
      const existing = events.find(
        (e) => e.submissionId === submissionId && (e.status === 'done' || e.status === 'failed'),
      );
      if (existing) {
        if (existing.status === 'failed') {
          return Promise.reject(new Error(`Submission failed: ${existing.result?.stderr}`));
        }
        return Promise.resolve(existing);
      }

      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          listeners.delete(onEvent);
          reject(new Error('Timed out waiting for WS done'));
        }, 5000);

        function onEvent(event) {
          if (event.submissionId !== submissionId) return;
          if (event.status === 'done') {
            clearTimeout(timer);
            listeners.delete(onEvent);
            resolve(event);
          } else if (event.status === 'failed') {
            clearTimeout(timer);
            listeners.delete(onEvent);
            reject(new Error(`Submission failed: ${event.result?.stderr}`));
          }
        }

        listeners.add(onEvent);
      });
    };
  }

  const waitCandDone = createMessageWaiter(candWs);
  const waitIntDone = createMessageWaiter(intWs);

  const twoSum = SEED_PROBLEMS.find((p) => p.problemId === 'two-sum');
  const submitRes = await fetch(
    `${apiUrl}/rooms/${room.roomId}/submissions?token=${encodeURIComponent(room.candidateToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        language: 'python',
        code: twoSum.referenceSolutions.python,
      }),
    },
  );
  assert.equal(submitRes.status, 201);
  const submission = await submitRes.json();

  const [candWsDone, intWsDone] = await Promise.all([
    waitCandDone(submission.submissionId),
    waitIntDone(submission.submissionId),
  ]);

  // Candidate WS frame must mask hidden test inputs/outputs/stdout
  assert.equal(candWsDone.result.verdict, 'accepted');
  assert.equal(candWsDone.result.passedCount, 5);
  assert.equal(candWsDone.result.totalCount, 5);
  assert.equal(candWsDone.result.testResults[0].input, '2 7 11 15\n9\n');
  assert.equal(candWsDone.result.testResults[2].isHidden, true);
  assert.equal(candWsDone.result.testResults[2].passed, true);
  assert.equal(candWsDone.result.testResults[2].input, undefined);
  assert.equal(candWsDone.result.testResults[2].expectedOutput, undefined);
  assert.equal(candWsDone.result.testResults[2].stdout, undefined);
  assert.equal(candWsDone.result.testResults[2].stderr, undefined);

  // Interviewer WS frame receives full hidden test details
  assert.equal(intWsDone.result.testResults[2].input, '3 3\n6\n');
  assert.equal(intWsDone.result.testResults[2].expectedOutput, '0 1');
  assert.equal(normalizeOutput(intWsDone.result.testResults[2].stdout), '0 1');

  // REST GET masking check
  const candGet = await (
    await fetch(
      `${apiUrl}/rooms/${room.roomId}/submissions/${submission.submissionId}?token=${encodeURIComponent(room.candidateToken)}`,
    )
  ).json();
  assert.equal(candGet.result.testResults[3].input, undefined);
  assert.equal(candGet.result.testResults[3].stdout, undefined);

  // 5. Syntax error stops early instead of running all 5 tests
  const countBeforeSyntax = executionCount;
  const syntaxSubmit = await (
    await fetch(
      `${apiUrl}/rooms/${room.roomId}/submissions?token=${encodeURIComponent(room.candidateToken)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ language: 'python', code: 'def broken(:' }),
      },
    )
  ).json();

  const syntaxDone = await waitCandDone(syntaxSubmit.submissionId);
  assert.equal(syntaxDone.result.verdict, 'syntax_error');
  assert.equal(syntaxDone.result.passedCount, 0);
  assert.equal(syntaxDone.result.totalCount, 5);
  assert.equal(syntaxDone.result.testResults.length, 1);
  assert.equal(executionCount - countBeforeSyntax, 1);

  // 6. Submit Node and Python programs that read stdin and print it back
  const echoProblem = await (
    await fetch(
      `${apiUrl}/problems?roomId=${room.roomId}&token=${encodeURIComponent(room.interviewerToken)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Stdin Echo',
          statement: 'Echo stdin back to stdout.',
          difficulty: 'easy',
          starterCode: { python: '', javascript: '' },
          testCases: [
            { input: 'alpha\nbeta\n', expectedOutput: 'alpha\nbeta', isHidden: false },
            { input: '123 456\n', expectedOutput: '123 456', isHidden: true },
          ],
          timeLimitMs: 2000,
          memoryLimitMb: 128,
        }),
      },
    )
  ).json();

  const attachEcho = await fetch(
    `${apiUrl}/rooms/${room.roomId}/problem?token=${encodeURIComponent(room.interviewerToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ problemId: echoProblem.problemId }),
    },
  );
  assert.equal(attachEcho.status, 200);

  const nodeEchoSub = await (
    await fetch(
      `${apiUrl}/rooms/${room.roomId}/submissions?token=${encodeURIComponent(room.candidateToken)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language: 'javascript',
          code: "const fs = require('fs'); process.stdout.write(fs.readFileSync(0, 'utf8'));",
        }),
      },
    )
  ).json();
  const nodeEchoDone = await waitIntDone(nodeEchoSub.submissionId);
  assert.equal(nodeEchoDone.result.verdict, 'accepted');
  assert.equal(nodeEchoDone.result.passedCount, 2);
  assert.equal(normalizeOutput(nodeEchoDone.result.testResults[0].stdout), 'alpha\nbeta');

  const pyEchoSub = await (
    await fetch(
      `${apiUrl}/rooms/${room.roomId}/submissions?token=${encodeURIComponent(room.candidateToken)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language: 'python',
          code: 'import sys\nsys.stdout.write(sys.stdin.read())',
        }),
      },
    )
  ).json();
  const pyEchoDone = await waitIntDone(pyEchoSub.submissionId);
  assert.equal(pyEchoDone.result.verdict, 'accepted');
  assert.equal(pyEchoDone.result.passedCount, 2);
  assert.equal(normalizeOutput(pyEchoDone.result.testResults[0].stdout), 'alpha\nbeta');

  // 7. Submission history endpoint
  const historyRes = await fetch(
    `${apiUrl}/rooms/${room.roomId}/submissions?token=${encodeURIComponent(room.candidateToken)}`,
  );
  assert.equal(historyRes.status, 200);
  const historyBody = await historyRes.json();
  assert.equal(historyBody.submissions.length, 4);
  assert.equal(historyBody.submissions[2].result.testResults.length, 1);

  candWs.close();
  intWs.close();
  console.log(
    'Phase 3 integration test passed (CRUD, problem masking, test runner, early stop, history)',
  );
} finally {
  await apiServer.close();
}
