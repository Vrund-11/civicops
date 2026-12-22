# CivicOps — API Contract (`/api/v1`)

Reference: [civicops-prd-techspec.md](./civicops-prd-techspec.md), [DATA-MODEL.md](./DATA-MODEL.md), [SECURITY-AND-OPERATIONS.md](./SECURITY-AND-OPERATIONS.md).
Status: **Design specification only (OpenAPI 3.1 will be generated from Zod schemas via `@fastify/swagger` at `/docs` and `/docs/json`).**

## 1. Global conventions

- Base path: `/api/v1` (exception: `/docs` Swagger UI in non-production).
- Content-Type: `application/json` (except multipart attachment fallback & SSE stream).
- Correlation ID: Every request accepts optional `X-Request-Id` (validated UUID/alphanumeric <=64 chars; generated UUIDv4 if omitted). Returned in response header `X-Request-Id` and error body `requestId`.
- Versioning: URI major version `/api/v1`. Breaking changes require `/api/v2`.
- Authentication: HTTP-only `SameSite=Lax` cookies:
  - `civicops_access`: signed JWT (15m TTL, `Path=/api/v1`), claims: `{ sub, orgId, role, deptId, zoneId, platformRole, jti }`.
  - `civicops_refresh`: opaque 256-bit token (7d TTL, `Path=/api/v1/auth`), rotated on every refresh.
  - CSRF protection on cookie-authenticated mutations (`POST`/`PATCH`/`PUT`/`DELETE`): verify `Origin` matches `APP_ORIGIN`.
- Dates/Times: ISO-8601 UTC strings (`2026-12-22T12:00:00.000Z`).
- Multi-tenant isolation: Derived solely from verified session (`orgId`), never from body/query `organisationId` (except `platform_admin` endpoints). Cross-tenant IDs return `404 NOT_FOUND`.

## 2. Standard error envelope

```json
{
  "error": {
    "code": "ASSIGNMENT_CONFLICT",
    "message": "Report already has an active assignment or version changed.",
    "details": {
      "reportId": "01941234-abcd-7000-8000-000000000001",
      "expectedVersion": 2,
      "currentVersion": 3
    }
  },
  "requestId": "req-01941234-9f21-7000-8000-112233445566"
}
```

Common status codes: `200`, `201`, `204`, `303` (optional merged redirect), `400 VALIDATION_ERROR`, `401 UNAUTHENTICATED`, `403 FORBIDDEN` (same-tenant unauthorized / CSRF), `404 NOT_FOUND` (missing or cross-tenant), `409` (`INVALID_TRANSITION`, `VERSION_CONFLICT`, `ASSIGNMENT_CONFLICT`, `WORKER_AT_CAPACITY`, `NO_ELIGIBLE_WORKER`, `IDEMPOTENCY_IN_PROGRESS`, `DUPLICATE_EMAIL`), `413 PAYLOAD_TOO_LARGE`, `415 UNSUPPORTED_MEDIA_TYPE`, `422` (`IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`, `REOPEN_WINDOW_EXPIRED`, `EVIDENCE_REQUIRED`), `429 RATE_LIMITED`, `503 SERVICE_UNAVAILABLE`.

## 3. Idempotency-Key semantics

Required header `Idempotency-Key` (8–128 chars, recommended UUIDv4) on:
- `POST /reports`
- `POST /reports/:reportId/assign`
- `POST /reports/:reportId/auto-assign`
- `POST /reports/:reportId/merge`
- `POST /reports/:reportId/reopen`
- `POST /reports/:reportId/verify`

