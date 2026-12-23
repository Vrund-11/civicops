# CivicOps — Product Requirements Document (Condensed)

Source of truth: [civicops-prd-techspec.md](./civicops-prd-techspec.md). Precedence and constraints: [ANTIGRAVITY-INSTRUCTIONS.md](../../ANTIGRAVITY-INSTRUCTIONS.md), [00-build-playbook.md](../../00-build-playbook.md).
Status: **Implemented and verified** — see [IMPLEMENTATION-PLAN.md](./IMPLEMENTATION-PLAN.md) and [GAP-AUDIT-AND-REMEDIATION.md](./GAP-AUDIT-AND-REMEDIATION.md).

## 1. Problem & goals

Residents report potholes, garbage, broken streetlights, water leaks, and civic hazards through fragmented channels. Requests get lost, duplicated, manually misrouted, and closed without proof. Officers lack a single view of workload, SLAs, locations, and completion evidence.

Goals:
- Simple citizen reporting and real-time status tracking.
- Deterministic department routing + zone assignment with SLA timers.
- Atomic, conflict-free exclusive task assignment.
- Practical mobile-first task view for field workers.
- Supervisor verification, SLA/workload analytics, and full immutable audit trail.
- Multi-tenant platform supporting municipalities, apartment societies, campuses, and private facility operators.

## 2. Non-goals (v1)

- Real government ID verification / KYC.
- Real SMS / WhatsApp gateways (in-app + local Mailpit only).
- Real payment collection or billing.
- Automated legal, enforcement, or safety decisions.
- Emergency prediction or auto-resolving safety-critical reports without human review.

## 3. Users & roles

| Role | Code | Jurisdiction scope | Capabilities |
|---|---|---|---|
| Citizen | `citizen` | Org member; own reports (plus anonymized public feed if org enables) | Create report, upload initial evidence, view/track own reports, reopen verified report within policy window, cancel own `submitted` report |
| Department officer | `officer` | Assigned `department_id` (and `zone_id` if restricted; null = all zones in dept) | Read dept reports, inspect nearby duplicates, merge duplicates, triage (category/priority/dept/safety_critical), assign/auto-assign/reassign, reject `submitted`, cancel eligible active states, review AI suggestions |
| Field worker | `worker` | Assigned `department_id` + assigned tasks | View own assignments & workload, accept/reject assignment, request reassignment, mark `in_progress`, mark `blocked` / resume, upload progress & completion evidence, mark `resolved_pending_verification` |
| Supervisor | `supervisor` | Assigned `department_id` (or all depts if `department_id` is null) | Verify or send back (`in_progress`) resolved reports, cancel active reports, manage department SLA rules, inspect DLQ read-only/org metrics, read analytics & daily AI summary |
| Organisation admin | `org_admin` | Full `organisation_id` | All supervisor reads + CRUD departments, zones, org settings/policies, invite/manage org users & worker profiles, inspect/replay org DLQ jobs |
| Platform admin | `platform_admin` (`users.platform_role`) | Global across organisations | Create/suspend/list organisations, platform health & config, cross-org support inspection (audited) |

Server-side authority only: frontend visibility is UX convenience, never access control.

## 4. Tenant, jurisdiction & report visibility matrix

Every report belongs to exactly one `organisation_id`, optional `zone_id` (auto-derived from lat/lng or selected), optional `department_id` (mapped from category rules or officer triage), and `reporter_id`.

