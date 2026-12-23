# CivicOps

![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Fastify 5](https://img.shields.io/badge/Fastify-5-000000?style=flat-square&logo=fastify&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)
![PostgreSQL 16](https://img.shields.io/badge/PostgreSQL-16-4169E1?style=flat-square&logo=postgresql&logoColor=white)
![Redis 7](https://img.shields.io/badge/Redis-7-DC382D?style=flat-square&logo=redis&logoColor=white)
![CI Verified](https://img.shields.io/badge/CI-Verified%20(v1.0.0--rc1)-16A34A?style=flat-square)

**CivicOps** is a multi-tenant civic issue reporting, triage, field dispatch, and SLA verification platform for municipalities, residential societies, campuses, and facility-management teams. Citizens submit geo-pinned reports with photos; officers triage, check duplicates, and dispatch crews atomically; field workers execute tasks from a mobile-first queue; and supervisors verify fixes against immutable audit timelines and live SLA dashboards.

> **Release status (`v1.0.0-rc1`):** Milestones 1–5 and core M6 deliverables (build, typecheck, lint, unit/integration/concurrency suites, Playwright visual & full-stack E2E, `5,000`-report `EXPLAIN ANALYZE`, and `k6` smoke + contention tests) are implemented and CI-verified. See [docs/IMPLEMENTATION-PLAN.md](./docs/IMPLEMENTATION-PLAN.md) and [docs/performance/load-test-report.md](./docs/performance/load-test-report.md) for measured vs. remaining scale-drill items.

---

## Screenshots

### Landing & Live Workflow Preview (`1440×900`)
Public entry page introducing the citizen-to-verified-repair lifecycle and role workspaces.

![CivicOps Landing Page](./docs/images/landing.png)

### Officer Triage Queue (`1440×900`)
Filterable operational queue with priority/SLA sorting, safety-critical flags, and optimistic-locked triage actions.

![Officer Triage Queue](./docs/images/triage-desktop.png)

### Open Issues Map (`1440×900`)
Interactive OpenStreetMap / Leaflet view (`tile.openstreetmap.org` primary with automatic `tile.openstreetmap.de` failover) featuring marker clustering and search, category, status, priority, department, zone, and safety-critical filters across pinned reports.

![Open Issues Map](./docs/images/map-view.png)

### Supervisor Operations Analytics (`1440×900`)
Live KPI summary, SLA health breakdown, category/zone charts, worker workload utilization, and SQL daily summary.

![Supervisor Analytics Dashboard](./docs/images/supervisor-dashboard.png)

### Field Worker Mobile Queue (`375×812`)
Mobile-first field view with bottom navigation, active SLA countdowns, and one-tap task acceptance/completion.

![Field Worker Mobile Queue](./docs/images/worker-mobile.png)

---

## Tech Stack

| Layer | Technologies |
|---|---|
| **Backend API** | Fastify 5, TypeScript 5.8, Drizzle ORM, Zod, Argon2id, `@fastify/cookie`, `@fastify/swagger` (`/docs`), Server-Sent Events (`/api/v1/stream/events`) |
| **Background Worker** | BullMQ, PostgreSQL transactional outbox poller (`FOR UPDATE SKIP LOCKED`), deterministic AI keyword fallback (`keyword-rules-v1`) + optional Ollama (`qwen2.5:3b`), SLA/analytics/cleanup crons, Dead Letter Queue |
| **Frontend SPA** | React 19, Vite, Tailwind CSS v4, TanStack Query, React Router, Leaflet / OpenStreetMap, Recharts, Lucide Icons |
| **Data & Infra** | PostgreSQL 16 (`pg_trgm`, `tsvector` FTS), Redis 7, MinIO (S3-compatible private attachments), Mailpit (local SMTP), Docker Compose |
| **Quality & Testing** | Vitest (unit, integration, concurrency), Playwright (visual QA, `@axe-core/playwright`, full-stack live E2E), `grafana/k6`, ESLint, Prettier |

---

## Architecture Overview

CivicOps runs as a **modular monolith API + asynchronous worker + React SPA** backed by PostgreSQL 16, Redis 7, and S3-compatible object storage:

- **Transactional state & outbox (`apps/api`)**: Every report mutation updates `reports`, appends an immutable `report_events` row (`seq bigserial`), and inserts an `outbox_events` row in a single database transaction with `SELECT ... FOR UPDATE` and optimistic `version` checks.
- **Atomic field dispatch**: `uq_assignments_one_active_per_report` and row-level locks guarantee at most one active worker assignment per report, backed by a deterministic 0–100 scoring preview and 5-level tie-breaking.
- **Reliable async processing (`apps/worker`)**: Polls `outbox_events` with `SKIP LOCKED` into BullMQ queues (`report-ai`, `deduplication`, `notifications`, `sla`, `analytics`, `cleanup`), persisting terminal failures with redacted secrets into `dead_letter_jobs`.
- **Multi-tenant & CSRF isolation**: Every operational query is scoped by `organisation_id` (`404` anti-enumeration across tenants), authenticated via HTTP-only rotating refresh cookies + `Origin`-checked mutations.

### Operational & Admin Capabilities

- **Resilient OSM Mapping**: Uses `OpenStreetMap` (`VITE_TILE_URL`) with `strict-origin-when-cross-origin` referrer policy and automatic `tileerror` failover to `tile.openstreetmap.de`, plus marker clustering and address-only fallback.
- **Report Edit, Pin & Merge Audit**: `PATCH /reports/:reportId` lets citizens edit `submitted` reports and staff pin/update coordinates on address-only reports; `/triage` includes department/zone filters and a `/merges` duplicate merge audit log modal.
- **Dispatch Recovery & Worker Availability**: Report detail supports staff **Unblock** (`POST /assignments/:assignmentId/unblock`) and **Request reassignment** (`POST /assignments/:assignmentId/request-reassignment`) actions; field workers have an availability toggle (`PATCH /workers/:workerId/profile`) and live workload summary (`GET /workers/:workerId/workload`) on `/tasks`.
- **Inline Verification Evidence**: `/verify` renders inline before (`initial`) and after (`completion`) photo thumbnails alongside separation-of-duties checks.
- **Admin, Invitations & Multi-Org**: Full edit/deactivation modals for departments (`PATCH /departments/:id` keywords) and zones (`PATCH /zones/:id` geometry), pending invitations table (`GET /users/invitations` with resend/revoke) on `/admin/users`, multi-org switcher (`GET /auth/memberships`) in `AppShell`, and `POST /platform/organisations` `bootstrapAdmin` provisioning.

---

## Documentation Index

| Document | Purpose |
|---|---|
| [docs/PRD.md](./docs/PRD.md) | Condensed requirements, 6 roles, visibility matrix, 12-state workflow, MVP acceptance criteria |
| [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) | Modular monolith + worker topology, module boundaries, sequence/event diagrams, failure modes, SSE |
| [docs/DATA-MODEL.md](./docs/DATA-MODEL.md) | PostgreSQL schema, types, constraints, partial unique/geo/FTS indexes, atomic assignment SQL, scoring formula |
| [docs/API-CONTRACT.md](./docs/API-CONTRACT.md) | `/api/v1` endpoints, auth cookies, RBAC, cursor pagination, `Idempotency-Key`, error envelope, JSON examples |
| [docs/SCREENS-AND-FLOWS.md](./docs/SCREENS-AND-FLOWS.md) | Screens for all 6 roles, navigation map, Leaflet picker + address fallback, offline-upload states, WCAG 2.1 AA |
| [docs/SECURITY-AND-OPERATIONS.md](./docs/SECURITY-AND-OPERATIONS.md) | Argon2id, cookies/refresh rotation, RBAC/tenant isolation, upload validation, Pino redaction, backups, DLQ ops |
| [docs/AI-AND-DEDUPLICATION.md](./docs/AI-AND-DEDUPLICATION.md) | Deterministic keyword fallback, Ollama JSON contract, feature flags, human-in-the-loop rules, duplicate merge |
| [docs/TEST-PLAN.md](./docs/TEST-PLAN.md) | Unit, integration, RBAC isolation, concurrency races, worker DLQ, Playwright E2E, k6, a11y, commands |
| [docs/IMPLEMENTATION-PLAN.md](./docs/IMPLEMENTATION-PLAN.md) | Milestones 1–6 checklists with exact verified vs. remaining items, dependencies, risks |
| [docs/DECISIONS.md](./docs/DECISIONS.md) | ADR log: stack choices, conflict resolutions, trade-offs |
| [docs/PERFORMANCE.md](./docs/PERFORMANCE.md) | Scale targets, reproducible `k6` setup, hardware capture template, report format |
| [docs/performance/load-test-report.md](./docs/performance/load-test-report.md) | Measured CI `k6` smoke/contention results & `EXPLAIN (ANALYZE, BUFFERS)` query plans |
| [docs/civicops-prd-techspec.md](./docs/civicops-prd-techspec.md) | Source CivicOps PRD & technical specification |

---

## Repository Layout

```text
civicops/
  apps/
    api/             # Fastify 5 modular monolith, Drizzle ORM & migrations, OpenAPI (/docs), SSE (/api/v1/stream/events)
    worker/          # BullMQ workers, SKIP LOCKED outbox poller, AI fallback, deduplication, SLA/cleanup crons, DLQ
    web/             # React 19 + Vite + Tailwind CSS v4 SPA (Leaflet/OSM, Recharts, 375px mobile worker UI)
  packages/
    contracts/       # Shared Zod schemas, 12-state transition table, error codes, TS types
    config/          # Validated Zod env schema and shared runtime constants
    ui/              # Shared Tailwind UI helpers & design tokens
  design-system/     # Generated CivicOps design tokens and UI specifications
  docs/              # Architecture, API contract, data model, test plan, performance report & screenshots
  e2e/               # Playwright visual QA, @axe-core/playwright a11y, and full-stack live E2E specs
  infra/
    docker-compose.yml   # postgres:16, redis:7, minio, minio-init, mailpit
    k6/                  # smoke.js, assign-contention.js, read-heavy.js
    scripts/             # backup.sh, restore.sh
  .github/workflows/ # GitHub Actions CI pipeline
  .env.example       # Safe dev defaults (never commit real secrets)
  package.json       # pnpm workspaces root
```

---

## Environment Variables

Full reference and production hardening notes are in [docs/SECURITY-AND-OPERATIONS.md](./docs/SECURITY-AND-OPERATIONS.md) and [.env.example](./.env.example).

| Variable | Dev default | Required in prod |
|---|---|---|
| `NODE_ENV` | `development` | Yes (`production`) |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Yes |
| `APP_ORIGIN` | `http://localhost:5173` | Yes (exact HTTPS origin) |
| `DATABASE_URL` | `postgresql://civicops:civicops_dev_pw@localhost:5432/civicops` | Yes (rejects dev password in prod) |
| `DB_POOL_MAX` | `10` | Optional |
| `REDIS_URL` | `redis://localhost:6379` | Yes (secret/TLS) |
| `JWT_ACCESS_SECRET` | `dev-only-insecure-secret-change-me-at-least-32-chars` | Yes (min 32 bytes CSPRNG) |
| `JWT_ACCESS_TTL_SEC` / `REFRESH_TTL_DAYS` | `900` / `7` | Optional |
| `COOKIE_SECURE` | `false` (local HTTP) | Yes (`true`) |
| `S3_ENDPOINT` / `S3_PUBLIC_ENDPOINT` | `http://localhost:9000` | Yes |
| `S3_REGION` / `S3_BUCKET` | `us-east-1` / `civicops-attachments` | Yes |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | `minioadmin` / `minioadmin` (dev only) | Yes (non-default secret) |
| `S3_FORCE_PATH_STYLE` / `MAX_UPLOAD_BYTES` | `true` / `10485760` (10 MB) | Optional |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_FROM` | `localhost` / `1025` / `noreply@civicops.local` | Yes |
| `AI_ENABLED` | `false` | Optional |
| `OLLAMA_BASE_URL` / `OLLAMA_MODEL` / `OLLAMA_TIMEOUT_MS` | `http://localhost:11434` / `qwen2.5:3b` / `5000` | If `AI_ENABLED=true` |
| `RATE_LIMIT_MAX_GLOBAL` / `RATE_LIMIT_MAX_AUTH` | `300` / `10` | Optional |
| `VITE_TILE_URL` / `VITE_TILE_ATTRIBUTION` | `https://tile.openstreetmap.org/{z}/{x}/{y}.png` / `© OpenStreetMap contributors` | Optional |
| `SEED_DEMO_PASSWORD` | `CivicDev123!` (dev seed only) | Rejected if left default |
| `LOG_LEVEL` | `info` | Optional |

---

## Local Setup & Commands

**Prerequisites:** Node.js `>=24.0.0`, pnpm `12.21+`, Docker Desktop / Compose v2, and Chromium (`pnpm exec playwright install chromium`) for E2E tests.

```bash
# 1. Start local infrastructure (Postgres 16, Redis 7, MinIO, Mailpit)
cp .env.example .env
pnpm infra:up

# 2. Install dependencies, build workspaces, migrate & seed database
pnpm install --frozen-lockfile
pnpm build
pnpm db:migrate
pnpm db:seed

# 3. Start API, worker, and web dev servers (3 terminals)
pnpm dev:api       # http://localhost:3000  (Swagger: /docs, Health: /api/v1/health)
pnpm dev:worker    # BullMQ + outbox relay + SLA/analytics/cleanup crons
pnpm dev:web       # http://localhost:5173  (Mailpit UI: http://localhost:8025, MinIO: http://localhost:9001)

# 4. Quality checks, tests & performance scripts
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test                    # Vitest unit + integration + concurrency suites
pnpm test:visual             # Playwright visual & responsive UI checks (1440px & 375px)
E2E_FULL=1 pnpm test:e2e     # Full live-stack Playwright E2E (requires API, worker, Postgres, Redis, MinIO)
pnpm db:seed:perf            # Optional synthetic performance seed (set PERF_SEED_REPORTS=50000)
pnpm db:explain              # Run EXPLAIN (ANALYZE, BUFFERS) plans on key operational queries
pnpm infra:down              # Stop Docker Compose services
```

---

## Demo Flow

1. Sign in as **Citizen** (`citizen@metro-city.example`, org `metro-city`).
2. Open `/reports/new`, submit a streetlight report with map pin (or address fallback) and PNG/JPEG photo.
3. Wait briefly for `apps/worker` to record a `keyword-rules-v1` triage suggestion (never auto-applied).
4. Sign in as **Officer** (`officer@metro-city.example`), open `/triage` or report detail, review the suggestion, triage, and click **Auto-assign** (inspect 0–100 scoring breakdown).
5. Sign in as **Field Worker** (`worker@metro-city.example`) on a `375px` mobile viewport, open `/tasks`, **Accept Task**, **Start Work**, upload a completion photo, and **Complete Task**.
6. Sign in as **Supervisor** (`supervisor@metro-city.example`), open `/verify`, inspect before/after photo evidence, and **Verify resolution**.
7. Return to **Citizen** to inspect the verified status + immutable audit timeline.
8. Open `/dashboard` as **Supervisor** or **Officer** for open backlog, SLA compliance, workload utilization, and SQL daily summary.

---

## Dev-Only Seed Accounts

> **Warning:** Deterministic demo credentials below are for local development and automated tests only — never use in production. Default password (`SEED_DEMO_PASSWORD`): `CivicDev123!`.

| Role | Email | Org | Dept / Zone | Dev password |
|---|---|---|---|---|
| Platform Admin | `platform@civicops.example` | All (`platform_role=platform_admin`) | — | `CivicDev123!` |
| Org Admin | `admin@metro-city.example` | `metro-city` | All | `CivicDev123!` |
| Supervisor | `supervisor@metro-city.example` | `metro-city` | All depts / All zones | `CivicDev123!` |
| Department Officer | `officer@metro-city.example` | `metro-city` | Street Lighting | `CivicDev123!` |
| Field Worker 1 | `worker@metro-city.example` | `metro-city` | Street Lighting / `NORTH-01` | `CivicDev123!` |
| Field Worker 2 | `worker2@metro-city.example` | `metro-city` | Roads & Drainage / `CENTRAL-01` | `CivicDev123!` |
| Citizen | `citizen@metro-city.example` | `metro-city` | — | `CivicDev123!` |
| Org Admin (tenant B) | `admin@campus-east.example` | `campus-east` | All (isolation test tenant) | `CivicDev123!` |
| Field Worker (tenant B) | `worker@campus-east.example` | `campus-east` | Street Lighting / `NORTH-01` | `CivicDev123!` |

*(Tenant B `campus-east` also seeds `supervisor@campus-east.example`, `officer@campus-east.example`, and `citizen@campus-east.example` for multi-tenant isolation tests.)*

---

## Verified CI & Load-Test Benchmarks

All CI checks run on GitHub Actions (`ubuntu-latest`, PostgreSQL 16, Redis 7, MinIO, Node.js 24, `grafana/k6`). Measured figures below come directly from [docs/performance/load-test-report.md](./docs/performance/load-test-report.md) (SHA `28f813d`, `5,017` seeded reports across 5 organisations, `AI_ENABLED=false`):

| Suite / Benchmark | Observed Result | Threshold / Expected | Status |
|---|---|---|---|
| **Build, Typecheck, Lint, Vitest, Seed Idempotency** | Green across `packages/*` & `apps/*`, double-run `db:seed` | Zero errors | PASS |
| **Playwright Visual QA & Full-Stack E2E** | Desktop (`1440px`) + mobile (`375px`) + API/Worker/MinIO flow | Zero console/page errors | PASS |
| **`k6` Smoke (`infra/k6/smoke.js`, 5 VUs, 10s)** | `694` reqs (`67.96 req/s`), `0.00%` failed, `p(95) = 13.15 ms` | `p(95) < 500 ms`, `< 1%` fail | PASS |
| **`k6` Assign Contention (`infra/k6/assign-contention.js`, 20 VUs)** | `1` winner (`201`), `19` conflicts (`409`), `0` `5xx`, `p(95) = 117.15 ms` | Exactly `1` winner, zero `5xx` | PASS |
| **`EXPLAIN (ANALYZE, BUFFERS)` Triage Cursor Scan** | `Index Scan using idx_reports_org_category_status` (`1.606 ms`) | Index-backed | PASS |
| **`EXPLAIN (ANALYZE, BUFFERS)` Geo + FTS Duplicate Scan** | `Index Scan using idx_reports_org_category_status` (`5.830 ms`) | Index-backed | PASS |
| **`EXPLAIN (ANALYZE, BUFFERS)` SLA Overdue Scan** | `Index Scan using idx_reports_org_sla_open` (`0.181 ms`) | Index-backed | PASS |
| **`EXPLAIN (ANALYZE, BUFFERS)` Worker Active Workload** | `Bitmap Index Scan` on `idx_assignments_org_worker_status` (`1.062 ms`) | Index-backed | PASS |

**Remaining unmeasured local scale drills** (scripts present in `infra/k6/read-heavy.js` & `infra/scripts/`): 50,000-row local seed, 500-VU sustained ramp (`100–300 RPS`), 500 concurrent SSE streams, worker crash-recovery drill, and backup/restore drill.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `EADDRINUSE` on `5432`/`6379`/`9000`/`8025` | Existing local service occupies port | Stop conflicting service or override host port in `.env` |
| Presigned upload falls back to multipart | MinIO bucket CORS unset or `S3_PUBLIC_ENDPOINT` mismatch | Fallback `POST /reports/:id/attachments` handles browser uploads transparently; ensure `S3_PUBLIC_ENDPOINT=http://localhost:9000` |
| AI suggestion shows `keyword-rules-v1` | `AI_ENABLED=false` or Ollama offline | Expected deterministic zero-cost fallback; set `AI_ENABLED=true` and run Ollama with `OLLAMA_MODEL` if desired |
| `403 CSRF_REJECTED` on mutations | Browser `Origin` differs from `APP_ORIGIN` | Open UI via exact `http://localhost:5173` matching `APP_ORIGIN` |
| DB integration tests skipped locally | Docker / PostgreSQL not running on `:5432` | Start Docker and run `pnpm infra:up`, `pnpm db:migrate`, `pnpm db:seed` |
| `409 ASSIGNMENT_CONFLICT` | Concurrent assignment or stale report `version` | Refresh report detail, inspect active assignment, retry with updated `version` and new `Idempotency-Key` |
