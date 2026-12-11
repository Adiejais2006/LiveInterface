import express from 'express';
import cors from 'cors';
import {
  MAX_CODE_BYTES,
  ROOM_RATE_LIMIT_MAX,
  isRoomLanguage,
  type CreateRoomRequest,
  type HealthCheckResponse,
} from '@interviewr/shared';
import type { RoomStore } from '@interviewr/shared/room-store';
import { toSubmissionView, type SubmissionStore } from '@interviewr/shared/submission-store';
import type { RoomRateLimiter, StatusPublisher, SubmissionQueue } from './submission-infra.js';

export interface ApiAppDeps {
  roomStore: RoomStore;
  submissionStore: SubmissionStore;
  submissionQueue: SubmissionQueue;
  rateLimiter: RoomRateLimiter;
  statusPublisher: StatusPublisher;
  corsOrigin: string;
}

function extractToken(req: express.Request): string {
  if (typeof req.query.token === 'string' && req.query.token.trim().length > 0) {
    return req.query.token.trim();
  }

  const authHeader = req.header('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }

  return '';
}

export function createApiApp(deps: ApiAppDeps): express.Express {
  const { roomStore, submissionStore, submissionQueue, rateLimiter, statusPublisher, corsOrigin } =
    deps;

  const app = express();
  app.use(cors({ origin: corsOrigin }));
  app.use(express.json({ limit: '128kb' }));

  app.get('/health', (_req, res) => {
    const payload: HealthCheckResponse = {
      status: 'ok',
      service: 'api',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      version: '0.1.0',
    };
    res.status(200).json(payload);
  });

  app.post('/rooms', async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as CreateRoomRequest;
      const language = body.language ?? 'javascript';

      if (!isRoomLanguage(language)) {
        res.status(400).json({
          error: 'Unsupported language. Expected "python" or "javascript".',
        });
        return;
      }

      const created = await roomStore.createRoom(language);
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  app.get('/rooms/:id', async (req, res, next) => {
    try {
      const token = extractToken(req);
      if (!token) {
        res.status(401).json({ error: 'Missing room token' });
        return;
      }

      const result = await roomStore.validateToken(req.params.id, token);
      if (result.status === 'not_found') {
        res.status(404).json({ error: 'Room not found' });
        return;
      }

      if (result.status === 'unauthorized') {
        res.status(401).json({ error: 'Invalid room token' });
        return;
      }

      res.status(200).json(result.room);
    } catch (err) {
      next(err);
    }
  });

  app.post('/rooms/:id/submissions', async (req, res, next) => {
    try {
      const token = extractToken(req);
      if (!token) {
        res.status(401).json({ error: 'Missing room token' });
        return;
      }

      const auth = await roomStore.validateToken(req.params.id, token);
      if (auth.status === 'not_found') {
        res.status(404).json({ error: 'Room not found' });
        return;
      }
      if (auth.status === 'unauthorized') {
        res.status(401).json({ error: 'Invalid room token' });
        return;
      }

      const body = (req.body ?? {}) as { language?: unknown; code?: unknown };

      if (!isRoomLanguage(body.language)) {
        res.status(400).json({
          error: 'Unsupported language. Expected "python" or "javascript".',
        });
        return;
      }

      if (typeof body.code !== 'string') {
        res.status(400).json({ error: 'Code must be a string.' });
        return;
      }

      const byteLength = Buffer.byteLength(body.code, 'utf8');
      if (byteLength > MAX_CODE_BYTES) {
        res.status(400).json({
          error: `Code exceeds maximum size of ${MAX_CODE_BYTES} bytes (64 KB).`,
        });
        return;
      }

      const rate = await rateLimiter.consume(auth.room.roomId);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSeconds));
        res.status(429).json({
          error: `Rate limit exceeded: maximum ${ROOM_RATE_LIMIT_MAX} submissions per minute per room.`,
        });
        return;
      }

      // Candidate code is NEVER executed in the API process. We only persist and enqueue.
      const record = await submissionStore.createSubmission({
        roomId: auth.room.roomId,
        role: auth.room.role,
        language: body.language,
        code: body.code,
      });

      await submissionQueue.enqueue({
        submissionId: record.submissionId,
        roomId: record.roomId,
        language: record.language,
        code: record.code,
      });

      await statusPublisher.publish({
        type: 'submission.status',
        submissionId: record.submissionId,
        roomId: record.roomId,
        status: record.status,
        result: record.result,
        updatedAt: record.updatedAt,
      });

      res.status(201).json(toSubmissionView(record));
    } catch (err) {
      next(err);
    }
  });

  app.get('/rooms/:id/submissions/:submissionId', async (req, res, next) => {
    try {
      const token = extractToken(req);
      if (!token) {
        res.status(401).json({ error: 'Missing room token' });
        return;
      }

      const auth = await roomStore.validateToken(req.params.id, token);
      if (auth.status === 'not_found') {
        res.status(404).json({ error: 'Room not found' });
        return;
      }
      if (auth.status === 'unauthorized') {
        res.status(401).json({ error: 'Invalid room token' });
        return;
      }

      const record = await submissionStore.getSubmission(auth.room.roomId, req.params.submissionId);
      if (!record) {
        res.status(404).json({ error: 'Submission not found' });
        return;
      }

      res.status(200).json(toSubmissionView(record));
    } catch (err) {
      next(err);
    }
  });

  app.use(
    (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      console.error('[api] unhandled error:', err);
      res.status(500).json({ error: 'Internal server error' });
    },
  );

  return app;
}
