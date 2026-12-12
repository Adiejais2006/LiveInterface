import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import * as monaco from 'monaco-editor';
import {
  reconstructDocumentAt,
  type ReplaySubmissionMarker,
  type RoomReplay,
} from '@interviewr/shared';
import { API_URL } from '../config';
import { ensureMonacoWorkers } from '../monaco-setup';

const PLAYBACK_SPEEDS = [1, 2, 4] as const;

function formatElapsed(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  const tenths = Math.floor((ms % 1000) / 100);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

export function ReplayPage() {
  const { roomId = '' } = useParams();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';

  const [replay, setReplay] = useState<RoomReplay | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [currentTimeMs, setCurrentTimeMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof PLAYBACK_SPEEDS)[number]>(1);

  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const modelRef = useRef<monaco.editor.ITextModel | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    async function loadReplay() {
      if (!roomId || !token) {
        setError('Missing room ID or interviewer token.');
        setLoading(false);
        return;
      }

      setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `${API_URL}/rooms/${encodeURIComponent(roomId)}/replay?token=${encodeURIComponent(token)}`,
          { signal: controller.signal },
        );
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error ?? `Access denied (HTTP ${res.status})`);
        }
        const data = (await res.json()) as RoomReplay;
        setReplay(data);
        setCurrentTimeMs(0);
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Unable to load replay');
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    void loadReplay();
    return () => controller.abort();
  }, [roomId, token]);

  useEffect(() => {
    if (!replay || !editorHostRef.current) return;

    ensureMonacoWorkers();
    const model = monaco.editor.createModel('', 'javascript');
    const editor = monaco.editor.create(editorHostRef.current, {
      model,
      theme: 'vs-dark',
      readOnly: true,
      automaticLayout: true,
      minimap: { enabled: false },
      fontSize: 14,
      scrollBeyondLastLine: false,
    });
    modelRef.current = model;

    return () => {
      modelRef.current = null;
      editor.dispose();
      model.dispose();
    };
  }, [replay]);

  const reconstructed = useMemo(() => {
    if (!replay) {
      return { text: '', language: null, appliedCount: 0 };
    }
    return reconstructDocumentAt(replay.updates, currentTimeMs);
  }, [replay, currentTimeMs]);

  useEffect(() => {
    const model = modelRef.current;
    if (!model) return;
    if (model.getValue() !== reconstructed.text) {
      model.setValue(reconstructed.text);
    }
    if (reconstructed.language) {
      monaco.editor.setModelLanguage(model, reconstructed.language);
    }
  }, [reconstructed]);

  useEffect(() => {
    if (!playing || !replay) return;

    let lastTick = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const delta = (now - lastTick) * speed;
      lastTick = now;

      setCurrentTimeMs((prev) => {
        const next = prev + delta;
        if (next >= replay.durationMs) {
          setPlaying(false);
          return replay.durationMs;
        }
        return next;
      });
    }, 50);

    return () => clearInterval(timer);
  }, [playing, speed, replay]);

  function handleTogglePlay() {
    if (!replay) return;
    if (!playing && currentTimeMs >= replay.durationMs) {
      setCurrentTimeMs(0);
    }
    setPlaying((p) => !p);
  }

  function handleJumpToMarker(marker: ReplaySubmissionMarker) {
    setPlaying(false);
    setCurrentTimeMs(marker.offsetMs);
  }

  if (loading) {
    return (
      <main className="container">
        <div className="card">
          <h2>Loading session replay...</h2>
        </div>
      </main>
    );
  }

  if (error || !replay) {
    return (
      <main className="container">
        <div className="card">
          <h2>Replay Unavailable</h2>
          <p className="error-text">{error ?? 'Interviewer token required'}</p>
          <Link className="btn-link" to="/">
            Back to Home
          </Link>
        </div>
      </main>
    );
  }

  const maxMs = Math.max(1, replay.durationMs);
  const roomPath = `/rooms/${encodeURIComponent(replay.roomId)}?token=${encodeURIComponent(token)}`;
  const summaryPath = `/rooms/${encodeURIComponent(replay.roomId)}/summary?token=${encodeURIComponent(token)}`;

  return (
    <div className="room-layout">
      <header className="room-toolbar">
        <div className="toolbar-group">
          <Link className="brand-link" to="/">
            Interviewr
          </Link>
          <span className="room-id-pill">Replay: {replay.roomId}</span>
          <span className="badge badge-info">
            {replay.updates.length} frames · {(replay.totalBytes / 1024).toFixed(1)} KB
          </span>
          {replay.capped && <span className="badge badge-warn">Size Cap Reached</span>}
          {reconstructed.language && (
            <span className="badge badge-idle">{reconstructed.language}</span>
          )}
        </div>

        <div className="toolbar-group">
          <Link className="btn-link btn-secondary btn-small-link" to={summaryPath}>
            Summary
          </Link>
          <Link className="btn-link btn-secondary btn-small-link" to={roomPath}>
            Back to Room
          </Link>
        </div>
      </header>

      <section className="replay-controls">
        <div className="toolbar-group">
          <button type="button" onClick={handleTogglePlay}>
            {playing ? 'Pause' : 'Play'}
          </button>

          <div className="tab-group" aria-label="Playback speed">
            {PLAYBACK_SPEEDS.map((s) => (
              <button
                key={s}
                type="button"
                className={`tab-btn ${speed === s ? 'tab-active' : ''}`}
                onClick={() => setSpeed(s)}
              >
                {s}x
              </button>
            ))}
          </div>

          <span className="muted">
            {formatElapsed(currentTimeMs)} / {formatElapsed(replay.durationMs)}
          </span>
        </div>

        <div className="scrubber-wrap">
          <input
            type="range"
            aria-label="Replay timeline"
            className="scrubber-input"
            min={0}
            max={maxMs}
            value={Math.min(currentTimeMs, maxMs)}
            onChange={(e) => {
              setPlaying(false);
              setCurrentTimeMs(Number(e.target.value));
            }}
          />
          <div className="marker-track" aria-label="Submission timeline markers">
            {replay.submissions.map((marker) => {
              const pct = Math.min(100, Math.max(0, (marker.offsetMs / maxMs) * 100));
              const isAccepted = marker.verdict === 'accepted';
              return (
                <button
                  key={marker.submissionId}
                  type="button"
                  title={`${marker.language} · ${marker.verdict ?? marker.status} at ${formatElapsed(marker.offsetMs)}`}
                  className={`timeline-marker ${isAccepted ? 'marker-ok' : 'marker-warn'}`}
                  style={{ left: `${pct}%` }}
                  onClick={() => handleJumpToMarker(marker)}
                />
              );
            })}
          </div>
        </div>
      </section>

      <div className="room-main">
        <div className="workspace-pane">
          <div ref={editorHostRef} className="editor-host" />
        </div>

        <aside className="interviewer-pane" aria-label="Replay submission markers">
          <div className="interviewer-header">
            <div>
              <h3>Submissions ({replay.submissions.length})</h3>
              <span className="muted">Click any event to jump</span>
            </div>
          </div>

          {replay.submissions.length === 0 ? (
            <p className="muted">No submissions recorded during this session.</p>
          ) : (
            <ul className="notes-list">
              {replay.submissions.map((marker) => (
                <li key={marker.submissionId}>
                  <button
                    type="button"
                    className="history-item"
                    onClick={() => handleJumpToMarker(marker)}
                  >
                    <span className="toolbar-group">
                      <span
                        className={`badge ${
                          marker.verdict === 'accepted' ? 'badge-ok' : 'badge-warn'
                        }`}
                      >
                        {marker.verdict ?? marker.status}
                      </span>
                      <strong>{marker.language}</strong>
                      {marker.totalCount !== null && (
                        <span>
                          ({marker.passedCount ?? 0}/{marker.totalCount})
                        </span>
                      )}
                    </span>
                    <span className="muted">{formatElapsed(marker.offsetMs)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>
    </div>
  );
}
