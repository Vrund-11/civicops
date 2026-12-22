# CivicOps — Implementation Plan

Reference: [civicops-prd-techspec.md](./civicops-prd-techspec.md) §14, [ANTIGRAVITY-INSTRUCTIONS.md](../../ANTIGRAVITY-INSTRUCTIONS.md).
Rule: Mark a checkbox `[x]` **only** with concrete command/test evidence. Currently **all code tasks are unchecked (`[ ]`)**.

## Milestone status overview

| Milestone | Scope | Status |
|---|---|---|
| M0 | Documentation & spec contract (`docs/*.md`, `README.md`) | Complete (docs only — code not started) |
| M1 | Repo scaffold, Docker Compose, DB migrations, auth & RBAC | `[ ]` Not started |
| M2 | Reports CRUD, state machine, audit events & minimal citizen/officer UI | `[ ]` Not started |
| M3 | Departments, zones, workers, atomic assignment engine & dashboards | `[ ]` Not started |
| M4 | Attachments (MinIO), notifications (Mailpit), worker, retries & DLQ | `[ ]` Not started |
| M5 | Leaflet maps, duplicate detection/merge, AI suggestions & SSE | `[ ]` Not started |
| M6 | 50k seed, k6 load test, security review, a11y audit & demo handoff | `[ ]` Not started |

---

## Milestone 1 — Foundation, database, auth & RBAC

Dependencies: None.

- [ ] Initialize npm workspaces monorepo (`apps/api`, `apps/worker`, `apps/web`, `packages/contracts`, `packages/config`, `packages/ui`), strict `tsconfig.json`, ESLint, Prettier.
- [ ] Create `infra/docker-compose.yml` (`postgres:16`, `redis:7`, `minio`, `minio-init` creating private bucket, `mailpit`) with healthchecks + `.env.example`.
- [ ] Implement `packages/config` Zod env loader with production fail-fast checks (reject dev secrets, require `COOKIE_SECURE=true`).
- [ ] Implement Drizzle ORM schema & initial migration for `organisations`, `organisation_counters`, `users`, `refresh_sessions`, `memberships`, `invitations`, `departments`, `zones`, `worker_profiles`, `outbox_events`, `idempotency_keys`, `dead_letter_jobs`.
- [ ] Wire Fastify 5 skeleton: Pino logger with PII redaction, `X-Request-Id`, `@fastify/helmet`, `@fastify/cors`, `@fastify/cookie`, `@fastify/rate-limit`, `@fastify/swagger` (`/docs`), error handler envelope, `/api/v1/health` & `/api/v1/ready`.
- [ ] Implement Argon2id auth module: `register`, `login`, `refresh` (rotation + family reuse detection), `logout`, `me`, `invitations/accept`, CSRF `Origin` check.
- [ ] Implement `requireAuth`, `requireRoles`, `requireTenantScope` middleware + cross-tenant `404` anti-enumeration tests (`campus-east` vs `metro-city`).
- [ ] Create idempotent seed script (`metro-city`, `campus-east`, 6 dev roles, sample departments & zones).
- [ ] Scaffold `apps/web` Vite + React 19 + Tailwind CSS with `/login`, `/register`, protected route guard.

**Acceptance criteria**: `docker compose up -d`, `db:migrate`, `db:seed`, `/ready` returns `200`, auth rotation + reuse test passes, cross-tenant probe returns `404`.
**Risks**: Windows native binary issues (mitigated via `@node-rs/argon2`), port collisions (configurable via `.env`).
**Exit gate**: Commands run & pass recorded; `API-CONTRACT.md` matches OpenAPI `/docs/json`.

---

## Milestone 2 — Core workflow: reports, state machine & audit

Dependencies: Milestone 1 complete.

