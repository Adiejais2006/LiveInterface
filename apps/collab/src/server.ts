import http from 'node:http';
import type { Duplex } from 'node:stream';
import cors from 'cors';
import express from 'express';
import { WebSocketServer } from 'ws';
import { parseCorsOrigin, type HealthCheckResponse } from '@interviewr/shared';
import type { RoomStore } from '@interviewr/shared/room-store';
import type { ReplayRecorder } from './replay-recorder.js';
import { YjsRoom } from './yjs-room.js';

export interface CollabServerHandle {
  server: http.Server;
  close: () => Promise<void>;
}

function rejectUpgrade(socket: Duplex, statusCode: number, reason: string): void {
  socket.write(`HTTP/1.1 ${statusCode} ${reason}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

export function createCollabServer(
  roomStore: RoomStore,
  corsOrigin: string,
  replayRecorder?: ReplayRecorder,
): CollabServerHandle {
  // Kept intentionally isolated from API and code execution so editor sync
  // latency stays unaffected by untrusted execution load.
  const app = express();
  app.use(cors({ origin: parseCorsOrigin(corsOrigin) }));

  app.get('/health', (_req, res) => {
    const payload: HealthCheckResponse = {
      status: 'ok',
      service: 'collab',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      version: '0.1.0',
    };
    res.status(200).json(payload);
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const rooms = new Map<string, YjsRoom>();

  function getOrCreateRoom(roomId: string): YjsRoom {
    let room = rooms.get(roomId);
    if (!room) {
      room = new YjsRoom(
        () => {
          rooms.delete(roomId);
          void replayRecorder?.flushRoom(roomId);
        },
        (update) => {
          replayRecorder?.record(roomId, update);
        },
      );
      rooms.set(roomId, room);
    }
    return room;
  }

  server.on('upgrade', (req, socket, head) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? '/', 'http://localhost');
        const roomId = url.pathname.replace(/^\/+/, '').split('/')[0] ?? '';
        const token = url.searchParams.get('token') ?? '';

        if (!roomId || !token) {
          rejectUpgrade(socket, 401, 'Unauthorized');
          return;
        }

        const validation = await roomStore.validateToken(roomId, token);
        if (validation.status !== 'ok') {
          rejectUpgrade(socket, 401, 'Unauthorized');
          return;
        }

        wss.handleUpgrade(req, socket, head, (ws) => {
          getOrCreateRoom(roomId).attach(ws);
        });
      } catch (err) {
        console.error('[collab] upgrade error:', err);
        rejectUpgrade(socket, 500, 'Internal Server Error');
      }
    })();
  });

  return {
    server,
    close: async () => {
      for (const client of wss.clients) {
        client.close();
      }
      await new Promise<void>((resolve) => {
        wss.close(() => {
          server.close(() => resolve());
        });
      });
      if (replayRecorder) {
        await replayRecorder.close();
      }
    },
  };
}
