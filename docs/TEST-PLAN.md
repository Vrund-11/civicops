# CivicOps — Test Plan

Reference: [civicops-prd-techspec.md](./civicops-prd-techspec.md), [PRD.md](./PRD.md), [DATA-MODEL.md](./DATA-MODEL.md), [API-CONTRACT.md](./API-CONTRACT.md).
Status: **Planned only — zero tests written or executed yet.**

## 1. Test layers & tooling

| Layer | Tooling | Environment | Target focus |
|---|---|---|---|
| Unit | Vitest | Pure Node.js (no DB) | State machine matrix, scoring formula & tie-breaks, keyword rules AI fallback, Zod schemas, cursor codec, Haversine/bbox math, canonical JSON hash |
| Integration | Vitest | Isolated test PostgreSQL 16 + Redis 7 + MinIO (Docker Compose test profile) | Transactions, constraints, partial unique index, outbox atomicity, refresh rotation, merge deadlocks, FTS/trigram dedup |
| API & RBAC | Vitest + Supertest | Full Fastify app wired to test DB/Redis | All `/api/v1` contracts, status codes, error envelopes, RBAC + dept/zone scoping, tenant isolation |
| Concurrency | Vitest + `Promise.allSettled` | Real Postgres pool (`max >= 10`) | Exclusive assignment races, idempotency races, accept-vs-reassign, reopen-vs-verify, symmetric merge |
| Worker & DLQ | Vitest | Test Redis + BullMQ + mock/killed Ollama/SMTP | Retry backoff, idempotent re-execution, `dead_letter_jobs` capture, replay API, crash lock recovery |
| E2E + Visual/a11y | Playwright + `@axe-core/playwright` | Full stack via Docker Compose + Chromium | Role journeys, SSE live updates, offline upload queue, `375px` mobile worker, WCAG 2.1 AA |
| Load / Perf | k6 (`grafana/k6`) | Local Compose + 50k seeded records | See [PERFORMANCE.md](./PERFORMANCE.md) |

## 2. Unit test matrix

- State machine: iterate all `12 x 12` `(from, to)` pairs × 6 roles; assert allowed transitions pass preconditions and disallowed pairs throw `INVALID_TRANSITION` (`409`).
- Reopen policy: verify `verified_at + reopen_window_days` boundary (minute before allowed, minute after `422 REOPEN_WINDOW_EXPIRED`), `max_reopens` cap, supervisor override allowed with reason.
- Assignment scoring engine: exact point math for dept match, same zone vs Haversine 0/5/10/20/25 km vs missing coords, workload ratio, required skill (hard gate on critical/safety-critical), SLA urgency fit, org bonus, `auto_assign_min_score` cutoff, and all 5 tie-breaker levels including UUID lexical determinism.
- Keyword-rules fallback: test each category, safety keyword OR-override over Ollama output, empty/ambiguous description confidence cap.
- Cursor codec: round-trip encode/decode, invalid base64/schema rejection (`INVALID_CURSOR`).
- Idempotency hash: key-order invariance (`{a:1,b:2}` === `{b:2,a:1}`), mutation changes hash.
- Zone containment: point inside/outside polygon, on boundary, bbox prefilter accuracy.

## 3. Integration & database invariant tests

- `uq_assignments_one_active_per_report`: direct SQL insert of 2nd `assigned`/`accepted`/`in_progress` row for same `report_id` raises `23505`. Inserting new row after prior is `rejected`/`reassigned`/`cancelled` succeeds.
- `organisation_counters`: 50 parallel increments yield 50 unique contiguous `CIV-YYYY-NNNNNN` values.
- Transactional outbox: forced failure before `COMMIT` rolls back BOTH `reports` and `outbox_events` (zero orphan events).
- Refresh rotation: rotated token works once; replaying old token returns `401` and revokes entire `family_id` (even latest valid token fails afterward).
- Dedup SQL: 150m radius + `tsvector` + `pg_trgm` ranks identical streetlight description higher than unrelated pothole 2km away; excludes terminal/already-merged/cross-org reports.
- Canonical merge: rejects self-merge, merge into already-merged report (cycle guard), terminal source, cross-tenant ID; cancels active source assignment; writes `report_merges` + `report_events` on both reports.
- Drizzle migration smoke: fresh empty DB runs `db:migrate` cleanly up to head; re-running is a no-op; `db:seed` runs twice idempotently.

## 4. API RBAC & multi-tenant isolation tests

- **Cross-tenant (`campus-east` user → `metro-city` IDs)**: assert `404 NOT_FOUND` on `GET/PATCH/POST` for reports, events, attachments, downloads, assignments, departments, zones, workers, merges, AI suggestions, DLQ jobs. Assert `GET /reports` returns only caller's org rows.
- **Role matrix**:
  - Citizen cannot triage/assign/verify/read internal notes/read other citizen's PII (`403` or projected `null`).
  - Citizen public feed: when `public_report_feed_enabled=false`, other citizen's report → `404`. When `true`, coordinates rounded to 3 decimals and `reporter`/`email`/`phone` stripped.
  - Officer in Dept A cannot triage/assign Dept B report (`403`).
  - Officer with `zone_id=NORTH` cannot mutate `SOUTH` report (`403`).
  - Worker cannot view unassigned dept report (`404`) or see reporter PII (`null`).
  - Officer cannot call `verify` (`403`).
  - Supervisor who also holds worker assignment (separation of duties) cannot verify own completed task (`403`).
  - Officer cannot cancel `safety_critical=true` report (`403`); supervisor/admin can.
