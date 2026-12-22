# CivicOps — Architecture & Design Decisions Log

Date initialized: `2026-12-22`. Format: concise ADR log documenting choices, conflicts resolved across source docs, alternatives, and trade-offs.

| ADR | Topic | Decision | Status |
|---|---|---|---|
| ADR-001 | Service topology | Modular monolith (`apps/api`) + separate worker (`apps/worker`) | Accepted |
| ADR-002 | Core stack | TS, React 19 + Vite + Tailwind, Fastify 5, Drizzle ORM, PG 16, Redis 7 + BullMQ, Zod, `@fastify/swagger`, Pino, MinIO, Mailpit, Leaflet/OSM, Ollama optional, Vitest/Supertest/Playwright, k6 | Accepted |
| ADR-003 | Mobile app layout | Single responsive `apps/web` SPA (skip separate `apps/mobile-pwa` in v1) | Accepted |
| ADR-004 | Geospatial storage | `double precision` lat/lng + bbox + Haversine fallback; PostGIS optional | Accepted |
| ADR-005 | Session & auth | HTTP-only `SameSite=Lax` cookies, JWT access (15m), rotated opaque refresh (7d) with family reuse detection, `Origin` CSRF check | Accepted |
| ADR-006 | Idempotency mismatch | Hash mismatch → `422`; in-progress contention → `409` | Accepted |
| ADR-007 | Cross-tenant status | Cross-tenant IDs return `404`; same-tenant unauthorized returns `403` | Accepted |
| ADR-008 | Platform admin model | `users.platform_role` enum column instead of fake org membership | Accepted |
| ADR-009 | Worker & numbering | Dedicated `worker_profiles`, `memberships.zone_id`, `organisation_counters` | Accepted |
| ADR-010 | Outbox & DLQ | PG `outbox_events` relay to BullMQ + SQL `dead_letter_jobs` table | Accepted |
| ADR-011 | Soft delete scope | Soft delete on mutable domain tables only; append-only logs immutable | Accepted |
| ADR-012 | AI & fallback | `AI_ENABLED=false` default, `keyword-rules-v1` fallback, human-in-the-loop only | Accepted |
| ADR-013 | Exclusive assignment | `SELECT ... FOR UPDATE` + optimistic `version` + partial unique index | Accepted |
| ADR-014 | Merged report reads | `200` + `canonicalReport` pointer by default (`?follow=canonical` → `303`) | Accepted |
| ADR-015 | Event delivery claim | At-least-once delivery + idempotent handlers | Accepted |

---

### ADR-001 — Modular monolith + separate worker
- **Problem**: Microservices add network hops, distributed transactions, and ops overhead unsuitable for a v1 local ₹0 portfolio platform.
- **Choice**: One `apps/api` Fastify deployment with strict module boundaries + one `apps/worker` Node.js process sharing `packages/contracts` and `packages/config`.
- **Alternatives**: Express + in-process cron (rejected: background AI/SMTP load blocks API event loop); microservices (rejected: premature complexity).
- **Consequences**: Strong ACID transactions across modules, simple Compose boot. Must enforce module service interfaces to prevent spaghetti imports.

### ADR-002 — Shared open-source zero-cost stack
- **Problem**: Source docs list options (`Express or Fastify`, `Prisma or Drizzle`, `bcrypt or Argon2`, `Vitest/Jest`, `k6 or autocannon`).
- **Choice**: Fastify 5 (schema-first speed + `@fastify/swagger` + `fastify-type-provider-zod`), Drizzle ORM (explicit SQL control for `FOR UPDATE`, partial unique indexes, `tsvector`, `pg_trgm`, no heavy Rust query engine), `@node-rs/argon2` (Argon2id without Windows build pain), Vitest + Supertest + Playwright, k6, MinIO, Mailpit, Leaflet + OSM, Pino.
- **Alternatives**: Prisma (clumsier raw partial index/generated tsvector/FOR UPDATE workflows); Express (extra boilerplate for Zod/OpenAPI).
- **Consequences**: Single validation language (Zod) drives API validation, TS types, and OpenAPI 3.1.

### ADR-003 — Conflict resolution: single responsive `apps/web` vs `apps/mobile-pwa`
- **Problem**: `00-build-playbook.md` suggests `apps/mobile-pwa`, while `ANTIGRAVITY-INSTRUCTIONS.md` prefers minimal modules and one UI slice.
- **Choice**: Build one responsive mobile-first `apps/web` (with optional Vite PWA manifest in Milestone 4/5) optimized down to `375px` for field workers.
- **Consequences**: Zero duplicated auth/API/component code; can split out a dedicated mobile app later if offline sync grows complex.

### ADR-004 — Optional PostGIS fallback for v1
- **Problem**: Standard `postgres:16-alpine` lacks PostGIS, adding custom image/build friction locally.
- **Choice**: Store `latitude`/`longitude` (`double precision`), precomputed zone bbox (`min/max lat/lng`), GeoJSON `boundary_geometry` JSONB, partial geo B-tree index, and Haversine math in SQL/app. Document optional PostGIS migration for >250k reports or complex polygons.
- **Consequences**: Works on stock Postgres 16 anywhere; slightly slower exact polygon checks at extreme scale (revisited via `EXPLAIN ANALYZE`).

