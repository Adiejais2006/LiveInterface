import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { normalizeOutput } from '../packages/shared/dist/index.js';
import { SEED_PROBLEMS } from '../packages/shared/dist/seed-problems.js';

const pythonCmd =
  spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0 ? 'python3' : 'python';

assert.equal(SEED_PROBLEMS.length, 5);

for (const problem of SEED_PROBLEMS) {
  const publicTests = problem.testCases.filter((tc) => !tc.isHidden);
  const hiddenTests = problem.testCases.filter((tc) => tc.isHidden);
  assert.equal(publicTests.length, 2, `${problem.problemId} must have 2 public tests`);
  assert.ok(hiddenTests.length >= 3, `${problem.problemId} must have >=3 hidden tests`);

  for (const [idx, tc] of problem.testCases.entries()) {
    const pyRes = spawnSync(pythonCmd, ['-c', problem.referenceSolutions.python], {
      input: tc.input,
      encoding: 'utf8',
    });
    assert.equal(
      pyRes.status,
      0,
      `Python failed on ${problem.problemId} test #${idx}: ${pyRes.stderr}`,
    );
    assert.equal(
      normalizeOutput(pyRes.stdout),
      normalizeOutput(tc.expectedOutput),
      `Python mismatch on ${problem.problemId} test #${idx}`,
    );

    const jsRes = spawnSync(process.execPath, ['-e', problem.referenceSolutions.javascript], {
      input: tc.input,
      encoding: 'utf8',
    });
    assert.equal(
      jsRes.status,
      0,
      `JS failed on ${problem.problemId} test #${idx}: ${jsRes.stderr}`,
    );
    assert.equal(
      normalizeOutput(jsRes.stdout),
      normalizeOutput(tc.expectedOutput),
      `JS mismatch on ${problem.problemId} test #${idx}`,
    );
  }

  console.log(
    `[seed-verify] ${problem.problemId}: ${problem.testCases.length} tests verified in Python & JS`,
  );
}
