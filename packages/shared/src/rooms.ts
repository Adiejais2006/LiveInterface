export type RoomRole = 'interviewer' | 'candidate';

export type RoomLanguage = 'python' | 'javascript';

export const ROOM_LANGUAGES: readonly RoomLanguage[] = ['python', 'javascript'] as const;

export function isRoomLanguage(value: unknown): value is RoomLanguage {
  return value === 'python' || value === 'javascript';
}

export interface CreateRoomRequest {
  language?: RoomLanguage;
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
