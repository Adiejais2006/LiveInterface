# Benchmark Results

Measured on **2026-12-11T19:58:27.778Z**

## Hardware & Environment

- **CPU**: 13th Gen Intel(R) Core(TM) i5-13450HX (16 logical cores)
- **RAM**: 23.7 GB
- **OS**: win32 10.0.26200 (x64)
- **Node.js**: v24.17.0
- **Concurrency per worker**: 2
- **Submissions per run**: 1000

## Submission Scaling (1,000-Submission Burst)

| Workers | Total Concurrency | Throughput (jobs/s) | p50 (ms)  | p95 (ms)  | p99 (ms)  | Failure Rate | Peak Queue Depth |
| ------- | ----------------- | ------------------- | --------- | --------- | --------- | ------------ | ---------------- |
| 1       | 2                 | 3.74                | 186086.07 | 258335.32 | 265176.8  | 0%           | 1560             |
| 2       | 4                 | 6.51                | 76014.96  | 145335.43 | 151524.17 | 0%           | 994              |
| 4       | 8                 | 8.85                | 56800.66  | 105547.28 | 109881.84 | 0%           | 970              |
| 8       | 16                | 10.17               | 47977.25  | 91847.01  | 95385.63  | 0%           | 964              |

## Live Collab Latency (Idle vs. Under 1,000-Submission Burst)

| Workers | Idle p50 (ms) | Idle p95 (ms) | Idle max (ms) | Burst p50 (ms) | Burst p95 (ms) | Burst max (ms) | Burst Samples |
| ------- | ------------- | ------------- | ------------- | -------------- | -------------- | -------------- | ------------- |
| 1       | 0.08          | 0.58          | 2.42          | 0.36           | 0.73           | 5.38           | 2513          |
| 2       | 0.07          | 0.37          | 0.55          | 0.39           | 0.86           | 3.54           | 1448          |
| 4       | 0.03          | 0.2           | 0.33          | 0.39           | 1.02           | 4.15           | 1071          |
| 8       | 0.11          | 0.43          | 0.59          | 0.38           | 0.92           | 3.34           | 934           |
