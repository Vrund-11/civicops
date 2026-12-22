# CivicOps — Data Model

Reference: [civicops-prd-techspec.md](./civicops-prd-techspec.md), [00-build-playbook.md](../../00-build-playbook.md), [ARCHITECTURE.md](./ARCHITECTURE.md).
Database: **PostgreSQL 16** (Drizzle ORM + Drizzle Kit SQL migrations). Extensions: `pgcrypto` (optional if using Node `crypto.randomUUID()`), `pg_trgm` (trigram similarity fallback). Optional: `postgis` (later migration; v1 uses bbox + Haversine).
Status: **Design specification only (no migrations created yet).**

## 1. Conventions

- Primary keys: `uuid` (`id`, generated in app as UUIDv7 for B-tree locality or `gen_random_uuid()` fallback).
- Timestamps: `timestamptz NOT NULL DEFAULT now()`.
- Tenant ownership: Every tenant-owned table includes `organisation_id uuid NOT NULL REFERENCES organisations(id)`. Every query MUST filter by `organisation_id` from verified auth context.
- Soft delete: Mutable master/domain tables (`organisations`, `users`, `memberships`, `departments`, `zones`, `reports`, `report_attachments`) carry `deleted_at timestamptz NULL`. Active partial indexes filter `WHERE deleted_at IS NULL`. Append-only tables (`report_events`, `outbox_events`, `report_merges`, `ai_suggestions`, `idempotency_keys`, `refresh_sessions`, `dead_letter_jobs`) do NOT use soft delete; lifecycle uses `status` + retention purge.
- Money: Not applicable in v1 (no payments).
- JSONB columns: Validated at app boundary with Zod schemas from `packages/contracts`.

## 2. Entity-relationship overview

```mermaid
erDiagram
  organisations ||--o{ memberships : "has"
  users ||--o{ memberships : "joins"
  organisations ||--o{ departments : "owns"
  organisations ||--o{ zones : "defines"
  organisations ||--o{ reports : "scopes"
  memberships ||--o| worker_profiles : "extends"
  departments ||--o{ memberships : "assigns"
  departments ||--o{ reports : "routes"
  zones ||--o{ reports : "locates"
  users ||--o{ reports : "submits"
  reports ||--o{ report_attachments : "attaches"
  reports ||--o{ assignments : "tracks"
  users ||--o{ assignments : "executes"
  reports ||--o{ report_events : "audits"
  reports ||--o{ ai_suggestions : "suggests"
  reports ||--o{ report_merges : "canonical"
  organisations ||--o{ outbox_events : "emits"
  organisations ||--o{ idempotency_keys : "deduplicates"
  organisations ||--o{ notifications : "notifies"
  users ||--o{ refresh_sessions : "authenticates"
  organisations ||--o{ daily_metrics : "aggregates"
```

## 3. Table specifications

### 3.1 `organisations`
| Column | Type | Null | Default / Constraint |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `name` | `text` | NO | `CHECK (char_length(name) BETWEEN 2 AND 120)` |
| `slug` | `text` | NO | UNIQUE (`deleted_at IS NULL`), `CHECK (slug ~ '^[a-z0-9-]+$')` |
| `timezone` | `text` | NO | `'UTC'` (IANA TZ validated in app) |
| `status` | `text` | NO | `'active'` (`active`, `suspended`) |
| `settings_json` | `jsonb` | NO | `'{"reopen_window_days":7,"max_reopens":2,"require_completion_evidence":true,"public_report_feed_enabled":false,"duplicate_radius_meters":150,"duplicate_window_days":14,"auto_assign_min_score":30}'` |
| `created_at` / `updated_at` | `timestamptz` | NO | `now()` |
| `deleted_at` | `timestamptz` | YES | `NULL` |

### 3.2 `organisation_counters`
Atomic org-scoped report numbering (`CIV-2026-000042`).
| Column | Type | Null | Default / Constraint |
|---|---|---|---|
| `organisation_id` | `uuid` | NO | PK part 1, FK `organisations(id)` |
| `counter_year` | `smallint` | NO | PK part 2 |
| `last_value` | `bigint` | NO | `0` |
| `updated_at` | `timestamptz` | NO | `now()` |

