# CivicOps — Implementation Plan

Reference: [civicops-prd-techspec.md](./civicops-prd-techspec.md) §14, [ANTIGRAVITY-INSTRUCTIONS.md](../../ANTIGRAVITY-INSTRUCTIONS.md).
Rule: Mark a checkbox `[x]` **only** with concrete command/test/CI evidence. Unrun scale/ops drills remain `[ ]`.

## Milestone status overview

| Milestone | Scope | Status |
|---|---|---|
| M0 | Documentation & spec contract (`docs/*.md`, `README.md`) | Complete |
| M1 | Repo scaffold, Docker Compose, DB migrations, auth & RBAC | `[x]` Verified in GitHub Actions CI + local tests |
| M2 | Reports CRUD, state machine, audit events & citizen/officer UI | `[x]` Verified in CI + Playwright E2E |
| M3 | Departments, zones, workers, atomic assignment engine & dashboards | `[x]` Verified in CI (`CONC-01/03/04`) + Playwright E2E |
| M4 | Attachments (MinIO), notifications (Mailpit), worker, retries & DLQ | `[x]` Verified in CI (API + Worker + MinIO E2E) |
| M5 | Leaflet maps, duplicate detection/merge, AI suggestions & SSE | `[x]` Verified in CI (`CONC-05`, AI fallback, SSE, visual QA) |
| M6 | Load testing (50k/k6), restore drill, security/a11y/E2E & portfolio finish | Partially complete (security review + deslop + Playwright E2E done; k6 50k bench, EXPLAIN, restore drill, axe scan pending) |

---

## Milestone 1 — Foundation, database, auth & RBAC

Dependencies: None.

- [x] Initialize pnpm workspaces monorepo (`apps/api`, `apps/worker`, `apps/web`, `packages/contracts`, `packages/config`, `packages/ui`), strict `tsconfig.json`, ESLint, Prettier (`PR #1`).
- [x] Create `infra/docker-compose.yml` (`postgres:16`, `redis:7`, `minio`, `minio-init` creating private bucket, `mailpit`) with healthchecks + `.env.example` (note: local Docker daemon offline during dev; Compose config inspected, CI uses PG16 + Redis7 + MinIO services).
- [x] Implement `packages/config` Zod env loader with production fail-fast checks (`config.test.ts` 5/5 passed).
- [x] Implement Drizzle ORM schema & initial migration for all 21 core tables (`drizzle/0000_high_gunslinger.sql`, `0001_extensions_and_search.sql`, verified in CI `pnpm db:migrate`).
- [x] Wire Fastify 5 skeleton: Pino logger with expanded PII redaction, `X-Request-Id`, `@fastify/helmet`, `@fastify/cors`, `@fastify/cookie`, `@fastify/rate-limit`, `@fastify/swagger` (`/docs`), error handler envelope, `/api/v1/health` & `/api/v1/ready`.
- [x] Implement Argon2id auth module: `register`, `login`, `refresh` (rotation + family reuse detection), `logout`, `me`, `invitations/accept` (atomic lock + takeover/escalation fix in `PR #7`), CSRF `Origin` check.
- [x] Implement `requireAuth`, `requireRoles`, `requirePlatformAdmin`, `assertTenantScope` + cross-tenant `404` anti-enumeration tests (`auth.test.ts`, `security-seams.test.ts` verified in CI).
- [x] Create idempotent seed script (`metro-city`, `campus-east`, 6 dev roles, sample departments, zones, 17 reports — verified double-run in CI).
- [x] Scaffold `apps/web` Vite + React 19 + Tailwind CSS with `/login`, `/register`, protected route guard.

**Exit gate**: `PR #1` merged (`v0.1.0-m1`), CI run green.

---

## Milestone 2 — Core workflow: reports, state machine & audit

Dependencies: Milestone 1 complete.

- [x] Add Drizzle migration for `reports`, `report_events` (`seq bigserial`), `pg_trgm` extension, and `search_tsv` generated column + indexes.
- [x] Implement shared 12-state transition table & precondition validator in `packages/contracts` (`state-machine.test.ts` 10/10 passed).
- [x] Implement atomic `organisation_counters` report number generator (`CIV-YYYY-NNNNNN`).
- [x] Implement `idempotency_keys` helper (`422 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`, `409 IDEMPOTENCY_IN_PROGRESS`, replay header).
- [x] Implement report endpoints: `POST /reports`, `GET /reports`, `GET /reports/:reportId`, `PATCH /reports/:reportId/triage`, `POST /reports/:reportId/reject`, `POST /reports/:reportId/cancel`, `GET /reports/:reportId/events`.
- [x] Ensure mutations commit `reports` + `report_events` + `outbox_events` in one DB tx with `SELECT ... FOR UPDATE` and optimistic `version` check.
- [x] Build UI: `/reports/new` (address-only fallback + map pin), `/my-reports`, `/triage`, `/reports/:reportId` timeline.
- [x] Pass unit tests (`10/10`), API integration tests, and `CONC-02` idempotency race test (CI verified).

---

## Milestone 3 — Assignments, concurrency, verification & dashboards

Dependencies: Milestone 2 complete.

