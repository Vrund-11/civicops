# CivicOps — Architecture

Reference: [civicops-prd-techspec.md](./civicops-prd-techspec.md), [00-build-playbook.md](../../00-build-playbook.md), [DATA-MODEL.md](./DATA-MODEL.md).
Status: **Design specification only (no application code implemented).**

## 1. Style & package topology

Start as a **modular monolith** API (`apps/api`) paired with a separate **worker process** (`apps/worker`) and one responsive SPA (`apps/web`). Extract microservices only if independent scaling, failure boundary, or runtime requirement arises.

| Package / App | Responsibility |
|---|---|
| `apps/api` | Fastify 5 HTTP server, Zod request/response validation, OpenAPI 3.1 (`/docs`), auth/RBAC/tenant middleware, transactional writes, outbox inserts, presigned S3 URLs, SSE endpoint |
| `apps/worker` | Separate Node.js process: outbox relay poller, BullMQ workers (`report-ai`, `deduplication`, `notifications`, `sla`, `analytics`, `cleanup`), DLQ persistence |
| `apps/web` | React 19 + Vite + Tailwind CSS SPA (mobile-first responsive UI for citizens & field workers; dense triage/dashboard views for officers/supervisors/admins) |
| `packages/contracts` | Shared Zod schemas, API DTOs, 12-state machine transition table, error codes, role enums |
| `packages/config` | Environment parsing & fail-fast Zod validation, shared constants |
| `packages/ui` | Reusable accessible UI primitives (WCAG 2.1 AA focus/contrast, status badges, data tables) |

## 2. Deployment topology (local Docker Compose)

```mermaid
flowchart TD
  Browser["Browser (Citizen / Staff / Admin)"] --> Web["apps/web (Vite / Static SPA :5173)"]
  Browser -->|"REST + Cookies + SSE"| API["apps/api (Fastify 5 :3000)"]
  Browser -->|"Presigned PUT/GET"| MinIO["MinIO S3 Storage (:9000)"]

  API --> PG["PostgreSQL 16 (:5432)"]
  API --> Redis["Redis 7 (:6379)"]
  API --> MinIO

  Worker["apps/worker (Outbox Relay + BullMQ)"] --> PG
  Worker --> Redis
  Worker --> MinIO
  Worker --> Mailpit["Mailpit SMTP (:1025 / UI :8025)"]
  Worker -.->|"Optional AI_ENABLED=true"| Ollama["Ollama Local LLM (:11434)"]

  API -.->|"Redis Pub/Sub SSE fan-out"| Redis
```

Future low-cost production path: reverse proxy (Caddy/Nginx TLS) → 1–N stateless `apps/api` instances + 1–2 `apps/worker` instances → managed Postgres + Redis + S3-compatible bucket (R2/S3/self-hosted MinIO) + transactional SMTP.

## 3. Backend module boundaries (`apps/api/src/modules/`)

Modules communicate via exported service interfaces inside the same process; no cross-module direct writes to another module's owned tables without going through its service or a shared transaction helper.

| Module | Owned tables | Core responsibilities |
|---|---|---|
| `auth` | `refresh_sessions`, `invitations` | Register org, login, refresh rotation + reuse detection, logout, password hashing (Argon2id), cookie/CSRF middleware |
| `organisations` | `organisations`, `organisation_counters` | Org CRUD (platform admin), settings/policies, atomic `report_number` generation |
| `users` | `users`, `memberships` | User management, role/dept/zone assignment, soft delete/suspend |
| `departments` | `departments` | Dept CRUD, category routing rules JSON, SLA duration rules JSON |
| `zones` | `zones` | Zone CRUD, bbox/GeoJSON boundary containment check (PostGIS optional) |
| `workers` | `worker_profiles` | Worker skills, availability, max tasks, workload query |
| `reports` | `reports` | Create, list (cursor/FTS/filter), detail (visibility-projected), triage, reopen, cancel |
| `attachments` | `report_attachments` | Presigned PUT/GET generation, API multipart upload, MIME sniff, checksum verify, cleanup |
| `assignments` | `assignments` | Scoring engine, atomic manual/auto-assign, accept, reject, request reassign, block/unblock, complete |
| `verification` | (updates `reports` via `reports` tx) | Supervisor verify / send back to `in_progress`, reopen policy check |
| `deduplication` | `report_merges` | Candidate query (geo + `tsvector`/trigram), canonical merge transaction |
| `ai` | `ai_suggestions` | Suggestion listing, officer accept/dismiss audit; invokes worker job (never direct blocking LLM call in request) |
| `notifications` | `notifications`, `user_notification_preferences` | In-app list/mark-read, preference CRUD, dispatch enqueue |
| `events-sse` | (reads `report_events` + Redis Pub/Sub) | Authenticated SSE stream, org/role filtering, `Last-Event-ID` catch-up, heartbeat |
| `analytics` | `daily_metrics` | Dashboard summary (Redis 30s cache), SLA breakdown, workload aggregates |
| `audit` | `report_events`, `outbox_events`, `idempotency_keys`, `dead_letter_jobs` | Shared tx append helpers, idempotency middleware, DLQ list/replay API |
| `health` | — | `/health` (liveness), `/ready` (Postgres, Redis, MinIO checks) |