### 3.3 `users`
| Column | Type | Null | Default / Constraint |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `email` | `text` | NO | stored lowercased; UNIQUE partial index `(lower(email)) WHERE deleted_at IS NULL` |
| `password_hash` | `text` | NO | Argon2id PHC string |
| `full_name` | `text` | NO | `CHECK (char_length(full_name) BETWEEN 1 AND 120)` |
| `phone` | `text` | YES | E.164 validated in app |
| `platform_role` | `text` | NO | `'none'` (`CHECK IN ('none','platform_admin')`) |
| `status` | `text` | NO | `'active'` (`active`, `invited`, `suspended`) |
| `last_login_at` | `timestamptz` | YES | `NULL` |
| `created_at` / `updated_at` | `timestamptz` | NO | `now()` |
| `deleted_at` | `timestamptz` | YES | `NULL` |

### 3.4 `refresh_sessions`
| Column | Type | Null | Default / Constraint |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `user_id` | `uuid` | NO | FK `users(id)` ON DELETE CASCADE |
| `organisation_id` | `uuid` | YES | FK `organisations(id)` (nullable for platform-admin global session) |
| `family_id` | `uuid` | NO | Shared across rotation chain for reuse detection |
| `token_hash` | `text` | NO | UNIQUE (SHA-256 hex of 256-bit opaque token) |
| `replaced_by_id` | `uuid` | YES | FK `refresh_sessions(id)` |
| `revoked_at` | `timestamptz` | YES | `NULL` |
| `revoked_reason` | `text` | YES | `logout`, `rotated`, `reuse_detected`, `admin_revoke`, `password_change` |
| `user_agent_hash` | `text` | YES | SHA-256 truncated (no raw PII bloat) |
| `ip_prefix` | `text` | YES | `/24` or `/48` masked |
| `expires_at` | `timestamptz` | NO | — |
| `created_at` | `timestamptz` | NO | `now()` |

Indexes: `(user_id, revoked_at)`, `(family_id)`, `(expires_at)`.

### 3.5 `memberships`
| Column | Type | Null | Default / Constraint |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `organisation_id` | `uuid` | NO | FK `organisations(id)` |
| `user_id` | `uuid` | NO | FK `users(id)` |
| `role` | `text` | NO | `CHECK IN ('citizen','officer','worker','supervisor','org_admin')` |
| `department_id` | `uuid` | YES | FK `departments(id)` (required for `officer`/`worker`; optional for `supervisor`) |
| `zone_id` | `uuid` | YES | FK `zones(id)` (optional jurisdiction restriction) |
| `status` | `text` | NO | `'active'` (`active`, `inactive`, `suspended`) |
| `created_at` / `updated_at` | `timestamptz` | NO | `now()` |
| `deleted_at` | `timestamptz` | YES | `NULL` |

Unique: `(organisation_id, user_id) WHERE deleted_at IS NULL`. Indexes: `(organisation_id, role, department_id, status)`.

### 3.6 `invitations`
| Column | Type | Null | Default / Constraint |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `organisation_id` | `uuid` | NO | FK `organisations(id)` |
| `email` | `text` | NO | lowercased |
| `role` | `text` | NO | `CHECK IN ('citizen','officer','worker','supervisor','org_admin')` |
| `department_id` | `uuid` | YES | FK `departments(id)` |
| `zone_id` | `uuid` | YES | FK `zones(id)` |
| `token_hash` | `text` | NO | UNIQUE (SHA-256 of invite token) |
| `invited_by` | `uuid` | NO | FK `users(id)` |
| `accepted_at` | `timestamptz` | YES | `NULL` |
| `expires_at` | `timestamptz` | NO | 72h default |
| `created_at` | `timestamptz` | NO | `now()` |

### 3.7 `departments`
| Column | Type | Null | Default / Constraint |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `organisation_id` | `uuid` | NO | FK `organisations(id)` |
| `name` | `text` | NO | — |
| `code` | `text` | NO | e.g., `LIGHTING`, `ROADS`, `WATER`, `SANITATION` |
| `category_rules_json` | `jsonb` | NO | `'{"categories":["streetlight"],"keywords":["lamp","dark"]}'` |
| `sla_rules_json` | `jsonb` | NO | `'{"low_hours":168,"medium_hours":72,"high_hours":24,"critical_hours":6}'` |
| `active` | `boolean` | NO | `true` |
| `created_at` / `updated_at` | `timestamptz` | NO | `now()` |
| `deleted_at` | `timestamptz` | YES | `NULL` |

Unique: `(organisation_id, code) WHERE deleted_at IS NULL`.