### ADR-005 — HTTP-only cookies + rotated refresh sessions
- **Problem**: `localStorage` JWTs are vulnerable to XSS; static refresh tokens risk permanent hijack.
- **Choice**: `HttpOnly`, `SameSite=Lax` cookies (`civicops_access` 15m, `civicops_refresh` 7d hashed in `refresh_sessions`), atomic rotation with `family_id` reuse detection, and strict `Origin` header CSRF verification.
- **Consequences**: Stronger XSS resistance; local HTTP requires `COOKIE_SECURE=false` in dev and strict `true` enforced in prod.

### ADR-006 — `Idempotency-Key` hash mismatch returns `422` (not `409`)
- **Problem**: Source spec leaves exact status code for reused key with different body unspecified.
- **Choice**: Return **`422 Unprocessable Entity`** (`IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`) when a completed key is reused with a different canonical request hash; reserve **`409 Conflict`** (`IDEMPOTENCY_IN_PROGRESS`) for concurrent in-flight duplicate requests.
- **Alternatives**: Returning `409` for both (confuses retryable contention with unretryable client bug).
- **Consequences**: Clients know `409` with `Retry-After: 1` can be polled/retried safely; `422` must generate a new key.

### ADR-007 — `404` for cross-tenant access (anti-enumeration)
- **Problem**: Returning `403` on another org's UUID confirms the resource exists.
- **Choice**: Return `404 NOT_FOUND` when resource belongs to another `organisation_id` (or disabled public feed); return `403 FORBIDDEN` when user is in the same org but lacks role/dept/zone permission.
- **Consequences**: Prevents tenant ID probing while preserving actionable errors for authorized-tenant staff.

### ADR-008 — `platform_role` on `users`
- **Problem**: Spec §5 defines `platform_admin` managing all organisations, while `memberships.organisation_id` is `NOT NULL`.
- **Choice**: Add `users.platform_role` (`'none' | 'platform_admin'`). Platform admins do not require dummy memberships.
- **Consequences**: Clean tenant isolation; platform admin cross-org reads require explicit `/platform/*` routes and audit logging.

### ADR-009 — `worker_profiles`, `memberships.zone_id`, `organisation_counters`
- **Problem**: Spec §6 references `report_number`, worker skills, capacity, and jurisdiction zones absent from §9 core table sketches.
- **Choice**: Add `worker_profiles` (1:1 with worker memberships), nullable `memberships.zone_id`, and `organisation_counters` for atomic gap-tolerant `CIV-YYYY-NNNNNN` numbering.
- **Consequences**: Keeps citizen/admin memberships lean while supporting deterministic scoring and readable ticket numbers.

### ADR-010 — Transactional outbox + SQL `dead_letter_jobs`
- **Problem**: Publishing directly to Redis after DB commit risks lost events on crash; BullMQ failed sets in Redis are hard to query across restarts or audit by org.
- **Choice**: Commit `outbox_events` in business tx; relay polls with `FOR UPDATE SKIP LOCKED`; persist terminal job failures in PostgreSQL `dead_letter_jobs` with admin replay/discard API.
- **Consequences**: Survives Redis/SMTP outages with zero lost domain events; ~500ms relay latency acceptable for async jobs.

### ADR-011 — Conflict resolution: soft delete rules
- **Problem**: `00-build-playbook.md` suggests `deleted_at` on every table; immutable audit/idempotency logs should never be soft-deleted or updated.
- **Choice**: Apply `deleted_at` to mutable business/master tables (`organisations`, `users`, `memberships`, `departments`, `zones`, `reports`, `report_attachments`). Keep `report_events`, `report_merges`, `ai_suggestions`, `outbox_events`, `idempotency_keys`, `refresh_sessions`, `dead_letter_jobs` append-only/status-managed with retention cleanup.
- **Consequences**: Preserves forensic audit integrity while honoring deletion needs on user/master records.

### ADR-012 — Human-in-the-loop AI + deterministic fallback
- **Problem**: Local LLMs may be unavailable on low-RAM laptops and must never make safety/legal decisions.
- **Choice**: Gate Ollama behind `AI_ENABLED=false`, always provide `keyword-rules-v1` fallback, OR-merge deterministic safety-keyword flags, and store suggestions in `ai_suggestions` without mutating `reports`.
- **Consequences**: Zero-cost reproducible baseline; full compliance with spec §4 non-goals.

### ADR-013 — Triple-layer atomic exclusive assignment
- **Problem**: Concurrent officers or auto-assign jobs could double-assign a report.
- **Choice**: Combine (1) `SELECT ... FOR UPDATE` on `reports`, (2) optimistic `version` check, and (3) PostgreSQL partial unique index `uq_assignments_one_active_per_report`. Catch SQLSTATE `23505` → `409 ASSIGNMENT_CONFLICT`.
- **Consequences**: DB enforces invariant even if future code paths bypass app lock.

### ADR-014 — Merged report read & redirect behavior
- **Problem**: Hard-redirecting `GET /reports/:sourceId` breaks audit inspection of original evidence/events.
- **Choice**: Default `GET` returns `200` with `isMerged: true` and `canonicalReport` pointer (UI shows redirect banner). Optional `?follow=canonical` returns `303 See Other`. Cross-citizen canonical pointers strip PII.
- **Consequences**: Both auditability and clean user navigation work seamlessly.

### ADR-015 — At-least-once event semantics
- **Problem**: Playbook/outbox setups are sometimes misdescribed as "exactly-once".
- **Choice**: Explicitly document **at-least-once** delivery from outbox to BullMQ + idempotent handlers using stable `jobId = outbox.id` and unique SQL dedup constraints.
- **Consequences**: Technically accurate, crash-safe, and honest under interview scrutiny.
