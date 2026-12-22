# CivicOps — Security and Operations

Reference: [API-CONTRACT.md](./API-CONTRACT.md), [ARCHITECTURE.md](./ARCHITECTURE.md), [ANTIGRAVITY-INSTRUCTIONS.md](../../ANTIGRAVITY-INSTRUCTIONS.md).
Status: **Design specification only (no production deployment or penetration test performed).**

## 1. Authentication & session security

- **Password hashing**: Argon2id via `@node-rs/argon2` (prebuilt binaries, avoids Windows node-gyp friction). Parameters: `memoryCost: 65536` (64 MiB), `timeCost: 3`, `parallelism: 1`. Minimum password length: 10 chars (no arbitrary max <128).
- **Tokens & cookies**:
  - `civicops_access`: HS256 (or Ed25519) signed JWT, `15m` TTL, `HttpOnly`, `SameSite=Lax`, `Secure` (`true` in prod, `false` local HTTP via `COOKIE_SECURE`), `Path=/api/v1`. Never stored in `localStorage`/`sessionStorage`.
  - `civicops_refresh`: 32-byte CSPRNG opaque token, `7d` TTL, `HttpOnly`, `SameSite=Lax`, `Secure`, `Path=/api/v1/auth`. Only SHA-256 hash saved in `refresh_sessions`.
- **Refresh rotation & reuse detection**:
  - Every `POST /auth/refresh` atomically marks current row `revoked_at=now(), revoked_reason='rotated'`, sets `replaced_by_id`, and issues a new token sharing `family_id`.
  - If a **revoked** token is presented again → possible theft: immediately revoke ALL rows with that `family_id` (`revoked_reason='reuse_detected'`), clear cookies, log warning (no raw token), return `401`.
- **CSRF defense**: `SameSite=Lax` cookies + strict `Origin` header allowlist check (`=== APP_ORIGIN`) on all state-changing routes.
- **Session revocation triggers**: Logout, password change, user suspend, role/dept/zone change by `org_admin`.

## 2. Authorization & tenant isolation