### 3.8 `zones`
| Column | Type | Null | Default / Constraint |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `organisation_id` | `uuid` | NO | FK `organisations(id)` |
| `name` | `text` | NO | — |
| `code` | `text` | NO | e.g., `NORTH-01` |
| `boundary_geometry` | `jsonb` | NO | GeoJSON Polygon/MultiPolygon OR bbox object (`{type:'Polygon',coordinates:...}`) |
| `min_lat` / `max_lat` | `double precision` | NO | Precomputed bbox for fast SQL prefilter (`CHECK (-90<=min_lat AND max_lat<=90 AND min_lat<=max_lat)`) |
| `min_lng` / `max_lng` | `double precision` | NO | Precomputed bbox (`CHECK (-180<=min_lng AND max_lng<=180 AND min_lng<=max_lng)`) |
| `centroid_lat` / `centroid_lng` | `double precision` | NO | Distance fallback when worker has no `last_lat/lng` |
| `active` | `boolean` | NO | `true` |
| `created_at` / `updated_at` | `timestamptz` | NO | `now()` |
| `deleted_at` | `timestamptz` | YES | `NULL` |

Unique: `(organisation_id, code) WHERE deleted_at IS NULL`. Optional PostGIS migration adds `geom geometry(MultiPolygon,4326)` + `GIN`/`GiST` index.

### 3.9 `worker_profiles`
| Column | Type | Null | Default / Constraint |
|---|---|---|---|
| `membership_id` | `uuid` | NO | PK, FK `memberships(id)` ON DELETE CASCADE |
| `organisation_id` | `uuid` | NO | FK `organisations(id)` |
| `skills` | `text[]` | NO | `'{}'` (e.g. `['electrical','pothole','plumbing']`) |
| `max_active_tasks` | `smallint` | NO | `5` (`CHECK (max_active_tasks BETWEEN 1 AND 50)`) |
| `home_zone_id` | `uuid` | YES | FK `zones(id)` |
| `last_lat` / `last_lng` | `double precision` | YES | Optional last known location |
| `available` | `boolean` | NO | `true` |
| `shift_notes` | `text` | YES | `NULL` |
| `updated_at` | `timestamptz` | NO | `now()` |

Index: `(organisation_id, home_zone_id, available)`, `GIN (skills)`.

### 3.10 `reports`
| Column | Type | Null | Default / Constraint |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `organisation_id` | `uuid` | NO | FK `organisations(id)` |
| `report_number` | `text` | NO | e.g., `CIV-2026-000042` |
| `reporter_id` | `uuid` | NO | FK `users(id)` |
| `department_id` | `uuid` | YES | FK `departments(id)` |
| `zone_id` | `uuid` | YES | FK `zones(id)` |
| `category` | `text` | NO | e.g., `streetlight`, `pothole`, `garbage`, `water_leak`, `drainage`, `noise`, `safety_hazard`, `other` |
| `required_skill` | `text` | YES | Optional skill tag for assignment scoring |
| `title` | `text` | NO | `CHECK (char_length(title) BETWEEN 4 AND 160)` |
| `description` | `text` | NO | `CHECK (char_length(description) BETWEEN 10 AND 4000)` |
| `priority` | `text` | NO | `'medium'` (`CHECK IN ('low','medium','high','critical')`) |
| `safety_critical` | `boolean` | NO | `false` (AI NEVER clears/auto-resolves when `true`) |
| `status` | `text` | NO | `'submitted'` (CHECK 12 statuses below) |
| `latitude` | `double precision` | YES | Nullable ONLY when submitted via fallback address without pin (`CHECK (-90<=latitude AND latitude<=90)`) |
| `longitude` | `double precision` | YES | `CHECK (-180<=longitude AND longitude<=180)` |
| `location_text` | `text` | NO | Human-readable street/landmark (min 4 chars) |
| `canonical_report_id` | `uuid` | YES | Self-FK `reports(id)` (set on duplicate merge) |
| `due_at` | `timestamptz` | YES | SLA deadline computed from dept `sla_rules_json` |
| `triaged_at` | `timestamptz` | YES | First transition to `triaged` |
| `resolved_at` | `timestamptz` | YES | Transition to `resolved_pending_verification` |
| `verified_at` | `timestamptz` | YES | Transition to `verified` |
| `sla_escalated_at` | `timestamptz` | YES | Set atomically by `sla` cron once |
| `reopen_count` | `smallint` | NO | `0` |
| `completion_notes` | `text` | YES | Last worker completion summary |
| `search_tsv` | `tsvector` | NO | `GENERATED ALWAYS AS (to_tsvector('english', coalesce(report_number,'') || ' ' || coalesce(title,'') || ' ' || coalesce(description,'') || ' ' || coalesce(location_text,''))) STORED` |
| `version` | `integer` | NO | `1` (incremented on every mutation for optimistic concurrency) |
| `created_at` / `updated_at` | `timestamptz` | NO | `now()` |
| `deleted_at` | `timestamptz` | YES | `NULL` |

