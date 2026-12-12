import type { RubricCategory } from './interviewer.js';

export const AI_RATE_LIMIT_MAX = 20;
export const AI_RATE_LIMIT_WINDOW_MS = 60_000;
export const MAX_AI_NOTES_CHARS = 12_000;
export const MAX_AI_STDERR_CHARS = 8_000;
export const MAX_AI_JD_CHARS = 16_000;

export type AiRubricSuggestions = Record<
  RubricCategory,
  {
    score: number;
    evidence: string;
  }
>;

export interface AiFailureExplanation {
  summary: string;
  likelyRootCause: string;
  estimatedTimeComplexity: string;
  followUpPrompt: string;
}

export interface AiJdBlueprint {
  skills: string[];
  difficultyMix: {
    easy: number;
    medium: number;
    hard: number;
  };
  questionTypes: string[];
  notes: string;
}

export interface AiFeatureResponse<T> {
  aiGenerated: true;
  data: T;
}
