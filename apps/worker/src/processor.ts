import {
  normalizeOutput,
  type RoomLanguage,
  type SubmissionJobPayload,
  type SubmissionResult,
  type SubmissionStatusEvent,
  type SubmissionVerdict,
  type TestCaseRunResult,
} from '@interviewr/shared';
import type { ProblemStore } from '@interviewr/shared/problem-store';
import type { SubmissionStore } from '@interviewr/shared/submission-store';
import {
  loadSandboxConfigFromEnv,
  runInDockerSandbox,
  type RunSandboxInput,
} from './docker-runner.js';

export interface SubmissionProcessorDeps {
  submissionStore: SubmissionStore;
  problemStore?: ProblemStore;
  publishStatus: (event: SubmissionStatusEvent) => Promise<void>;
  executeCode?: (input: RunSandboxInput) => Promise<SubmissionResult>;
}

export function isSyntaxOrCompileError(language: RoomLanguage, stderr: string): boolean {
  if (!stderr) return false;
  if (language === 'python') {
    return /(?:^|\n)\s*(?:SyntaxError|IndentationError|TabError):/.test(stderr);
  }
  return /(?:^|\n)\s*SyntaxError:/.test(stderr);
}

export async function processSubmissionJob(
  payload: SubmissionJobPayload,
  deps: SubmissionProcessorDeps,
): Promise<void> {
  const sandboxConfig = loadSandboxConfigFromEnv();
  const executeCode = deps.executeCode ?? ((input) => runInDockerSandbox(input, sandboxConfig));

  const runningRecord = await deps.submissionStore.updateSubmissionStatus(
    payload.submissionId,
    'running',
    null,
  );

  await deps.publishStatus({
    type: 'submission.status',
    submissionId: payload.submissionId,
    roomId: payload.roomId,
    status: 'running',
    result: null,
    updatedAt: runningRecord?.updatedAt ?? new Date().toISOString(),
  });

  try {
    let finalResult: SubmissionResult;

    if (payload.problemId && deps.problemStore) {
      const problem = await deps.problemStore.getProblem(payload.problemId);
      if (!problem) {
        throw new Error(`Problem "${payload.problemId}" not found.`);
      }

      const cappedTimeoutMs = Math.min(problem.timeLimitMs, sandboxConfig.maxTimeoutMs);
      const cappedMemoryMb = Math.min(problem.memoryLimitMb, sandboxConfig.maxMemoryMb);
      const testResults: TestCaseRunResult[] = [];
      let stoppedForSyntaxError = false;

      for (const [index, tc] of problem.testCases.entries()) {
        const runRes = await executeCode({
          submissionId: `${payload.submissionId}-t${index}`,
          language: payload.language,
          code: payload.code,
          stdin: tc.input,
          timeoutMs: cappedTimeoutMs,
          memoryMb: cappedMemoryMb,
        });

        const syntaxErr =
          !runRes.timedOut &&
          runRes.exitCode !== 0 &&
          isSyntaxOrCompileError(payload.language, runRes.stderr);

        const passed =
          !runRes.timedOut &&
          runRes.exitCode === 0 &&
          normalizeOutput(runRes.stdout) === normalizeOutput(tc.expectedOutput);

        testResults.push({
          index,
          isHidden: tc.isHidden,
          passed,
          runtimeMs: runRes.durationMs,
          timedOut: runRes.timedOut,
          exitCode: runRes.exitCode,
          input: tc.input,
          expectedOutput: tc.expectedOutput,
          stdout: runRes.stdout,
          stderr: runRes.stderr,
        });

        // Stop early on compile/syntax error instead of spawning containers for every test.
        if (syntaxErr) {
          stoppedForSyntaxError = true;
          break;
        }
      }

      const passedCount = testResults.filter((t) => t.passed).length;
      const totalCount = problem.testCases.length;
      const totalDurationMs = testResults.reduce((sum, t) => sum + t.runtimeMs, 0);
      const anyTimedOut = testResults.some((t) => t.timedOut);
      const anyRuntimeError = testResults.some((t) => !t.timedOut && t.exitCode !== 0);

      let verdict: SubmissionVerdict = 'wrong_answer';
      if (stoppedForSyntaxError) {
        verdict = 'syntax_error';
      } else if (passedCount === totalCount) {
        verdict = 'accepted';
      } else if (anyTimedOut) {
        verdict = 'time_limit_exceeded';
      } else if (anyRuntimeError) {
        verdict = 'runtime_error';
      }

      finalResult = {
        stdout: `Passed ${passedCount} / ${totalCount} test cases`,
        stderr: stoppedForSyntaxError ? (testResults[0]?.stderr ?? '') : '',
        exitCode:
          passedCount === totalCount
            ? 0
            : (testResults.find((t) => t.exitCode !== 0)?.exitCode ?? 1),
        durationMs: totalDurationMs,
        timedOut: anyTimedOut,
        passedCount,
        totalCount,
        verdict,
        testResults,
      };
    } else {
      finalResult = await executeCode({
        submissionId: payload.submissionId,
        language: payload.language,
        code: payload.code,
      });
    }

    const doneRecord = await deps.submissionStore.updateSubmissionStatus(
      payload.submissionId,
      'done',
      finalResult,
    );

    await deps.publishStatus({
      type: 'submission.status',
      submissionId: payload.submissionId,
      roomId: payload.roomId,
      status: 'done',
      result: finalResult,
      updatedAt: doneRecord?.updatedAt ?? new Date().toISOString(),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Sandbox execution error';
    const failureResult: SubmissionResult = {
      stdout: '',
      stderr: `Worker sandbox error: ${message}`,
      exitCode: null,
      durationMs: 0,
      timedOut: false,
    };

    const failedRecord = await deps.submissionStore.updateSubmissionStatus(
      payload.submissionId,
      'failed',
      failureResult,
    );

    await deps.publishStatus({
      type: 'submission.status',
      submissionId: payload.submissionId,
      roomId: payload.roomId,
      status: 'failed',
      result: failureResult,
      updatedAt: failedRecord?.updatedAt ?? new Date().toISOString(),
    });

    throw err;
  }
}
