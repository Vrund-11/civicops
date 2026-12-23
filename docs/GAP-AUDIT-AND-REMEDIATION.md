# CivicOps — Functional, UI, API & Logic Gap Audit

> **Status:** Spec Only — awaiting approval before implementation.
> **Scope:** Full audit of `apps/api`, `apps/web`, `apps/worker`, `packages/contracts`, `e2e`, and `docs`.

---

## Summary Counts

- **P0 (Broken / Blocking):** 4
- **P1 (Missing Operational CRUD / Logic / Wiring):** 15
- **P2 (Polish / Unused Endpoints / Doc Drift):** 6

---

## P0 — Broken / Blocking

### C-P0-1: OpenStreetMap `403 Access blocked` Tile Error
- **Where:**
  - `apps/web/index.html:10` — sets `<meta name="referrer" content="no-referrer" />`.
  - `apps/web/src/components/LeafletMap.tsx:84-96` — hardcodes `https://tile.openstreetmap.org/{z}/{x}/{y}.png` with no fallback tile provider.
  - `apps/api/src/app.ts:95-103` — production Helmet CSP `imgSrc` only allows `https://tile.openstreetmap.org`.
  - `e2e/visual-qa.spec.ts:13` — ignores `tile.openstreetmap.org` console errors.
- **Root Cause:** `no-referrer` strips the browser `Referer` header, violating OSM's volunteer tile usage policy (`http://osm.wiki/Blocked`) -> HTTP `403` across every map tile on `localhost:5173`.
- **Implementation Plan:**
  1. Change `apps/web/index.html` referrer meta to `strict-origin-when-cross-origin`.
  2. Configure `VITE_TILE_URL` (defaulting to CARTO Voyager `https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png` with proper OSM + CARTO attribution) plus automatic failover if primary tiles fire `tileerror >= 3`.
  3. Update `apps/api/src/app.ts` CSP `imgSrc` to permit `https://*.basemaps.cartocdn.com` and `https://tile.openstreetmap.org`.
  4. Remove console error suppression in `e2e/visual-qa.spec.ts` and assert map tiles load (`HTTP 200`).
  5. Retake `docs/images/map-view.png` after fix.

### C-P0-2: Multipart Attachment Fallback Drops `evidenceStage` -> Worker Completion Blocked (`422`)
- **Where:**
  - `apps/web/src/lib/api.ts:255-259`
  - `apps/api/src/modules/attachments/routes.ts:305, 323-328`
  - `apps/api/src/modules/assignments/routes.ts:1164-1208`
- **Root Cause:** `FormData` appends `'file'` **before** `'evidenceStage'`. `@fastify/multipart`'s `req.file()` only populates `.fields` sent before the file part, so `evidenceStage` becomes `undefined` and defaults to `'initial'`. When MinIO presign fails and fallback triggers, worker completion photos are saved as `'initial'`, causing `POST /assignments/:id/complete` to reject with `422 EVIDENCE_REQUIRED`.
- **Implementation Plan:**
  1. In `apps/web/src/lib/api.ts`, append `'evidenceStage'` **before** `'file'` in `FormData`.
  2. In `apps/api/src/modules/attachments/routes.ts`, iterate `req.parts()` (or read query/field order-insensitively) so `evidenceStage` is parsed regardless of part order, and cover with an integration test.

### C-P0-3: `platform_admin` Triggers Continuous `404` Loops on SSE & Notifications
- **Where:**
  - `apps/web/src/components/AppShell.tsx:105, 164-190, 277`
  - `apps/web/src/lib/sse.tsx:22-26`
  - `apps/api/src/modules/notifications/routes.ts:36-38`
  - `apps/api/src/modules/events-sse/routes.ts:57-59`