Constraints:
- `CHECK (status IN ('submitted','triaged','assigned','accepted','in_progress','resolved_pending_verification','verified','rejected','reassignment_requested','blocked','reopened','cancelled'))`
- `CHECK ((latitude IS NULL) = (longitude IS NULL))`
- UNIQUE `(organisation_id, report_number)`

Indexes:
- `(organisation_id, status, created_at DESC) WHERE deleted_at IS NULL`
- `(organisation_id, category, status) WHERE deleted_at IS NULL`
- `(organisation_id, department_id, priority, due_at) WHERE deleted_at IS NULL`
- `(organisation_id, zone_id, status, created_at DESC) WHERE deleted_at IS NULL`
- `(organisation_id, reporter_id, created_at DESC) WHERE deleted_at IS NULL`
- `(organisation_id, latitude, longitude) WHERE deleted_at IS NULL AND latitude IS NOT NULL AND status NOT IN ('verified','rejected','cancelled')` (v1 geo radius prefilter)
- `(organisation_id, due_at) WHERE deleted_at IS NULL AND sla_escalated_at IS NULL AND status IN ('submitted','triaged','assigned','accepted','in_progress','reassignment_requested','blocked','reopened')` (SLA cron scan)
- `GIN (search_tsv)` (full-text search)
- `GIN (description gin_trgm_ops)` (fuzzy duplicate similarity)

### 3.11 `report_attachments`
| Column | Type | Null | Default / Constraint |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `organisation_id` | `uuid` | NO | FK `organisations(id)` |
| `report_id` | `uuid` | NO | FK `reports(id)` |
| `object_key` | `text` | NO | UNIQUE (`org/{org_id}/reports/{report_id}/{uuid}.{ext}`) |
| `original_filename` | `text` | NO | Sanitized basename (display only, never filesystem path) |
| `mime_type` | `text` | NO | Magic-byte verified (`image/jpeg`, `image/png`, `image/webp`) |
| `size_bytes` | `bigint` | NO | `CHECK (size_bytes > 0 AND size_bytes <= 10485760)` |
| `checksum_sha256` | `text` | NO | 64-char hex |
| `evidence_stage` | `text` | NO | `CHECK IN ('initial','progress','completion')` |
| `upload_status` | `text` | NO | `'pending'` (`CHECK IN ('pending','verified','failed','expired')`) |
| `uploaded_by` | `uuid` | NO | FK `users(id)` |
| `created_at` / `updated_at` | `timestamptz` | NO | `now()` |
| `deleted_at` | `timestamptz` | YES | `NULL` |

### 3.12 `assignments`
| Column | Type | Null | Default / Constraint |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `organisation_id` | `uuid` | NO | FK `organisations(id)` |
| `report_id` | `uuid` | NO | FK `reports(id)` |
| `worker_id` | `uuid` | NO | FK `users(id)` |
| `assigned_by` | `uuid` | NO | FK `users(id)` |
| `status` | `text` | NO | `CHECK IN ('assigned','accepted','in_progress','completed','rejected','reassigned','cancelled')` |
| `assignment_mode` | `text` | NO | `CHECK IN ('manual','auto')` |
| `score_snapshot_json` | `jsonb` | YES | Scoring factors & total at assignment time |
| `rejection_reason` | `text` | YES | `NULL` |
| `accepted_at` | `timestamptz` | YES | `NULL` |
| `started_at` | `timestamptz` | YES | `NULL` |
| `completed_at` | `timestamptz` | YES | `NULL` |
| `created_at` / `updated_at` | `timestamptz` | NO | `now()` |

**Critical partial unique index (exclusive active assignment invariant):**
```sql
CREATE UNIQUE INDEX uq_assignments_one_active_per_report
  ON assignments (report_id)
  WHERE status IN ('assigned', 'accepted', 'in_progress');
```
Also index `(organisation_id, worker_id, status)` for fast workload counts.

