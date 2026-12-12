import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import * as monaco from 'monaco-editor';
import { MonacoBinding } from 'y-monaco';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';
import {
  isRoomLanguage,
  type Problem,
  type RoomLanguage,
  type SubmissionResult,
  type SubmissionStatus,
  type SubmissionStatusEvent,
  type SubmissionView,
  type ValidateRoomResponse,
} from '@interviewr/shared';
import { InterviewerToolsPanel } from '../components/InterviewerToolsPanel';
import { ProblemStatement } from '../components/ProblemStatement';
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

function formatVerdict(result: SubmissionResult): string {
  switch (result.verdict) {
    case 'accepted':
      return 'Accepted';
    case 'wrong_answer':
      return 'Wrong Answer';
    case 'time_limit_exceeded':
      return 'Time Limit Exceeded';
    case 'runtime_error':
      return 'Runtime Error';
    case 'syntax_error':
      return 'Syntax Error';
    default:
      return result.timedOut ? 'Timed Out' : 'Completed';
  }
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

  const [problem, setProblem] = useState<Problem | null>(null);
  const [problemBank, setProblemBank] = useState<Problem[]>([]);
  const [selectedProblemId, setSelectedProblemId] = useState<string>('');
  const [assigningProblem, setAssigningProblem] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [activeSubmission, setActiveSubmission] = useState<ActiveSubmission | null>(null);
  const [history, setHistory] = useState<SubmissionView[]>([]);
  const [bottomTab, setBottomTab] = useState<'results' | 'history'>('results');

  const editorContainerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const yDocRef = useRef<Y.Doc | null>(null);
  const yTextRef = useRef<Y.Text | null>(null);
  const metaMapRef = useRef<Y.Map<string> | null>(null);

  const fetchRoomProblem = useCallback(
    async (targetRoomId: string): Promise<Problem | null> => {
      try {
        const res = await fetch(
          `${API_URL}/rooms/${encodeURIComponent(targetRoomId)}/problem?token=${encodeURIComponent(token)}`,
        );
        if (!res.ok) {
          setProblem(null);
          return null;
        }
        const loaded = (await res.json()) as Problem;
        setProblem(loaded);
        setSelectedProblemId(loaded.problemId);
        return loaded;
      } catch {
        setProblem(null);
        return null;
      }
    },
    [token],
  );

  const fetchHistory = useCallback(
    async (targetRoomId: string) => {
      try {
        const res = await fetch(
          `${API_URL}/rooms/${encodeURIComponent(targetRoomId)}/submissions?token=${encodeURIComponent(token)}`,
        );
        if (!res.ok) return;
        const data = (await res.json()) as { submissions: SubmissionView[] };
        setHistory(data.submissions);
      } catch {
        // Ignore transient history fetch errors
      }
    },
    [token],
  );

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
        if (data.problemId) {
          setSelectedProblemId(data.problemId);
        }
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
    if (!room) return;
    void fetchHistory(room.roomId);
    if (room.problemId) {
      void fetchRoomProblem(room.roomId);
    }

    if (room.role === 'interviewer') {
      void fetch(
        `${API_URL}/problems?roomId=${encodeURIComponent(room.roomId)}&token=${encodeURIComponent(token)}`,
      )
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { problems: Problem[] } | null) => {
          if (data?.problems) {
            setProblemBank(data.problems);
            if (!room.problemId && data.problems.length > 0) {
              setSelectedProblemId(data.problems[0].problemId);
            }
          }
        })
        .catch(() => {});
    }
  }, [room, token, fetchHistory, fetchRoomProblem]);

  useEffect(() => {
    if (!room || !editorContainerRef.current) return;
    const activeRoom = room;
    let lastSyncedProblemId = activeRoom.problemId ?? '';

    ensureMonacoWorkers();

    const yDoc = new Y.Doc();
    const yText = yDoc.getText('monaco');
    const yMeta = yDoc.getMap<string>('meta');
    yDocRef.current = yDoc;
    yTextRef.current = yText;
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

    function applyMetaChanges() {
      const remoteLang = yMeta.get('language');
      if (isRoomLanguage(remoteLang)) {
        setLanguage(remoteLang);
        monaco.editor.setModelLanguage(model, remoteLang);
      }

      const remoteProblemId = yMeta.get('problemId');
      if (remoteProblemId && remoteProblemId !== lastSyncedProblemId) {
        lastSyncedProblemId = remoteProblemId;
        void fetchRoomProblem(activeRoom.roomId);
      }
    }

    const handleStatus = ({ status }: { status: 'connected' | 'connecting' | 'disconnected' }) => {
      setConnectionStatus(status);
    };

    const handleSync = (isSynced: boolean) => {
      if (!isSynced) return;
      if (!yMeta.has('language')) {
        yMeta.set('language', activeRoom.language);
      }
      if (!yMeta.has('problemId') && activeRoom.problemId) {
        yMeta.set('problemId', activeRoom.problemId);
      }
      applyMetaChanges();
    };

    provider.on('status', handleStatus);
    provider.on('sync', handleSync);
    provider.awareness.on('change', syncAwarenessStyles);
    yMeta.observe(applyMetaChanges);
    syncAwarenessStyles();

    return () => {
      yMeta.unobserve(applyMetaChanges);
      provider.awareness.off('change', syncAwarenessStyles);
      provider.off('sync', handleSync);
      provider.off('status', handleStatus);
      yDocRef.current = null;
      yTextRef.current = null;
      metaMapRef.current = null;
      editorRef.current = null;
      binding.destroy();
      provider.destroy();
      editor.dispose();
      model.dispose();
      yDoc.destroy();
      styleEl.remove();
    };
  }, [room, token, fetchRoomProblem]);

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

          if (event.status === 'done' || event.status === 'failed') {
            void fetchHistory(room.roomId);
          }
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
  }, [room, token, fetchHistory]);

  function loadStarterIntoEditor(targetProblem: Problem, targetLang: RoomLanguage) {
    const yDoc = yDocRef.current;
    const yText = yTextRef.current;
    if (!yDoc || !yText) return;
    const starter = targetProblem.starterCode[targetLang] ?? '';
    yDoc.transact(() => {
      yText.delete(0, yText.length);
      yText.insert(0, starter);
    });
  }

  function handleLanguageChange(nextLanguage: RoomLanguage) {
    setLanguage(nextLanguage);
    metaMapRef.current?.set('language', nextLanguage);
  }

  async function handleAssignProblem() {
    if (!room || !selectedProblemId) return;
    setAssigningProblem(true);
    try {
      const res = await fetch(
        `${API_URL}/rooms/${encodeURIComponent(room.roomId)}/problem?token=${encodeURIComponent(token)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ problemId: selectedProblemId }),
        },
      );
      if (!res.ok) return;
      const data = (await res.json()) as { problem: Problem | null };
      if (data.problem) {
        setProblem(data.problem);
        metaMapRef.current?.set('problemId', data.problem.problemId);
        if ((yTextRef.current?.length ?? 0) === 0) {
          loadStarterIntoEditor(data.problem, language);
        }
      }
    } finally {
      setAssigningProblem(false);
    }
  }

  async function handleRun() {
    if (!room) return;
    setSubmitting(true);
    setRunError(null);
    setBottomTab('results');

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
      void fetchHistory(room.roomId);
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
  const result = activeSubmission?.result ?? null;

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

          {room.role === 'interviewer' && problemBank.length > 0 && (
            <div className="toolbar-group">
              <select
                aria-label="Select problem"
                value={selectedProblemId}
                onChange={(e) => setSelectedProblemId(e.target.value)}
              >
                {problemBank.map((item) => (
                  <option key={item.problemId} value={item.problemId}>
                    {item.title} ({item.difficulty})
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void handleAssignProblem()}
                disabled={assigningProblem || !selectedProblemId}
              >
                {assigningProblem ? 'Assigning...' : 'Assign Problem'}
              </button>
            </div>
          )}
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

      <div className="room-main">
        <aside className="problem-pane" aria-label="Problem panel">
          {!problem ? (
            <div className="problem-empty">
              <h3>No Problem Assigned</h3>
              <p className="muted">
                {room.role === 'interviewer'
                  ? 'Choose a problem in the top bar and click Assign Problem.'
                  : 'Waiting for the interviewer to assign a problem. You can still run scratch code.'}
              </p>
            </div>
          ) : (
            <div className="problem-content">
              <div className="problem-title-row">
                <h3>{problem.title}</h3>
                <span className="badge badge-info">{problem.difficulty.toUpperCase()}</span>
              </div>
              <div className="problem-meta muted">
                <span>Limit: {problem.timeLimitMs}ms</span>
                <span>Memory: {problem.memoryLimitMb}MB</span>
              </div>

              <button
                type="button"
                className="btn-secondary btn-small"
                onClick={() => loadStarterIntoEditor(problem, language)}
              >
                Load Starter Code ({language})
              </button>

              <ProblemStatement markdown={problem.statement} />

              <div className="sample-tests">
                <h4>{room.role === 'interviewer' ? 'Test Cases' : 'Sample Tests'}</h4>
                {problem.testCases.map((tc, idx) => (
                  <div key={idx} className="sample-card">
                    <div className="sample-card-header">
                      <strong>Test #{idx + 1}</strong>
                      <span className={`badge ${tc.isHidden ? 'badge-warn' : 'badge-idle'}`}>
                        {tc.isHidden ? 'Hidden' : 'Public'}
                      </span>
                    </div>
                    <div className="sample-io">
                      <div>
                        <div className="io-label">Input</div>
                        <pre className="io-pre">{tc.input}</pre>
                      </div>
                      <div>
                        <div className="io-label">Expected Output</div>
                        <pre className="io-pre">{tc.expectedOutput}</pre>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </aside>

        <div className="workspace-pane">
          <div ref={editorContainerRef} className="editor-host" />

          <section className="output-panel" aria-label="Execution output">
            <div className="output-header">
              <div className="toolbar-group">
                <div className="tab-group">
                  <button
                    type="button"
                    className={`tab-btn ${bottomTab === 'results' ? 'tab-active' : ''}`}
                    onClick={() => setBottomTab('results')}
                  >
                    Results
                  </button>
                  <button
                    type="button"
                    className={`tab-btn ${bottomTab === 'history' ? 'tab-active' : ''}`}
                    onClick={() => setBottomTab('history')}
                  >
                    History ({history.length})
                  </button>
                </div>

                <span className={`badge ${statusBadgeClass(displayStatus)}`}>
                  {displayStatus.toUpperCase()}
                </span>
                {activeSubmission && (
                  <span className="muted">ID: {activeSubmission.submissionId.slice(0, 8)}</span>
                )}
              </div>

              {result && (
                <div className="toolbar-group">
                  {result.verdict && (
                    <span
                      className={`badge ${
                        result.verdict === 'accepted' ? 'badge-ok' : 'badge-err'
                      }`}
                    >
                      {formatVerdict(result)}
                      {result.totalCount !== undefined
                        ? ` (${result.passedCount ?? 0}/${result.totalCount})`
                        : ''}
                    </span>
                  )}
                  {result.timedOut && !result.verdict && (
                    <span className="badge badge-err">TIMED OUT</span>
                  )}
                  <span className="muted">
                    exit={result.exitCode ?? 'killed'} · {result.durationMs}ms
                  </span>
                </div>
              )}
            </div>

            <div className="output-body">
              {bottomTab === 'history' ? (
                history.length === 0 ? (
                  <p className="muted">No submissions in this room yet.</p>
                ) : (
                  <ul className="history-list">
                    {history.map((item) => (
                      <li key={item.submissionId}>
                        <button
                          type="button"
                          className="history-item"
                          onClick={() => {
                            setRunError(null);
                            setActiveSubmission({
                              submissionId: item.submissionId,
                              status: item.status,
                              result: item.result,
                            });
                            setBottomTab('results');
                          }}
                        >
                          <span className="toolbar-group">
                            <span className={`badge ${statusBadgeClass(item.status)}`}>
                              {item.status.toUpperCase()}
                            </span>
                            <strong>{item.language}</strong>
                            {item.result?.verdict && (
                              <span>
                                {formatVerdict(item.result)} ({item.result.passedCount ?? 0}/
                                {item.result.totalCount ?? 0})
                              </span>
                            )}
                          </span>
                          <span className="muted">
                            {item.submissionId.slice(0, 8)} ·{' '}
                            {new Date(item.createdAt).toLocaleTimeString()}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )
              ) : (
                <>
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
                  {!runError && result?.testResults && (
                    <div className="test-results-grid">
                      {result.stderr && (
                        <pre className="output-pre output-stderr">{result.stderr}</pre>
                      )}
                      {result.testResults.map((tc) => (
                        <div key={tc.index} className="test-case-card">
                          <div className="sample-card-header">
                            <span className="toolbar-group">
                              <strong>
                                Test #{tc.index + 1} ({tc.isHidden ? 'Hidden' : 'Public'})
                              </strong>
                              <span className={`badge ${tc.passed ? 'badge-ok' : 'badge-err'}`}>
                                {tc.passed ? 'PASS' : 'FAIL'}
                              </span>
                            </span>
                            <span className="muted">{tc.runtimeMs}ms</span>
                          </div>

                          {(tc.input !== undefined ||
                            tc.expectedOutput !== undefined ||
                            tc.stdout !== undefined ||
                            tc.stderr !== undefined) && (
                            <div className="diff-grid">
                              <div>
                                <div className="io-label">Input</div>
                                <pre className="io-pre">{tc.input ?? ''}</pre>
                              </div>
                              <div>
                                <div className="io-label">Expected</div>
                                <pre className="io-pre">{tc.expectedOutput ?? ''}</pre>
                              </div>
                              <div>
                                <div className="io-label">Actual</div>
                                <pre className="io-pre">{tc.stdout ?? ''}</pre>
                                {tc.stderr && (
                                  <pre className="io-pre output-stderr">{tc.stderr}</pre>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  {!runError && result && !result.testResults && (
                    <>
                      {result.stdout && <pre className="output-pre">{result.stdout}</pre>}
                      {result.stderr && (
                        <pre className="output-pre output-stderr">{result.stderr}</pre>
                      )}
                      {!result.stdout && !result.stderr && <p className="muted">(no output)</p>}
                    </>
                  )}
                </>
              )}
            </div>
          </section>
        </div>

        {room.role === 'interviewer' && (
          <InterviewerToolsPanel roomId={room.roomId} token={token} submissions={history} />
        )}
      </div>
    </div>
  );
}
