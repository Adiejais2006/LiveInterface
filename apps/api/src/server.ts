import http from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { SubmissionStatusEvent } from '@interviewr/shared';
import { createApiApp, type ApiAppDeps } from './app.js';
import type { StatusSubscriber } from './submission-infra.js';

export interface ApiServerDeps extends ApiAppDeps {
  statusSubscriber: StatusSubscriber;
}

export interface ApiServerHandle {
  server: http.Server;
  start: () => Promise<void>;
  close: () => Promise<void>;
}

function rejectUpgrade(socket: Duplex, statusCode: number, reason: string): void {
  socket.write(`HTTP/1.1 ${statusCode} ${reason}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

export function createApiServer(deps: ApiServerDeps): ApiServerHandle {
  const app = createApiApp(deps);
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const roomSockets = new Map<string, Set<WebSocket>>();
  let unsubscribe: (() => Promise<void>) | null = null;

  function broadcastStatus(event: SubmissionStatusEvent): void {
    const sockets = roomSockets.get(event.roomId);
    if (!sockets || sockets.size === 0) return;

    const payload = JSON.stringify(event);
    for (const ws of sockets) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(payload);
      }
    }
  }

  server.on('upgrade', (req, socket, head) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? '/', 'http://localhost');
        if (url.pathname !== '/ws/submissions') {
          rejectUpgrade(socket, 404, 'Not Found');
          return;
        }

        const roomId = url.searchParams.get('roomId') ?? '';
        const token = url.searchParams.get('token') ?? '';
        if (!roomId || !token) {
          rejectUpgrade(socket, 401, 'Unauthorized');
          return;
        }

        const auth = await deps.roomStore.validateToken(roomId, token);
        if (auth.status !== 'ok') {
          rejectUpgrade(socket, 401, 'Unauthorized');
          return;
        }

        wss.handleUpgrade(req, socket, head, (ws) => {
          let sockets = roomSockets.get(roomId);
          if (!sockets) {
            sockets = new Set();
            roomSockets.set(roomId, sockets);
          }
          sockets.add(ws);

          ws.on('close', () => {
            const set = roomSockets.get(roomId);
            if (!set) return;
            set.delete(ws);
            if (set.size === 0) {
              roomSockets.delete(roomId);
            }
          });
        });
      } catch (err) {
        console.error('[api] status ws upgrade error:', err);
        rejectUpgrade(socket, 500, 'Internal Server Error');
      }
    })();
  });

  return {
    server,
    async start() {
      unsubscribe = await deps.statusSubscriber.subscribe(broadcastStatus);
    },
    async close() {
      if (unsubscribe) {
        await unsubscribe();
        unsubscribe = null;
      }
      for (const client of wss.clients) {
        client.close();
      }
      await new Promise<void>((resolve) => {
        wss.close(() => {
          server.close(() => resolve());
        });
      });
    },
  };
}
