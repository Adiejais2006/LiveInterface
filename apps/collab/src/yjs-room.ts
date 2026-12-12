import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { WebSocket } from 'ws';

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;

function sendBinary(ws: WebSocket, payload: Uint8Array): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(payload);
  }
}

export class YjsRoom {
  readonly doc: Y.Doc;
  readonly awareness: awarenessProtocol.Awareness;
  private readonly connections = new Map<WebSocket, Set<number>>();
  private readonly onEmpty: () => void;
  private readonly onDocUpdate?: (update: Uint8Array) => void;

  constructor(onEmpty: () => void, onDocUpdate?: (update: Uint8Array) => void) {
    this.doc = new Y.Doc();
    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.onEmpty = onEmpty;
    this.onDocUpdate = onDocUpdate;

    this.awareness.setLocalState(null);

    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      const message = encoding.toUint8Array(encoder);

      for (const conn of this.connections.keys()) {
        if (conn !== origin) {
          sendBinary(conn, message);
        }
      }

      // Enqueue update for async replay recording without blocking peer broadcast.
      this.onDocUpdate?.(update);
    });

    this.awareness.on(
      'update',
      (
        { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown,
      ) => {
        const changedClients = [...added, ...updated, ...removed];
        if (origin instanceof WebSocket) {
          const controlled = this.connections.get(origin);
          if (controlled) {
            for (const clientId of added) controlled.add(clientId);
            for (const clientId of removed) controlled.delete(clientId);
          }
        }

        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
        encoding.writeVarUint8Array(
          encoder,
          awarenessProtocol.encodeAwarenessUpdate(this.awareness, changedClients),
        );
        const message = encoding.toUint8Array(encoder);

        for (const conn of this.connections.keys()) {
          sendBinary(conn, message);
        }
      },
    );
  }

  attach(ws: WebSocket): void {
    this.connections.set(ws, new Set());

    ws.on('message', (data: Buffer | ArrayBuffer | Buffer[]) => {
      const bytes = Array.isArray(data)
        ? new Uint8Array(Buffer.concat(data))
        : data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : new Uint8Array(data);

      this.handleMessage(ws, bytes);
    });

    ws.on('close', () => {
      this.detach(ws);
    });

    // Send initial sync step 1 and any active remote awareness states.
    const syncEncoder = encoding.createEncoder();
    encoding.writeVarUint(syncEncoder, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(syncEncoder, this.doc);
    sendBinary(ws, encoding.toUint8Array(syncEncoder));

    const awarenessStates = this.awareness.getStates();
    if (awarenessStates.size > 0) {
      const awarenessEncoder = encoding.createEncoder();
      encoding.writeVarUint(awarenessEncoder, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(
        awarenessEncoder,
        awarenessProtocol.encodeAwarenessUpdate(this.awareness, Array.from(awarenessStates.keys())),
      );
      sendBinary(ws, encoding.toUint8Array(awarenessEncoder));
    }
  }

  private handleMessage(ws: WebSocket, message: Uint8Array): void {
    const decoder = decoding.createDecoder(message);
    const messageType = decoding.readVarUint(decoder);

    if (messageType === MESSAGE_SYNC) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.readSyncMessage(decoder, encoder, this.doc, ws);
      if (encoding.length(encoder) > 1) {
        sendBinary(ws, encoding.toUint8Array(encoder));
      }
      return;
    }

    if (messageType === MESSAGE_AWARENESS) {
      const update = decoding.readVarUint8Array(decoder);
      awarenessProtocol.applyAwarenessUpdate(this.awareness, update, ws);
    }
  }

  private detach(ws: WebSocket): void {
    const controlled = this.connections.get(ws);
    this.connections.delete(ws);

    if (controlled && controlled.size > 0) {
      awarenessProtocol.removeAwarenessStates(this.awareness, Array.from(controlled), null);
    }

    if (this.connections.size === 0) {
      this.awareness.destroy();
      this.doc.destroy();
      this.onEmpty();
    }
  }
}
