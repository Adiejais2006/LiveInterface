import type { Redis } from 'ioredis';
import { AI_RATE_LIMIT_MAX, AI_RATE_LIMIT_WINDOW_MS } from '@interviewr/shared';

export interface AiRateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface AiRateLimiter {
  consume(roomId: string): Promise<AiRateLimitResult>;
}

export class RedisAiRateLimiter implements AiRateLimiter {
  private readonly redis: Redis;
  private readonly maxRequests: number;
  private readonly windowMs: number;

  constructor(redis: Redis, maxRequests = AI_RATE_LIMIT_MAX, windowMs = AI_RATE_LIMIT_WINDOW_MS) {
    this.redis = redis;
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  async consume(roomId: string): Promise<AiRateLimitResult> {
    const key = `ratelimit:ai:${roomId}`;
    const count = await this.redis.incr(key);
    if (count === 1) {
      await this.redis.pexpire(key, this.windowMs);
    }

    if (count <= this.maxRequests) {
      return { allowed: true, retryAfterSeconds: 0 };
    }

    const ttlMs = await this.redis.pttl(key);
    const retryAfterSeconds = Math.max(1, Math.ceil((ttlMs > 0 ? ttlMs : this.windowMs) / 1000));
    return { allowed: false, retryAfterSeconds };
  }
}

export class InMemoryAiRateLimiter implements AiRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxRequests: number;
  private readonly windowMs: number;

  constructor(maxRequests = AI_RATE_LIMIT_MAX, windowMs = AI_RATE_LIMIT_WINDOW_MS) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  async consume(roomId: string): Promise<AiRateLimitResult> {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const recent = (this.buckets.get(roomId) ?? []).filter((ts) => ts > cutoff);

    if (recent.length >= this.maxRequests) {
      const oldest = recent[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.buckets.set(roomId, recent);
      return { allowed: false, retryAfterSeconds };
    }

    recent.push(now);
    this.buckets.set(roomId, recent);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}
