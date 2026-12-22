# CivicOps — Product Requirements and Technical Specification

## 1. Product summary

CivicOps is a city-issue resolution platform. Citizens report potholes, garbage, broken streetlights, water leaks and similar public problems. Department officers triage reports, assign field workers or contractors, monitor service-level deadlines and verify resolution.

The product must be useful for a small municipality, apartment society, campus or private facility-management company. The implementation should therefore support multiple organisations without hardcoding one city.

## 2. Problem

Residents often report issues through fragmented channels. Requests are lost, duplicated, assigned manually and resolved without transparent follow-up. Officers lack a single view of workload, deadlines, location and proof of completion.

## 3. Goals

- Give citizens a simple way to report and track an issue.
- Route a report to the correct department.
- Prevent duplicate assignments and conflicting updates.
- Give field workers a practical task view.
- Give supervisors SLA, workload and resolution analytics.
- Provide an auditable history of every important action.
- Work as a multi-tenant platform for multiple organisations.

## 4. Non-goals for version one

- Real government identity verification
- Real SMS integration
- Real payment collection
- Automated legal or safety decisions
- Predicting a real-world emergency without human review

Use local notifications and explicit human approval for high-priority classifications.

## 5. Users and permissions

| Role | Responsibilities |
|---|---|
| Citizen | Create reports, add evidence, track and reopen eligible reports |
| Department officer | Triage, classify, assign and change priority |
| Field worker | Accept tasks, update progress and upload evidence |
| Supervisor | Verify completion, manage SLA rules and view analytics |
| Organisation admin | Manage departments, users, zones and policies |
| Platform admin | Manage organisations and platform-level configuration |

Permissions must be checked on the server. The frontend only hides controls; it never defines authority.

## 6. Core workflow

```text
submitted
  → triaged
  → assigned
  → accepted
  → in_progress
  → resolved_pending_verification
  → verified
```

Alternative transitions:

```text
submitted → rejected
assigned → reassignment_requested
in_progress → blocked
verified → reopened
any active state → cancelled, when policy permits
```

### Report creation

1. Citizen selects category or writes a description.
2. Citizen adds location and optional image.
3. API validates payload and creates a report in a transaction.
4. A deduplication job searches nearby open reports.
5. A classification job suggests category and urgency.
6. The report enters the officer triage queue.
7. The citizen receives a report number and status timeline.

### Assignment

The assignment engine considers:

- department/category match;
- worker active status;
- worker zone or distance;
- current workload;
- required skill;
- SLA priority;
- organisation rules.

Assignment must be atomic. Two concurrent workers must not receive the same exclusive task.

### Verification

The field worker submits completion notes and evidence. The supervisor verifies the work. A citizen may reopen a verified report only within a configurable period or when the organisation allows it.

## 7. Functional requirements

### Authentication and organisation setup

- Register a demo organisation.
- Invite users by email token or admin-created credentials.
- Support login, logout, refresh and session revocation.
- Store passwords using bcrypt or Argon2.
- Support organisation-scoped roles.

### Reports

- Create, read and update reports.
- Attach images through pre-signed local object-storage URLs or an API upload endpoint.
- Store latitude, longitude and human-readable location.
- Search by category, status, priority, department, date and zone.
- Show a citizen's own reports.
- Show nearby open reports to officers.

### Triage

- Officer can edit category and priority.
- AI classification is a suggestion, never an automatic final decision.
- Officer can merge a duplicate into a canonical report.
- Every decision is recorded in the audit history.

### Assignment and tasks

- Assign manually or through the assignment engine.
- Accept, reject or reassign a task.
- Prevent assignment to inactive workers.
- Show worker workload.
- Escalate overdue tasks.

### Notifications

- In-app notifications for status changes.
- Email to Mailpit in local development.
- Notification preferences per user.
- Retry failed notification jobs.

### Dashboard

- Open reports by category and zone.
- SLA compliance.
- Average time from submission to triage and resolution.
- Worker workload.
- Reopened-report rate.
- Duplicate-report count.

## 8. AI features

Implement these behind a feature flag:

1. Category suggestion from description and image metadata.
2. Urgency suggestion with an explanation.
3. Similar-report search using text embeddings or PostgreSQL full-text search.
4. Supervisor daily summary.

Fallback behaviour:

- If the local model is unavailable, use keyword rules.
- Never block report creation while waiting for AI.
- Store model name, prompt version, result and reviewer decision.

## 9. Data model

### Core tables

#### organisations

```text
id, name, slug, timezone, status, created_at, updated_at
```

Unique constraint: `(slug)`.

#### users

```text
id, email, password_hash, full_name, phone, status, created_at, updated_at
```

Unique constraint: `(email)`.

#### memberships

```text
id, organisation_id, user_id, role, department_id, status, created_at
```

Unique constraint: `(organisation_id, user_id)`.

#### departments

```text
id, organisation_id, name, category_rules_json, sla_rules_json, active
```

#### zones

```text
id, organisation_id, name, boundary_geometry, active
```

