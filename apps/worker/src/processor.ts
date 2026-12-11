import type {
  SubmissionJobPayload,
  SubmissionResult,
  SubmissionStatusEvent,
} from '@interviewr/shared';
import type { SubmissionStore } from '@interviewr/shared/submission-store';
import { runInDockerSandbox } from './docker-runner.js';

export interface SubmissionProcessorDeps {
  submissionStore: SubmissionStore;
  publishStatus: (event: SubmissionStatusEvent) => Promise<void>;
  executeCode?: (payload: SubmissionJobPayload) => Promise<SubmissionResult>;
}

export async function processSubmissionJob(
  payload: SubmissionJobPayload,
  deps: SubmissionProcessorDeps,
): Promise<void> {
  const executeCode =
    deps.executeCode ??
    ((job) =>
      runInDockerSandbox({
        submissionId: job.submissionId,
        language: job.language,
        code: job.code,
      }));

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
    const result = await executeCode(payload);
    const doneRecord = await deps.submissionStore.updateSubmissionStatus(
      payload.submissionId,
      'done',
      result,
    );

    await deps.publishStatus({
      type: 'submission.status',
      submissionId: payload.submissionId,
      roomId: payload.roomId,
      status: 'done',
      result,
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
