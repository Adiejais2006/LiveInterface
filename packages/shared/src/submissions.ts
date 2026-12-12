import type { RoomLanguage, RoomRole } from './rooms.js';

export const SUBMISSIONS_QUEUE_NAME = 'submissions';
export const SUBMISSION_STATUS_CHANNEL = 'submission-status';
export const MAX_CODE_BYTES = 64 * 1024;
export const ROOM_RATE_LIMIT_MAX = 10;
export const ROOM_RATE_LIMIT_WINDOW_MS = 60_000;
export const ROOM_CREATE_IP_RATE_LIMIT_MAX = 10;
export const ROOM_CREATE_IP_RATE_LIMIT_WINDOW_MS = 600_000;
export const DEFAULT_MAX_QUEUED_JOBS = 1000;
export const DEFAULT_MAX_GLOBAL_CONCURRENT_EXECUTIONS = 8;

export type SubmissionStatus = 'queued' | 'running' | 'done' | 'failed';

export type SubmissionVerdict =
  'accepted' | 'wrong_answer' | 'time_limit_exceeded' | 'runtime_error' | 'syntax_error';

export interface TestCaseRunResult {
  index: number;
  isHidden: boolean;
  passed: boolean;
  runtimeMs: number;
  timedOut?: boolean;
  exitCode?: number | null;
  input?: string;
  expectedOutput?: string;
  stdout?: string;
  stderr?: string;
}

export interface SubmissionResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  timedOut: boolean;
  passedCount?: number;
  totalCount?: number;
  verdict?: SubmissionVerdict;
  testResults?: TestCaseRunResult[];
}

export interface SubmissionRecord {
  submissionId: string;
  roomId: string;
  role: RoomRole;
  language: RoomLanguage;
  problemId: string | null;
  code: string;
  status: SubmissionStatus;
  result: SubmissionResult | null;
  createdAt: string;
  updatedAt: string;
}

export type SubmissionView = Omit<SubmissionRecord, 'code'>;

export interface CreateSubmissionRequest {
  language: RoomLanguage;
  code: string;
}

export interface SubmissionJobPayload {
  submissionId: string;
  roomId: string;
  language: RoomLanguage;
  code: string;
  problemId: string | null;
}

export interface SubmissionStatusEvent {
  type: 'submission.status';
  submissionId: string;
  roomId: string;
  status: SubmissionStatus;
  result: SubmissionResult | null;
  updatedAt: string;
}

export interface OpsMetrics {
  timestamp: string;
  queueDepth: number;
  activeJobs: number;
  activeWorkers: number;
  jobsPerMin: number;
  avgEndToEndLatencyMs: number;
  p95EndToEndLatencyMs: number;
  avgExecutionMs: number;
  recentCompletedCount: number;
  recentFailedCount: number;
}

export function maskSubmissionResultForRole(
  result: SubmissionResult | null,
  role: RoomRole,
): SubmissionResult | null {
  if (!result || role === 'interviewer' || !result.testResults) {
    return result;
  }

  const maskedTests: TestCaseRunResult[] = result.testResults.map((tc) => {
    if (!tc.isHidden) {
      return tc;
    }
    // Candidates only receive pass/fail + runtime for hidden test cases.
    return {
      index: tc.index,
      isHidden: true,
      passed: tc.passed,
      runtimeMs: tc.runtimeMs,
    };
  });

  const keepSyntaxStderr = result.verdict === 'syntax_error' ? result.stderr : '';
  const summaryStdout = `Passed ${result.passedCount ?? 0} / ${result.totalCount ?? maskedTests.length} test cases`;

  return {
    stdout: summaryStdout,
    stderr: keepSyntaxStderr,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    timedOut: result.timedOut,
    passedCount: result.passedCount,
    totalCount: result.totalCount,
    verdict: result.verdict,
    testResults: maskedTests,
  };
}

export function maskSubmissionViewForRole(view: SubmissionView, role: RoomRole): SubmissionView {
  if (role === 'interviewer') return view;
  return {
    ...view,
    result: maskSubmissionResultForRole(view.result, role),
  };
}

export function maskStatusEventForRole(
  event: SubmissionStatusEvent,
  role: RoomRole,
): SubmissionStatusEvent {
  if (role === 'interviewer') return event;
  return {
    ...event,
    result: maskSubmissionResultForRole(event.result, role),
  };
}