Scoped by `(organisation_id, key, actor_id, method, route_template)` with `request_hash = SHA-256(canonicalJson(body))`:
1. New key → insert `idempotency_keys(status='in_progress')`, execute business tx, store `response_status` + `response_json`, return response with `Idempotency-Replayed: false`.
2. Existing key, `status='completed'`, matching `request_hash` → return stored status & JSON verbatim with `Idempotency-Replayed: true`.
3. Existing key, `status='completed'`, **different `request_hash`** → return **`422 Unprocessable Entity`** (`IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`). *Decision rationale*: separates client bug (reusing a key for a modified payload, never valid to retry) from transient concurrency contention (`409 IDEMPOTENCY_IN_PROGRESS`), matching Stripe/IETF semantics.
4. Existing key, `status='in_progress'` → return **`409 Conflict`** (`IDEMPOTENCY_IN_PROGRESS`, `Retry-After: 1`).
5. Missing header on required route → `400 IDEMPOTENCY_KEY_REQUIRED`.

## 4. Cursor pagination

List endpoints (`/reports`, `/reports/:reportId/events`, `/notifications`, `/users`, `/admin/dlq`) accept `?limit=20&cursor=<opaque>` (`limit` 1..100, default 20).

Cursor encoding: `base64url(JSON.stringify({ v: 1, t: lastCreatedAtIso, id: lastUuid }))` (for `report_events`: `{ v: 1, seq: lastSeq }`). Malformed cursor → `400 INVALID_CURSOR`.

Response envelope:
```json
{
  "data": [ "..." ],
  "page": {
    "nextCursor": "eyJ2IjoxLCJ0IjoiMjAyNi0xMi0yMlQxMjowMDowMC4wMDBaIiwiaWQiOiIwMTk0Li4uIn0",
    "hasMore": true,
    "limit": 20
  }
}
```

## 5. Endpoint catalog

Items marked **`[Added for MVP]`** extend spec §10 with CRUD/admin/realtime routes needed for a complete MVP.

### Health & docs
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/health` | Public | Liveness probe (`200 { status: "ok" }`) |
| `GET` | `/ready` | Public | Readiness probe (PG, Redis, MinIO checks; `503` if PG down) |

### Authentication
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/auth/register` | Public (rate-limited) | Register demo organisation + initial `org_admin` |
| `POST` | `/auth/login` | Public (rate-limited) | Authenticate email/password; sets cookies |
| `POST` | `/auth/refresh` | Refresh cookie | Rotate refresh session; reuse revokes entire family |
| `POST` | `/auth/logout` | Cookie | Revoke current refresh session & clear cookies |
| `GET` | `/auth/me` | Authenticated | Return current user, org, role, dept, zone, permissions |
| `POST` | `/auth/invitations/accept` | Public `[Added for MVP]` | Accept invite token & create/activate membership |

### Organisations & platform `[Added for MVP]`
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/organisations/current` | Authenticated | Read org metadata & safe settings |
| `PATCH` | `/organisations/current` | `org_admin` | Update timezone, `settings_json` policies |
| `GET` | `/platform/organisations` | `platform_admin` | List all orgs (cursor paginated) |
| `POST` | `/platform/organisations` | `platform_admin` | Provision new org |
| `PATCH` | `/platform/organisations/:orgId` | `platform_admin` | Suspend/activate org |

### Users, departments, zones & workers `[Added for MVP except workload]`
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/users` | `org_admin`, `supervisor` | List org members (filter `role`, `departmentId`, `status`) |
| `POST` | `/users/invite` | `org_admin` | Create invitation (emits Mailpit email via outbox) |
| `PATCH` | `/users/:userId/membership` | `org_admin` | Update role, `departmentId`, `zoneId`, `status` (revokes sessions on suspend/role change) |
| `GET` | `/departments` | Authenticated | List org departments |
| `POST` | `/departments` | `org_admin` | Create department + category/SLA rules |
| `PATCH` | `/departments/:departmentId` | `org_admin`, `supervisor` (SLA only) | Update dept routing or SLA rules |
| `DELETE` | `/departments/:departmentId` | `org_admin` | Soft-delete unused department |
| `GET` | `/zones` | Authenticated | List org zones + bbox/GeoJSON |
| `POST` | `/zones` | `org_admin` | Create zone polygon/bbox |
| `PATCH` | `/zones/:zoneId` | `org_admin` | Update zone geometry / active flag |
| `DELETE` | `/zones/:zoneId` | `org_admin` | Soft-delete unused zone |
| `GET` | `/workers` | `officer`, `supervisor`, `org_admin` | List workers with active task counts & skills |
| `PATCH` | `/workers/:workerId/profile` | `org_admin`, `supervisor`, self (`available` only) | Update skills, `maxActiveTasks`, `homeZoneId`, `available` |
| `GET` | `/workers/:workerId/workload` | `officer`, `supervisor`, `org_admin`, self `worker` | Active/completed counts, SLA overdue tasks, avg completion time |