| Action / Field group | Citizen (own report) | Citizen (other's report, public feed enabled) | Citizen (public feed disabled) | Field worker (assigned) | Field worker (unassigned, same dept) | Officer (same dept + zone scope) | Supervisor (same dept scope) | Org admin (same org) | Platform admin | Cross-tenant user |
|---|---|---|---|---|---|---|---|---|---|---|
| List / read report metadata (id, number, category, status, priority, approx zone, timestamps) | Yes | Yes (anonymized) | `404` | Yes | `404` | Yes | Yes | Yes | Yes (audited) | `404` |
| Exact `latitude`/`longitude` & `location_text` | Yes | Rounded (~100m grid) or zone centroid only | `404` | Yes | `404` | Yes | Yes | Yes | Yes | `404` |
| Reporter PII (`full_name`, `email`, `phone`, `reporter_id`) | Yes (self) | **Hidden** (`null`) | `404` | **Hidden** (contact relay via officer notes only) | `404` | Yes | Yes | Yes | Yes | `404` |
| Internal audit notes / officer triage reasons / AI raw outputs | Status timeline only (no internal notes) | Hidden | `404` | Work-relevant notes only | `404` | Yes | Yes | Yes | Yes | `404` |
| Attachments (`initial` / `progress` / `completion`) | `initial` + `completion` (after verified) | Hidden (unless org marks public-safe) | `404` | All on assigned report | `404` | Yes | Yes | Yes | Yes | `404` |
| Create / upload initial evidence | Yes | No | No | No (unless acting as citizen on own) | No | Yes (on behalf) | No | Yes | No | `404` |
| Triage / Merge / Assign / Reassign | No (`403`) | No | No | No | No | Yes | Yes | Yes | No (read/ops) | `404` |
| Accept / Reject task / Progress / Block / Complete | No | No | No | Yes | `403` | No | No | No | No | `404` |
| Verify / Send back resolved | No | No | No | No | No | No (`403`) | Yes | Yes | No | `404` |
| Reopen `verified` | Yes (within `reopen_window_days`) | No | No | No | No | No | Yes (override) | Yes | No | `404` |
| Cancel report | Own `submitted` only | No | No | No | No | Eligible active | Eligible active | Eligible active | No | `404` |

> **Anti-enumeration**: Cross-tenant resource IDs return `404 NOT_FOUND` (not `403`) to prevent leaking existence of records in other organisations. Same-tenant unauthorized actions return `403 FORBIDDEN`.
> **Public feed privacy**: Anonymized public view defaults to `false` per organisation (`organisations.settings_json.public_report_feed_enabled`). When enabled, PII is stripped and coordinates are rounded to 3 decimal places (~111m).

## 5. Core workflow & 12-state machine

All 12 report statuses: `submitted`, `triaged`, `assigned`, `accepted`, `in_progress`, `resolved_pending_verification`, `verified`, `rejected`, `reassignment_requested`, `blocked`, `reopened`, `cancelled`.

```mermaid
stateDiagram-v2
  [*] --> submitted
  submitted --> triaged: "Officer triage"
  submitted --> rejected: "Officer reject"
  submitted --> cancelled: "Citizen/Officer/Admin cancel"
  triaged --> assigned: "Atomic assign"
  triaged --> cancelled: "Officer/Admin cancel"
  assigned --> accepted: "Worker accept"
  assigned --> reassignment_requested: "Worker reject/request reassign"
  assigned --> cancelled: "Officer/Admin cancel"
  reassignment_requested --> assigned: "Officer reassign"
  reassignment_requested --> triaged: "Officer unassign to queue"
  reassignment_requested --> cancelled: "Officer/Admin cancel"
  accepted --> in_progress: "Worker start"
  accepted --> reassignment_requested: "Worker request reassign"
  accepted --> cancelled: "Officer/Admin cancel"
  in_progress --> blocked: "Worker mark blocked"
  in_progress --> resolved_pending_verification: "Worker complete + evidence"
  in_progress --> cancelled: "Officer/Admin cancel"
  blocked --> in_progress: "Worker/Officer unblock"
  blocked --> reassignment_requested: "Worker/Officer reassign"
  blocked --> cancelled: "Officer/Admin cancel"
  resolved_pending_verification --> verified: "Supervisor verify"
  resolved_pending_verification --> in_progress: "Supervisor reject fix"
  verified --> reopened: "Citizen within window / Supervisor"
  reopened --> triaged: "Officer re-triage"
  reopened --> assigned: "Officer direct reassign"
  rejected --> [*]
  cancelled --> [*]
```

Full guard, preconditions, audit events, outbox events, and `409 Conflict` matrix: [DATA-MODEL.md §4](./DATA-MODEL.md#4-state-machine-transition-table).

### Primary flows

1. **Report creation**: Citizen picks category or enters description, drops map pin (or types address fallback), optionally attaches photo(s). API validates Zod schema, derives `zone_id` and default `department_id`, generates `report_number`, inserts `reports` + `report_events` + `outbox_events` atomically in 1 DB transaction. Worker runs `deduplication` and `report-ai` asynchronously (never blocks creation).
2. **Triage & duplicate merge**: Officer reviews AI suggestion (if any, advisory only), edits category/priority/`safety_critical`, optionally merges duplicate into canonical open report via transactional merge (`canonical_report_id` set, source marked `cancelled` with reason `merged_duplicate`).
3. **Assignment**: Manual or auto-assign via deterministic scoring engine ([DATA-MODEL.md §6](./DATA-MODEL.md#6-assignment-scoring-formula--tie-breaking)). Enforced atomically with `SELECT ... FOR UPDATE` on `reports`, optimistic `version` check, and partial unique index on `assignments`.
4. **Execution & verification**: Field worker accepts, starts, optionally marks blocked, uploads completion evidence (`evidence_stage='completion'`), and completes. Supervisor verifies (`verified`) or rejects fix back to `in_progress` with reason.
5. **Reopen**: Citizen may reopen `verified` report only if `now() <= verified_at + reopen_window_days` (org setting, default 7 days) and `reopen_count < max_reopens` (default 2). Supervisor may override window with audit reason.

## 6. Functional requirements (condensed)

- **Auth & org setup**: Register demo org (creates `org` + first `org_admin`), admin invite token / admin-created credentials, Argon2id hashing, HTTP-only cookie JWT + rotated refresh sessions, logout/revoke.
- **Reports**: Create/read/update/triage/reopen/cancel/merge; attachments via presigned MinIO URL or API multipart endpoint; lat/lng + human-readable location; filter by status, category, priority, department, zone, date range, `safety_critical`, text search; cursor pagination.
- **AI (feature-flagged `AI_ENABLED`)**: Category suggestion, urgency suggestion with explanation, similar-report search (`tsvector`/trigram + geo radius; embeddings optional later), supervisor daily summary. Deterministic keyword fallback always available. Reviewer decision recorded. Safety-critical reports never auto-resolved or auto-reprioritized.
- **Assignment & tasks**: Manual & scored auto-assign, accept/reject/request-reassignment, block/unblock, inactive worker prevention, workload view, 1-minute SLA overdue escalation cron.
- **Notifications**: In-app notifications + Mailpit email in dev, per-user preferences (`user_notification_preferences`), retry with exponential backoff + DLQ, live SSE stream.
- **Dashboard & analytics**: Open reports by category/zone, SLA compliance %, avg time submission→triage and submission→resolution, worker workload, reopened rate, duplicate-report count, daily rollup (`daily_metrics`).

## 7. MVP acceptance criteria

- **AC-1 Multi-tenant isolation**: Automated tests confirm user in `campus-east` receives `404` on any `metro-city` report/assignment/department/zone/attachment/notification ID and cannot list cross-tenant records.
- **AC-2 Auth & RBAC**: Argon2id passwords, refresh rotation detects reuse and revokes token family, every endpoint enforces server-side role + dept + zone check (`403` same-tenant unauthorized, `401` unauthenticated).
- **AC-3 Non-blocking report creation**: `POST /reports` returns `201` with `report_number` even when Ollama is stopped and Redis/worker are slow (outbox row persisted atomically).
- **AC-4 Complete state machine**: All allowed transitions execute and append `report_events` + `outbox_events`; all disallowed transitions return `409 INVALID_TRANSITION`.
- **AC-5 Atomic exclusive assignment**: Concurrent `POST /reports/:id/assign` requests yield exactly 1 `201`/`200` and `409 ASSIGNMENT_CONFLICT` for losers; partial unique index blocks duplicate active assignments at DB layer.
- **AC-6 Idempotency**: Duplicate `POST /reports` or assignment mutation with identical `Idempotency-Key` + payload replays original response without creating duplicates; mismatched payload returns `422 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`.
- **AC-7 Evidence & verification**: Worker cannot transition to `resolved_pending_verification` without completion note (and attachment when org requires `require_completion_evidence=true`). Officer cannot verify (`403`); supervisor can verify or return to `in_progress`.
- **AC-8 AI safety & fallback**: With `AI_ENABLED=false` or Ollama killed, classification runs deterministic keyword rules and writes `ai_suggestions` with `model_name='keyword-rules'`. AI never changes `priority`, `category`, `safety_critical`, or `status` directly.
- **AC-9 Dedup & merge**: Nearby open similar reports surface as merge candidates; merging marks source `cancelled` (`reason='merged_duplicate'`), records `report_merges`, and redirects/links readers to canonical report.
- **AC-10 Notifications & DLQ**: Status changes emit outbox → BullMQ → in-app + Mailpit email respecting user preferences. Failing jobs exhaust retries and land in `dead_letter_jobs`, inspectable and replayable by `org_admin`.
- **AC-11 Responsive UI & a11y**: All 6 roles complete primary flows in Playwright E2E; zero critical/serious axe violations on core views; field worker view usable at `375px` width.
- **AC-12 Honest metrics**: Seeded demo orgs + `EXPLAIN ANALYZE` notes + k6 report saved under `docs/performance/load-test-report.md` before claiming any throughput/latency numbers.
