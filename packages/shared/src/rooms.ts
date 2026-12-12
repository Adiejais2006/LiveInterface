export type RoomRole = 'interviewer' | 'candidate';

export type RoomLanguage = 'python' | 'javascript';

export const ROOM_LANGUAGES: readonly RoomLanguage[] = ['python', 'javascript'] as const;

export function isRoomLanguage(value: unknown): value is RoomLanguage {
  return value === 'python' || value === 'javascript';
}

export interface CreateRoomRequest {
  language?: RoomLanguage;
  accessCode?: string;
}

export interface PublicConfigResponse {
  accessCodeRequired: boolean;
}

export function parseCorsOrigin(raw: string): string | string[] {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '*') return '*';
  if (!trimmed.includes(',')) return trimmed;
  return trimmed
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

export interface CreateRoomResponse {
  roomId: string;
  interviewerToken: string;
  candidateToken: string;
  language: RoomLanguage;
  createdAt: string;
}

export interface ValidateRoomResponse {
  roomId: string;
  role: RoomRole;
  language: RoomLanguage;
  problemId: string | null;
  createdAt: string;
}
