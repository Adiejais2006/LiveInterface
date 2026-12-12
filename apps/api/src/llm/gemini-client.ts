import { GoogleGenAI } from '@google/genai';
import type { z } from 'zod';

export interface LlmConfig {
  provider: string;
  apiKey: string;
  model: string;
  maxOutputTokens?: number;
}

export interface LlmStatus {
  status: 'available' | 'unavailable';
  available: boolean;
  provider: string;
  model: string;
}

export interface LlmTokenUsage {
  promptTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface LlmJsonRequest<T> {
  feature?: string;
  systemInstruction?: string;
  prompt: string;
  schema: z.ZodType<T>;
  responseJsonSchema?: unknown;
  temperature?: number;
  maxOutputTokens?: number;
  retries?: number;
}

export type LlmJsonResult<T> =
  | { ok: true; status: 'available'; data: T; usage?: LlmTokenUsage }
  | { ok: false; status: 'unavailable'; error: string }
  | { ok: false; status: 'error'; error: string };

export interface LlmClient {
  getStatus(): LlmStatus;
  generateJson<T>(request: LlmJsonRequest<T>): Promise<LlmJsonResult<T>>;
}

export interface RawGenerateResponse {
  text?: string;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

export type RawGenerateFn = (params: {
  model: string;
  contents: string;
  config: {
    responseMimeType: 'application/json';
    maxOutputTokens: number;
    systemInstruction?: string;
    responseJsonSchema?: unknown;
    temperature?: number;
  };
}) => Promise<RawGenerateResponse | string | undefined>;

export function loadLlmConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LlmConfig {
  return {
    provider: (env.LLM_PROVIDER ?? 'gemini').trim().toLowerCase() || 'gemini',
    apiKey: (env.LLM_API_KEY ?? '').trim(),
    model: (env.LLM_MODEL ?? '').trim() || 'gemini-3.7-flash',
    maxOutputTokens: Math.max(128, Number(env.LLM_MAX_OUTPUT_TOKENS ?? 1024)),
  };
}

export class GeminiJsonClient implements LlmClient {
  private readonly config: LlmConfig;
  private readonly defaultMaxOutputTokens: number;
  private readonly generateRaw: RawGenerateFn | null;

  constructor(config: LlmConfig = loadLlmConfigFromEnv(), generateRaw?: RawGenerateFn) {
    this.config = config;
    this.defaultMaxOutputTokens = Math.max(128, config.maxOutputTokens ?? 1024);

    if (!config.apiKey || config.provider !== 'gemini') {
      this.generateRaw = null;
      return;
    }

    if (generateRaw) {
      this.generateRaw = generateRaw;
      return;
    }

    const ai = new GoogleGenAI({ apiKey: config.apiKey });
    this.generateRaw = async (params) => {
      const response = await ai.models.generateContent({
        model: params.model,
        contents: params.contents,
        config: params.config,
      });
      return {
        text: response.text,
        usageMetadata: response.usageMetadata,
      };
    };
  }

  getStatus(): LlmStatus {
    const available = this.generateRaw !== null;
    return {
      status: available ? 'available' : 'unavailable',
      available,
      provider: this.config.provider,
      model: this.config.model,
    };
  }

  private async attemptOnce<T>(request: LlmJsonRequest<T>): Promise<LlmJsonResult<T>> {
    if (!this.generateRaw) {
      return {
        ok: false,
        status: 'unavailable',
        error: 'AI features are unavailable because LLM_API_KEY is not configured.',
      };
    }

    const maxOutputTokens = Math.max(128, request.maxOutputTokens ?? this.defaultMaxOutputTokens);

    let rawResponse: RawGenerateResponse | string | undefined;
    try {
      rawResponse = await this.generateRaw({
        model: this.config.model,
        contents: request.prompt,
        config: {
          responseMimeType: 'application/json',
          maxOutputTokens,
          ...(request.systemInstruction ? { systemInstruction: request.systemInstruction } : {}),
          ...(request.responseJsonSchema !== undefined
            ? { responseJsonSchema: request.responseJsonSchema }
            : {}),
          ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Gemini request failed';
      return { ok: false, status: 'error', error: message };
    }

    const rawText = typeof rawResponse === 'string' ? rawResponse : rawResponse?.text;
    const usageMeta = typeof rawResponse === 'string' ? undefined : rawResponse?.usageMetadata;

    const usage: LlmTokenUsage | undefined = usageMeta
      ? {
          promptTokens: usageMeta.promptTokenCount ?? 0,
          outputTokens: usageMeta.candidatesTokenCount ?? 0,
          totalTokens: usageMeta.totalTokenCount ?? 0,
        }
      : undefined;

    if (usage) {
      console.log(
        `[ai] feature=${request.feature ?? 'unknown'} model=${this.config.model} promptTokens=${usage.promptTokens} outputTokens=${usage.outputTokens} totalTokens=${usage.totalTokens}`,
      );
    }

    if (!rawText || rawText.trim().length === 0) {
      return { ok: false, status: 'error', error: 'Gemini returned an empty response.' };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return { ok: false, status: 'error', error: 'Gemini returned invalid JSON.' };
    }

    const validated = request.schema.safeParse(parsed);
    if (!validated.success) {
      return {
        ok: false,
        status: 'error',
        error: `Gemini JSON failed schema validation: ${validated.error.issues[0]?.message ?? 'invalid schema'}`,
      };
    }

    return { ok: true, status: 'available', data: validated.data, usage };
  }

  async generateJson<T>(request: LlmJsonRequest<T>): Promise<LlmJsonResult<T>> {
    if (!this.generateRaw) {
      return {
        ok: false,
        status: 'unavailable',
        error: 'AI features are unavailable because LLM_API_KEY is not configured.',
      };
    }

    const maxRetries = Math.max(0, request.retries ?? 1);
    let lastResult: LlmJsonResult<T> = {
      ok: false,
      status: 'error',
      error: 'AI request did not execute.',
    };

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      lastResult = await this.attemptOnce(request);
      if (lastResult.ok || lastResult.status === 'unavailable') {
        return lastResult;
      }
    }

    return lastResult;
  }
}
