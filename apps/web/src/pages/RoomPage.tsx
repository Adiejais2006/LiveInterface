import { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import * as monaco from 'monaco-editor';
import { MonacoBinding } from 'y-monaco';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';
import {
  isRoomLanguage,
  type RoomLanguage,
  type SubmissionResult,
  type SubmissionStatus,
  type SubmissionStatusEvent,
  type SubmissionView,
  type ValidateRoomResponse,
} from '@interviewr/shared';
import { API_URL, API_WS_URL, COLLAB_WS_URL } from '../config';
import { ensureMonacoWorkers } from '../monaco-setup';

interface AwarenessUser {
  name?: string;
  color?: string;
}

interface PeerBadge {
  clientId: number;
  name: string;
  color: string;
}

interface ActiveSubmission {
  submissionId: string;
  status: SubmissionStatus;
  result: SubmissionResult | null;
}

const STATUS_RANK: Record<SubmissionStatus, number> = {
  queued: 1,
  running: 2,
  done: 3,
  failed: 3,
};

function escapeCssContent(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function statusBadgeClass(status: SubmissionStatus | 'idle'): string {
  if (status === 'done') return 'badge-ok';
  if (status === 'failed') return 'badge-err';
  if (status === 'running') return 'badge-info';
  if (status === 'queued') return 'badge-warn';
  return 'badge-idle';
}

export function RoomPage() {
  const { roomId = '' } = useParams();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';

  const [room, setRoom] = useState<ValidateRoomResponse | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [validating, setValidating] = useState(true);

  const [language, setLanguage] = useState<RoomLanguage>('javascript');
  const [connectionStatus, setConnectionStatus] = useState<
    'connecting' | 'connected' | 'disconnected'
  >('connecting');
  const [peers, setPeers] = useState<PeerBadge[]>([]);

  const [submitting, setSubmitting] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [activeSubmission, setActiveSubmission] = useState<ActiveSubmission | null>(null);

  const editorContainerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const metaMapRef = useRef<Y.Map<string> | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    async function validate() {
      if (!roomId || !token) {
        setAuthError('Missing room ID or access token.');
        setValidating(false);
        return;
      }

      setValidating(true);
      setAuthError(null);

      try {
        const res = await fetch(
          `${API_URL}/rooms/${encodeURIComponent(roomId)}?token=${encodeURIComponent(token)}`,
          { signal: controller.signal },
        );

        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error ?? `Access denied (HTTP ${res.status})`);
        }

        const data = (await res.json()) as ValidateRoomResponse;
        setRoom(data);
        setLanguage(data.language);
      } catch (err) {
        if (controller.signal.aborted) return;
        setAuthError(err instanceof Error ? err.message : 'Unable to validate room token');
      } finally {
        if (!controller.signal.aborted) {
          setValidating(false);
        }
      }
    }

    void validate();
    return () => controller.abort();
  }, [roomId, token]);

  useEffect(() => {
    if (!room || !editorContainerRef.current) return;

    ensureMonacoWorkers();

    const yDoc = new Y.Doc();
    const yText = yDoc.getText('monaco');
    const yMeta = yDoc.getMap<string>('meta');
    metaMapRef.current = yMeta;

    const provider = new WebsocketProvider(COLLAB_WS_URL, room.roomId, yDoc, {
      params: { token },
    });

    const userColor = room.role === 'interviewer' ? '#38bdf8' : '#34d399';
    const userLabel = room.role === 'interviewer' ? 'Interviewer' : 'Candidate';
    provider.awareness.setLocalStateField('user', {
      name: userLabel,
      color: userColor,
    } satisfies AwarenessUser);

    const model = monaco.editor.createModel('', room.language);
    const editor = monaco.editor.create(editorContainerRef.current, {
      model,
      theme: 'vs-dark',
      automaticLayout: true,
      minimap: { enabled: false },
      fontSize: 14,
      tabSize: 2,
      scrollBeyondLastLine: false,
    });
    editorRef.current = editor;

    const binding = new MonacoBinding(yText, model, new Set([editor]), provider.awareness);

    const styleEl = document.createElement('style');
    styleEl.dataset.yjsCursors = room.roomId;
    document.head.appendChild(styleEl);

    function syncAwarenessStyles() {
      const states = provider.awareness.getStates();
      const nextPeers: PeerBadge[] = [];
      const rules: string[] = [];

      states.forEach((state, clientId) => {
        const user = (state as { user?: AwarenessUser }).user;
        const name = user?.name ?? `Peer ${clientId}`;
        const color = user?.color ?? '#a78bfa';

        nextPeers.push({ clientId, name, color });

        if (clientId !== yDoc.clientID) {
          rules.push(
            `.yRemoteSelection-${clientId} { background-color: ${color}33; }`,
            `.yRemoteSelectionHead-${clientId} { border-color: ${color}; }`,
            `.yRemoteSelectionHead-${clientId}::after { content: "${escapeCssContent(name)}"; background-color: ${color}; }`,
          );
        }
      });

      styleEl.textContent = rules.join('\n');
      setPeers(nextPeers);
    }

    function applyLanguageFromMeta() {
      const remoteLang = yMeta.get('language');
      if (isRoomLanguage(remoteLang)) {
        setLanguage(remoteLang);
        monaco.editor.setModelLanguage(model, remoteLang);
      }
    }

    const handleStatus = ({ status }: { status: 'connected' | 'connecting' | 'disconnected' }) => {
      setConnectionStatus(status);
    };

    const handleSync = (isSynced: boolean) => {
      if (!isSynced) return;
      if (!yMeta.has('language')) {
        yMeta.set('language', room.language);
      } else {
        applyLanguageFromMeta();
      }
    };

    provider.on('status', handleStatus);
    provider.on('sync', handleSync);
    provider.awareness.on('change', syncAwarenessStyles);
    yMeta.observe(applyLanguageFromMeta);
    syncAwarenessStyles();

    return () => {
      yMeta.unobserve(applyLanguageFromMeta);
      provider.awareness.off('change', syncAwarenessStyles);
      provider.off('sync', handleSync);
      provider.off('status', handleStatus);
      metaMapRef.current = null;
      editorRef.current = null;
      binding.destroy();
      provider.destroy();
      editor.dispose();
      model.dispose();
      yDoc.destroy();
      styleEl.remove();
    };
  }, [room, token]);

  // Separate WebSocket for submission status updates so collab stays isolated from execution.
  useEffect(() => {
    if (!room) return;

    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let ws: WebSocket | null = null;

    function connect() {
      if (closed || !room) return;
      ws = new WebSocket(
        `${API_WS_URL}/ws/submissions?roomId=${encodeURIComponent(room.roomId)}&token=${encodeURIComponent(token)}`,
      );

      ws.onmessage = (msgEvent) => {
        try {
          const event = JSON.parse(String(msgEvent.data)) as SubmissionStatusEvent;
          if (event.type !== 'submission.status') return;

          setActiveSubmission((prev) => {
            if (!prev || prev.submissionId !== event.submissionId) {
              return {
                submissionId: event.submissionId,
                status: event.status,
                result: event.result,
              };
            }
            if (STATUS_RANK[event.status] < STATUS_RANK[prev.status]) {
              return prev;
            }
            return {
              submissionId: event.submissionId,
              status: event.status,
              result: event.result,
            };
          });
        } catch {
          // Ignore malformed payloads
        }
      };

      ws.onclose = () => {
        if (!closed) {
          reconnectTimer = setTimeout(connect, 1500);
        }
      };
    }

    connect();

    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [room, token]);

  function handleLanguageChange(nextLanguage: RoomLanguage) {
    setLanguage(nextLanguage);
    metaMapRef.current?.set('language', nextLanguage);
  }

  async function handleRun() {
    if (!room) return;
    setSubmitting(true);
    setRunError(null);

    try {
      const code = editorRef.current?.getValue() ?? '';
      const res = await fetch(
        `${API_URL}/rooms/${encodeURIComponent(room.roomId)}/submissions?token=${encodeURIComponent(token)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ language, code }),
        },
      );

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `Submission failed (HTTP ${res.status})`);
      }

      const submission = (await res.json()) as SubmissionView;
      setActiveSubmission((prev) => {
        if (prev && prev.submissionId === submission.submissionId) {
          return prev;
        }
        return {
          submissionId: submission.submissionId,
          status: submission.status,
          result: submission.result,
        };
      });
    } catch (err) {
      setRunError(err instanceof Error ? err.message : 'Unable to submit code');
    } finally {
      setSubmitting(false);
    }
  }

  if (validating) {
    return (
      <main className="container">
        <div className="card">
          <h2>Validating room access...</h2>
          <p className="muted">Checking room token with API service.</p>
        </div>
      </main>
    );
  }

  if (authError || !room) {
    return (
      <main className="container">
        <div className="card">
          <h2>Unable to Join Room</h2>
          <p className="error-text">{authError ?? 'Invalid room state'}</p>
          <Link className="btn-link" to="/">
            Back to Home
          </Link>
        </div>
      </main>
    );
  }

  const displayStatus = activeSubmission?.status ?? 'idle';

  return (
    <div className="room-layout">
      <header className="room-toolbar">
        <div className="toolbar-group">
          <Link className="brand-link" to="/">
            Interviewr
          </Link>
          <span className="room-id-pill">Room: {room.roomId}</span>
          <span
            className={`role-badge ${
              room.role === 'interviewer' ? 'role-interviewer' : 'role-candidate'
            }`}
          >
            Role: {room.role === 'interviewer' ? 'Interviewer' : 'Candidate'}
          </span>
        </div>

        <div className="toolbar-group">
          <button
            type="button"
            className="btn-run"
            onClick={() => void handleRun()}
            disabled={submitting}
          >
            {submitting ? 'Submitting...' : 'Run'}
          </button>

          <label className="inline-field">
            <span>Language</span>
            <select
              aria-label="Language"
              value={language}
              onChange={(e) => handleLanguageChange(e.target.value as RoomLanguage)}
            >
              <option value="javascript">JavaScript</option>
              <option value="python">Python</option>
            </select>
          </label>

          <div className="peers-strip" aria-label="Connected participants">
            {peers.map((peer) => (
              <span key={peer.clientId} className="peer-pill" style={{ borderColor: peer.color }}>
                <span className="peer-dot" style={{ backgroundColor: peer.color }} />
                {peer.name}
              </span>
            ))}
          </div>

          <span className={`badge ${connectionStatus === 'connected' ? 'badge-ok' : 'badge-warn'}`}>
            {connectionStatus}
          </span>
        </div>
      </header>

      <div ref={editorContainerRef} className="editor-host" />

      <section className="output-panel" aria-label="Execution output">
        <div className="output-header">
          <div className="toolbar-group">
            <strong>Output</strong>
            <span className={`badge ${statusBadgeClass(displayStatus)}`}>
              {displayStatus.toUpperCase()}
            </span>
            {activeSubmission && (
              <span className="muted">ID: {activeSubmission.submissionId.slice(0, 8)}</span>
            )}
          </div>
          {activeSubmission?.result && (
            <div className="toolbar-group">
              {activeSubmission.result.timedOut && (
                <span className="badge badge-err">TIMED OUT</span>
              )}
              <span className="muted">
                exit={activeSubmission.result.exitCode ?? 'killed'} ·{' '}
                {activeSubmission.result.durationMs}ms
              </span>
            </div>
          )}
        </div>

        <div className="output-body">
          {runError && <p className="error-text">{runError}</p>}
          {!runError && !activeSubmission && (
            <p className="muted">Click Run to queue a submission.</p>
          )}
          {!runError && activeSubmission?.status === 'queued' && (
            <p className="muted">Submission queued — waiting for worker...</p>
          )}
          {!runError && activeSubmission?.status === 'running' && (
            <p className="muted">Worker running submission in sandbox...</p>
          )}
          {!runError && activeSubmission?.result && (
            <>
              {activeSubmission.result.stdout && (
                <pre className="output-pre">{activeSubmission.result.stdout}</pre>
              )}
              {activeSubmission.result.stderr && (
                <pre className="output-pre output-stderr">{activeSubmission.result.stderr}</pre>
              )}
              {!activeSubmission.result.stdout && !activeSubmission.result.stderr && (
                <p className="muted">(no output)</p>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  );
}
