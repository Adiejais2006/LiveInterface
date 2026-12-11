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
  MAX_CODE_BYTES,
  ROOM_RATE_LIMIT_MAX,
  ROOM_RATE_LIMIT_WINDOW_MS,
  SUBMISSIONS_QUEUE_NAME,
  SUBMISSION_STATUS_CHANNEL,
} from './submissions.js';
export type {
  CreateSubmissionRequest,
  SubmissionJobPayload,
  SubmissionRecord,
  SubmissionResult,
  SubmissionStatus,
  SubmissionStatusEvent,
  SubmissionView,
} from './submissions.js';