### 3.13 `report_events` (append-only audit + SSE replay)
| Column | Type | Null | Default / Constraint |
|---|---|---|---|
| `seq` | `bigserial` | NO | Monotonic replay cursor for SSE `Last-Event-ID` |
| `id` | `uuid` | NO | PK |
| `organisation_id` | `uuid` | NO | FK `organisations(id)` |
| `report_id` | `uuid` | NO | FK `reports(id)` |
| `actor_id` | `uuid` | YES | FK `users(id)` (`NULL` = system/worker job) |
| `event_type` | `text` | NO | e.g., `report.created`, `report.triaged`, `assignment.created`, `report.verified`, `report.merged`, `ai.reviewed`, `sla.escalated` |
| `from_status` | `text` | YES | `NULL` on creation |
| `to_status` | `text` | YES | — |
| `reason` | `text` | YES | — |
| `is_internal` | `boolean` | NO | `false` (`true` hides from citizen timeline) |
| `metadata_json` | `jsonb` | NO | `'{}'` |
| `created_at` | `timestamptz` | NO | `now()` |

Indexes: `(report_id, created_at ASC, seq ASC)`, `(organisation_id, seq DESC)`. Never UPDATE or DELETE rows in app code.

### 3.14 `report_merges`
| Column | Type | Null | Default / Constraint |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `organisation_id` | `uuid` | NO | FK `organisations(id)` |
| `source_report_id` | `uuid` | NO | UNIQUE, FK `reports(id)` (a report can be merged once) |
| `canonical_report_id` | `uuid` | NO | FK `reports(id)`, `CHECK (source_report_id <> canonical_report_id)` |
| `merged_by` | `uuid` | NO | FK `users(id)` |
| `similarity_score` | `real` | YES | `0.0..1.0` |
| `reason` | `text` | NO | — |
| `created_at` | `timestamptz` | NO | `now()` |

### 3.15 `ai_suggestions`
| Column | Type | Null | Default / Constraint |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `organisation_id` | `uuid` | NO | FK `organisations(id)` |
| `report_id` | `uuid` | NO | FK `reports(id)` |
| `suggestion_type` | `text` | NO | `CHECK IN ('classification','duplicate_summary','daily_summary')` |
| `source` | `text` | NO | `CHECK IN ('ollama','keyword_rules')` |
| `model_name` | `text` | NO | e.g., `qwen2.5:3b` or `keyword-rules-v1` |
| `prompt_version` | `text` | NO | e.g., `triage-v1.0.0` |
| `suggested_category` | `text` | YES | — |
| `suggested_priority` | `text` | YES | — |
| `safety_flag_suggested` | `boolean` | NO | `false` |
| `confidence` | `real` | YES | `0.0..1.0` |
| `explanation` | `text` | NO | Human-readable rationale |
| `raw_output_json` | `jsonb` | NO | `'{}'` |
| `reviewer_id` | `uuid` | YES | FK `users(id)` |
| `review_decision` | `text` | YES | `CHECK IN ('accepted','modified','rejected')` |
| `reviewed_at` | `timestamptz` | YES | `NULL` |
| `created_at` | `timestamptz` | NO | `now()` |

Unique: `(report_id, suggestion_type, prompt_version)` where `suggestion_type='classification'`.

### 3.16 `notifications` & `user_notification_preferences`
`notifications`: `id uuid PK`, `organisation_id uuid FK`, `user_id uuid FK`, `report_id uuid NULL FK`, `source_event_id uuid NULL` (dedup key), `channel text ('in_app'|'email')`, `type text`, `title text`, `body text`, `payload_json jsonb`, `delivery_status text ('pending'|'sent'|'failed'|'skipped_pref')`, `read_at timestamptz NULL`, `created_at timestamptz`.
Unique: `(source_event_id, user_id, channel) WHERE source_event_id IS NOT NULL`. Index: `(organisation_id, user_id, read_at, created_at DESC)`.

`user_notification_preferences`: PK `(organisation_id, user_id)`, `in_app_enabled boolean default true`, `email_enabled boolean default true`, `event_types_json jsonb default '{"report.created":true,"report.triaged":true,"assignment.created":true,"report.in_progress":false,"report.resolved_pending_verification":true,"report.verified":true,"report.reopened":true,"sla.escalated":true}'`, `updated_at timestamptz`.

