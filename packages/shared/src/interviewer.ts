import type { Problem } from './problems.js';
import type { RoomLanguage } from './rooms.js';
import type { SubmissionView } from './submissions.js';

export const RUBRIC_CATEGORIES = [
  'correctness',
  'problemSolving',
  'communication',
  'codeQuality',
] as const;

export type RubricCategory = (typeof RUBRIC_CATEGORIES)[number];

export const RUBRIC_CATEGORY_LABELS: Record<RubricCategory, string> = {
  correctness: 'Correctness',
  problemSolving: 'Problem Solving',
  communication: 'Communication',
  codeQuality: 'Code Quality',
};

export const MAX_NOTE_LENGTH = 2000;
export const MAX_EVIDENCE_LENGTH = 2000;

export function isRubricCategory(value: unknown): value is RubricCategory {
  return (
    value === 'correctness' ||
    value === 'problemSolving' ||
    value === 'communication' ||
    value === 'codeQuality'
  );
}

export interface InterviewerNote {
  noteId: string;
  roomId: string;
  text: string;
  submissionId: string | null;
  createdAt: string;
}

export interface RubricEntry {
  score: number;
  evidence: string;
}

export type RubricEntries = Partial<Record<RubricCategory, RubricEntry>>;

export interface RoomRubric {
  roomId: string;
  entries: RubricEntries;
  finished: boolean;
  finishedAt: string | null;
  updatedAt: string;
}

export interface RoomSummary {
  roomId: string;
  language: RoomLanguage;
  createdAt: string;
  problem: Problem | null;
  rubric: RoomRubric;
  notes: InterviewerNote[];
  submissions: SubmissionView[];
}
