export type ServiceName = 'web' | 'api' | 'collab' | 'worker';

export type HealthStatus = 'ok' | 'degraded';

export interface HealthCheckResponse {
  status: HealthStatus;
  service: ServiceName;
  timestamp: string;
  uptimeSeconds: number;
  version: string;
}

export type SupportedLanguage = 'javascript' | 'typescript' | 'python';

export type { Storage } from './storage.js';
export { ROOM_LANGUAGES, isRoomLanguage } from './rooms.js';
export type {
  CreateRoomRequest,
  CreateRoomResponse,
  RoomLanguage,
  RoomRole,
  ValidateRoomResponse,
} from './rooms.js';
export {
  PROBLEM_DIFFICULTIES,
  isProblemDifficulty,
  maskProblemForRole,
  normalizeOutput,
} from './problems.js';
export type {
  CreateProblemInput,
  Problem,
  ProblemDifficulty,
  TestCase,
  UpdateProblemInput,
} from './problems.js';
export {
  MAX_CODE_BYTES,
  ROOM_RATE_LIMIT_MAX,
  ROOM_RATE_LIMIT_WINDOW_MS,
  SUBMISSIONS_QUEUE_NAME,
  SUBMISSION_STATUS_CHANNEL,
  maskStatusEventForRole,
  maskSubmissionResultForRole,
  maskSubmissionViewForRole,
} from './submissions.js';
export type {
  CreateSubmissionRequest,
  OpsMetrics,
  SubmissionJobPayload,
  SubmissionRecord,
  SubmissionResult,
  SubmissionStatus,
  SubmissionStatusEvent,
  SubmissionVerdict,
  SubmissionView,
  TestCaseRunResult,
} from './submissions.js';
export {
  MAX_EVIDENCE_LENGTH,
  MAX_NOTE_LENGTH,
  RUBRIC_CATEGORIES,
  RUBRIC_CATEGORY_LABELS,
  isRubricCategory,
} from './interviewer.js';
export type {
  InterviewerNote,
  RoomRubric,
  RoomSummary,
  RubricCategory,
  RubricEntries,
  RubricEntry,
} from './interviewer.js';
export {
  MAX_REPLAY_BYTES_PER_ROOM,
  decodeBase64ToUint8Array,
  reconstructDocumentAt,
} from './replay.js';
export type {
  ReconstructedDocumentState,
  ReplaySubmissionMarker,
  ReplayUpdateFrame,
  RoomReplay,
} from './replay.js';