### 3.17 `outbox_events`
| Column | Type | Null | Default / Constraint |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `organisation_id` | `uuid` | NO | FK `organisations(id)` |
| `aggregate_type` | `text` | NO | `'report'`, `'assignment'`, `'invitation'` |
| `aggregate_id` | `uuid` | NO | — |
| `event_type` | `text` | NO | e.g., `report.created` |
| `payload_json` | `jsonb` | NO | — |
| `status` | `text` | NO | `'pending'` (`pending`, `processing`, `published`, `failed`) |
| `attempts` | `smallint` | NO | `0` |
| `available_at` | `timestamptz` | NO | `now()` |
| `locked_at` | `timestamptz` | YES | `NULL` |
| `processed_at` | `timestamptz` | YES | `NULL` |
| `last_error` | `text` | YES | `NULL` |
| `created_at` | `timestamptz` | NO | `now()` |

Index: `(status, available_at) WHERE status IN ('pending','processing')`.

### 3.18 `idempotency_keys`
| Column | Type | Null | Default / Constraint |
|---|---|---|---|
| `id` | `uuid` | NO | PK |
| `organisation_id` | `uuid` | NO | FK `organisations(id)` |
| `key` | `text` | NO | Client `Idempotency-Key` (8–128 chars) |
| `actor_id` | `uuid` | NO | FK `users(id)` |
| `method` | `text` | NO | `POST`, `PATCH` |
| `path` | `text` | NO | Normalized route template |
| `request_hash` | `text` | NO | SHA-256 of canonicalized JSON body |
| `status` | `text` | NO | `'in_progress'` (`in_progress`, `completed`) |
| `response_status` | `smallint` | YES | HTTP code saved on completion |
| `response_json` | `jsonb` | YES | Full body snapshot |
| `expires_at` | `timestamptz` | NO | `now() + interval '24 hours'` |
| `created_at` | `timestamptz` | NO | `now()` |

Unique: `(organisation_id, key, actor_id, method, path)`. Index: `(expires_at)`.

### 3.19 `dead_letter_jobs` & `daily_metrics`
`dead_letter_jobs`: `id uuid PK`, `queue_name text`, `job_id text`, `job_name text`, `organisation_id uuid NULL`, `payload_json jsonb`, `error_message text`, `attempts_made smallint`, `status text ('open'|'replayed'|'discarded')`, `failed_at timestamptz`, `replayed_at timestamptz NULL`, `replayed_by uuid NULL`. Index: `(organisation_id, status, failed_at DESC)`.

`daily_metrics`: PK `(organisation_id, metric_date, department_id_key, zone_id_key)` (use sentinel UUID `00000000-0000-0000-0000-000000000000` for org-wide rollups), `open_count`, `created_count`, `resolved_count`, `verified_count`, `reopened_count`, `duplicate_count`, `sla_met_count`, `sla_breached_count`, `avg_triage_seconds double precision`, `avg_resolve_seconds double precision`, `updated_at timestamptz`.

## 4. State machine transition table

Every transition runs inside a DB transaction, locks `reports` row `FOR UPDATE`, validates `expectedVersion` (`409 VERSION_CONFLICT`), inserts `report_events` + `outbox_events`, and increments `reports.version`. Any `(from_status, action/to_status)` pair NOT listed below returns `409 INVALID_TRANSITION`.

