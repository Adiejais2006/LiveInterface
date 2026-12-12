import {
  MAX_AI_JD_CHARS,
  MAX_AI_NOTES_CHARS,
  type AiFailureExplanation,
  type AiJdBlueprint,
  type AiRubricSuggestions,
  type InterviewerNote,
  type SubmissionRecord,
} from '@interviewr/shared';
import type { LlmClient, LlmJsonResult } from '../llm/gemini-client.js';
import {
  AI_SYSTEM_PROMPT,
  buildFailureExplanationPrompt,
  buildJdBlueprintPrompt,
  buildRubricFromNotesPrompt,
} from './prompts.js';
import { FailureExplanationSchema, JdBlueprintSchema, RubricSuggestionsSchema } from './schemas.js';

export { GeminiJsonClient, loadLlmConfigFromEnv, type LlmClient } from '../llm/gemini-client.js';
export { InMemoryAiRateLimiter, RedisAiRateLimiter, type AiRateLimiter } from './rate-limiter.js';
export { wrapUntrustedData } from './prompts.js';

export class AiAssistantService {
  private readonly llm: LlmClient;

  constructor(llm: LlmClient) {
    this.llm = llm;
  }

  getStatus() {
    return this.llm.getStatus();
  }

  async suggestRubricFromNotes(
    notes: readonly InterviewerNote[],
  ): Promise<LlmJsonResult<AiRubricSuggestions>> {
    const joined = notes.map((n) => n.text).join('\n');
    if (joined.length > MAX_AI_NOTES_CHARS) {
      return {
        ok: false,
        status: 'error',
        error: `Notes exceed maximum AI input size of ${MAX_AI_NOTES_CHARS} characters.`,
      };
    }

    return this.llm.generateJson({
      feature: 'notes_to_rubric',
      systemInstruction: AI_SYSTEM_PROMPT,
      prompt: buildRubricFromNotesPrompt(notes),
      schema: RubricSuggestionsSchema,
      retries: 1,
    });
  }

  async explainSubmissionFailure(
    submission: SubmissionRecord,
  ): Promise<LlmJsonResult<AiFailureExplanation>> {
    return this.llm.generateJson({
      feature: 'failure_explanation',
      systemInstruction: AI_SYSTEM_PROMPT,
      prompt: buildFailureExplanationPrompt(submission),
      schema: FailureExplanationSchema,
      retries: 1,
    });
  }

  async generateJdBlueprint(jobDescription: string): Promise<LlmJsonResult<AiJdBlueprint>> {
    if (jobDescription.length > MAX_AI_JD_CHARS) {
      return {
        ok: false,
        status: 'error',
        error: `Job description exceeds maximum size of ${MAX_AI_JD_CHARS} characters.`,
      };
    }

    return this.llm.generateJson({
      feature: 'jd_to_blueprint',
      systemInstruction: AI_SYSTEM_PROMPT,
      prompt: buildJdBlueprintPrompt(jobDescription),
      schema: JdBlueprintSchema,
      retries: 1,
    });
  }
}