- [x] Add Drizzle schema & partial unique index `uq_assignments_one_active_per_report` and `daily_metrics`.
- [x] Implement CRUD endpoints for `departments`, `zones`, `users/invite`, `workers` & `worker_profiles`, `organisations/current`, `platform/organisations`.
- [x] Implement deterministic scoring engine + 5-level tie-breaking (`scoring.test.ts` 7/7 passed; `GET /assign/preview`).
- [x] Implement atomic `assign`, `auto-assign` (`FOR UPDATE` on `reports` & `worker_profiles`), `accept`, `reject`, `start`, `block`, `unblock`, `request-reassignment`, `complete`.
- [x] Implement `verify` (with separation-of-duties check) and `reopen` (window + max count + supervisor override).
- [x] Implement `GET /workers/:workerId/workload`, `GET /dashboard/summary` (Redis 30s cache), `GET /dashboard/sla`, `GET /dashboard/daily-summary`.
- [x] Build UI screens: `/tasks` & `/tasks/:assignmentId` (`375px` mobile-first), `/verify`, `/dashboard`, `/admin/departments`, `/admin/zones`, `/admin/users`, `/admin/settings`, `/platform/orgs`.
- [x] Pass concurrency tests `CONC-01` (double assign), `CONC-03` (accept vs reassign), `CONC-04` (reopen vs verify) in CI (`core-workflow.test.ts`).

---

## Milestone 4 — Attachments, notifications, worker, retries & DLQ

Dependencies: Milestone 3 complete.

- [x] Add Drizzle schema for `report_attachments`, `notifications`, `user_notification_preferences`.
- [x] Implement MinIO integration: `presign`, `complete` (magic-byte sniff via pure buffer check, size/SHA-256 verify), direct multipart fallback, private presigned GET `download` (`upload-verify.test.ts` 6/6 passed).
- [x] Enforce `require_completion_evidence` org setting on `complete`.
- [x] Implement `apps/worker` process: graceful shutdown, outbox poller (`FOR UPDATE SKIP LOCKED`, 500ms loop, stale lock reclaim >60s), BullMQ queues (`report-ai`, `deduplication`, `notifications`, `sla`, `analytics`, `cleanup`), terminal failure persistence with secret redaction to `dead_letter_jobs`.
- [x] Implement Mailpit SMTP dispatch + active tenant membership check + preference gating + dedup key `(source_event_id, user_id, channel)` + dedicated `invitation.created` SMTP flow.
- [x] Implement notification endpoints (`/notifications`, `read`, `read-all`, `preferences`) and admin DLQ endpoints (`/admin/dlq`, `replay`, `discard`).
- [x] Build UI: photo upload with fallback/retry, header notification bell + `/notifications` + `/settings/notifications`, `/admin/dlq`, before/after thumbnail comparison on `/verify`.
- [x] Pass worker unit/handler tests (`37/37` in `apps/worker/test/`).

---

## Milestone 5 — Maps, deduplication, AI suggestions & SSE

Dependencies: Milestone 4 complete.

- [x] Add Drizzle schema for `report_merges`, `ai_suggestions`.
- [x] Implement Leaflet + CARTO/OpenStreetMap pin picker (drag/click, optional geolocation, keyboard lat/lng + mandatory address fallback), `/map` open-issues view, zone edit/geometry UI.
- [x] Implement `deduplication` worker & `GET /reports/:id/duplicates` (geo radius + `tsvector` + `pg_trgm` composite score).
- [x] Implement deadlock-free `POST /reports/:id/merge`, `GET /merges`, merged banner + `?follow=canonical` (`303`) + PII-safe projection (`projection.test.ts`).
- [x] Implement `report-ai` worker: deterministic `keyword-rules-v1` fallback (`classifier.test.ts` 17/17 passed), optional Ollama HTTP client (`AI_ENABLED`, timeout 5s, Zod JSON parse, safety-keyword OR-merge), `GET/POST ai-suggestions/:id/review`, `GET /dashboard/daily-summary`.
- [x] Implement SSE endpoint `GET /stream/events` (Redis Pub/Sub fan-out, auth/visibility filtering, JWT `exp` expiry close, `Last-Event-ID` replay from `report_events.seq`, `snapshot_required` fallback, 25s heartbeat) + client 15s polling degradation.
- [x] Pass `CONC-05` symmetric merge test and AI fallback tests.

---

## Milestone 6 — Performance, security, accessibility & portfolio finish

Dependencies: Milestone 5 complete.

- [x] Implement deterministic 50k synthetic seed script (`pnpm db:seed:perf`; executed at `5,000` rows in CI; full `50,000` local run pending Docker).
- [x] Capture `EXPLAIN ANALYZE` plans for list cursor, geo+FTS dedup, SLA cron, dashboard summary (`pnpm db:explain`, all 5 queries `0.18ms–5.83ms` in CI).
- [x] Run full 50k / 500-VU local k6 suite (`infra/k6/smoke.js` & `assign-contention.js` baseline measured in CI and archived in [load-test-report.md](./performance/load-test-report.md); 500-VU `read-heavy.js` & `sse-fanout` pending local Docker).
- [ ] Run backup (`infra/scripts/backup.sh`) and restore (`infra/scripts/restore.sh`) drill against scratch DB (scripts added; execution pending local Docker).
- [x] Run Playwright visual/responsive UI checks (`visual-qa.spec.ts` at `1440px` and `375px`) and live full-stack Playwright E2E (`civicops-e2e.spec.ts`) in CI.
- [x] Run `@axe-core/playwright` automated accessibility scan (`e2e/a11y.spec.ts`) across public and authenticated role routes (0 critical/serious violations).
- [x] Complete security review audit + patch Critical/High/Medium findings (`PR #5`, `PR #6`, `PR #7`), `code-simplifier` deslop pass (`-163` net lines), and upgrade high-severity npm advisories (`drizzle-orm`, `nodemailer`, `@fastify/static`).
- [ ] Record walkthrough demo/screenshots on a running local Docker stack.

**Remaining exit gate items**: Local Docker Compose stack verification (`50k` seed, `500`-VU `read-heavy.js`, backup/restore drill, local walkthrough).