- **Zero frontend trust**: Every route declares explicit policy (`requireAuth`, `requireRoles([...])`, `requireTenantScope`, `requireJurisdiction`).
- **Centralized scope helper** (`assertReportAccess(actor, report, action)`):
  1. Verify `report.organisation_id === actor.orgId` (unless `platform_admin` audited read). Failure → **`404 NOT_FOUND`** (anti-enumeration).
  2. Apply role + jurisdiction matrix from [PRD.md §4](./PRD.md#4-tenant-jurisdiction--report-visibility-matrix) (check `department_id`, `zone_id`, ownership, or assigned worker). Failure → **`403 FORBIDDEN`**.
  3. Apply field-level projection before returning JSON (strip citizen PII from public feed & worker responses; strip `is_internal` events from citizen responses).
- **Query discipline**: Repository functions require `organisationId` as a mandatory parameter (never optional). ESLint rule / test review verifies no unscoped `reports` queries.
- **Separation of duties**: `verify` rejects if `actor.userId === lastAssignment.workerId`.

## 3. File upload security

- **Allowlist**: `image/jpeg`, `image/png`, `image/webp` only. Reject SVG/HTML/PDF/executables (`415`).
- **Size cap**: `MAX_UPLOAD_BYTES` = `10485760` (10 MB) enforced both in Fastify multipart limit and presigned S3 POST/PUT policy (`content-length-range`).
- **Validation on `complete` / direct upload**:
  1. Read first 4100 bytes from MinIO (or stream) and sniff magic bytes via `file-type`; reject if sniffed MIME doesn't match declared MIME or allowlist (delete rejected object immediately).
  2. Verify SHA-256 checksum matches client declaration (or compute & persist server-side).
  3. Sanitize `original_filename` for display only; store under random key `org/{orgId}/reports/{reportId}/{uuid}.{ext}` (prevents path traversal).
  4. EXIF note: Optional `sharp` re-encode step in Milestone 4 strips GPS/device EXIF metadata before marking `verified` (recommended for citizen privacy on public feeds).
- **Bucket hygiene**: Private bucket (`civicops-attachments`, NO public-read policy). Downloads issued via short-lived presigned GET URL (`300s` TTL) with `ResponseContentDisposition: attachment` (or `inline` only for verified raster images with `X-Content-Type-Options: nosniff`).

## 4. Secrets & `.env.example`

`.env.example` (to be committed in Milestone 1) holds variable names and safe dev defaults ONLY. Real `.env` is `.gitignore`d. In `NODE_ENV=production`, `packages/config` fails fast if `JWT_ACCESS_SECRET` matches dev sentinel or is `<32` chars, if `COOKIE_SECURE !== true`, or if `S3_ACCESS_KEY === 'minioadmin'`.

Required variable names:
```text
NODE_ENV, PORT, HOST, APP_ORIGIN, LOG_LEVEL
DATABASE_URL, DB_POOL_MAX
REDIS_URL
JWT_ACCESS_SECRET, JWT_ACCESS_TTL_SEC, REFRESH_TTL_DAYS, COOKIE_SECURE
S3_ENDPOINT, S3_PUBLIC_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY, S3_FORCE_PATH_STYLE, MAX_UPLOAD_BYTES
SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM
AI_ENABLED, OLLAMA_BASE_URL, OLLAMA_MODEL, OLLAMA_TIMEOUT_MS
RATE_LIMIT_MAX_GLOBAL, RATE_LIMIT_MAX_AUTH, SEED_DEMO_PASSWORD
```

## 5. Logging & PII scrubbing (Pino)

Structured JSON logs to stdout with `requestId` (`X-Request-Id`), `orgId`, `userId` (UUID only), `method`, `route`, `statusCode`, `durationMs`.

Mandatory Pino `redact` paths (replaced with `"[REDACTED]"`):
- `req.headers.authorization`, `req.headers.cookie`, `res.headers["set-cookie"]`
- `*.password`, `*.passwordHash`, `*.token`, `*.refreshToken`, `*.inviteToken`, `*.secret`
- `*.email`, `*.phone`, `*.fullName` (never log citizen contact details or raw report descriptions in info logs)

Audit events in `report_events` keep user UUIDs (`actor_id`), never raw passwords/tokens.

## 6. Rate limiting & HTTP security headers

| Scope | Limit | Store |
|---|---|---|
| Global API per IP | 300 req / min | Redis (`@fastify/rate-limit`, in-memory fallback if Redis down) |
| `POST /auth/login`, `/auth/register`, `/auth/invitations/accept` | 10 req / min per IP + 20 req / 15 min per email hash | Redis |
| `POST /reports` | 20 req / min per user | Redis |
| `POST /reports/:id/attachments*` | 20 req / min per user | Redis |
| `GET /stream/events` | Max 5 concurrent SSE connections per user | In-memory + Redis counter |

Headers via `@fastify/helmet`: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, strict CSP allowing `'self'` + `tile.openstreetmap.org` (`img-src`) + `S3_PUBLIC_ENDPOINT` (`connect-src`/`img-src`). Enable HSTS only behind HTTPS in production.

## 7. Health, readiness & graceful shutdown

- `GET /health`: returns `200 { status: "ok", uptimeSec }` unconditionally while event loop responds (liveness probe).
- `GET /ready`: pings PostgreSQL (`SELECT 1`, 2s timeout), Redis (`PING`, 1s timeout), MinIO (`HeadBucket`, 2s timeout). Returns `200` if PG is up (reports Redis/MinIO status as `degraded` if optional infra blip, OR `503` if PG is down so load balancer stops routing).
- Shutdown on `SIGTERM`/`SIGINT`:
  1. Mark ready state `shutting_down` (`503` on `/ready`).
  2. Close active SSE streams politely (`event: server_shutdown`).
  3. Drain Fastify HTTP server (10s timeout).
  4. Worker: pause outbox poller, finish in-flight BullMQ jobs (20s timeout), close Redis/PG pools cleanly.

## 8. Local backups & restore (planned scripts)

```bash
# Backup PostgreSQL (custom compressed format)
docker compose -f infra/docker-compose.yml exec -T postgres \
  pg_dump -U civicops -Fc civicops > backups/civicops-$(date +%F).dump

# Restore into fresh DB
docker compose -f infra/docker-compose.yml exec -T postgres \
  pg_restore -U civicops -d civicops --clean --if-exists < backups/civicops-YYYY-MM-DD.dump

# Backup MinIO bucket locally via mc container
docker run --rm --network infra_default -v "$PWD/backups:/backups" minio/mc \
  sh -c "mc alias set local http://minio:9000 minioadmin minioadmin && mc mirror local/civicops-attachments /backups/minio"
```

Run a restore drill into a scratch DB at Milestone 6 and confirm row counts + checksums match before claiming backups work.

## 9. Dead-letter queue (DLQ) inspection & replay

1. Admin opens `/admin/dlq` (or `GET /api/v1/admin/dlq?status=open`).
2. Inspect `queue_name`, `error_message`, `attempts_made`, `payload_json`.
3. Resolve root cause (e.g., restart Mailpit, fix bad template).
4. Click **Replay** (`POST /api/v1/admin/dlq/:jobId/replay`): inserts a new job with idempotency key `dlq-replay:<dlq_id>`, updates row `status='replayed'`, `replayed_at=now()`, `replayed_by=actor.id`.
5. Poison/obsolete messages: click **Discard** (records operator + timestamp, never silently drops).

## 10. Honest local-only limitations

- No external WAF, DDoS shield, or managed KMS/secrets vault in local Docker setup.
- Local dev uses HTTP (`COOKIE_SECURE=false`) and default MinIO/Postgres passwords — **never expose local Docker ports directly to the public internet**.
- Mailpit captures email locally; real email deliverability (SPF/DKIM/DMARC/bounces) is not tested.
- No antivirus/malware binary scanner runs on uploads in v1 (mitigated by strict image MIME magic-byte allowlist + private bucket + `nosniff`).
- Not certified for emergency dispatch (911/112), legal compliance, or HIPAA/SOC2 workloads.
- No automatic HA failover for single local Postgres/Redis containers.