## 4. Transactional write & outbox sequence

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant A as apps/api
  participant DB as PostgreSQL
  participant R as Redis
  participant W as apps/worker
  participant M as Mailpit / Ollama

  C->>A: "POST /api/v1/reports (Idempotency-Key)"
  A->>A: "Validate Zod + Auth + CSRF + Tenant scope"
  A->>DB: "BEGIN tx"
  A->>DB: "Claim idempotency_keys row (ON CONFLICT)"
  A->>DB: "Increment organisation_counters (report_number)"
  A->>DB: "INSERT reports + report_events + outbox_events"
  A->>DB: "Update idempotency_keys with 201 snapshot"
  A->>DB: "COMMIT"
  A-->>C: "201 Created + X-Request-Id + report_number"

  loop Every 500ms (SKIP LOCKED batch=50)
    W->>DB: "SELECT outbox_events WHERE status='pending' AND available_at<=now() FOR UPDATE SKIP LOCKED"
    W->>R: "Enqueue BullMQ jobs (jobId = outbox.id for idempotency)"
    W->>DB: "Mark outbox_events status='published', processed_at=now()"
  end

  W->>M: "Run report-ai / deduplication / notifications"
  W->>R: "PUBLISH civicops:sse:{org_id} event payload"
  R-->>A: "Pub/Sub message"
  A-->>C: "SSE event push (if subscribed & authorized)"
```

## 5. Background event, retry & DLQ flow

```mermaid
flowchart LR
  Outbox["PG outbox_events"] -->|"Poll FOR UPDATE SKIP LOCKED"| Relay["Outbox Relay"]
  Relay -->|"jobId = outbox_id"| Q1["report-ai (3 retries)"]
  Relay -->|"jobId = outbox_id"| Q2["deduplication (2 retries)"]
  Relay -->|"jobId = outbox_id"| Q3["notifications (5 retries)"]
  Cron["BullMQ Repeatable Cron"] --> Q4["sla (every 1 min)"]
  Cron --> Q5["analytics (daily + hourly)"]
  Cron --> Q6["cleanup (hourly)"]

  Q1 & Q2 & Q3 & Q4 & Q5 & Q6 -->|"Exhausted retries"| DLQ["PG dead_letter_jobs"]
  DLQ -->|"Admin inspect / replay API"| Relay
