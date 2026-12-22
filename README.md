# CivicOps

> **Status: Documentation / specification phase — application code is NOT yet implemented.**
> All milestone tasks in [IMPLEMENTATION-PLAN.md](./docs/IMPLEMENTATION-PLAN.md) are unchecked (`[ ]`). All performance figures in [PERFORMANCE.md](./docs/PERFORMANCE.md) are unmeasured targets. No tests, builds, or benchmarks have been run yet.

CivicOps is a multi-tenant city-issue resolution platform (municipalities, apartment societies, campuses, facility-management orgs). Citizens report public issues with location and photos; department officers triage and assign field workers atomically; supervisors verify completion and track SLAs. Designed for zero-cost local development using Docker Compose and open-source replacements.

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
| [docs/TEST-PLAN.md](./docs/TEST-PLAN.md) | Unit, integration, RBAC isolation, concurrency races, worker DLQ, Playwright E2E, k6, a11y, planned commands |
| [docs/IMPLEMENTATION-PLAN.md](./docs/IMPLEMENTATION-PLAN.md) | Milestones 1–6 ordered checklists (all `[ ]`), dependencies, exit gates, risks |
| [docs/DECISIONS.md](./docs/DECISIONS.md) | ADR log: stack choices, conflict resolutions, trade-offs |
| [docs/PERFORMANCE.md](./docs/PERFORMANCE.md) | Unmeasured targets, reproducible k6 setup, hardware capture template, report output path |
| [docs/civicops-prd-techspec.md](./docs/civicops-prd-techspec.md) | Original source PRD & technical spec (unmodified) |

## Prerequisites (planned)

| Tool | Version | Notes |
|---|---|---|
| Node.js | 22 LTS | Runtime for `api`, `worker`, `web` build |
| npm | 10+ | Workspaces monorepo |
| Docker Desktop / Engine + Compose | v2 | Postgres 16, Redis 7, MinIO, Mailpit |
| k6 | 0.50+ (or `grafana/k6` Docker) | Load tests (Milestone 6) |
| Ollama | Optional | Local LLM; `AI_ENABLED=false` default. Model e.g. `qwen2.5:3b` needs ~2–4 GB RAM/VRAM + download |
| Chromium (Playwright) | Installed via `npx playwright install chromium` | E2E + axe a11y tests |

## Target repository layout (planned)

```text
civicops/
  apps/
    api/          # Fastify 5 modular monolith, OpenAPI/Swagger, SSE endpoint
    worker/       # BullMQ workers, outbox poller, cron jobs (SLA/analytics/cleanup)
    web/          # React 19 + Vite + Tailwind CSS responsive SPA (mobile-first worker views)
  packages/
    contracts/    # Shared Zod schemas, state machine table, error codes, TS types
    config/       # Validated env schema (Zod) and shared constants
    ui/           # Shared Tailwind UI primitives (buttons, badges, forms, tables)
  infra/
    docker-compose.yml   # postgres, redis, minio, minio-init, mailpit (optional profile: ai, load)
    scripts/             # backup.sh, restore.sh, seed helpers
  docs/
    performance/         # load-test-report.md (created when benchmarks actually run)
  .env.example           # Safe dev defaults (created in Milestone 1; never real secrets)
  package.json           # npm workspaces root
```

## Planned environment variables

Full reference and production notes in [SECURITY-AND-OPERATIONS.md](./docs/SECURITY-AND-OPERATIONS.md).

| Variable | Dev default (planned) | Required in prod |
|---|---|---|
| `NODE_ENV` | `development` | Yes (`production`) |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Yes |
| `APP_ORIGIN` | `http://localhost:5173` | Yes (exact HTTPS origin) |
| `DATABASE_URL` | `postgresql://civicops:civicops@localhost:5432/civicops` | Yes (secret) |
| `REDIS_URL` | `redis://localhost:6379` | Yes (secret/TLS) |
| `JWT_ACCESS_SECRET` | `dev-only-change-me-min-32-chars-00000000` | Yes (min 32 bytes CSPRNG) |
| `JWT_ACCESS_TTL_SEC` | `900` (15m) | Optional |
| `REFRESH_TTL_DAYS` | `7` | Optional |
| `COOKIE_SECURE` | `false` (local HTTP) | Yes (`true`) |
| `S3_ENDPOINT` / `S3_PUBLIC_ENDPOINT` | `http://localhost:9000` | Yes |
| `S3_REGION` / `S3_BUCKET` | `us-east-1` / `civicops-attachments` | Yes |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | `minioadmin` / `minioadmin` (dev only) | Yes (secret) |
| `MAX_UPLOAD_BYTES` | `10485760` (10 MB) | Optional |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_FROM` | `localhost` / `1025` / `noreply@civicops.local` | Yes |
| `AI_ENABLED` | `false` | Optional |
| `OLLAMA_BASE_URL` / `OLLAMA_MODEL` | `http://localhost:11434` / `qwen2.5:3b` | If `AI_ENABLED=true` |
| `LOG_LEVEL` | `info` | Optional |