| From status | To status | Allowed roles | Preconditions | Side effects (`report_events` + `outbox_events`) |
|---|---|---|---|---|
| `(new)` | `submitted` | `citizen`, `officer`, `org_admin` | Valid category/title/desc/location; `Idempotency-Key` | `report.created`; outbox triggers `report-ai`, `deduplication`, `notifications` |
| `submitted` | `triaged` | `officer`, `supervisor`, `org_admin` | `department_id` set, `priority` set, `due_at` computed | `triaged_at = coalesce(triaged_at, now())`; `report.triaged` |
| `submitted` | `rejected` | `officer`, `supervisor`, `org_admin` | Non-empty `reason` (min 5 chars) | `report.rejected` |
| `triaged` | `assigned` | `officer`, `supervisor`, `org_admin` | Target worker `active`, `available`, same org & dept; no active assignment | Insert `assignments(status='assigned')`; `assignment.created` |
| `assigned` | `accepted` | assigned `worker` | Assignment row `status='assigned'` | `assignments.status='accepted'`, `accepted_at=now()`; `assignment.accepted` |
| `assigned` | `reassignment_requested` | assigned `worker`, `officer`, `supervisor`, `org_admin` | Non-empty `reason`; worker reject marks assignment `'rejected'`, officer reassign flow | `assignments.status='rejected'|'reassigned'`; `assignment.reassignment_requested` |
| `reassignment_requested` | `assigned` | `officer`, `supervisor`, `org_admin` | Active worker, no active assignment | New `assignments(status='assigned')`; `assignment.created` |
| `reassignment_requested` | `triaged` | `officer`, `supervisor`, `org_admin` | Optional `reason` | Return to dept triage queue; `report.unassigned` |
| `accepted` | `in_progress` | assigned `worker` | Assignment row `status='accepted'` | `assignments.status='in_progress'`, `started_at=now()`; `report.in_progress` |
| `accepted` | `reassignment_requested` | assigned `worker` | Non-empty `reason` | `assignments.status='rejected'`; `assignment.reassignment_requested` |
| `in_progress` | `blocked` | assigned `worker` | Non-empty `reason` | `report.blocked` |
| `in_progress` | `resolved_pending_verification` | assigned `worker` | `completion_notes` non-empty; >=1 verified `completion` attachment if `require_completion_evidence=true` | `assignments.status='completed'`, `completed_at=now()`, `resolved_at=now()`; `report.resolved_pending_verification` |
| `blocked` | `in_progress` | assigned `worker`, `officer`, `supervisor`, `org_admin` | Optional unblock note | `report.unblocked` |
| `blocked` | `reassignment_requested` | assigned `worker`, `officer`, `supervisor`, `org_admin` | Non-empty `reason` | Close current assignment `'reassigned'`; `assignment.reassignment_requested` |
| `resolved_pending_verification` | `verified` | `supervisor`, `org_admin` | Cannot be same user as worker who completed it (separation of duties) | `verified_at=now()`; `report.verified` |
| `resolved_pending_verification` | `in_progress` | `supervisor`, `org_admin` | Non-empty `reason` (deficiency note) | Reopen latest assignment to `in_progress` (if worker active) or move to `reassignment_requested`; `report.verification_rejected` |
| `verified` | `reopened` | `citizen` (own), `supervisor`, `org_admin` | Citizen: `now() <= verified_at + reopen_window_days` AND `reopen_count < max_reopens`. Supervisor/admin may override window with reason | `reopen_count + 1`, `verified_at = NULL`, `resolved_at = NULL`, recompute `due_at`; `report.reopened` (triggers AI/SLA re-eval) |
| `reopened` | `triaged` | `officer`, `supervisor`, `org_admin` | `department_id` set | `report.triaged` |
| `reopened` | `assigned` | `officer`, `supervisor`, `org_admin` | Active worker, no active assignment | New `assignments(status='assigned')`; `assignment.created` |
| `submitted` | `cancelled` | `citizen` (own), `officer`, `supervisor`, `org_admin` | Non-empty `reason` | `report.cancelled` |
| `triaged`, `assigned`, `reassignment_requested`, `accepted`, `in_progress`, `blocked` | `cancelled` | `officer`, `supervisor`, `org_admin` | Non-empty `reason`; cannot cancel `safety_critical` without `supervisor`/`org_admin` | Cancel active assignment if any (`status='cancelled'`); `report.cancelled` |

Note on `409` races:
- `accept` vs `reassign`: both lock `reports FOR UPDATE`. Whoever acquires lock first wins; loser sees mutated status/`version` and returns `409 ASSIGNMENT_CONFLICT`.
- `reopen` vs `verify`: same `reports FOR UPDATE` + `version` check.

## 5. Atomic exclusive assignment transaction

```sql
BEGIN;
-- 1. Lock report row and verify org scope + optimistic version + allowed status
SELECT id, status, department_id, zone_id, version, priority, required_skill, latitude, longitude
FROM reports
WHERE id = $1 AND organisation_id = $2 AND deleted_at IS NULL
FOR UPDATE;
-- App checks: exists (else 404), version == expectedVersion (else 409 VERSION_CONFLICT),
-- status IN ('triaged','reassignment_requested','reopened') (else 409 INVALID_TRANSITION)

-- 2. Validate worker active membership & org/dept scope (lock profile to prevent race on capacity if desired)
SELECT m.user_id, wp.max_active_tasks, wp.available
FROM memberships m
JOIN worker_profiles wp ON wp.membership_id = m.id
WHERE m.organisation_id = $2 AND m.user_id = $3 AND m.role = 'worker'
  AND m.status = 'active' AND m.deleted_at IS NULL AND m.department_id = $4 AND wp.available = true
FOR SHARE;
-- Check active_task_count < max_active_tasks (else 409 WORKER_AT_CAPACITY)

-- 3. Insert exclusive assignment (backed by uq_assignments_one_active_per_report; SQLSTATE 23505 -> 409)
INSERT INTO assignments (id, organisation_id, report_id, worker_id, assigned_by, status, assignment_mode, score_snapshot_json)
VALUES ($5, $2, $1, $3, $6, 'assigned', $7, $8);

-- 4. Update report status + version
UPDATE reports
SET status = 'assigned', version = version + 1, updated_at = now()
WHERE id = $1 AND version = $9;

-- 5. Append audit event + outbox event + complete idempotency key
INSERT INTO report_events (...) VALUES (...);
INSERT INTO outbox_events (...) VALUES (...);
UPDATE idempotency_keys SET status = 'completed', response_status = 201, response_json = $10 WHERE id = $11;
COMMIT;
```

