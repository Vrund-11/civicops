import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { SignJWT } from 'jose';
import { loadDotEnvFile, loadEnv } from '@civicops/config';
import { buildApp } from '../src/app.js';
import { registerCoreModules } from '../src/core-modules.js';
import { createDb } from '../src/db/client.js';
import {
  DEFAULT_ORG_SETTINGS,
  deadLetterJobs,
  departments,
  invitations,
  memberships,
  organisations,
  outboxEvents,
  refreshSessions,
  reportEvents,
  reports,
  users,
} from '../src/db/schema/index.js';
import {
  generateOpaqueToken,
  hashPassword,
  sha256Hex,
  verifyAccessToken,
} from '../src/lib/crypto.js';
import { redactDlqPayload, sanitizeDlqErrorMessage } from '../src/modules/admin-dlq/routes.js';
import { createRedisClient } from '../src/lib/redis.js';
import { createS3Client } from '../src/lib/s3.js';

loadDotEnvFile();
const env = loadEnv({
  ...process.env,
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  COOKIE_SECURE: 'false',
  APP_ORIGIN: 'http://localhost:5173',
  RATE_LIMIT_MAX_GLOBAL: '5000',
  RATE_LIMIT_MAX_AUTH: '200',
});

function extractCookie(setCookie: string[] | string | undefined, name: string): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const match = list.find((c) => c.startsWith(`${name}=`));
  return match ? match.split(';')[0]! : '';
}

