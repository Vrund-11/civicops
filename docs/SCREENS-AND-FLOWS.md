# CivicOps — Screens and Flows

Reference: [PRD.md](./PRD.md), [API-CONTRACT.md](./API-CONTRACT.md).
Frontend stack: **React 19 + Vite + Tailwind CSS + React Router + TanStack Query + Leaflet (OpenStreetMap)**.
Status: **Implemented** — React 19 + Vite + Tailwind CSS + Leaflet SPA in `apps/web`.

## 1. Navigation & route map

Routes are guarded by role; backend remains the sole authority.

| Route | Allowed roles | Desktop nav group | Screen purpose |
|---|---|---|---|
| `/login` | Public | — | Sign in + link to demo org registration |
| `/register` | Public | — | Register new demo organisation (`org_admin`) |
| `/invite/:token` | Public | — | Accept staff/citizen invitation |
| `/reports/new` | `citizen`, `officer`, `org_admin` | Primary CTA | Report creation wizard (category/desc, Leaflet pin + fallback address, photo upload) |
| `/my-reports` | `citizen` | Citizen nav | Own reports list + anonymized public toggle if org enabled |
| `/reports/:reportId` | All authorized | Shared detail | Full status timeline (SSE live), map pin, attachments, actions per role, merged-duplicate banner |
| `/triage` | `officer`, `supervisor`, `org_admin` | Operations | Filterable queue (`submitted`/`reopened`/`reassignment_requested`), AI badge, duplicate indicator, quick map/list toggle |
| `/map` | `officer`, `supervisor`, `org_admin` | Operations | Leaflet cluster map of open reports filtered by dept/zone/priority/SLA |
| `/tasks` | `worker` | Field mobile | Mobile-first assigned task cards (`assigned` → `accepted` → `in_progress` → `blocked` → `complete`) |
| `/tasks/:assignmentId` | `worker` | Field mobile | Single-hand field execution view: directions link, callout notes, camera upload, state actions |
| `/verify` | `supervisor`, `org_admin` | Supervision | Queue of `resolved_pending_verification` with before/after photo compare, verify / send-back modal |
| `/dashboard` | `officer`, `supervisor`, `org_admin` | Analytics | KPIs, open by category/zone, SLA compliance, workload table, daily AI/rule summary |
| `/admin/departments` | `org_admin` | Admin | CRUD departments, category routing rules, SLA hours per priority |
| `/admin/zones` | `org_admin` | Admin | CRUD zones with Leaflet polygon/bbox draw or coordinate bounds inputs |
| `/admin/users` | `org_admin` | Admin | Invite users, assign role/dept/zone, edit worker skills/capacity/availability |
| `/admin/settings` | `org_admin` | Admin | Org policies (reopen window, max reopens, public feed, evidence required, dup radius) |
| `/admin/dlq` | `org_admin`, `platform_admin` | Admin / Ops | Dead-letter job viewer with payload inspect, error, Replay / Discard |
| `/platform/orgs` | `platform_admin` | Platform | Multi-org list, create org, suspend/activate |
| `/notifications` | Authenticated | Header bell | Full notification feed + mark read |
| `/settings/notifications` | Authenticated | User menu | In-app/email toggles + event preferences |

## 2. Role-by-role primary flows

1. **Citizen**: `/login` → `/my-reports` → `/reports/new` (drop pin or type address → attach photo → submit) → `/reports/:id` (live SSE timeline, reopen button visible only when `verified` and inside `reopen_window_days`).
2. **Department officer**: `/login` → `/triage` → `/reports/:id` → inspect AI/rule badge (Accept/Modify/Reject suggestion) + Duplicates tab (`Merge into canonical`) → Triage submit → `Auto-assign` preview modal (shows scoring factors + tie-break) → confirm atomic assign.
3. **Field worker (mobile-first)**: `/login` → `/tasks` → tap task → `/tasks/:assignmentId` → `Accept` (or `Reject / Request reassignment` with reason) → `Start work` → optional `Mark blocked` → upload completion photo (`capture="environment"`) + notes → `Complete task`.
4. **Supervisor**: `/login` → `/verify` → open item → side-by-side initial vs completion evidence → `Verify` (or `Send back` with deficiency note) → `/dashboard` (SLA compliance, workload, daily summary).
5. **Organisation admin**: `/admin/departments` → `/admin/zones` → `/admin/users` (invite + configure worker skills/max tasks) → `/admin/settings` → `/admin/dlq` (replay failed email job).
6. **Platform admin**: `/platform/orgs` → create/suspend tenant → monitor platform readiness.