Use PostGIS geometry when available. Otherwise store a bounding polygon or latitude/longitude rules for the first version.

#### reports

```text
id, organisation_id, reporter_id, department_id, category,
description, priority, status, latitude, longitude, location_text,
zone_id, due_at, resolved_at, verified_at, version, created_at, updated_at
```

Indexes:

- `(organisation_id, status, created_at DESC)`
- `(organisation_id, category, status)`
- `(organisation_id, department_id, priority, due_at)`
- geospatial index on location

#### report_attachments

```text
id, report_id, object_key, mime_type, size_bytes, checksum, uploaded_by, created_at
```

#### assignments

```text
id, report_id, worker_id, assigned_by, status, accepted_at, completed_at, created_at
```

Use a partial unique index to prevent more than one active exclusive assignment per report.

#### report_events

```text
id, report_id, actor_id, event_type, from_status, to_status, reason, metadata_json, created_at
```

#### outbox_events

```text
id, organisation_id, aggregate_type, aggregate_id, event_type,
payload_json, status, attempts, available_at, processed_at, created_at
```

#### idempotency_keys

```text
id, organisation_id, key, request_hash, response_status, response_json, expires_at, created_at
```

## 10. API design

Base path: `/api/v1`.

### Authentication

```text
POST /auth/register
POST /auth/login
POST /auth/refresh
POST /auth/logout
GET  /auth/me
```

### Reports

```text
POST /reports
GET  /reports/:reportId
GET  /reports?status=&category=&cursor=
PATCH /reports/:reportId/triage
POST /reports/:reportId/attachments
POST /reports/:reportId/reopen
```

### Assignments

```text
POST /reports/:reportId/assign
POST /reports/:reportId/auto-assign
POST /assignments/:assignmentId/accept
POST /assignments/:assignmentId/reject
POST /assignments/:assignmentId/complete
```

### Verification and analytics

```text
POST /reports/:reportId/verify
GET  /dashboard/summary
GET  /dashboard/sla
GET  /workers/:workerId/workload
GET  /reports/:reportId/events
```

### API rules

- Use cursor pagination for reports and events.
- Return a correlation ID in every response.
- Require an idempotency key for report creation and assignment mutations.
- Return `409 Conflict` for invalid state transitions or concurrency conflicts.
- Return `403 Forbidden` when the user is authenticated but lacks permission.

## 11. Background jobs

| Queue | Job | Retry policy |
|---|---|---|
| report-ai | classify report | 3 retries, exponential backoff |
| deduplication | find nearby similar reports | 2 retries |
| notifications | send in-app/email notification | 5 retries |
| sla | detect overdue reports | scheduled job every minute |
| analytics | aggregate daily metrics | 3 retries |
| cleanup | remove expired temporary uploads | 2 retries |

Every job must be idempotent. Failed jobs go to a dead-letter queue with the error and original payload.

## 12. Scalability and reliability plan

### First version

- Modular monolith
- PostgreSQL with indexes
- Redis for rate limiting and short-lived cache
- Worker process separated from API process
- SSE for real-time updates

### Optimisation work

1. Measure slow queries with `EXPLAIN ANALYZE`.
2. Add composite indexes based on actual query patterns.
3. Cache dashboard summaries for a short TTL.
4. Use cursor pagination.
5. Move image processing and AI calls to workers.
6. Add optimistic version checks to report updates.
7. Add an outbox worker for notifications.

### Concurrency tests

- Two officers assign the same report simultaneously.
- Two citizens submit the same report with the same idempotency key.
- A worker accepts a task while an officer reassigns it.
- A report is reopened while verification is being submitted.

Expected result: one valid transition, no duplicate active assignment and a clear conflict response.

## 13. Testing plan

- Unit tests for transition rules and assignment scoring.
- Integration tests for transactions and constraints.
- API tests for each role.
- Worker tests with repeated job execution.
- Playwright test for citizen report → officer assignment → worker completion → supervisor verification.
- Load tests for report listing, report creation and dashboard reads.
- Security tests for cross-organisation access.

## 14. Implementation sequence

### Milestone 1

Repository, Docker Compose, database, migrations, authentication and role middleware.

### Milestone 2

Report creation, report listing, report details, state machine and audit events.

### Milestone 3

Departments, workers, assignment engine, concurrency protection and dashboards.

### Milestone 4

Attachments, notifications, workers, retries and dead-letter queue.

### Milestone 5

Maps, duplicate detection, AI suggestions and SSE updates.

### Milestone 6

Load testing, security review, documentation, demo accounts and resume metrics.

## 15. Demo script

1. Log in as a citizen.
2. Report a broken streetlight with location and image.
3. Show the AI category suggestion.
4. Log in as an officer in another browser tab.
5. Triage and auto-assign the report.
6. Log in as a field worker.
7. Accept the task and mark it completed with evidence.
8. Log in as a supervisor and verify it.
9. Reopen the browser as the citizen and show the complete timeline.
10. Open the dashboard and show SLA and workload metrics.

