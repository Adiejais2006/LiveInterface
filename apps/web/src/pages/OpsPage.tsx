import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { OpsMetrics } from '@interviewr/shared';
import { API_URL } from '../config';

export function OpsPage() {
  const [metrics, setMetrics] = useState<OpsMetrics | null>(null);
  const [samples, setSamples] = useState<OpsMetrics[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);

  const loadMetrics = useCallback(async () => {
    try {
      const res = await fetch(`${API_URL}/ops/metrics`);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as OpsMetrics;
      setMetrics(data);
      setSamples((prev) => [data, ...prev].slice(0, 15));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load metrics');
    }
  }, []);

  useEffect(() => {
    void loadMetrics();
    if (paused) return;
    const timer = setInterval(() => {
      void loadMetrics();
    }, 2000);
    return () => clearInterval(timer);
  }, [loadMetrics, paused]);

  return (
    <main className="container">
      <header className="header">
        <div>
          <h1>Ops Dashboard</h1>
          <p className="subtitle">Live queue depth, active workers, throughput, and latency</p>
        </div>
        <div className="toolbar-group">
          <button type="button" className="btn-secondary" onClick={() => setPaused((p) => !p)}>
            {paused ? 'Resume Polling' : 'Pause Polling'}
          </button>
          <button type="button" onClick={() => void loadMetrics()}>
            Refresh
          </button>
          <Link className="btn-link btn-secondary" to="/">
            Rooms
          </Link>
        </div>
      </header>

      {error && <p className="error-text">Metrics error: {error}</p>}

      {metrics && (
        <section className="ops-grid" aria-label="Operational metrics">
          <div className="card metric-card">
            <span className="muted">Queue Depth</span>
            <strong className="metric-value">{metrics.queueDepth}</strong>
            <span className="muted">{metrics.activeJobs} active job(s)</span>
          </div>

          <div className="card metric-card">
            <span className="muted">Active Workers</span>
            <strong className="metric-value">{metrics.activeWorkers}</strong>
            <span className="muted">heartbeats in last 15s</span>
          </div>

          <div className="card metric-card">
            <span className="muted">Throughput</span>
            <strong className="metric-value">{metrics.jobsPerMin}</strong>
            <span className="muted">jobs / min (60s window)</span>
          </div>

          <div className="card metric-card">
            <span className="muted">End-to-End Latency</span>
            <strong className="metric-value">{metrics.avgEndToEndLatencyMs} ms</strong>
            <span className="muted">
              p95: {metrics.p95EndToEndLatencyMs} ms · exec avg: {metrics.avgExecutionMs} ms
            </span>
          </div>
        </section>
      )}

      <section className="card created-card">
        <div className="card-header">
          <h2>Recent Samples (2s interval)</h2>
          {metrics && (
            <span className="muted">
              Last 60s: {metrics.recentCompletedCount} done · {metrics.recentFailedCount} failed
            </span>
          )}
        </div>

        {samples.length === 0 ? (
          <p className="muted">Waiting for samples...</p>
        ) : (
          <div className="ops-table-wrap">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Queue Depth</th>
                  <th>Active Jobs</th>
                  <th>Workers</th>
                  <th>Jobs / min</th>
                  <th>Avg Latency</th>
                  <th>p95 Latency</th>
                </tr>
              </thead>
              <tbody>
                {samples.map((sample) => (
                  <tr key={sample.timestamp}>
                    <td>{new Date(sample.timestamp).toLocaleTimeString()}</td>
                    <td>{sample.queueDepth}</td>
                    <td>{sample.activeJobs}</td>
                    <td>{sample.activeWorkers}</td>
                    <td>{sample.jobsPerMin}</td>
                    <td>{sample.avgEndToEndLatencyMs} ms</td>
                    <td>{sample.p95EndToEndLatencyMs} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
