import type {
  SubmissionJobPayload,
  SubmissionResult,
  SubmissionStatusEvent,
} from '@interviewr/shared';
import type { SubmissionStore } from '@interviewr/shared/submission-store';

export interface SubmissionProcessorDeps {
  submissionStore: SubmissionStore;
  publishStatus: (event: SubmissionStatusEvent) => Promise<void>;
  simulatedDelayMs?: number;
}

/**
 * Phase 2A placeholder processor: simulates execution latency without running
 * any candidate code. Isolated Docker execution is added in the next phase.
 */
export async function processSubmissionJob(
  payload: SubmissionJobPayload,
  deps: SubmissionProcessorDeps,
): Promise<void> {
  const delayMs = deps.simulatedDelayMs ?? 1000;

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

  await new Promise((resolve) => setTimeout(resolve, delayMs));

  const result: SubmissionResult = {
    stdout: `[placeholder] Simulated ${payload.language} run for submission ${payload.submissionId} (no candidate code executed in Phase 2A).`,
    stderr: '',
    exitCode: 0,
    durationMs: delayMs,
  };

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
}