- **Root Cause:** `platform_admin` authenticates with `organisation: null`. `AppShell` and `SseProvider` still call `/api/v1/notifications` and `/api/v1/stream/events`, which immediately return `404 No active organisation` and enter infinite SSE reconnect retries.
- **Implementation Plan:**
  1. Gate `useNotificationsPreview` and `SseProvider` on `Boolean(session?.organisation?.id)`.
  2. Hide org-only notification bell and `/notifications` + `/settings/notifications` nav items when `!session.organisation`.

### C-P0-4: Platform-Provisioned Organisations Have Zero Users / Admin Bootstrap
- **Where:**
  - `apps/api/src/modules/organisations/routes.ts:174-213`
  - `apps/web/src/pages/AdminPages.tsx:926-1053`
- **Root Cause:** `POST /platform/organisations` inserts a bare org row without creating/inviting an initial `org_admin` or seeding default structure.
- **Implementation Plan:**
  1. Extend `POST /platform/organisations` schema with optional `bootstrapAdmin: { email, fullName, password? }` (or `inviteAdminEmail`) returning invite link/created admin cleanly in one transaction.
  2. Update `PlatformOrgsPage` create modal with initial Admin email + name fields and copyable invite link.

---

## P1 — Missing Operational CRUD, Role Scope & Workflow Gaps

### Citizen Flows
- **C-P1-1 Anonymized Public Feed & Coordinate Rounding:** `MyReportsPage.tsx:1-181` lacks the org-enabled anonymized public feed toggle (`useCurrentOrg().publicFeedEnabled`) and status filter chips (`assigned`, `accepted`, `blocked`, `reassignment_requested`, `rejected`, `cancelled`). `apps/api/src/lib/projection.ts:181-190` strips coordinates completely instead of rounding to ~100m (`3` decimal places) for public feed items.
- **C-P1-2 Reopen Eligibility & Owner Guard:** `GET /reports/:reportId` (`projection.ts`) never computes `withinReopenWindow` / `canReopen`, so `ReportDetailPage.tsx:419-421` shows Reopen on expired/max-reopen reports and fails on submit (`422`). Also check `report.reporterId === session.user.id` for `canCancel`/`canReopen`.
- **C-P1-3 Post-Submit Attachments & Offline Upload Queue:** `ReportDetailPage.tsx:669-695` lacks UI to upload additional `initial` or `progress` photos; `ReportNewPage.tsx:222-265` lacks a **Remove** button on failed upload retry cards, leaves orphan `pending` DB rows on failed presigned PUT, and loses pending uploads on reload.
- **C-P1-4 Edit Report (`PATCH /reports/:reportId`):** Missing API & UI for citizens to edit `submitted` reports and for officers to pin/update coordinates on address-only (`withoutPin`) reports during triage.

### Officer & Dispatch Flows
- **C-P1-5 Department/Zone Jurisdiction Enforcement:** `apps/api/src/lib/projection.ts:116-119` & report/assignment/dedup routes ignore `actor.deptId` and `actor.zoneId` for `officer`/`supervisor`, violating `PRD.md` §3 scoping.
- **C-P1-6 Staff Unblock & Force Reassignment Controls:** `POST /assignments/:assignmentId/unblock` and `POST /assignments/:assignmentId/request-reassignment` (`assignments/routes.ts:942-1112`) exist in API but are completely missing from `ReportDetailPage.tsx:407-410`. Add Unblock (with note) on `blocked` and Request Reassignment on active assignments.
- **C-P1-7 Triage Filters & Required Skill:** `TriagePage.tsx:212-265` lacks `departmentId` & `zoneId` filters + Map/List quick toggle; `ReportNewPage.tsx` & `ReportDetailPage.tsx` never expose `requiredSkill` needed by skill-matching rules (`scoring.ts:76-82`).
- **C-P1-8 Duplicate Suggestion & Merge Safety Escalation:** `ReportDetailPage.tsx:120-128, 600-666` renders `duplicate_summary` AI rows inside Triage Suggestion cards with null category/priority buttons; Merge modal (`L1044-1064`) lacks `elevateCanonicalSafetyCritical` checkbox, blocking merges of safety-critical duplicates (`403`). Also fix `ReportNewPage.tsx:206, 496` hardcoded `/my-reports` Back/Cancel links when opened by Officer/Admin.

