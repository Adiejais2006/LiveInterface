import {
  DEFAULT_MAX_QUEUED_JOBS,
  ROOM_CREATE_IP_RATE_LIMIT_MAX,
  ROOM_CREATE_IP_RATE_LIMIT_WINDOW_MS,
} from '@interviewr/shared';

export interface ApiRuntimeConfig {
  port: number;
  corsOrigin: string;
  mongoUri: string;
  redisUrl: string;
  bypassSubmissionRateLimit: boolean;
  accessCode: string;
  roomCreateRateLimitMax: number;
  roomCreateRateLimitWindowMs: number;
  maxQueuedJobs: number;
}

/**
 * Refuse to boot in production if test-only rate-limit bypass is enabled.
 */
export function assertSafeProductionConfig(env: NodeJS.ProcessEnv): void {
  if (env.NODE_ENV === 'production' && env.BYPASS_RATE_LIMIT_FOR_LOAD_TEST === 'true') {
    throw new Error(
      'Refusing to start API with BYPASS_RATE_LIMIT_FOR_LOAD_TEST=true when NODE_ENV=production.',
    );
  }
}

export function loadApiRuntimeConfig(env: NodeJS.ProcessEnv = process.env): ApiRuntimeConfig {
  assertSafeProductionConfig(env);

  return {
    port: Number(env.API_PORT ?? 4000),
    corsOrigin: env.CORS_ORIGIN ?? 'http://localhost:5173',
    mongoUri: env.MONGO_URI ?? 'mongodb://localhost:27017/interviewr',
    redisUrl: env.REDIS_URL ?? 'redis://localhost:6379',
    bypassSubmissionRateLimit: env.BYPASS_RATE_LIMIT_FOR_LOAD_TEST === 'true',
    accessCode: (env.ACCESS_CODE ?? '').trim(),
    roomCreateRateLimitMax: Math.max(
      1,
      Number(env.ROOM_CREATE_RATE_LIMIT_MAX ?? ROOM_CREATE_IP_RATE_LIMIT_MAX),
    ),
    roomCreateRateLimitWindowMs: Math.max(
      1000,
      Number(env.ROOM_CREATE_RATE_LIMIT_WINDOW_MS ?? ROOM_CREATE_IP_RATE_LIMIT_WINDOW_MS),
    ),
    maxQueuedJobs: Math.max(1, Number(env.MAX_QUEUED_JOBS ?? DEFAULT_MAX_QUEUED_JOBS)),
  };
}