### Reports & merges
| Method | Path | Auth / Scope | Purpose |
|---|---|---|---|
| `POST` | `/reports` | `citizen`, `officer`, `org_admin` | Create report (`Idempotency-Key` req) |
| `GET` | `/reports` | Authenticated (projected) | Filter: `status`, `category`, `priority`, `departmentId`, `zoneId`, `safetyCritical`, `q`, `from`, `to`, `nearLat`, `nearLng`, `radiusMeters`, `cursor`, `limit` |
| `GET` | `/reports/:reportId` | Authenticated (projected) | Detail + active assignment + attachments + AI suggestions (staff). Optional `?follow=canonical` returns `303` to canonical report if merged |
| `PATCH` | `/reports/:reportId/triage` | `officer`, `supervisor`, `org_admin` | Edit category, priority, `departmentId`, `safetyCritical`, optional `reviewSuggestionId`; transitions `submitted`/`reopened` → `triaged` |
| `POST` | `/reports/:reportId/reject` | `officer`, `supervisor`, `org_admin` `[Added for MVP]` | Reject `submitted` report with `reason` |
| `POST` | `/reports/:reportId/cancel` | `citizen` (own `submitted`), `officer`, `supervisor`, `org_admin` `[Added for MVP]` | Cancel eligible report with `reason` |
| `POST` | `/reports/:reportId/reopen` | `citizen` (own in window), `supervisor`, `org_admin` | Reopen `verified` report (`Idempotency-Key` req) |
| `POST` | `/reports/:reportId/verify` | `supervisor`, `org_admin` | Verify or send back (`decision: "verify"|"reject_fix"`) (`Idempotency-Key` req) |
| `GET` | `/reports/:reportId/events` | Authenticated (internal filtered) | Cursor-paginated audit timeline |
| `GET` | `/reports/:reportId/duplicates` | `officer`, `supervisor`, `org_admin` `[Added for MVP]` | Nearby open similar report candidates |
| `POST` | `/reports/:reportId/merge` | `officer`, `supervisor`, `org_admin` `[Added for MVP]` | Merge `:reportId` (source) into `canonicalReportId` (`Idempotency-Key` req) |
| `GET` | `/merges` | `officer`, `supervisor`, `org_admin` `[Added for MVP]` | List recent report merges for audit |