- **Security & upload validation**:
  - Missing/mismatched `Origin` header on cookie-authenticated `POST` → `403 CSRF_ORIGIN_MISMATCH`.
  - Upload SVG renamed to `photo.png` with `Content-Type: image/png` → rejected by magic-byte sniff (`415`), object deleted from MinIO.
  - Upload >10 MB → `413`.
  - Presigned GET fails/403 on raw bucket URL without signature (confirms private bucket).
  - Pino log capture during login/register/report submit contains zero plaintext passwords, cookies, tokens, emails, or phones.
  - Auth rate limit triggers `429` after 10 login attempts/min from same IP.

## 5. Mandatory concurrency & race tests (spec §12)

Run against real PostgreSQL with parallel HTTP requests (`Promise.allSettled`):

| Test ID | Scenario | Concurrent requests | Expected outcome |
|---|---|---|---|
| `CONC-01` | Double assign (2 officers assign same `triaged` report to workers W1 & W2) | 10 parallel `POST /reports/:id/assign` (unique keys) | Exactly **1** `201`, **9** `409 ASSIGNMENT_CONFLICT`. DB has exactly **1** active row in `assignments`. |
| `CONC-02` | Duplicate report submission with same `Idempotency-Key` | 10 parallel `POST /reports` (identical key & body) | DB has **1** `reports` row; responses are `201` (or transient `409 IDEMPOTENCY_IN_PROGRESS` retrying to replayed `201`) with identical `reportNumber`. Follow-up with same key + altered description → **`422 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`**. |
| `CONC-03` | Worker `accept` vs Officer `reassign` on same `assigned` report | `POST /assignments/:a/accept` + `POST /reports/:id/assign` | Exactly **1** succeeds (`200`/`201`), loser gets `409 ASSIGNMENT_CONFLICT`. Status & active assignment row match winning action (never `accepted` with a second worker). |
| `CONC-04` | Citizen `reopen` vs Supervisor `verify` (and double-verify / double-reopen) | Concurrent `POST /reopen` & `POST /verify` | `FOR UPDATE` + `version` serializes both; **1** succeeds, loser gets `409 VERSION_CONFLICT` or `409 INVALID_TRANSITION`. `reopen_count` increments at most once per reopen. |
| `CONC-05` | Cross-merge race (`A -> B` and `B -> A` simultaneously) | 2 parallel `POST /merge` | Deterministic `ORDER BY id ASC` lock prevents PG deadlock (`40P01`); **1** succeeds, **1** returns `409 ALREADY_MERGED`. |

## 6. Worker, retry, replay & DLQ tests

- Repeated execution: invoke `report-ai`, `deduplication`, `notifications`, `sla`, `analytics`, `cleanup` handlers twice with same job payload → verify zero duplicate `ai_suggestions`, `notifications`, escalations, or `daily_metrics` drift.
- AI fallback: point `OLLAMA_BASE_URL` to closed port / hanging mock (>5s) with `AI_ENABLED=true` → job completes cleanly with `source='keyword_rules'`, `model_name='keyword-rules-v1'`.
- DLQ flow: stop SMTP mock → `notifications` job fails 5 attempts → lands in `dead_letter_jobs(status='open')` → restart SMTP mock → `POST /admin/dlq/:id/replay` → email delivered, DLQ row marked `replayed`.
- Worker crash recovery: leave `outbox_events` row `status='processing'` with `locked_at = now() - interval '2 minutes'` → start worker → poller reclaims and publishes row without manual DB edits.
- SSE reconnect: disconnect client, generate 3 report events, reconnect with `Last-Event-ID` → receives missed 3 events in order. Send stale/invalid `Last-Event-ID` → receives `event: snapshot_required`.

## 7. Playwright E2E & accessibility tests

- `E2E-01` Full happy path (spec §15): Citizen submits streetlight report + pin + photo → Officer sees AI/rule suggestion, triages, auto-assigns → Field worker (viewport `375x812`) accepts, starts, uploads completion photo, completes → Supervisor verifies → Citizen sees full SSE timeline → Dashboard reflects resolved/verified metrics.
- `E2E-02` Duplicate merge: Citizen submits second nearby report → Officer sees duplicate candidate, merges → Source page shows canonical banner linking to active report.
- `E2E-03` Verification send-back & citizen reopen: Supervisor rejects fix with reason → Worker re-submits → Supervisor verifies → Citizen reopens within window.
- `E2E-04` Fallback address + offline upload: Block OSM tile host & MinIO temporarily → Citizen submits report using address-only fallback → photo stays queued locally with Retry button → restore MinIO → retry succeeds.
- `E2E-05` Accessibility (`@axe-core/playwright`): Scan `/login`, `/reports/new`, `/my-reports`, `/triage`, `/tasks`, `/verify`, `/dashboard` → **0 critical, 0 serious** violations.

## 8. Exact planned test commands (not yet runnable)

```bash
npm run typecheck
npm run lint
npm run test:unit                    # vitest run --project unit
npm run test:integration             # vitest run --project integration (requires test PG/Redis/MinIO)
npm run test:api                     # vitest run --project api
npm run test:concurrency             # vitest run --project concurrency
npm run test:worker                  # vitest run --project worker
npm run test:e2e                     # playwright test (includes axe-core specs)
docker run --rm -i --network host grafana/k6 run - < infra/k6/smoke.js
```
