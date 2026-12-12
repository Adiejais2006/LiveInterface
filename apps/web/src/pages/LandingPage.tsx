import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type {
  CreateRoomResponse,
  HealthCheckResponse,
  PublicConfigResponse,
  RoomLanguage,
} from '@interviewr/shared';
import { API_URL, COLLAB_URL } from '../config';

interface ServiceProbe {
  name: string;
  ok: boolean;
  label: string;
}

async function probeHealth(name: string, baseUrl: string): Promise<ServiceProbe> {
  try {
    const res = await fetch(`${baseUrl}/health`);
    if (!res.ok) {
      return { name, ok: false, label: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as HealthCheckResponse;
    return { name, ok: data.status === 'ok', label: `${data.status.toUpperCase()}` };
  } catch {
    return { name, ok: false, label: 'Offline' };
  }
}

export function LandingPage() {
  const navigate = useNavigate();
  const [language, setLanguage] = useState<RoomLanguage>('javascript');
  const [accessCode, setAccessCode] = useState('');
  const [accessCodeRequired, setAccessCodeRequired] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdRoom, setCreatedRoom] = useState<CreateRoomResponse | null>(null);
  const [copiedRole, setCopiedRole] = useState<string | null>(null);

  const [joinRoomId, setJoinRoomId] = useState('');
  const [joinToken, setJoinToken] = useState('');
  const [probes, setProbes] = useState<ServiceProbe[]>([]);

  useEffect(() => {
    void Promise.all([probeHealth('API', API_URL), probeHealth('Collab', COLLAB_URL)]).then(
      setProbes,
    );
    void fetch(`${API_URL}/config`)
      .then(async (res) => {
        if (!res.ok) return;
        const cfg = (await res.json()) as PublicConfigResponse;
        setAccessCodeRequired(Boolean(cfg.accessCodeRequired));
      })
      .catch(() => {});
  }, []);

  async function handleCreateRoom(e: FormEvent) {
    e.preventDefault();
    setCreating(true);
    setError(null);

    try {
      const res = await fetch(`${API_URL}/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language,
          ...(accessCode.trim() ? { accessCode: accessCode.trim() } : {}),
        }),
      });

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
        if (body.code === 'ACCESS_CODE_REQUIRED') {
          setAccessCodeRequired(true);
        }
        throw new Error(body.error ?? `Failed to create room (HTTP ${res.status})`);
      }

      const data = (await res.json()) as CreateRoomResponse;
      setCreatedRoom(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create room');
    } finally {
      setCreating(false);
    }
  }

  function handleJoinSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmedId = joinRoomId.trim();
    const trimmedToken = joinToken.trim();
    if (!trimmedId || !trimmedToken) return;
    navigate(`/rooms/${encodeURIComponent(trimmedId)}?token=${encodeURIComponent(trimmedToken)}`);
  }

  function buildJoinPath(roomId: string, token: string): string {
    return `/rooms/${encodeURIComponent(roomId)}?token=${encodeURIComponent(token)}`;
  }

  async function copyLink(role: string, relativePath: string) {
    const fullUrl = `${window.location.origin}${relativePath}`;
    await navigator.clipboard.writeText(fullUrl);
    setCopiedRole(role);
    setTimeout(() => setCopiedRole(null), 1800);
  }

  return (
    <main className="container">
      <header className="header">
        <div>
          <h1>Interviewr</h1>
          <p className="subtitle">Live Collaborative Technical Interview Rooms</p>
        </div>
        <div className="health-strip">
          {probes.map((probe) => (
            <span key={probe.name} className={`badge ${probe.ok ? 'badge-ok' : 'badge-err'}`}>
              {probe.name}: {probe.label}
            </span>
          ))}
          <Link className="btn-link btn-secondary" to="/ops">
            Ops Dashboard
          </Link>
        </div>
      </header>

      <div className="grid-two">
        <section className="card">
          <h2>Create Interview Room</h2>
          <p className="muted">
            Generates isolated interviewer and candidate tokens stored in MongoDB.
          </p>

          <form className="stack" onSubmit={(e) => void handleCreateRoom(e)}>
            <label className="field">
              <span>Initial Language</span>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value as RoomLanguage)}
              >
                <option value="javascript">JavaScript</option>
                <option value="python">Python</option>
              </select>
            </label>

            {accessCodeRequired && (
              <label className="field">
                <span>Access Code</span>
                <input
                  type="password"
                  placeholder="Enter demo access code"
                  value={accessCode}
                  onChange={(e) => setAccessCode(e.target.value)}
                  required
                />
              </label>
            )}

            <button type="submit" disabled={creating}>
              {creating ? 'Creating...' : 'Create Room'}
            </button>
          </form>

          {error && <p className="error-text">{error}</p>}
        </section>

        <section className="card">
          <h2>Join Existing Room</h2>
          <p className="muted">Paste a room ID and role token to enter directly.</p>

          <form className="stack" onSubmit={handleJoinSubmit}>
            <label className="field">
              <span>Room ID</span>
              <input
                type="text"
                placeholder="e.g. aB3dE9xY"
                value={joinRoomId}
                onChange={(e) => setJoinRoomId(e.target.value)}
                required
              />
            </label>

            <label className="field">
              <span>Access Token</span>
              <input
                type="text"
                placeholder="Paste interviewer or candidate token"
                value={joinToken}
                onChange={(e) => setJoinToken(e.target.value)}
                required
              />
            </label>

            <button type="submit" className="btn-secondary">
              Join Room
            </button>
          </form>
        </section>
      </div>

      {createdRoom && (
        <section className="card created-card">
          <div className="card-header">
            <h2>Room Ready: {createdRoom.roomId}</h2>
            <span className="badge badge-ok">{createdRoom.language}</span>
          </div>
          <p className="muted">
            Open the Interviewer link in one browser and the Candidate link in another to edit live.
          </p>

          <div className="link-list">
            {(
              [
                ['Interviewer', createdRoom.interviewerToken],
                ['Candidate', createdRoom.candidateToken],
              ] as const
            ).map(([label, token]) => {
              const path = buildJoinPath(createdRoom.roomId, token);
              return (
                <div key={label} className="link-row">
                  <div className="link-info">
                    <strong>{label}</strong>
                    <code className="url-preview">
                      {window.location.origin}
                      {path}
                    </code>
                  </div>
                  <div className="link-actions">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => void copyLink(label, path)}
                    >
                      {copiedRole === label ? 'Copied' : 'Copy'}
                    </button>
                    <Link className="btn-link" to={path}>
                      Open
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </main>
  );
}
