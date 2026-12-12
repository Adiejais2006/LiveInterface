import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

export interface GlobalExecutionLimiter {
  withSlot<T>(fn: () => Promise<T>): Promise<T>;
}

const ACQUIRE_SLOT_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local expiresAt = tonumber(ARGV[2])
local maxSlots = tonumber(ARGV[3])
local slotId = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, '-inf', now)
if redis.call('ZCARD', key) < maxSlots then
  redis.call('ZADD', key, expiresAt, slotId)
  redis.call('PEXPIRE', key, 120000)
  return 1
end
return 0
`;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Distributed Redis lease semaphore capping active sandbox executions across all
 * worker processes/VMs without weakening any per-container Docker limits.
 */
export class RedisExecutionLimiter implements GlobalExecutionLimiter {
  private readonly redis: Redis;
  private readonly maxConcurrent: number;
  private readonly key: string;
  private readonly leaseTtlMs: number;
  private readonly pollIntervalMs: number;

  constructor(
    redis: Redis,
    maxConcurrent: number,
    options: { key?: string; leaseTtlMs?: number; pollIntervalMs?: number } = {},
  ) {
    this.redis = redis;
    this.maxConcurrent = Math.max(1, maxConcurrent);
    this.key = options.key ?? 'worker:exec:slots';
    this.leaseTtlMs = options.leaseTtlMs ?? 45_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 75;
  }

  async tryAcquire(slotId: string): Promise<boolean> {
    const now = Date.now();
    const res = await this.redis.eval(
      ACQUIRE_SLOT_LUA,
      1,
      this.key,
      String(now),
      String(now + this.leaseTtlMs),
      String(this.maxConcurrent),
      slotId,
    );
    return Number(res) === 1;
  }

  async withSlot<T>(fn: () => Promise<T>): Promise<T> {
    const slotId = `${process.pid}-${randomUUID()}`;

    while (!(await this.tryAcquire(slotId))) {
      await sleep(this.pollIntervalMs + Math.floor(Math.random() * 40));
    }

    const renewMs = Math.max(2000, Math.floor(this.leaseTtlMs / 3));
    const renewTimer = setInterval(() => {
      void this.redis.zadd(this.key, 'XX', Date.now() + this.leaseTtlMs, slotId).catch(() => {});
    }, renewMs);
    renewTimer.unref();

    try {
      return await fn();
    } finally {
      clearInterval(renewTimer);
      await this.redis.zrem(this.key, slotId).catch(() => {});
    }
  }
}

export class InMemoryExecutionLimiter implements GlobalExecutionLimiter {
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  private readonly maxConcurrent: number;

  constructor(maxConcurrent: number) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
  }

  async withSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      const next = this.waiters.shift();
      if (next) next();
    }
  }
}