- [ ] Add Drizzle schema & migration for `reports`, `report_events` (with `seq bigserial`). Enable `pg_trgm` extension and `search_tsv` generated column + indexes.
- [ ] Implement shared 12-state transition table & precondition validator in `packages/contracts`.
- [ ] Implement atomic `organisation_counters` report number generator (`CIV-YYYY-NNNNNN`).
- [ ] Implement `idempotency_keys` middleware (`422 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`, `409 IDEMPOTENCY_IN_PROGRESS`, replay header).
- [ ] Implement report endpoints: `POST /reports`, `GET /reports` (cursor pagination + filters + visibility projection), `GET /reports/:reportId`, `PATCH /reports/:reportId/triage`, `POST /reports/:reportId/reject`, `POST /reports/:reportId/cancel`, `GET /reports/:reportId/events`.
- [ ] Ensure every mutation commits `reports` + `report_events` + `outbox_events` in one DB transaction with `SELECT ... FOR UPDATE` and optimistic `version` check.
- [ ] Build minimal vertical-slice UI: `/reports/new` (address-only fallback first), `/my-reports`, `/triage`, `/reports/:reportId` timeline.
- [ ] Add unit tests (all `12x12` transitions + roles), integration tests (outbox rollback), `CONC-02` idempotency race test.

**Acceptance criteria**: Citizen submits report → officer triages → timeline shows immutable events; duplicate `Idempotency-Key` replays cleanly; mismatched payload returns `422`.
**Risks**: Unintended PII leaks in projection helper (mitigated via shared `projectReportForActor()` + snapshot tests).
**Exit gate**: Unit + API + `CONC-02` tests green; UI vertical slice verified manually.

---

## Milestone 3 — Assignments, concurrency, verification & dashboards

Dependencies: Milestone 2 complete.

- [ ] Add Drizzle schema & migration for `assignments` (with partial unique index `uq_assignments_one_active_per_report`) and `daily_metrics`.
- [ ] Implement CRUD endpoints for `departments`, `zones`, `users/invite`, `workers` & `worker_profiles`, `organisations/current`, `platform/organisations`.
- [ ] Implement deterministic scoring engine + tie-breaking in `assignments` module (`GET /assign/preview`).
- [ ] Implement atomic `assign`, `auto-assign`, `accept`, `reject`, `start`, `block`, `unblock`, `request-reassignment`, `complete` endpoints.
- [ ] Implement `verify` (with separation-of-duties check) and `reopen` (window + max count + supervisor override).
- [ ] Implement `GET /workers/:workerId/workload`, `GET /dashboard/summary` (Redis 30s cache), `GET /dashboard/sla`.
- [ ] Build UI screens: `/tasks` & `/tasks/:assignmentId` (`375px` mobile-first), `/verify`, `/dashboard`, `/admin/departments`, `/admin/zones`, `/admin/users`, `/admin/settings`.
- [ ] Pass concurrency tests `CONC-01` (double assign), `CONC-03` (accept vs reassign), `CONC-04` (reopen vs verify).

**Acceptance criteria**: Zero duplicate active assignments under 10x concurrent assigns; worker completes end-to-end flow on `375px` viewport; supervisor verifies and dashboard updates.
**Risks**: Deadlocks on multi-row updates (mitigated by strict lock order: `reports` → `worker_profiles` → `assignments`).
**Exit gate**: `CONC-01/03/04` + RBAC tests green.

---

## Milestone 4 — Attachments, notifications, worker, retries & DLQ

Dependencies: Milestone 3 complete.

- [ ] Add Drizzle schema & migration for `report_attachments`, `notifications`, `user_notification_preferences`.
- [ ] Implement MinIO integration: `presign`, `complete` (magic-byte sniff via `file-type`, size/checksum check, EXIF strip option), direct multipart fallback, private presigned GET `download`.
- [ ] Enforce `require_completion_evidence` org setting on `complete`.
- [ ] Implement `apps/worker` process: graceful shutdown, outbox poller (`FOR UPDATE SKIP LOCKED`, 500ms loop, stale lock reclaim >60s), BullMQ queues (`notifications`, `sla`, `analytics`, `cleanup`), terminal failure persistence to `dead_letter_jobs`.
- [ ] Implement Mailpit SMTP dispatch + preference checks + dedup key `(source_event_id, user_id, channel)`.
- [ ] Implement notification endpoints (`/notifications`, `read`, `read-all`, `preferences`) and admin DLQ endpoints (`/admin/dlq`, `replay`, `discard`).
- [ ] Build UI: camera/file upload with offline retry queue state, header notification bell + `/notifications` + `/settings/notifications`, `/admin/dlq`, before/after photo compare on `/verify`.
- [ ] Pass worker replay/idempotency, MinIO spoofing (`415`), Mailpit-down → DLQ → replay, and crash recovery tests.

