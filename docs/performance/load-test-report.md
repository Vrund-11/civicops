# CivicOps — Measured Performance & Benchmark Report

This report records **only directly observed measurements** from automated runs. Full local 50,000-row / 500-VU / 500-SSE targets remain unmeasured locally while Docker Desktop is offline; CI baseline runs below used 5,000 seeded performance reports plus seeded operational records on GitHub Actions `ubuntu-latest`.

## 1. Environment & Methodology

- **Date (UTC):** `2026-12-22T17:02:43Z`
- **Git SHA / CI Run:** `28f813d` (`chore/m6-perf-a11y`, GitHub Actions Run [`51116749353`](https://github.com/Vrund-11/civicops/actions/runs/51116749353/job/157851384085))
- **Runner Environment:** GitHub Actions `ubuntu-latest` (PostgreSQL `16-alpine`, Redis `7-alpine`, Chainguard MinIO, Node.js `v24`, `grafana/k6`)
- **Dataset:** `17` base seeded operational reports + `5,000` synthetic reports via `PERF_SEED_REPORTS=5000 pnpm db:seed:perf` across `5` organisations
- **Configuration note:** Dedicated k6 benchmark server ran on `:3001` with `RATE_LIMIT_MAX_GLOBAL=20000` (default production/API rate limit `300/min` remains unchanged) and `AI_ENABLED=false`.

## 2. Measured `k6` Results

### `infra/k6/smoke.js` (5 VUs, 10s, `health` + `GET /reports?limit=20` + `GET /dashboard/summary`)

| Metric | Observed Value | Threshold | Result |
|---|---|---|---|
| Total HTTP requests | `694` (`67.96 req/s`) | — | Measured |
| Failed requests | `0.00%` (`0 / 694`) | `< 1%` | PASS |
| Checks succeeded | `100.00%` (`694 / 694`) | `100%` | PASS |
| `http_req_duration` avg / med / p90 / p95 / max | `5.59 ms` / `2.18 ms` / `10.84 ms` / `13.15 ms` / `138.71 ms` | `p(95) < 500 ms` | PASS |

### `infra/k6/assign-contention.js` (20 concurrent VUs hammering 1 `triaged` report)

| Metric | Observed Value | Expected / Threshold | Result |
|---|---|---|---|
| Checks (`expected 201 or 409, zero 5xx`) | `100.00%` (`21 / 21`) | `100%` | PASS |
| Concurrent assign outcomes | `1` succeeded (`201`), `19` returned `409` (`0` `5xx`) | Exactly 1 winner | PASS |
| Contention throughput | `110.76 req/s` (`23` total reqs incl. setup) | — | Measured |
| `http_req_duration` avg / p95 / max | `95.08 ms` / `117.15 ms` / `119.48 ms` | `p(95) < 500 ms` | PASS |

## 3. Measured `EXPLAIN (ANALYZE, BUFFERS)` Plans (5,000+ reports)

| Query | Plan Node / Index Used | Execution Time |
|---|---|---|
| 1. Officer triage cursor list | `Index Scan using idx_reports_org_category_status` | `1.606 ms` |
| 2. Geo bbox + FTS duplicate candidate scan | `Index Scan using idx_reports_org_category_status` | `5.830 ms` |
| 3. SLA overdue cron scan | `Index Scan using idx_reports_org_sla_open` | `0.181 ms` |
| 4. Dashboard open counts by category | Aggregate over `reports` | `4.154 ms` |
| 5. Worker active workload count | `Bitmap Index Scan` on `idx_assignments_org_worker_status` & `uq_assignments_one_active_per_report` | `1.062 ms` |

## 4. Remaining Unmeasured Scale Targets

The following playbook targets have **not** yet been benchmarked (scripts exist in `infra/k6/read-heavy.js` and `apps/api/src/db/seed-perf.ts` for local Docker execution):
- Full `50,000`-row seeded dataset local benchmark
- `500` VU sustained read-heavy ramp (`100–300 RPS`)
- `500` concurrent SSE connections
- Worker `100 jobs/min` burst + SIGKILL crash recovery drill
