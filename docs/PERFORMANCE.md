# CivicOps — Performance Plan and Benchmark Spec

Reference: [00-build-playbook.md](../../00-build-playbook.md), [ARCHITECTURE.md](./ARCHITECTURE.md), [DATA-MODEL.md](./DATA-MODEL.md).

> **HONEST STATUS: CI smoke & contention baselines (5,000 perf rows) measured in [load-test-report.md](./performance/load-test-report.md); full 50,000-row / 500-VU / 500-SSE targets below remain UNMEASURED.**
> Do NOT cite unmeasured targets below as achieved results. See [load-test-report.md](./performance/load-test-report.md) for exact observed CI numbers (`smoke.js`: `67.96 req/s`, `p95=13.15ms`, `0%` errors; `assign-contention.js`: `21/21` checks, `1` winner + `19` `409`s).

## 1. Portfolio validation targets (UNMEASURED)

| Metric | Target (UNMEASURED) | Actual measured | Status |
|---|---|---|---|
| Seeded domain records (`reports`) | 50,000 rows | — | Unmeasured |
| Concurrent virtual users (k6 VUs) | 500 VUs | — | Unmeasured |
| Read-heavy throughput (`GET /reports`, `/reports/:id`, `/dashboard/summary`) | 100–300 RPS | — | Unmeasured |
| Concurrent real-time SSE connections | 500 open streams | — | Unmeasured |
| Background jobs throughput (`apps/worker`) | 100 jobs / min | — | Unmeasured |
| API latency p95 (normal reads/writes, excl. uploads/AI) | `< 500 ms` | — | Unmeasured |
| API latency p99 (reads) | `< 1,000 ms` | — | Unmeasured |
| Error rate under steady load (excl. intentional `409` contention test) | `< 1%` | — | Unmeasured |
| Duplicate active assignments under contention test | `0` | — | Unmeasured |
| Worker crash recovery (outbox drain after SIGKILL restart) | No lost events | — | Unmeasured |

## 2. Synthetic dataset specification (`npm run db:seed:perf`)

Deterministic PRNG seed so runs are reproducible:
- Organisations: 5 total (1 primary `metro-city` with 45,000 reports; 4 smaller orgs with 1,250 each = 50,000 reports).
- Users: ~2,000 citizens, 200 field workers (across 10 departments, 25 zones), 30 officers, 10 supervisors, 5 org admins.
- Report distribution (spanning trailing 180 days):
  - Status: 25% active (`submitted`/`triaged`/`assigned`/`accepted`/`in_progress`/`blocked`/`reassignment_requested`), 10% `resolved_pending_verification`, 55% `verified`, 5% `reopened`/`rejected`, 5% `cancelled`/merged.
  - Coordinates: clustered within realistic city bounding box so geo-radius duplicate queries exercise real density (not empty results).
  - `report_events`: ~4–6 events/report (~250,000 audit rows).
  - `assignments`: ~35,000 historical + active rows.

## 3. Reproducible k6 scenarios (planned under `infra/k6/`)

Run via Docker so no global k6 install required:

```bash
# Smoke baseline (quick sanity: 5 VUs, 30s)
docker run --rm --network host -v "$PWD/infra/k6:/scripts" grafana/k6 run \
  --env BASE_URL=http://localhost:3000 /scripts/smoke.js

# Read-heavy load (ramp 0 -> 200 -> 500 VUs, 5m; outputs JSON summary)
docker run --rm --network host -v "$PWD/infra/k6:/scripts" -v "$PWD/docs/performance:/out" grafana/k6 run \
  --env BASE_URL=http://localhost:3000 \
  --summary-export=/out/read-heavy-summary.json \
  /scripts/read-heavy.js
```

| Script | Workload mix | Duration | Key thresholds |
|---|---|---|---|
| `smoke.js` | Health, login, list, detail, create (with unique `Idempotency-Key`) | 30s, 5 VUs | 0% unexpected errors, p95 < 500ms |
| `read-heavy.js` | 50% `GET /reports` (filtered + cursor), 30% `GET /reports/:id`, 20% `GET /dashboard/summary` (cached + uncached comparison) | 5m, ramp to 500 VUs | p95 < 500ms, err < 1% |
| `mixed-rw.js` | 70% reads, 15% `POST /reports`, 10% triage/status transitions, 5% auto-assign | 5m, 100–250 VUs | p95 < 500ms, 0 duplicate active assignments |
| `assign-contention.js` | 50 VUs hammering same 10 `triaged` reports simultaneously | 30s | Exactly 10 successful assigns (rest `409`), 0 `5xx`, DB invariant count = 10 |
| `sse-fanout.js` | 500 concurrent `GET /stream/events` streams + 10 report updates/sec | 2m | Stable RSS, reconnect replay works, p95 event delivery < 2s |
| `worker-drain.js` | Burst enqueue 500 outbox rows, SIGKILL worker mid-drain, restart | Until drained | 100% drained, 0 duplicate side effects, measured jobs/min |

Note on auth in k6: pre-authenticate a pool of seeded demo users during `setup()` (cookie jar per VU) so Argon2id login cost doesn't distort normal API steady-state numbers; benchmark `POST /auth/login` separately.

## 4. `EXPLAIN ANALYZE` query checklist (Milestone 6)

Capture before/after plans on 50k rows (and ~250k `report_events`):
1. Officer triage list: `WHERE organisation_id=$1 AND deleted_at IS NULL AND status=$2 ORDER BY created_at DESC, id DESC LIMIT 21`.
2. Duplicate candidate scan: org + open status + 14d window + bbox + Haversine + `search_tsv` + `pg_trgm`.
3. SLA overdue cron: partial index scan `WHERE sla_escalated_at IS NULL AND due_at < now()`.
4. Dashboard summary aggregate: open counts by category/zone + avg triage/resolution times (compare uncached vs Redis 30s cache).
5. Worker workload count: `assignments WHERE organisation_id=$1 AND worker_id=$2 AND status IN ('assigned','accepted','in_progress')`.

## 5. Hardware & environment capture template

Fill out in `docs/performance/load-test-report.md` when benchmarks run:

```markdown
- Date (UTC): YYYY-MM-DDTHH:MM:SSZ
- Git SHA: <commit>
- Host OS: <Windows/Linux/macOS + version>
- CPU: <model, physical/logical cores>
- RAM: <total GB, Docker Desktop allocation GB>
- Disk: <NVMe/SSD/HDD>
- Runtimes: Node.js <ver>, PostgreSQL <ver>, Redis <ver>, k6 <ver>
- DB config overrides: shared_buffers, max_connections, DB_POOL_MAX
- AI_ENABLED: false (or model + GPU/CPU notes)
- Command(s) executed verbatim:
- Raw summary JSON link(s):
- Observed bottlenecks & limits:
- Changes applied & before/after comparison:
```

## 6. Report destination

Final measured results belong ONLY in:
`docs/performance/load-test-report.md` (not yet created — created in Milestone 6 after executing real k6 + `EXPLAIN ANALYZE` runs).
