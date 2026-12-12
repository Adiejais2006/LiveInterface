import { z } from 'zod';

const RubricSuggestionItemSchema = z.object({
  score: z.number().int().min(1).max(4),
  evidence: z.string().trim().min(1).max(1000),
});

export const RubricSuggestionsSchema = z.object({
  correctness: RubricSuggestionItemSchema,
  problemSolving: RubricSuggestionItemSchema,
  communication: RubricSuggestionItemSchema,
  codeQuality: RubricSuggestionItemSchema,
});

export const FailureExplanationSchema = z.object({
  summary: z.string().trim().min(1).max(1500),
  likelyRootCause: z.string().trim().min(1).max(1500),
  estimatedTimeComplexity: z.string().trim().min(1).max(200),
  followUpPrompt: z.string().trim().min(1).max(600),
});

export const JdBlueprintSchema = z.object({
  skills: z.array(z.string().trim().min(1).max(100)).min(1).max(12),
  difficultyMix: z.object({
    easy: z.number().int().min(0).max(10),
    medium: z.number().int().min(0).max(10),
    hard: z.number().int().min(0).max(10),
  }),
  questionTypes: z.array(z.string().trim().min(1).max(120)).min(1).max(10),
  notes: z.string().trim().min(1).max(1000),
});