## 6. Assignment scoring formula & tie-breaking

Used by `POST /reports/:reportId/auto-assign` and assignment suggestion preview. Candidate pool: `memberships.status='active'`, `role='worker'`, `department_id = report.department_id`, `worker_profiles.available = true`, `active_tasks < max_active_tasks`, and `org` rules satisfied. If pool is empty → `409 NO_ELIGIBLE_WORKER`.

**Hard eligibility gates (disqualified if failed):**
1. Same `organisation_id` and `department_id` matching report category rule.
2. `users.status='active'`, `memberships.status='active'`, `worker_profiles.available=true`.
3. `active_tasks < max_active_tasks` (active = `status IN ('assigned','accepted','in_progress')`).
4. If report is `priority='critical'` or `safety_critical=true` AND `report.required_skill` is set → worker MUST possess `required_skill`.

**Weighted score (0–100 points, rounded to 2 decimals):**

| Factor | Max pts | Formula |
|---|---|---|
| Department / category match | 20 | `20` if primary dept matches category rule (hard gate enforces match; `0` reserved for future cross-dept fallback) |
| Zone & distance fit | 25 | `25` if `home_zone_id == report.zone_id`; else `round(25 * max(0, 1 - distance_km / 20), 2)` using Haversine to `last_lat/lng` (or zone centroid); `10` if coords unavailable |
| Current workload headroom | 25 | `round(25 * (1 - active_tasks / max_active_tasks), 2)` |
| Required skill match | 15 | `15` if no `required_skill` OR worker has exact match; `5` if org allows unskilled fallback on non-critical |
| SLA priority urgency fit | 10 | If `priority IN ('critical','high')`: `10` if `active_tasks == 0`, `6` if `active_tasks == 1`, `2` otherwise; else `5` flat |
| Org rule bonus | 5 | `5` if `zone_id` matches preferred shift zone or org custom boost tag in `settings_json`, else `0` |

Minimum threshold: `organisations.settings_json.auto_assign_min_score` (default `30`). If top score < threshold → `409 NO_ELIGIBLE_WORKER`.

**Deterministic tie-breaking (strict order):**
1. Highest `total_score`
2. Lowest `active_tasks`
3. Shortest Haversine `distance_km` (nulls last)
4. Oldest `last_assigned_at` (fair round-robin, nulls first)
5. Ascending `worker_id` (UUID lexical order — guarantees determinism across runs)

Score snapshot stored verbatim in `assignments.score_snapshot_json` for auditability.

## 7. Retention & migration strategy

| Table | Retention | Purge / archive |
|---|---|---|
| `reports`, `report_events`, `report_merges`, `assignments`, `daily_metrics` | Indefinite (audit history) | Soft delete on `reports` only when legally requested (`deleted_at`); never hard-delete events |
| `report_attachments` (`upload_status='pending'`) | 24 hours | `cleanup` job deletes MinIO object + marks `expired` |
| `idempotency_keys` | 24 hours past `expires_at` (48h total) | `cleanup` job hard deletes |
| `refresh_sessions` | 30 days past `expires_at` or `revoked_at` | `cleanup` job hard deletes |
| `notifications` (read) | 180 days | `cleanup` job deletes old read rows; keep unread 365 days |
| `dead_letter_jobs` (`replayed`/`discarded`) | 90 days | `cleanup` job deletes resolved DLQ rows |

**Drizzle Kit migration rules:**
- Schema source lives in `apps/api/src/db/schema/*.ts`.
- Generate versioned SQL files via `drizzle-kit generate` into `apps/api/drizzle/`. Never edit an already-applied migration.
- Apply sequentially with `drizzle-kit migrate` inside CI and startup runbook (never `push` in prod).
- Follow **expand-and-contract** for breaking column changes: (1) add nullable column + dual-write, (2) backfill in chunks, (3) swap reads & add constraint `NOT VALID` → `VALIDATE CONSTRAINT`, (4) drop old column in later release.