### Attachments
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/reports/:reportId/attachments/presign` | Reporter / assigned worker / staff `[Added for MVP]` | Request presigned PUT URL (TTL 300s) + create `pending` row |
| `POST` | `/reports/:reportId/attachments/:attachmentId/complete` | Same `[Added for MVP]` | Confirm upload; API verifies S3 object size, SHA-256 & magic bytes |
| `POST` | `/reports/:reportId/attachments` | Same | Direct multipart upload fallback (max 10 MB) |
| `GET` | `/reports/:reportId/attachments/:attachmentId/download` | Authorized reader `[Added for MVP]` | Returns `302` or JSON presigned GET URL (TTL 300s) |

### Assignments & tasks
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/reports/:reportId/assign/preview` | `officer`, `supervisor`, `org_admin` `[Added for MVP]` | Dry-run scoring breakdown of top 5 eligible workers |
| `POST` | `/reports/:reportId/assign` | `officer`, `supervisor`, `org_admin` | Atomic manual assign (`Idempotency-Key` req) |
| `POST` | `/reports/:reportId/auto-assign` | `officer`, `supervisor`, `org_admin` | Atomic scored auto-assign (`Idempotency-Key` req) |
| `GET` | `/assignments/mine` | `worker` `[Added for MVP]` | Worker's active & recent task queue |
| `POST` | `/assignments/:assignmentId/accept` | Assigned `worker` | `assigned` → `accepted` |
| `POST` | `/assignments/:assignmentId/reject` | Assigned `worker` | `assigned`/`accepted` → `reassignment_requested` |
| `POST` | `/assignments/:assignmentId/start` | Assigned `worker` `[Added for MVP]` | `accepted` → `in_progress` |
| `POST` | `/assignments/:assignmentId/block` | Assigned `worker` `[Added for MVP]` | `in_progress` → `blocked` |
| `POST` | `/assignments/:assignmentId/unblock` | Assigned `worker`, `officer`, `supervisor`, `org_admin` `[Added for MVP]` | `blocked` → `in_progress` |
| `POST` | `/assignments/:assignmentId/request-reassignment` | Assigned `worker`, `officer`, `supervisor`, `org_admin` `[Added for MVP]` | Move active task to `reassignment_requested` |
| `POST` | `/assignments/:assignmentId/complete` | Assigned `worker` | `in_progress` → `resolved_pending_verification` |

