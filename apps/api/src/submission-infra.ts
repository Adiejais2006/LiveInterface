import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import {
  ROOM_RATE_LIMIT_MAX,
  ROOM_RATE_LIMIT_WINDOW_MS,
  SUBMISSIONS_QUEUE_NAME,
  SUBMISSION_STATUS_CHANNEL,
  type SubmissionJobPayload,
  type SubmissionStatusEvent,
} from '@interviewr/shared';

export interface QueueMetrics {
  queueDepth: number;
  activeJobs: number;
  activeWorkers: number;
}

export interface SubmissionQueue {
  enqueue(payload: SubmissionJobPayload): Promise<void>;
  getMetrics?: () => Promise<QueueMetrics>;
  close(): Promise<void>;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface RoomRateLimiter {
  consume(roomId: string): Promise<RateLimitResult>;
}

export interface StatusPublisher {
  publish(event: SubmissionStatusEvent): Promise<void>;
}

export interface StatusSubscriber {
  subscribe(handler: (event: SubmissionStatusEvent) => void): Promise<() => Promise<void>>;
}

export class BullMqSubmissionQueue implements SubmissionQueue {
  private readonly queue: Queue<SubmissionJobPayload>;
  private readonly redis: Redis;

  constructor(connection: Redis) {
    this.redis = connection;
    this.queue = new Queue<SubmissionJobPayload>(SUBMISSIONS_QUEUE_NAME, {
      connection,
    });
  }

  async enqueue(payload: SubmissionJobPayload): Promise<void> {
    await this.queue.add('run-submission', payload, {
      jobId: payload.submissionId,
      attempts: 2,
      backoff: { type: 'fixed', delay: 500 },
      removeOnComplete: 1000,
      removeOnFail: 1000,
    });
  }

  async getMetrics(): Promise<QueueMetrics> {
    const counts = await this.queue.getJobCounts('waiting', 'active', 'delayed');
    const hbKeys = await this.redis.keys('worker:hb:*');
    let workerCount = hbKeys.length;
    if (workerCount === 0) {
      workerCount = await this.queue.getWorkersCount().catch(() => 0);
    }
    return {
      queueDepth: (counts.waiting ?? 0) + (counts.delayed ?? 0),
      activeJobs: counts.active ?? 0,
      activeWorkers: workerCount,
    };
  }

  async close(): Promise<void> {
    await this.queue.close();
  }
}

export class NoopRateLimiter implements RoomRateLimiter {
  async consume(): Promise<RateLimitResult> {
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

export class RedisRoomRateLimiter implements RoomRateLimiter {
  private readonly redis: Redis;
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly keyPrefix: string;

  constructor(
    redis: Redis,
    maxRequests = ROOM_RATE_LIMIT_MAX,
    windowMs = ROOM_RATE_LIMIT_WINDOW_MS,
    keyPrefix = 'ratelimit:submissions',
  ) {
    this.redis = redis;
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.keyPrefix = keyPrefix;
  }

  async consume(bucketKey: string): Promise<RateLimitResult> {
    const key = `${this.keyPrefix}:${bucketKey}`;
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

export class RedisIpRateLimiter extends RedisRoomRateLimiter {
  constructor(redis: Redis, maxRequests: number, windowMs: number) {
    super(redis, maxRequests, windowMs, 'ratelimit:rooms');
  }
}

export class InMemoryRoomRateLimiter implements RoomRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxRequests: number;
  private readonly windowMs: number;

  constructor(maxRequests = ROOM_RATE_LIMIT_MAX, windowMs = ROOM_RATE_LIMIT_WINDOW_MS) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  async consume(roomId: string): Promise<RateLimitResult> {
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

export class RedisStatusBus implements StatusPublisher, StatusSubscriber {
  private readonly publisher: Redis;
  private readonly subscriber: Redis;

  constructor(redisUrl: string) {
    this.publisher = new Redis(redisUrl);
    this.subscriber = new Redis(redisUrl);
  }

  async publish(event: SubmissionStatusEvent): Promise<void> {
    await this.publisher.publish(SUBMISSION_STATUS_CHANNEL, JSON.stringify(event));
  }

  async subscribe(handler: (event: SubmissionStatusEvent) => void): Promise<() => Promise<void>> {
    const onMessage = (channel: string, raw: string) => {
      if (channel !== SUBMISSION_STATUS_CHANNEL) return;
      try {
        const parsed = JSON.parse(raw) as SubmissionStatusEvent;
        handler(parsed);
      } catch (err) {
        console.error('[api] invalid status event JSON:', err);
      }
    };

    this.subscriber.on('message', onMessage);
    await this.subscriber.subscribe(SUBMISSION_STATUS_CHANNEL);

    return async () => {
      this.subscriber.off('message', onMessage);
      await this.subscriber.unsubscribe(SUBMISSION_STATUS_CHANNEL);
    };
  }

  async close(): Promise<void> {
    await Promise.all([this.publisher.quit(), this.subscriber.quit()]);
  }
}

export class InMemoryStatusBus implements StatusPublisher, StatusSubscriber {
  private readonly handlers = new Set<(event: SubmissionStatusEvent) => void>();

  async publish(event: SubmissionStatusEvent): Promise<void> {
    for (const handler of this.handlers) {
      handler(event);
    }
  }

  async subscribe(handler: (event: SubmissionStatusEvent) => void): Promise<() => Promise<void>> {
    this.handlers.add(handler);
    return async () => {
      this.handlers.delete(handler);
    };
  }
}