**Acceptance criteria**: Report creation succeeds even if MinIO/Mailpit stopped; fake SVG-as-PNG rejected; failed email retries 5x → DLQ → replays successfully.
**Risks**: Browser hitting internal Docker hostname `minio:9000` (mitigated by separate `S3_PUBLIC_ENDPOINT`).
**Exit gate**: Worker/DLQ + upload security tests green.

---

## Milestone 5 — Maps, deduplication, AI suggestions & SSE

Dependencies: Milestone 4 complete.

- [ ] Add Drizzle schema & migration for `report_merges`, `ai_suggestions`.
- [ ] Implement Leaflet + OpenStreetMap pin picker (drag/click, optional geolocation, keyboard lat/lng + mandatory address fallback), `/map` open-issues view, zone bbox/polygon editor.
- [ ] Implement `deduplication` worker & `GET /reports/:id/duplicates` (geo radius + `tsvector` + `pg_trgm` composite score).
- [ ] Implement deadlock-free `POST /reports/:id/merge`, `GET /merges`, merged banner + `?follow=canonical` (`303`) + PII-safe source citizen projection.
- [ ] Implement `report-ai` worker: deterministic `keyword-rules-v1` fallback, optional Ollama HTTP client (`AI_ENABLED`, timeout 5s, Zod JSON parse, safety-keyword OR-merge), `GET/POST ai-suggestions/:id/review`, `GET /dashboard/daily-summary`.
- [ ] Implement SSE endpoint `GET /stream/events` (Redis Pub/Sub fan-out, auth/visibility filtering, `Last-Event-ID` replay from `report_events.seq`, `snapshot_required` fallback, 25s heartbeat) + client 15s polling degradation.
- [ ] Pass `CONC-05` symmetric merge test, Ollama-offline fallback test, SSE reconnect/replay tests.

**Acceptance criteria**: Zero paid APIs; AI never mutates report fields directly; merging links source to canonical without deadlock; live updates appear across 2 browser tabs.
**Risks**: OSM tile rate limits (standard dev tile URL + attribution + fallback address); Ollama slow CPU inference (isolated in async worker).
**Exit gate**: Integration + SSE + AI fallback + `CONC-05` tests green.

---

## Milestone 6 — Performance, security, accessibility & portfolio finish

Dependencies: Milestone 5 complete.

- [ ] Implement deterministic 50k synthetic seed script (`npm run db:seed:perf`).
- [ ] Capture `EXPLAIN ANALYZE` plans for list cursor, geo+FTS dedup, SLA cron, dashboard summary; tune indexes only where measured evidence justifies.
- [ ] Run k6 smoke + load scripts (record exact hardware specs) and save honest measured output to `docs/performance/load-test-report.md` + update `PERFORMANCE.md`.
- [ ] Run backup (`pg_dump` + `mc mirror`) and restore drill into scratch DB; verify row counts & attachment checksums.
- [ ] Run full Playwright E2E suite (`E2E-01` through `E2E-05`) including `@axe-core/playwright` audit at desktop + `375px` mobile.
- [ ] Security review checklist: secrets audit, Pino log PII redaction check, rate limits, headers, cross-tenant sweep, dependency `npm audit`.
- [ ] Update `README.md` status from "spec phase" to actual implemented status, record walkthrough video/screenshots, write truthful measured resume bullets only.

**Acceptance criteria**: Reproducible local run from README, all tests green, real measured k6 report archived, restore drill verified.
**Exit gate**: Final handoff checklist per [ANTIGRAVITY-INSTRUCTIONS.md](../../ANTIGRAVITY-INSTRUCTIONS.md).