```

### Queue catalog

| Queue | Trigger / Schedule | Retries & backoff | Concurrency | Idempotency strategy |
|---|---|---|---|---|
| `report-ai` | `report.created`, `report.reopened` | 3 attempts, exp backoff 2s (2s/4s/8s) | 4 | Skip if `ai_suggestions` exists for `(report_id, suggestion_type, prompt_version)` |
| `deduplication` | `report.created`, `report.updated_location` | 2 attempts, exp backoff 3s | 4 | Upsert/replace open candidate set for `report_id`; skip if already merged |
| `notifications` | Status change, assignment, SLA escalation, invite | 5 attempts, exp backoff 2s (up to 32s) | 8 | Deduplicate by `(event_id, user_id, channel)` unique key / Redis key |
| `sla` | Repeatable cron `* * * * *` | 2 attempts, fixed 10s | 1 (singleton) | Only escalate rows `WHERE sla_escalated_at IS NULL AND due_at < now()` inside tx |
| `analytics` | Repeatable cron `*/15 * * * *` + nightly `0 2 * * *` | 3 attempts, exp backoff 5s | 1 | `INSERT ... ON CONFLICT (organisation_id, metric_date, department_id, zone_id) DO UPDATE` |
| `cleanup` | Repeatable cron `0 * * * *` | 2 attempts, fixed 30s | 1 | Delete expired `upload_status='pending'` (>24h), expired `idempotency_keys`, expired `refresh_sessions` (>30d past expiry) |

Every job handler catches permanent errors (e.g., malformed payload, deleted org) and moves them straight to `dead_letter_jobs` without wasting retries (`UnrecoverableError`). Transient failures retry until exhausted, then persist `{queue_name, job_id, job_name, organisation_id, payload_json, error_message, attempts_made}` to `dead_letter_jobs`.

**Delivery guarantee**: At-least-once from outbox to BullMQ (never falsely claim exactly-once). Handlers are idempotent so duplicate deliveries cause no duplicate side effects.

## 6. Real-time SSE architecture

- Endpoint: `GET /api/v1/stream/events` (authenticated via HTTP-only cookie; scoped to user's `organisation_id`, `role`, `department_id`, `zone_id`, and own `reporter_id`/`worker_id`).
- Fan-out: Workers publish minimal JSON notifications to Redis Pub/Sub `civicops:sse:{organisation_id}`. API instances subscribe per active org and filter each event through the same visibility projection helper used by `GET /reports/:id` before writing to client sockets.
- Reconnect & replay:
  - Clients send `Last-Event-ID: <report_event_seq>`.
  - API replays missed rows from `report_events` (`seq > lastEventId` inside authorized scope, capped at last 100 events / 10 minutes).
  - If gap exceeds cap or `Last-Event-ID` is invalid/missing, API sends `event: snapshot_required` so the client invalidates TanStack Query caches and refetches fresh state (never silently drops updates).
- Heartbeat: `: ping\n\n` comment every 25s to keep proxies alive. Max 500 concurrent connections target per API instance (see [PERFORMANCE.md](./PERFORMANCE.md)).
- Headers: `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`, `X-Accel-Buffering: no`.

## 7. Failure modes & degradation

| Dependency down | API impact | Data loss? | Recovery / UX |
|---|---|---|---|
| PostgreSQL down | `/ready` returns `503`; writes fail with `503 SERVICE_UNAVAILABLE` | No (failed tx rolls back) | Clients retry with same `Idempotency-Key`; orchestrator restarts/alerts |
| Redis down | Rate limiter falls back to conservative in-memory per-IP bucket; dashboard cache bypassed (reads PG directly); SSE degrades to client 15s polling; outbox rows stay `pending` in PG | No | Once Redis returns, outbox relay drains pending rows automatically |
| MinIO down | Report creation **still succeeds** (no image required). Attachment presign/upload returns `503 ATTACHMENT_STORAGE_UNAVAILABLE` | No DB data loss | UI offers "Retry upload later" queue in IndexedDB/memory + clear banner |
| Mailpit / SMTP down | `notifications` job retries (5x exp backoff) then lands in `dead_letter_jobs`; in-app notification still saved in PG | No | `org_admin` replays DLQ after SMTP recovers |
| Ollama down / timeout (>5s) | `report-ai` falls back cleanly to deterministic keyword rules (`model_name='keyword-rules'`); core workflows unaffected | No | Badge shows rule-based suggestion |
| Worker crash mid-job | Outbox lock (`locked_at`) expires after 60s -> row re-picked. BullMQ stalled job checker re-queues job after lock duration | No (idempotent handlers) | Monitor worker heartbeat + queue depth |
| Concurrent assignment race | Loser tx hits lock wait then version mismatch or `23505` unique violation -> returns `409 ASSIGNMENT_CONFLICT` | No | UI refetches report & active assignment |

## 8. Scaling decisions & trade-offs

| Decision | Chosen for v1 | Trade-off | Trigger to revisit |
|---|---|---|---|
| Modular monolith | 1 API + 1 worker | Shared CPU/memory pool across modules | Sustained module hotspot needing independent runtime/scaling |
| PostgreSQL outbox + BullMQ | Strong consistency, zero extra broker | 500ms polling latency, DB write overhead | >5,000 events/sec sustained → Debezium/CDC or Kafka/NATS |
| Redis Pub/Sub for SSE | Multi-instance fan-out, zero extra infra | Pub/Sub itself non-durable (solved via PG `report_events` replay) | >10k concurrent SSE connections → dedicated gateway |
| PostGIS optional | Zero custom DB extension friction locally | Bbox+Haversine slightly slower on huge polygons | >250k geo reports or complex ward polygons → enable PostGIS `GIST` |
| Redis dashboard cache (30s TTL) | Offloads expensive aggregates | Up to 30s staleness on KPIs (explicit "As of" timestamp) | Real-time SLAs needed → incremental materialized views |