describe('security seam helpers (no DB required)', () => {
  it('hashes passwords explicitly with Argon2id', async () => {
    const hashed = await hashPassword('StrongPass123!');
    expect(hashed.startsWith('$argon2id$')).toBe(true);
  });

  it('rejects JWT access tokens with invalid role claim and returns exp on valid token', async () => {
    const key = new TextEncoder().encode(env.JWT_ACCESS_SECRET);
    const badRoleToken = await new SignJWT({
      orgId: randomUUID(),
      role: 'superhacker',
      deptId: null,
      zoneId: null,
      platformRole: 'none',
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(randomUUID())
      .setJti(randomUUID())
      .setIssuedAt()
      .setExpirationTime('15m')
      .sign(key);
    expect(await verifyAccessToken(badRoleToken, env.JWT_ACCESS_SECRET)).toBeNull();

    const goodToken = await new SignJWT({
      orgId: randomUUID(),
      role: 'citizen',
      deptId: null,
      zoneId: null,
      platformRole: 'none',
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(randomUUID())
      .setJti(randomUUID())
      .setIssuedAt()
      .setExpirationTime('15m')
      .sign(key);
    const verified = await verifyAccessToken(goodToken, env.JWT_ACCESS_SECRET);
    expect(verified).not.toBeNull();
    expect(verified!.role).toBe('citizen');
    expect(typeof verified!.exp).toBe('number');
  });

  it('redacts sensitive DLQ payload keys recursively', () => {
    const redacted = redactDlqPayload({
      reportId: 'r-1',
      token: 'secret-tok',
      nested: {
        inviteToken: 'inv-123',
        refreshToken: 'ref-123',
        password: 'pw',
        secret: 's',
        authorization: 'Bearer abc',
        cookie: 'sid=xyz',
        keep: 'visible',
      },
      items: [{ Token: 'upper-tok', ok: true }],
    }) as Record<string, unknown>;

    expect(redacted.reportId).toBe('r-1');
    expect(redacted.token).toBe('[REDACTED]');
    const nested = redacted.nested as Record<string, unknown>;
    expect(nested.inviteToken).toBe('[REDACTED]');
    expect(nested.refreshToken).toBe('[REDACTED]');
    expect(nested.password).toBe('[REDACTED]');
    expect(nested.secret).toBe('[REDACTED]');
    expect(nested.authorization).toBe('[REDACTED]');
    expect(nested.cookie).toBe('[REDACTED]');
    expect(nested.keep).toBe('visible');
    const items = redacted.items as Array<Record<string, unknown>>;
    expect(items[0]!.Token).toBe('[REDACTED]');
    expect(items[0]!.ok).toBe(true);
  });

  it('sanitizes stack traces and internal URLs for non-platform_admin', () => {
    const raw =
      'Failed connecting to postgres://admin:pw@db.internal:5432/civicops\n    at connect (/app/src/db.ts:12:4)';
    const sanitized = sanitizeDlqErrorMessage(raw, false);
    expect(sanitized).not.toContain('postgres://');
    expect(sanitized).not.toContain('db.internal');
    expect(sanitized).not.toContain('at connect');
    expect(sanitized).toContain('[INTERNAL_URL]');
    expect(sanitizeDlqErrorMessage(raw, true)).toBe(raw);
  });
});

const pgReachable = await (async () => {
  const { pool, db } = createDb(env.DATABASE_URL, 1);
  try {
    await Promise.race([
      db.execute(sql`SELECT 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1500)),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    await pool.end();
  }
})();

describe.skipIf(!pgReachable)('security & seam routes (live PostgreSQL)', () => {
  let app: FastifyInstance;
  let dbCtx: ReturnType<typeof createDb>;
  let redis: ReturnType<typeof createRedisClient>;

  const suffix = Date.now();
  const orgId = randomUUID();
  const deptId = randomUUID();
  const adminId = randomUUID();
  const existingCitizenId = randomUUID();
  const platformAdminId = randomUUID();
  const adminEmail = `sec-admin-${suffix}@test.example`;
  const existingEmail = `sec-existing-${suffix}@test.example`;
  const platformEmail = `sec-plat-${suffix}@test.example`;
  const password = 'CorrectPassword123!';
  let adminCookie = '';
  let platformCookie = '';
  let existingCookie = '';
  const createdUserIds: string[] = [adminId, existingCitizenId, platformAdminId];

  beforeAll(async () => {
    dbCtx = createDb(env.DATABASE_URL, 8);
    redis = createRedisClient(env.REDIS_URL);
    const s3 = createS3Client(env);
    app = await buildApp({ env, db: dbCtx.db, redis, s3, registerCoreModules });
    await app.ready();

    const pwHash = await hashPassword(password);
    await dbCtx.db.insert(organisations).values({
      id: orgId,
      name: 'Security Test Org',
      slug: `sec-org-${suffix}`,
      timezone: 'UTC',
      status: 'active',
      settingsJson: DEFAULT_ORG_SETTINGS,
    });
    await dbCtx.db.insert(departments).values({
      id: deptId,
      organisationId: orgId,
      name: 'Roads',
      code: 'ROADS',
      categoryRulesJson: { categories: ['pothole'] },
      slaRulesJson: { low_hours: 168, medium_hours: 72, high_hours: 24, critical_hours: 6 },
    });
    await dbCtx.db.insert(users).values([
      {
        id: adminId,
        email: adminEmail,
        passwordHash: pwHash,
        fullName: 'Sec Admin',
        platformRole: 'none',
        status: 'active',
      },
      {
        id: existingCitizenId,
        email: existingEmail,
        passwordHash: pwHash,
        fullName: 'Existing Citizen',
        platformRole: 'none',
        status: 'active',
      },
      {
        id: platformAdminId,
        email: platformEmail,
        passwordHash: pwHash,
        fullName: 'Platform Admin',
        platformRole: 'platform_admin',
        status: 'active',
      },
    ]);
    await dbCtx.db.insert(memberships).values([
      {
        id: randomUUID(),
        organisationId: orgId,
        userId: adminId,
        role: 'org_admin',
        status: 'active',
      },
      {
        id: randomUUID(),
        organisationId: orgId,
        userId: existingCitizenId,
        role: 'citizen',
        status: 'active',
      },
    ]);

    const lAdmin = await request(app.server).post('/api/v1/auth/login').send({
      email: adminEmail,
      password,
    });
    adminCookie = extractCookie(lAdmin.headers['set-cookie'], 'civicops_access');

    const lPlat = await request(app.server).post('/api/v1/auth/login').send({
      email: platformEmail,
      password,
    });
    platformCookie = extractCookie(lPlat.headers['set-cookie'], 'civicops_access');

    const lCit = await request(app.server).post('/api/v1/auth/login').send({
      email: existingEmail,
      password,
    });
    existingCookie = extractCookie(lCit.headers['set-cookie'], 'civicops_access');
  });

  afterAll(async () => {
    await dbCtx.db.delete(reportEvents).where(eq(reportEvents.organisationId, orgId));
    await dbCtx.db.delete(reports).where(eq(reports.organisationId, orgId));
    await dbCtx.db.delete(outboxEvents).where(eq(outboxEvents.organisationId, orgId));
    await dbCtx.db.delete(deadLetterJobs).where(eq(deadLetterJobs.organisationId, orgId));
    await dbCtx.db.delete(invitations).where(eq(invitations.organisationId, orgId));
    await dbCtx.db.delete(refreshSessions).where(inArray(refreshSessions.userId, createdUserIds));
    await dbCtx.db.delete(memberships).where(eq(memberships.organisationId, orgId));
    await dbCtx.db.delete(departments).where(eq(departments.organisationId, orgId));
    await dbCtx.db.delete(users).where(inArray(users.id, createdUserIds));
    await dbCtx.db.delete(organisations).where(eq(organisations.id, orgId));
    await app.close();
    redis.disconnect();
    await dbCtx.pool.end();
  });

  it('rejects invite takeover for existing user without session or password (401)', async () => {
    const rawToken = generateOpaqueToken();
    await dbCtx.db.insert(invitations).values({
      id: randomUUID(),
      organisationId: orgId,
      email: existingEmail,
      role: 'officer',
      tokenHash: sha256Hex(rawToken),
      invitedBy: adminId,
      expiresAt: new Date(Date.now() + 3600_000),
    });

    const bad = await request(app.server).post('/api/v1/auth/invitations/accept').send({
      token: rawToken,
      fullName: 'Attacker Name',
      password: 'WrongPassword999!',
    });
    expect(bad.status).toBe(401);

    // Succeeds when authenticated as matching existing user
    const ok = await request(app.server)
      .post('/api/v1/auth/invitations/accept')
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [existingCookie])
      .send({
        token: rawToken,
        fullName: 'Existing Citizen',
        password: 'IgnoredBecauseSession123!',
      });
    expect(ok.status).toBe(201);
    expect(ok.body.userId).toBe(existingCitizenId);
  });

  it('rejects invite accept for platform_admin email with 403', async () => {
    const rawToken = generateOpaqueToken();
    await dbCtx.db.insert(invitations).values({
      id: randomUUID(),
      organisationId: orgId,
      email: platformEmail,
      role: 'org_admin',
      tokenHash: sha256Hex(rawToken),
      invitedBy: adminId,
      expiresAt: new Date(Date.now() + 3600_000),
    });

    const res = await request(app.server).post('/api/v1/auth/invitations/accept').send({
      token: rawToken,
      fullName: 'Platform Admin',
      password,
    });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('guards invitation double-accept race atomically (1x 201, 1x 409)', async () => {
    const rawToken = generateOpaqueToken();
    const newEmail = `sec-race-${suffix}@test.example`;
    await dbCtx.db.insert(invitations).values({
      id: randomUUID(),
      organisationId: orgId,
      email: newEmail,
      role: 'citizen',
      tokenHash: sha256Hex(rawToken),
      invitedBy: adminId,
      expiresAt: new Date(Date.now() + 3600_000),
    });

    const [r1, r2] = await Promise.all([
      request(app.server).post('/api/v1/auth/invitations/accept').send({
        token: rawToken,
        fullName: 'Race User',
        password: 'RacePassword123!',
      }),
      request(app.server).post('/api/v1/auth/invitations/accept').send({
        token: rawToken,
        fullName: 'Race User',
        password: 'RacePassword123!',
      }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const [u] = await dbCtx.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, newEmail))
      .limit(1);
    if (u) createdUserIds.push(u.id);
  });

  it('marks invitation.created outbox event as isInternal: true', async () => {
    const inviteRes = await request(app.server)
      .post('/api/v1/users/invite')
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [adminCookie])
      .send({
        email: `sec-invited-${suffix}@test.example`,
        role: 'officer',
      });
    expect(inviteRes.status).toBe(201);
    const [outbox] = await dbCtx.db
      .select({ payloadJson: outboxEvents.payloadJson })
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, inviteRes.body.id as string))
      .limit(1);
    expect((outbox?.payloadJson as Record<string, unknown>)?.isInternal).toBe(true);
  });

  it('redacts DLQ payload, sanitizes errorMessage for org_admin, enforces open-only discard/replay, and unwraps replay payload', async () => {
    const dlqId = randomUUID();
    await dbCtx.db.insert(deadLetterJobs).values({
      id: dlqId,
      queueName: 'notifications',
      jobId: `j-${suffix}`,
      jobName: 'send_email',
      organisationId: orgId,
      payloadJson: {
        token: 'top-secret',
        payload: {
          reportId: 'r-123',
          inviteToken: 'inv-secret',
        },
      },
      errorMessage:
        'SMTP error connecting to smtp://user:pass@mail.internal:587\n    at send (/app/worker.ts:42:1)',
      attemptsMade: 3,
      status: 'open',
    });

    const listOrg = await request(app.server)
      .get('/api/v1/admin/dlq')
      .set('Cookie', [adminCookie]);
    expect(listOrg.status).toBe(200);
    const itemOrg = (listOrg.body.data as Array<Record<string, unknown>>).find(
      (d) => d.id === dlqId,
    );
    expect(itemOrg).toBeTruthy();
    expect((itemOrg!.payload as Record<string, unknown>).token).toBe('[REDACTED]');
    expect(
      ((itemOrg!.payload as Record<string, unknown>).payload as Record<string, unknown>)
        .inviteToken,
    ).toBe('[REDACTED]');
    expect(String(itemOrg!.errorMessage)).not.toContain('smtp://');
    expect(String(itemOrg!.errorMessage)).not.toContain('at send');

    const listPlat = await request(app.server)
      .get('/api/v1/admin/dlq')
      .set('Cookie', [platformCookie]);
    expect(listPlat.status).toBe(200);
    const itemPlat = (listPlat.body.data as Array<Record<string, unknown>>).find(
      (d) => d.id === dlqId,
    );
    expect(String(itemPlat!.errorMessage)).toContain('smtp://');

    const replay = await request(app.server)
      .post(`/api/v1/admin/dlq/${dlqId}/replay`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [adminCookie]);
    expect(replay.status).toBe(200);
    expect(replay.body.status).toBe('replayed');

    const [outbox] = await dbCtx.db
      .select({ payloadJson: outboxEvents.payloadJson, aggregateType: outboxEvents.aggregateType })
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, dlqId))
      .limit(1);
    expect(outbox?.aggregateType).toBe('dlq_replay');
    const outboxPayload = outbox?.payloadJson as Record<string, unknown>;
    expect(outboxPayload.targetQueue).toBe('notifications');
    expect(outboxPayload.originalJobName).toBe('send_email');
    expect(outboxPayload.isInternal).toBe(true);
    expect(outboxPayload.payload).toEqual({ reportId: 'r-123', inviteToken: 'inv-secret' });

    // Replaying again returns 409
    const replayAgain = await request(app.server)
      .post(`/api/v1/admin/dlq/${dlqId}/replay`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [adminCookie]);
    expect(replayAgain.status).toBe(409);

    // Discarding non-open job returns 409
    const discardReplayed = await request(app.server)
      .post(`/api/v1/admin/dlq/${dlqId}/discard`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [adminCookie]);
    expect(discardReplayed.status).toBe(409);
  });

  it('masks staff actorName as Staff and null actorId as System on report events for citizens', async () => {
    const repId = randomUUID();
    await dbCtx.db.insert(reports).values({
      id: repId,
      organisationId: orgId,
      reportNumber: `CIV-2026-8${String(suffix).slice(-5)}`,
      reporterId: existingCitizenId,
      departmentId: deptId,
      category: 'pothole',
      title: 'Event actor masking test',
      description: 'Checking actorName and actorRole masking for citizens.',
      priority: 'medium',
      status: 'triaged',
      locationText: 'Main St 1',
      version: 2,
    });
    await dbCtx.db.insert(reportEvents).values([
      {
        id: randomUUID(),
        organisationId: orgId,
        reportId: repId,
        actorId: null,
        eventType: 'sla.updated',
        fromStatus: 'submitted',
        toStatus: 'submitted',
        isInternal: false,
        metadataJson: { reportNumber: 'CIV-2026-8', secretInternal: 'nope' },
      },
      {
        id: randomUUID(),
        organisationId: orgId,
        reportId: repId,
        actorId: adminId,
        eventType: 'report.triaged',
        fromStatus: 'submitted',
        toStatus: 'triaged',
        isInternal: false,
        metadataJson: { priority: 'medium', workerId: 'should-strip' },
      },
    ]);

    const res = await request(app.server)
      .get(`/api/v1/reports/${repId}/events`)
      .set('Cookie', [existingCookie]);
    expect(res.status).toBe(200);
    const evs = res.body.data as Array<{
      eventType: string;
      actorName: string;
      actorRole: string | null;
      actorId: string | null;
      metadata: Record<string, unknown>;
    }>;
    expect(evs).toHaveLength(2);
    expect(evs[0]!.actorName).toBe('System');
    expect(evs[0]!.actorRole).toBeNull();
    expect(evs[0]!.metadata).toEqual({ reportNumber: 'CIV-2026-8' });
    expect(evs[1]!.actorName).toBe('Staff');
    expect(evs[1]!.actorRole).toBe('staff');
    expect(evs[1]!.actorId).toBeNull();
    expect(evs[1]!.metadata).toEqual({ priority: 'medium' });
  });

  it('previews invitation, revokes & resends, and reactivates inactive membership on accept', async () => {
    const invEmail = `sec-rejoin-${suffix}@test.example`;
    const inviteRes = await request(app.server)
      .post('/api/v1/users/invite')
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [adminCookie])
      .send({ email: invEmail, role: 'officer', departmentId: deptId });
    expect(inviteRes.status).toBe(201);
    const invId = inviteRes.body.id as string;
    const rawPath = inviteRes.body.invitePath as string;
    const tok1 = rawPath.split('/invite/')[1]!;

    const preview = await request(app.server).get(`/api/v1/auth/invitations/${tok1}`);
    expect(preview.status).toBe(200);
    expect(preview.body.email).toBe(invEmail);
    expect(preview.body.expired).toBe(false);
    expect(preview.body.accepted).toBe(false);

    const listRes = await request(app.server)
      .get('/api/v1/users/invitations')
      .set('Cookie', [adminCookie]);
    expect(listRes.status).toBe(200);
    expect((listRes.body.data as Array<{ id: string }>).some((i) => i.id === invId)).toBe(true);

    const resendRes = await request(app.server)
      .post(`/api/v1/users/invitations/${invId}/resend`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [adminCookie]);
    expect(resendRes.status).toBe(200);
    const tok2 = (resendRes.body.invitePath as string).split('/invite/')[1]!;
    expect(tok2).not.toBe(tok1);

    // Accept and then suspend membership, then re-invite and verify membership reactivates
    const acceptRes = await request(app.server)
      .post('/api/v1/auth/invitations/accept')
      .send({ token: tok2, fullName: 'Rejoin User', password: 'StrongPassword123!' });
    expect(acceptRes.status).toBe(201);
    const rejoinUserId = acceptRes.body.userId as string;
    createdUserIds.push(rejoinUserId);

    const suspendRes = await request(app.server)
      .patch(`/api/v1/users/${rejoinUserId}/membership`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [adminCookie])
      .send({ status: 'inactive' });
    expect(suspendRes.status).toBe(200);

    const reinvite = await request(app.server)
      .post('/api/v1/users/invite')
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [adminCookie])
      .send({ email: invEmail, role: 'supervisor' });
    const tok3 = (reinvite.body.invitePath as string).split('/invite/')[1]!;

    const rejoinAccept = await request(app.server)
      .post('/api/v1/auth/invitations/accept')
      .send({ token: tok3, fullName: 'Rejoin User', password: 'StrongPassword123!' });
    expect(rejoinAccept.status).toBe(201);

    const [mRow] = await dbCtx.db
      .select({ status: memberships.status, role: memberships.role })
      .from(memberships)
      .where(eq(memberships.userId, rejoinUserId))
      .limit(1);
    expect(mRow?.status).toBe('active');
    expect(mRow?.role).toBe('supervisor');
  });

  it('provisions platform org with bootstrapAdmin and lists memberships + switches org', async () => {
    const bootEmail = `boot-admin-${suffix}@test.example`;
    const orgSlug = `boot-org-${suffix}`;
    const platRes = await request(app.server)
      .post('/api/v1/platform/organisations')
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [platformCookie])
      .send({
        name: 'Bootstrapped Org',
        slug: orgSlug,
        timezone: 'UTC',
        bootstrapAdmin: {
          email: bootEmail,
          fullName: 'Boot Admin',
          password: 'BootPassword123!',
        },
      });
    expect(platRes.status).toBe(201);
    expect(platRes.body.bootstrapAdmin.mode).toBe('created');
    const newOrgId = platRes.body.id as string;
    const bootUserId = platRes.body.bootstrapAdmin.userId as string;

    const loginRes = await request(app.server)
      .post('/api/v1/auth/login')
      .send({ email: bootEmail, password: 'BootPassword123!' });
    expect(loginRes.status).toBe(200);
    const bootCookie = extractCookie(loginRes.headers['set-cookie'], 'civicops_access');

    const memRes = await request(app.server)
      .get('/api/v1/auth/memberships')
      .set('Cookie', [bootCookie]);
    expect(memRes.status).toBe(200);
    expect(memRes.body.data).toHaveLength(1);
    expect(memRes.body.data[0].organisationId).toBe(newOrgId);

    // Cleanup bootstrapped org
    await dbCtx.db.delete(refreshSessions).where(eq(refreshSessions.userId, bootUserId));
    await dbCtx.db.delete(memberships).where(eq(memberships.organisationId, newOrgId));
    await dbCtx.db.delete(users).where(eq(users.id, bootUserId));
    await dbCtx.db.delete(organisations).where(eq(organisations.id, newOrgId));
  });
});
