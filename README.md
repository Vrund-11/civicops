# CivicOps

> **Status: Core MVP implemented (Milestones 1–5 + unit/integration/E2E CI); Milestone 6 scale benchmarks (`k6` 50k seed, `EXPLAIN ANALYZE`, restore drill, `@axe-core/playwright`) remain unmeasured/pending.**
> See [IMPLEMENTATION-PLAN.md](./docs/IMPLEMENTATION-PLAN.md) for exact verified vs. remaining items and [PERFORMANCE.md](./docs/PERFORMANCE.md) for unmeasured load targets.

CivicOps is a multi-tenant city-issue resolution platform (municipalities, apartment societies, campuses, facility-management orgs). Citizens report public issues with location and photos; department officers triage and assign field workers atomically; supervisors verify completion and track SLAs. Built for zero-cost local development using Docker Compose and open-source replacements.

## Authority & source docs

Precedence order per [ANTIGRAVITY-INSTRUCTIONS.md](../ANTIGRAVITY-INSTRUCTIONS.md):

1. User request / repository agent rules
2. [civicops-prd-techspec.md](./docs/civicops-prd-techspec.md) (source specification)
3. [ANTIGRAVITY-INSTRUCTIONS.md](../ANTIGRAVITY-INSTRUCTIONS.md)
4. [00-build-playbook.md](../00-build-playbook.md)

## Documentation index

| Document | Purpose |
|---|---|
| [docs/PRD.md](./docs/PRD.md) | Condensed requirements, 6 roles, visibility matrix, 12-state workflow, MVP acceptance criteria |
| [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) | Modular monolith + worker topology, module boundaries, sequence/event diagrams, failure modes, SSE |
| [docs/DATA-MODEL.md](./docs/DATA-MODEL.md) | PostgreSQL schema, types, constraints, partial unique/geo/FTS indexes, atomic assignment SQL, scoring formula, migrations |
| [docs/API-CONTRACT.md](./docs/API-CONTRACT.md) | `/api/v1` endpoints, auth cookies, RBAC, cursor pagination, `Idempotency-Key`, error envelope, JSON examples |
| [docs/SCREENS-AND-FLOWS.md](./docs/SCREENS-AND-FLOWS.md) | Screens for all 6 roles, navigation map, Leaflet picker + address fallback, offline-upload states, WCAG 2.1 AA |
| [docs/SECURITY-AND-OPERATIONS.md](./docs/SECURITY-AND-OPERATIONS.md) | Argon2id, cookies/refresh rotation, RBAC/tenant isolation, upload validation, Pino redaction, backups, DLQ ops |
| [docs/AI-AND-DEDUPLICATION.md](./docs/AI-AND-DEDUPLICATION.md) | Deterministic keyword fallback, Ollama JSON contract, feature flags, human-in-the-loop rules, duplicate detection & merge |
| [docs/TEST-PLAN.md](./docs/TEST-PLAN.md) | Unit, integration, RBAC isolation, concurrency races, worker DLQ, Playwright E2E, k6, a11y, commands |
| [docs/IMPLEMENTATION-PLAN.md](./docs/IMPLEMENTATION-PLAN.md) | Milestones 1–6 checklists with exact verified vs. remaining items, dependencies, risks |
| [docs/DECISIONS.md](./docs/DECISIONS.md) | ADR log: stack choices, conflict resolutions, trade-offs |
| [docs/PERFORMANCE.md](./docs/PERFORMANCE.md) | Unmeasured targets, reproducible k6 setup, hardware capture template, report output path |
| [docs/civicops-prd-techspec.md](./docs/civicops-prd-techspec.md) | Original source PRD & technical spec (unmodified) |

## Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Node.js | 24+ | Runtime for `api`, `worker`, `web` build |
| pnpm | 12+ | Workspace package manager (`pnpm-workspace.yaml`) |
| Docker Desktop / Engine + Compose | v2 | Postgres 16, Redis 7, MinIO, Mailpit |
| Ollama | Optional | Local LLM; `AI_ENABLED=false` default (uses `keyword-rules-v1` fallback) |
| Playwright Chromium | `pnpm exec playwright install chromium` | E2E + visual browser QA |
| k6 | Optional (`grafana/k6`) | Load tests (Milestone 6, not yet implemented) |

## Repository layout

```text
civicops/
  apps/
    api/          # Fastify 5 modular monolith, Drizzle ORM, OpenAPI (/docs), SSE (/api/v1/stream/events)
    worker/       # BullMQ workers, outbox poller (SKIP LOCKED), deterministic AI fallback, SLA/cleanup crons, DLQ
    web/          # React 19 + Vite + Tailwind CSS v4 SPA (Leaflet/OSM, Recharts, 375px mobile worker UI)
  packages/
    contracts/    # Shared Zod schemas, 12-state transition table, error codes, TS types
    config/       # Validated env schema (Zod) and shared constants
    ui/           # Shared Tailwind UI helper & design tokens
  design-system/  # Generated CivicOps MASTER.md, tokens.css, tokens.json
  e2e/            # Playwright visual QA & live full-stack E2E workflow specs
  infra/
    docker-compose.yml   # postgres:16, redis:7, minio, minio-init, mailpit
  .env.example           # Safe dev defaults (never commit real secrets)
  package.json           # pnpm workspaces root
```

## Environment variables

Full reference and production hardening notes in [SECURITY-AND-OPERATIONS.md](./docs/SECURITY-AND-OPERATIONS.md).

