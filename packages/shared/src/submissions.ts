import type { RoomLanguage, RoomRole } from './rooms.js';

export const SUBMISSIONS_QUEUE_NAME = 'submissions';
export const SUBMISSION_STATUS_CHANNEL = 'submission-status';
export const MAX_CODE_BYTES = 64 * 1024;
export const ROOM_RATE_LIMIT_MAX = 10;
export const ROOM_RATE_LIMIT_WINDOW_MS = 60_000;

export type SubmissionStatus = 'queued' | 'running' | 'done' | 'failed';

export interface SubmissionResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  timedOut: boolean;
}

export interface SubmissionRecord {
  submissionId: string;
  roomId: string;
  role: RoomRole;
  language: RoomLanguage;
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
}

export interface SubmissionStatusEvent {
  type: 'submission.status';
  submissionId: string;
  roomId: string;
  status: SubmissionStatus;
  result: SubmissionResult | null;
  updatedAt: string;
}
