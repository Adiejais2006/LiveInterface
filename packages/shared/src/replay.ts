import * as Y from 'yjs';
import { isRoomLanguage, type RoomLanguage } from './rooms.js';
import type { SubmissionStatus, SubmissionVerdict } from './submissions.js';

export const MAX_REPLAY_BYTES_PER_ROOM = 2 * 1024 * 1024; // 2 MB

export interface ReplayUpdateFrame {
  seq: number;
  timestamp: string;
  offsetMs: number;
  updateBase64: string;
}

export interface ReplaySubmissionMarker {
  submissionId: string;
  timestamp: string;
  offsetMs: number;
  language: RoomLanguage;
  status: SubmissionStatus;
  verdict: SubmissionVerdict | null;
  passedCount: number | null;
  totalCount: number | null;
  durationMs: number | null;
}

export interface RoomReplay {
  roomId: string;
  startedAt: string;
  durationMs: number;
  totalBytes: number;
  capped: boolean;
  updates: ReplayUpdateFrame[];
  submissions: ReplaySubmissionMarker[];
}

export function decodeBase64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export interface ReconstructedDocumentState {
  text: string;
  language: RoomLanguage | null;
  appliedCount: number;
}

/**
 * Rebuilds the editor document at time `targetOffsetMs` by applying all Yjs
 * updates up to that timestamp into a fresh Y.Doc.
 */
export function reconstructDocumentAt(
  updates: readonly ReplayUpdateFrame[],
  targetOffsetMs: number,
): ReconstructedDocumentState {
  const doc = new Y.Doc();
  let appliedCount = 0;

  try {
    for (const frame of updates) {
      if (frame.offsetMs > targetOffsetMs) {
        break;
      }
      Y.applyUpdate(doc, decodeBase64ToUint8Array(frame.updateBase64));
      appliedCount += 1;
    }

    const rawLang = doc.getMap<string>('meta').get('language');
    return {
      text: doc.getText('monaco').toString(),
      language: isRoomLanguage(rawLang) ? rawLang : null,
      appliedCount,
    };
  } finally {
    doc.destroy();
  }
}