| Variable | Dev default | Required in prod |
|---|---|---|
| `NODE_ENV` | `development` | Yes (`production`) |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Yes |
| `APP_ORIGIN` | `http://localhost:5173` | Yes (exact HTTPS origin) |
| `DATABASE_URL` | `postgresql://civicops:civicops_dev_pw@localhost:5432/civicops` | Yes (rejects dev pw in prod) |
| `REDIS_URL` | `redis://localhost:6379` | Yes (secret/TLS) |
| `JWT_ACCESS_SECRET` | `dev-only-insecure-secret-change-me-32chars` | Yes (min 32 bytes CSPRNG) |
| `COOKIE_SECURE` | `false` (local HTTP) | Yes (`true`) |
| `S3_ENDPOINT` / `S3_PUBLIC_ENDPOINT` | `http://localhost:9000` | Yes |
| `S3_REGION` / `S3_BUCKET` | `us-east-1` / `civicops-attachments` | Yes |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | `minioadmin` / `minioadmin` (dev only) | Yes (non-default secret) |
| `MAX_UPLOAD_BYTES` | `10485760` (10 MB) | Optional |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_FROM` | `localhost` / `1025` / `noreply@civicops.example` | Yes |
| `AI_ENABLED` | `false` | Optional |
| `OLLAMA_BASE_URL` / `OLLAMA_MODEL` | `http://localhost:11434` / `qwen2.5:3b` | If `AI_ENABLED=true` |
| `SEED_DEMO_PASSWORD` | `CivicDev123!` (dev seed only) | Rejected if left default |
| `LOG_LEVEL` | `info` | Optional |

## Local setup & run commands

```bash
# 1. Start local infrastructure (Postgres 16, Redis 7, MinIO, Mailpit)
cp .env.example .env
pnpm infra:up

# 2. Install dependencies & run database migrations + idempotent seed
pnpm install --frozen-lockfile
pnpm build
pnpm db:migrate
pnpm db:seed

# 3. Run API, worker, and web dev servers (3 terminals)
pnpm dev:api       # http://localhost:3000  (Swagger: /docs, Health: /api/v1/health)
pnpm dev:worker    # BullMQ + outbox relay + SLA/analytics/cleanup crons
pnpm dev:web       # http://localhost:5173  (Mailpit UI: http://localhost:8025, MinIO: http://localhost:9001)

# 4. Quality checks & tests
pnpm typecheck
pnpm lint
pnpm test              # Vitest unit + integration + concurrency suites
pnpm test:visual       # Playwright visual & responsive UI checks (1440px & 375px)
E2E_FULL=1 pnpm test:e2e  # Full live-stack Playwright E2E (requires API, worker, Postgres, Redis, MinIO)
```

## Demo flow (spec §15)

1. Sign in as **Citizen** (`citizen@metro-city.example`, org `metro-city`).
2. Open `/reports/new`, submit a streetlight report with map pin (or address fallback) and PNG/JPEG photo.
3. Wait briefly for `apps/worker` to record a `keyword-rules-v1` triage suggestion (never auto-applied).
4. Sign in as **Officer** (`officer@metro-city.example`), open `/triage` or report detail, review suggestion, triage, and click **Auto-assign** (inspect 0–100 scoring breakdown).
5. Sign in as **Field Worker** (`worker@metro-city.example`) on mobile (`375px`), open `/tasks`, **Accept Task**, **Start Work**, upload completion photo, and **Complete Task**.
6. Sign in as **Supervisor** (`supervisor@metro-city.example`), open `/verify`, inspect before/after evidence, and **Verify resolution**.
7. Return to **Citizen** to inspect the verified status + immutable audit timeline.
8. Open `/dashboard` as **Supervisor** or **Officer** for open backlog, SLA compliance, workload utilization, and SQL daily summary.

## Dev-only seed accounts (NEVER use in production)

Seeded deterministically into `metro-city` (plus `campus-east` for tenant-isolation tests). Local dev default password: `CivicDev123!`.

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

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `EADDRINUSE` on `5432`/`6379`/`9000`/`8025` | Existing local service occupies port | Stop conflicting service or override host port in `.env` |
| Presigned upload falls back to multipart | MinIO bucket CORS unset or `S3_PUBLIC_ENDPOINT` mismatch | Fallback `POST /reports/:id/attachments` handles browser uploads transparently; ensure `S3_PUBLIC_ENDPOINT=http://localhost:9000` |
| AI suggestion shows `keyword-rules-v1` | `AI_ENABLED=false` or Ollama offline | Expected deterministic zero-cost fallback; set `AI_ENABLED=true` and run Ollama with `OLLAMA_MODEL` if desired |
| `403 CSRF_REJECTED` on mutations | Browser `Origin` differs from `APP_ORIGIN` | Open UI via exact `http://localhost:5173` matching `APP_ORIGIN` |
| DB integration tests skipped locally | Docker / PostgreSQL not running on `:5432` | Start Docker Desktop and run `pnpm infra:up`, `pnpm db:migrate`, `pnpm db:seed` |
| `409 ASSIGNMENT_CONFLICT` | Concurrent assignment or stale report `version` | Refresh report detail, inspect active assignment, retry with updated `version` and new `Idempotency-Key` |

## Feature status

- **Implemented & CI-verified**: M1 foundation, M2 core reports + 12-state machine + idempotency, M3 departments/zones/workers/atomic assignments/verification/dashboards, M4 attachments (MinIO)/notifications (Mailpit)/BullMQ worker/outbox relay/DLQ, M5 Leaflet maps/deduplication & canonical merge/deterministic AI fallback + optional Ollama/SSE live updates, M6 Playwright visual + full-stack E2E workflow.
- **Not yet run**: 50k performance seed + k6 load suite (`docs/performance/load-test-report.md`), `EXPLAIN ANALYZE` tuning pass, backup/restore drill, `@axe-core/playwright` audit pass, `pnpm audit` check.