### Field Worker Flows
- **C-P1-9 Worker Availability Toggle & Workload Summary:** Wire `PATCH /workers/:workerId/profile` (`available`) and `GET /workers/:workerId/workload` in `TasksPage.tsx` / `AppShell.tsx`.
- **C-P1-10 Worker Queue Filters, Photo Preview & Stepper:** Add status/priority search filters on `TasksPage.tsx`, display already-uploaded completion attachments, and fix `STEPPER_STEPS.findIndex` clamping to `0` on `verified` / `reassignment_requested` (`TasksPage.tsx:318-323`).

### Supervisor, Map & Analytics Flows
- **C-P1-11 Separation-of-Duties Guard & Photo Compare:** `GET /reports/:reportId` (`reports/routes.ts:496-504`) drops completed assignment `workerId`, breaking the frontend self-verify disable check (`VerifyPage.tsx:43-44`); `VerifyPage.tsx:128-165` shows filename buttons instead of inline before/after thumbnail comparison.
- **C-P1-12 Dashboard & Map Completeness:** Render `byDepartment` and `byZone` SLA breakdown tables already returned by `/dashboard/sla` (`DashboardPage.tsx:58-65`); add `category`, `safetyCritical`, `q` filters, pagination, and marker clustering on `MapPage.tsx`.

### Admin, Invites & Worker/Realtime Flows
- **C-P1-13 Departments & Zones Edit / Deactivate / Geometry UI:** Wire `PATCH /departments/:id` (incl. `keywords` & supervisor SLA access at `App.tsx:246`) and `PATCH /zones/:id` (`active` toggle + bbox/Leaflet polygon editor) in `AdminPages.tsx` — currently only Create & FK-blocked Delete exist.
- **C-P1-14 Worker Skills, Capacity & Home Zone Admin UI:** Return `workerProfile` in `GET /users` (`users/routes.ts:62-75`) and add Edit Worker Profile modal in `AdminUsersPage` + role/dept/status filters & pagination.
- **C-P1-15 Invitations List/Revoke/Preview & Multi-Org Switcher:** Add `GET /users/invitations` + resend/revoke + dev invite link display, `GET /auth/invitations/:token` preview on `InviteAcceptPage`, fix `.onConflictDoNothing()` on deactivated membership re-accept (`auth/routes.ts:624-634`), expose `duplicate_window_days` in `AdminSettingsPage`, add org edit modal in `PlatformOrgsPage`, and add `GET /auth/memberships` + org switcher in `AppShell`.
- **Worker & SSE Fixes (counted in P1):** Notify officers/supervisors on `'report.reopened'` (`apps/worker/src/handlers/notifications.ts:234-279`); allow re-running AI triage on reopened reports (`report-ai.ts:32-42`); delete expired unconfirmed S3 objects during cleanup (`cleanup.ts:15-21`); handle SSE `auth_expired` + `Last-Event-ID` + `/auth/refresh` in `apps/web/src/lib/sse.tsx`.

---

## P2 — Polish & Doc Drift

1. Wire `GET /merges` into an Admin/Supervisor Merge Audit tab or drawer.
2. Add cursor pagination ("Load more") + `queueName` DLQ filter on `ReportDetailPage` events, `NotificationsPage`, `AdminUsersPage`, and `AdminDlqPage`.
3. Compute true per-dept/zone `duplicate_count` in `apps/worker/src/handlers/analytics.ts:135`.
4. Implement optional Ollama narrative in `analytics/routes.ts:346` when `AI_ENABLED=true`.
5. Update stale `"Spec only"` status headers in `docs/{PRD,SCREENS-AND-FLOWS,API-CONTRACT}.md` and correct inaccurate checkboxes in `docs/IMPLEMENTATION-PLAN.md:72,91`.
6. Retake `docs/images/map-view.png` once P0-1 is fixed.
