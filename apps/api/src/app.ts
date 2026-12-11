import express from 'express';
import cors from 'cors';
import {
  isRoomLanguage,
  type CreateRoomRequest,
  type HealthCheckResponse,
} from '@interviewr/shared';
import type { RoomStore } from '@interviewr/shared/room-store';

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

export function createApiApp(roomStore: RoomStore, corsOrigin: string): express.Express {
  const app = express();
  app.use(cors({ origin: corsOrigin }));
  app.use(express.json());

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

  app.use(
    (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      console.error('[api] unhandled error:', err);
      res.status(500).json({ error: 'Internal server error' });
    },
  );

  return app;
}