## 3. Leaflet pin picker + fallback address entry

- Map component loads OpenStreetMap tiles (`https://tile.openstreetmap.org/{z}/{x}/{y}.png`) with visible `© OpenStreetMap contributors` attribution.
- Interactive controls: click/tap map to drop marker, drag marker to refine, optional **"Use my current location"** button (explicit user gesture only; handles denied/unavailable geolocation gracefully).
- **Mandatory fallback (no-map / tile-failure / keyboard-only)**:
  - `locationText` (street/landmark) is ALWAYS required (min 4 chars) even when a pin is placed.
  - Explicit checkbox **"Submit without map pin (address only)"** allows reporting when tiles fail, GPS is unavailable, or keyboard user prefers text. Coordinates remain `null` and officer triage can place pin later.
  - Keyboard-accessible numeric Latitude/Longitude inputs synced with marker position so map dragging is never the sole input method.
- **No paid geocoding API**: Address entry stores `locationText` directly; optional Nominatim lookup is NOT auto-called on keystroke (respects OSM rate limits).

## 4. Responsive & mobile-first field worker view

- Target breakpoints: `375px` (field phone portrait), `768px` (tablet), `1280px+` (desktop triage/analytics).
- Field worker `/tasks` & `/tasks/:assignmentId`:
  - Single-column stacked cards; sticky bottom primary action bar (e.g., **Accept task**, **Start work**, **Complete task**).
  - Minimum `44x44px` tap targets; high-contrast status chips (`submitted`, `assigned`, `blocked`, `overdue`).
  - Native mobile photo picker (`<input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" />`).
  - External **"Open in Maps"** link (`geo:<lat>,<lng>` / OSM link) for field navigation.
  - Desktop sidebar collapses to bottom tab bar (`Tasks`, `Alerts`, `Profile`) on `<768px`.

## 5. Loading, empty, error, conflict & offline-upload states

| State | Required UI behavior |
|---|---|
| Loading | Dimension-matched skeleton rows/cards (no layout shift); map container reserves height before tiles load |
| Empty list | Concise contextual message + primary CTA (e.g., "No reports waiting for triage" + "Clear filters") |
| API error (`5xx`/`network`) | Inline alert banner with `requestId` copy button + Retry action (never blank white screen) |
| Validation (`400`/`422`) | Field-level inline error messages linked via `aria-describedby`; preserve entered form values |
| Concurrency conflict (`409`) | Non-destructive banner: *"This report was updated by someone else."* + **Refresh latest** button; disables stale action |
| Merged duplicate report | Top banner showing canonical `report_number` + link ("View active report") |
| SSE disconnected | Subtle status dot ("Live updates paused — polling every 15s") + automatic backoff reconnect |
| MinIO down / offline photo upload | Report text submission **stays enabled**; failed attachment stays in local retry queue (IndexedDB/state) with progress badge, file checksum, and **Retry upload** / **Remove** buttons; warns before navigating away with unsent evidence |
| AI unavailable / fallback | Small neutral pill: `"Rule-based suggestion (local AI offline)"` — never alarms citizen or blocks officer |

## 6. WCAG 2.1 AA accessibility checklist

- [ ] Color contrast >= `4.5:1` normal text, >= `3:1` large text & UI controls (never convey status/priority by color alone — pair with text + icon).
- [ ] All interactive controls keyboard reachable (`Tab`/`Shift+Tab`/`Enter`/`Space`/`Escape`), visible `2px` focus ring.
- [ ] Semantic landmarks (`header`, `nav`, `main`, `aside`), logical `h1`→`h3` heading hierarchy, skip-to-content link.
- [ ] Explicit `<label htmlFor>` on every input; error text bound with `aria-invalid` + `aria-describedby`.
- [ ] Modals/drawers trap focus, close on `Escape`, and restore focus to trigger button.
- [ ] SSE status updates & action toasts announce politely via `aria-live="polite"` (critical errors `role="alert"`).
- [ ] Map picker has non-map address + numeric lat/lng keyboard alternative and descriptive `aria-label`.
- [ ] Images (citizen/completion evidence) include meaningful `alt` text (`"Completion evidence for CIV-2026-000042"`).
- [ ] Respects `prefers-reduced-motion: reduce`.
- [ ] Automated `@axe-core/playwright` check in E2E suite produces 0 critical / 0 serious violations on core pages.