## Planned commands (not yet runnable)

```bash
# 1. Start local infrastructure (Postgres 16, Redis 7, MinIO, Mailpit)
cp .env.example .env
docker compose -f infra/docker-compose.yml up -d

# 2. Install dependencies & run database migrations + seed
npm install
npm run db:migrate
npm run db:seed

# 3. Run API, worker, and web dev servers
npm run dev:api       # http://localhost:3000  (Swagger: /docs, Health: /api/v1/health)
npm run dev:worker    # BullMQ + outbox relay + SLA cron
npm run dev:web       # http://localhost:5173  (Mailpit UI: http://localhost:8025, MinIO: http://localhost:9001)

# 4. Quality checks & tests (planned)
npm run typecheck
npm run lint
npm test              # Vitest unit + integration
npm run test:e2e      # Playwright + axe-core
npm run bench:smoke   # k6 smoke script (writes to docs/performance/load-test-report.md)
```

## Planned demo flow (spec §15)

1. Sign in as **Citizen** (`citizen@metro.civicops.local`).
2. Submit a broken streetlight report with map pin (or fallback address) and photo.
3. Observe AI/rule category + urgency suggestion on triage metadata (never auto-applied).
4. In second browser session, sign in as **Department Officer** (`officer.lighting@metro.civicops.local`).
5. Review suggestion, check nearby duplicate candidates, triage, and trigger **Auto-assign** (inspect scoring breakdown).
6. Sign in as assigned **Field Worker** (`worker.north1@metro.civicops.local`).
7. Accept task, mark `in_progress`, upload completion evidence photo, complete task.
8. Sign in as **Supervisor** (`supervisor@metro.civicops.local`), inspect evidence, and **Verify**.
9. Return to **Citizen** session to inspect full immutable status timeline (SSE live updates).
10. Open **Supervisor** dashboard for open counts, SLA compliance, avg triage/resolution times, workload, reopened & duplicate metrics.

## Dev-only seed accounts (planned — NEVER use in production)

Seeded into demo org `metro-city` (plus secondary isolation-test org `campus-east`). Passwords generated/loaded from dev-only seed config.

| Role | Email | Org | Dept / Zone | Dev password |
|---|---|---|---|---|
| Platform Admin | `platform@civicops.local` | All (`platform_role=platform_admin`) | — | `DevOnly!Civic2026` |
| Org Admin | `admin@metro.civicops.local` | `metro-city` | All | `DevOnly!Civic2026` |
| Supervisor | `supervisor@metro.civicops.local` | `metro-city` | Street Lighting / All zones | `DevOnly!Civic2026` |
| Department Officer | `officer.lighting@metro.civicops.local` | `metro-city` | Street Lighting / Zone North | `DevOnly!Civic2026` |
| Field Worker | `worker.north1@metro.civicops.local` | `metro-city` | Street Lighting / Zone North | `DevOnly!Civic2026` |
| Citizen | `citizen@metro.civicops.local` | `metro-city` | — | `DevOnly!Civic2026` |
| Org Admin (tenant B) | `admin@campus.civicops.local` | `campus-east` | All (for isolation tests) | `DevOnly!Civic2026` |

## Troubleshooting (planned)

| Symptom | Likely cause | Fix |
|---|---|---|
| `EADDRINUSE` on `5432`/`6379`/`9000`/`8025` | Existing local service occupies port | Stop conflicting service or override host port in `.env` and `infra/docker-compose.yml` |
| Presigned upload fails in browser with `minio:9000` DNS error | `S3_PUBLIC_ENDPOINT` set to internal Docker hostname | Keep `S3_ENDPOINT=http://minio:9000` inside containers and `S3_PUBLIC_ENDPOINT=http://localhost:9000` for browser URLs |
| AI suggestion shows `source: "rules_fallback"` | `AI_ENABLED=false` or Ollama down/timed out | Expected zero-cost fallback; optionally start Ollama and pull `OLLAMA_MODEL` |
| `403 CSRF_ORIGIN_MISMATCH` on `POST`/`PATCH` | Request `Origin` differs from `APP_ORIGIN` | Match browser origin (`http://localhost:5173`) to `APP_ORIGIN` |
| Emails missing in dev | Mailpit not running or SMTP port mismatch | Check `http://localhost:8025` and `docker compose ps mailpit` |
| `409 ASSIGNMENT_CONFLICT` | Concurrent assignment or stale report `version` | Refetch report detail, inspect active assignment, retry with fresh `version` and new `Idempotency-Key` |

## Feature status

Implemented: **None (documentation only).**
Planned: Milestones 1–6 in [IMPLEMENTATION-PLAN.md](./docs/IMPLEMENTATION-PLAN.md).