### AI, notifications, SSE, analytics & ops
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/reports/:reportId/ai-suggestions` | `officer`, `supervisor`, `org_admin` `[Added for MVP]` | List AI/rule suggestions & review states |
| `POST` | `/reports/:reportId/ai-suggestions/:suggestionId/review` | `officer`, `supervisor`, `org_admin` `[Added for MVP]` | Record `accepted`/`modified`/`rejected` decision |
| `GET` | `/dashboard/summary` | `officer`, `supervisor`, `org_admin` | Open counts by category/zone, SLA %, avg triage/resolve times, reopened rate, duplicate count (Redis cached 30s) |
| `GET` | `/dashboard/sla` | `officer`, `supervisor`, `org_admin` | Overdue & at-risk (<4h) breakdown by dept/zone/priority |
| `GET` | `/dashboard/daily-summary` | `supervisor`, `org_admin` `[Added for MVP]` | Latest daily summary (Ollama or deterministic SQL template) |
| `GET` | `/notifications` | Authenticated `[Added for MVP]` | User's cursor-paginated in-app notifications + `unreadCount` |
| `POST` | `/notifications/:notificationId/read` | Owner `[Added for MVP]` | Mark single notification read |
| `POST` | `/notifications/read-all` | Authenticated `[Added for MVP]` | Mark all user notifications read |
| `GET` | `/notifications/preferences` | Authenticated `[Added for MVP]` | Read user notification preferences |
| `PATCH` | `/notifications/preferences` | Authenticated `[Added for MVP]` | Update email/in-app/event toggles |
| `GET` | `/stream/events` | Authenticated `[Added for MVP]` | SSE stream (`Last-Event-ID` replay or `snapshot_required`) |
| `GET` | `/admin/dlq` | `org_admin`, `platform_admin` `[Added for MVP]` | Inspect dead-letter jobs |
| `POST` | `/admin/dlq/:jobId/replay` | `org_admin`, `platform_admin` `[Added for MVP]` | Re-enqueue failed job idempotently |
| `POST` | `/admin/dlq/:jobId/discard` | `org_admin`, `platform_admin` `[Added for MVP]` | Mark DLQ entry discarded |

## 6. Key JSON request / response examples

### `POST /api/v1/reports` (Header: `Idempotency-Key: 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d`)

Request:
```json
{
  "category": "streetlight",
  "title": "Streetlight out near Oak & 4th crosswalk",
  "description": "Pole #14 has been completely dark for 3 nights at the school crosswalk.",
  "latitude": 12.9716,
  "longitude": 77.5946,
  "locationText": "Oak Ave & 4th St crosswalk, North Gate"
}
```

Response (`201 Created`, header `X-Request-Id: req-...`, `Idempotency-Replayed: false`):
```json
{
  "id": "01941234-abcd-7000-8000-000000000001",
  "reportNumber": "CIV-2026-000042",
  "status": "submitted",
  "priority": "medium",
  "safetyCritical": false,
  "category": "streetlight",
  "departmentId": "01940000-0000-7000-8000-000000000010",
  "zoneId": "01940000-0000-7000-8000-000000000020",
  "version": 1,
  "dueAt": null,
  "createdAt": "2026-12-22T12:00:00.000Z"
}
```

### `PATCH /api/v1/reports/:reportId/triage`

Request:
```json
{
  "expectedVersion": 1,
  "category": "streetlight",
  "priority": "high",
  "departmentId": "01940000-0000-7000-8000-000000000010",
  "safetyCritical": true,
  "reason": "Dark school crosswalk confirmed by officer.",
  "aiReview": {
    "suggestionId": "01941234-eeee-7000-8000-000000000099",
    "decision": "modified"
  }
}
```

Response (`200 OK`): `{ "id": "...", "status": "triaged", "priority": "high", "safetyCritical": true, "dueAt": "2026-12-23T12:00:00.000Z", "version": 2 }`.

### `POST /api/v1/reports/:reportId/auto-assign` (Header: `Idempotency-Key: ...`)

Request: `{ "expectedVersion": 2, "reason": "Auto-assign closest available lighting tech." }`

Response (`201 Created`):
```json
{
  "assignmentId": "01941234-aaaa-7000-8000-000000000055",
  "reportId": "01941234-abcd-7000-8000-000000000001",
  "workerId": "01940000-0000-7000-8000-000000000077",
  "status": "assigned",
  "reportStatus": "assigned",
  "reportVersion": 3,
  "assignmentMode": "auto",
  "scoreSnapshot": {
    "total": 91,
    "deptMatch": 20,
    "zoneDistance": 25,
    "workload": 20,
    "skill": 15,
    "slaUrgency": 6,
    "orgBonus": 5,
    "activeTasksAtAssign": 1,
    "distanceKm": 0.4
  }
}
```

### `POST /api/v1/assignments/:assignmentId/complete`

Request:
```json
{
  "expectedReportVersion": 5,
  "completionNotes": "Replaced ballast and tested lamp photocell; verified illuminated.",
  "completionAttachmentIds": ["01941234-bbbb-7000-8000-000000000088"]
}
```

### `POST /api/v1/reports/:reportId/verify` (Header: `Idempotency-Key: ...`)

Request: `{ "expectedVersion": 6, "decision": "verify", "reason": "Evening photo confirms full illumination." }`
(Send-back example: `{ "expectedVersion": 6, "decision": "reject_fix", "reason": "Photo is blurry; retake with pole ID visible." }` → moves back to `in_progress`.)

### `POST /api/v1/reports/:reportId/merge` (Header: `Idempotency-Key: ...`)

Request: `{ "canonicalReportId": "01941234-1111-7000-8000-000000000002", "expectedVersion": 1, "reason": "Same pole #14 reported 18m away." }`

Response (`200 OK`): `{ "sourceReportId": "...", "canonicalReportId": "...", "sourceStatus": "cancelled", "canonicalUrl": "/api/v1/reports/01941234-1111-7000-8000-000000000002" }`.

### Error examples

`422 Unprocessable Entity` (reused `Idempotency-Key` with different payload):
```json
{
  "error": {
    "code": "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH",
    "message": "Idempotency-Key was already used with a different request payload."
  },
  "requestId": "req-0194..."
}
```

`409 Conflict` (duplicate concurrent assignment):
```json
{
  "error": {
    "code": "ASSIGNMENT_CONFLICT",
    "message": "Report already has an active exclusive assignment."
  },
  "requestId": "req-0194..."
}
```
