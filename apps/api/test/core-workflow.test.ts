import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { loadDotEnvFile, loadEnv } from '@civicops/config';
import { buildApp } from '../src/app.js';
import { registerCoreModules } from '../src/core-modules.js';
import { createDb } from '../src/db/client.js';
import {
  DEFAULT_ORG_SETTINGS,
  assignments,
  deadLetterJobs,
  departments,
  idempotencyKeys,
  memberships,
  organisationCounters,
  organisations,
  outboxEvents,
  refreshSessions,
  reportAttachments,
  reportEvents,
  reportMerges,
  reports,
  users,
  workerProfiles,
  zones,
} from '../src/db/schema/index.js';
import { hashPassword } from '../src/lib/crypto.js';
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

function extractCookie(setCookie: string[] | string | undefined, name: string): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const match = list.find((c) => c.startsWith(`${name}=`));
  return match ? match.split(';')[0]! : '';
}

describe.skipIf(!pgReachable)('core api workflow & concurrency (live PostgreSQL)', () => {
  let app: FastifyInstance;
  let dbCtx: ReturnType<typeof createDb>;
  let redis: ReturnType<typeof createRedisClient>;

  const suffix = Date.now();
  const orgAId = randomUUID();
  const orgBId = randomUUID();
  const deptAId = randomUUID();
  const deptBId = randomUUID();
  const zoneAId = randomUUID();
  const zoneBId = randomUUID();
  const password = 'TestPassword123!';

  const userIds: Record<string, string> = {};
  const cookies: Record<string, string> = {};

  beforeAll(async () => {
    dbCtx = createDb(env.DATABASE_URL, 12);
    redis = createRedisClient(env.REDIS_URL);
    const s3 = createS3Client(env);
    app = await buildApp({ env, db: dbCtx.db, redis, s3, registerCoreModules });
    await app.ready();

    const pwHash = await hashPassword(password);

    await dbCtx.db.insert(organisations).values([
      {
        id: orgAId,
        name: 'Core Test Org A',
        slug: `core-a-${suffix}`,
        timezone: 'UTC',
        status: 'active',
        settingsJson: { ...DEFAULT_ORG_SETTINGS, require_completion_evidence: false },
      },
      {
        id: orgBId,
        name: 'Core Test Org B',
        slug: `core-b-${suffix}`,
        timezone: 'UTC',
        status: 'active',
        settingsJson: DEFAULT_ORG_SETTINGS,
      },
    ]);

    await dbCtx.db.insert(departments).values([
      {
        id: deptAId,
        organisationId: orgAId,
        name: 'Lighting A',
        code: 'LIGHTING',
        categoryRulesJson: { categories: ['streetlight', 'safety_hazard'], keywords: ['lamp'] },
        slaRulesJson: { low_hours: 168, medium_hours: 72, high_hours: 24, critical_hours: 6 },
      },
      {
        id: deptBId,
        organisationId: orgBId,
        name: 'Lighting B',
        code: 'LIGHTING',
        categoryRulesJson: { categories: ['streetlight'], keywords: ['lamp'] },
        slaRulesJson: { low_hours: 168, medium_hours: 72, high_hours: 24, critical_hours: 6 },
      },
    ]);

    const poly = {
      type: 'Polygon',
      coordinates: [
        [
          [77.5, 12.9],
          [77.7, 12.9],
          [77.7, 13.1],
          [77.5, 13.1],
          [77.5, 12.9],
        ],
      ],
    };

    await dbCtx.db.insert(zones).values([
      {
        id: zoneAId,
        organisationId: orgAId,
        name: 'Zone A',
        code: 'ZONE-A',
        boundaryGeometry: poly,
        minLat: 12.9,
        maxLat: 13.1,
        minLng: 77.5,
        maxLng: 77.7,
        centroidLat: 13.0,
        centroidLng: 77.6,
      },
      {
        id: zoneBId,
        organisationId: orgBId,
        name: 'Zone B',
        code: 'ZONE-B',
        boundaryGeometry: poly,
        minLat: 12.9,
        maxLat: 13.1,
        minLng: 77.5,
        maxLng: 77.7,
        centroidLat: 13.0,
        centroidLng: 77.6,
      },
    ]);

    const specs: Array<{
      key: string;
      orgId: string;
      role: 'org_admin' | 'supervisor' | 'officer' | 'worker' | 'citizen';
      deptId?: string;
      zoneId?: string;
      skills?: string[];
    }> = [
      { key: 'adminA', orgId: orgAId, role: 'org_admin' },
      { key: 'supA', orgId: orgAId, role: 'supervisor' },
      { key: 'offA', orgId: orgAId, role: 'officer', deptId: deptAId },
      { key: 'citA', orgId: orgAId, role: 'citizen' },
      { key: 'citA2', orgId: orgAId, role: 'citizen' },
      { key: 'w1', orgId: orgAId, role: 'worker', deptId: deptAId, zoneId: zoneAId, skills: ['electrical'] },
      { key: 'w2', orgId: orgAId, role: 'worker', deptId: deptAId, zoneId: zoneAId, skills: ['electrical'] },
      { key: 'adminB', orgId: orgBId, role: 'org_admin' },
      { key: 'citB', orgId: orgBId, role: 'citizen' },
    ];

    for (const s of specs) {
      const uid = randomUUID();
      const mid = randomUUID();
      const email = `${s.key}-${suffix}@core-test.example`.toLowerCase();
      userIds[s.key] = uid;

      await dbCtx.db.insert(users).values({
        id: uid,
        email,
        passwordHash: pwHash,
        fullName: `Test ${s.key}`,
        platformRole: 'none',
        status: 'active',
      });
      await dbCtx.db.insert(memberships).values({
        id: mid,
        organisationId: s.orgId,
        userId: uid,
        role: s.role,
        departmentId: s.deptId ?? null,
        zoneId: s.zoneId ?? null,
        status: 'active',
      });
      if (s.role === 'worker') {
        await dbCtx.db.insert(workerProfiles).values({
          membershipId: mid,
          organisationId: s.orgId,
          skills: s.skills ?? [],
          maxActiveTasks: 10,
          homeZoneId: s.zoneId ?? null,
          lastLat: 12.9716,
          lastLng: 77.5946,
          available: true,
        });
      }

      const login = await request(app.server).post('/api/v1/auth/login').send({
        email,
        password,
      });
      expect(login.status).toBe(200);
      cookies[s.key] = extractCookie(login.headers['set-cookie'], 'civicops_access');
    }
  });

  afterAll(async () => {
    const orgIds = [orgAId, orgBId];
    await dbCtx.db.delete(reportMerges).where(inArray(reportMerges.organisationId, orgIds));
    await dbCtx.db.delete(reportAttachments).where(inArray(reportAttachments.organisationId, orgIds));
    await dbCtx.db.delete(reportEvents).where(inArray(reportEvents.organisationId, orgIds));
    await dbCtx.db.delete(assignments).where(inArray(assignments.organisationId, orgIds));
    await dbCtx.db.delete(reports).where(inArray(reports.organisationId, orgIds));
    await dbCtx.db.delete(outboxEvents).where(inArray(outboxEvents.organisationId, orgIds));
    await dbCtx.db.delete(idempotencyKeys).where(inArray(idempotencyKeys.organisationId, orgIds));
    await dbCtx.db.delete(deadLetterJobs).where(inArray(deadLetterJobs.organisationId, orgIds));
    await dbCtx.db.delete(organisationCounters).where(inArray(organisationCounters.organisationId, orgIds));
    await dbCtx.db.delete(workerProfiles).where(inArray(workerProfiles.organisationId, orgIds));
    await dbCtx.db.delete(refreshSessions).where(inArray(refreshSessions.organisationId, orgIds));
    await dbCtx.db.delete(memberships).where(inArray(memberships.organisationId, orgIds));
    await dbCtx.db.delete(zones).where(inArray(zones.organisationId, orgIds));
    await dbCtx.db.delete(departments).where(inArray(departments.organisationId, orgIds));
    const allUserIds = Object.values(userIds);
    if (allUserIds.length > 0) {
      await dbCtx.db.delete(users).where(inArray(users.id, allUserIds));
    }
    await dbCtx.db.delete(organisations).where(inArray(organisations.id, orgIds));

    await app.close();
    redis.disconnect();
    await dbCtx.pool.end();
  });

  it('runs full lifecycle: submit → triage → auto-assign → accept → start → complete → verify → reopen', async () => {
    const createKey = randomUUID();
    const createRes = await request(app.server)
      .post('/api/v1/reports')
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.citA!])
      .set('Idempotency-Key', createKey)
      .send({
        category: 'streetlight',
        title: 'Dark pole near school entrance',
        description: 'Pole #7 has been completely out for three nights in a row.',
        latitude: 12.972,
        longitude: 77.595,
        locationText: 'Oak Ave & 4th St',
      });
    expect(createRes.status).toBe(201);
    expect(createRes.headers['idempotency-replayed']).toBe('false');
    expect(createRes.body.zoneId).toBe(zoneAId);
    expect(createRes.body.departmentId).toBe(deptAId);
    const reportId = createRes.body.id as string;

    // CONC-02: idempotency replay + 422 payload mismatch
    const replay = await request(app.server)
      .post('/api/v1/reports')
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.citA!])
      .set('Idempotency-Key', createKey)
      .send({
        category: 'streetlight',
        title: 'Dark pole near school entrance',
        description: 'Pole #7 has been completely out for three nights in a row.',
        latitude: 12.972,
        longitude: 77.595,
        locationText: 'Oak Ave & 4th St',
      });
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.body.id).toBe(reportId);

    const mismatch = await request(app.server)
      .post('/api/v1/reports')
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.citA!])
      .set('Idempotency-Key', createKey)
      .send({
        category: 'pothole',
        title: 'Different payload completely',
        description: 'This payload does not match the original request hash.',
        locationText: 'Somewhere else',
      });
    expect(mismatch.status).toBe(422);
    expect(mismatch.body.error.code).toBe('IDEMPOTENCY_KEY_PAYLOAD_MISMATCH');

    // Triage
    const triage = await request(app.server)
      .patch(`/api/v1/reports/${reportId}/triage`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.offA!])
      .send({
        expectedVersion: 1,
        priority: 'high',
        departmentId: deptAId,
        safetyCritical: false,
        reason: 'Confirmed dark crosswalk pole.',
      });
    expect(triage.status).toBe(200);
    expect(triage.body.status).toBe('triaged');
    expect(triage.body.version).toBe(2);

    // Preview scoring
    const preview = await request(app.server)
      .get(`/api/v1/reports/${reportId}/assign/preview`)
      .set('Cookie', [cookies.offA!]);
    expect(preview.status).toBe(200);
    expect(preview.body.candidates.length).toBeGreaterThanOrEqual(2);

    // Auto-assign
    const autoAssign = await request(app.server)
      .post(`/api/v1/reports/${reportId}/auto-assign`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.offA!])
      .set('Idempotency-Key', randomUUID())
      .send({ expectedVersion: 2, reason: 'Dispatch best available worker.' });
    expect(autoAssign.status).toBe(201);
    expect(autoAssign.body.assignmentMode).toBe('auto');
    expect(autoAssign.body.scoreSnapshot.total).toBeGreaterThan(0);
    const assignmentId = autoAssign.body.assignmentId as string;
    const assignedWorkerCookie =
      autoAssign.body.workerId === userIds.w1 ? cookies.w1! : cookies.w2!;

    // Accept -> Start -> Complete
    const accept = await request(app.server)
      .post(`/api/v1/assignments/${assignmentId}/accept`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [assignedWorkerCookie])
      .send({ expectedReportVersion: 3 });
    expect(accept.status).toBe(200);
    expect(accept.body.reportStatus).toBe('accepted');

    const start = await request(app.server)
      .post(`/api/v1/assignments/${assignmentId}/start`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [assignedWorkerCookie])
      .send({ expectedReportVersion: 4 });
    expect(start.status).toBe(200);
    expect(start.body.reportStatus).toBe('in_progress');

    const complete = await request(app.server)
      .post(`/api/v1/assignments/${assignmentId}/complete`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [assignedWorkerCookie])
      .send({
        expectedReportVersion: 5,
        completionNotes: 'Replaced lamp ballast and tested illumination.',
      });
    expect(complete.status).toBe(200);
    expect(complete.body.reportStatus).toBe('resolved_pending_verification');

    // Verify
    const verify = await request(app.server)
      .post(`/api/v1/reports/${reportId}/verify`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.supA!])
      .set('Idempotency-Key', randomUUID())
      .send({
        expectedVersion: 6,
        decision: 'verify',
        reason: 'Field fix confirmed.',
      });
    expect(verify.status).toBe(200);
    expect(verify.body.status).toBe('verified');

    // Reopen by owning citizen within window
    const reopen = await request(app.server)
      .post(`/api/v1/reports/${reportId}/reopen`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.citA!])
      .set('Idempotency-Key', randomUUID())
      .send({
        expectedVersion: 7,
        reason: 'Lamp turned off again next evening.',
      });
    expect(reopen.status).toBe(200);
    expect(reopen.body.status).toBe('reopened');
    expect(reopen.body.reopenCount).toBe(1);

    // Events timeline check
    const events = await request(app.server)
      .get(`/api/v1/reports/${reportId}/events`)
      .set('Cookie', [cookies.citA!]);
    expect(events.status).toBe(200);
    expect(events.body.data.length).toBeGreaterThanOrEqual(7);
  });

  it('CONC-01: 10x concurrent assigns -> exactly 1 wins (201) and 9 get 409', async () => {
    const createRes = await request(app.server)
      .post('/api/v1/reports')
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.citA!])
      .set('Idempotency-Key', randomUUID())
      .send({
        category: 'streetlight',
        title: 'Concurrent assign race test report',
        description: 'Testing exclusive active assignment invariant under parallel requests.',
        locationText: 'Race Blvd 1',
      });
    const reportId = createRes.body.id as string;

    await request(app.server)
      .patch(`/api/v1/reports/${reportId}/triage`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.offA!])
      .send({ expectedVersion: 1, priority: 'medium', departmentId: deptAId });

    const attempts = Array.from({ length: 10 }, (_, idx) =>
      request(app.server)
        .post(`/api/v1/reports/${reportId}/assign`)
        .set('Origin', env.APP_ORIGIN)
        .set('Cookie', [cookies.offA!])
        .set('Idempotency-Key', randomUUID())
        .send({
          expectedVersion: 2,
          workerId: idx % 2 === 0 ? userIds.w1! : userIds.w2!,
        }),
    );
    const results = await Promise.all(attempts);
    const wins = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);
    expect(wins).toHaveLength(1);
    expect(conflicts).toHaveLength(9);
  });

  it('CONC-03: accept vs reassign race yields 1 winner and 1 409', async () => {
    const createRes = await request(app.server)
      .post('/api/v1/reports')
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.citA!])
      .set('Idempotency-Key', randomUUID())
      .send({
        category: 'streetlight',
        title: 'Accept vs reassign race',
        description: 'Testing accept racing with officer reassignment request.',
        locationText: 'Corner 2nd',
      });
    const reportId = createRes.body.id as string;

    await request(app.server)
      .patch(`/api/v1/reports/${reportId}/triage`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.offA!])
      .send({ expectedVersion: 1, priority: 'medium', departmentId: deptAId });

    const assigned = await request(app.server)
      .post(`/api/v1/reports/${reportId}/assign`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.offA!])
      .set('Idempotency-Key', randomUUID())
      .send({ expectedVersion: 2, workerId: userIds.w1! });
    const assignmentId = assigned.body.assignmentId as string;

    const [acceptRes, reassignRes] = await Promise.all([
      request(app.server)
        .post(`/api/v1/assignments/${assignmentId}/accept`)
        .set('Origin', env.APP_ORIGIN)
        .set('Cookie', [cookies.w1!])
        .send({ expectedReportVersion: 3 }),
      request(app.server)
        .post(`/api/v1/assignments/${assignmentId}/request-reassignment`)
        .set('Origin', env.APP_ORIGIN)
        .set('Cookie', [cookies.offA!])
        .send({ expectedReportVersion: 3, reason: 'Reassigning to nearer crew.' }),
    ]);

    const statuses = [acceptRes.status, reassignRes.status].sort();
    expect(statuses).toEqual([200, 409]);
  });

  it('CONC-04: concurrent reopen attempts -> exactly 1 wins and 1 gets 409', async () => {
    const reportId = randomUUID();
    await dbCtx.db.insert(reports).values({
      id: reportId,
      organisationId: orgAId,
      reportNumber: `CIV-2026-9${String(suffix).slice(-5)}`,
      reporterId: userIds.citA!,
      departmentId: deptAId,
      zoneId: zoneAId,
      category: 'streetlight',
      title: 'Concurrent reopen race',
      description: 'Testing optimistic version lock on reopen race condition.',
      priority: 'medium',
      status: 'verified',
      verifiedAt: new Date(),
      locationText: 'Park Ave',
      version: 5,
    });

    const [r1, r2] = await Promise.all([
      request(app.server)
        .post(`/api/v1/reports/${reportId}/reopen`)
        .set('Origin', env.APP_ORIGIN)
        .set('Cookie', [cookies.citA!])
        .set('Idempotency-Key', randomUUID())
        .send({ expectedVersion: 5, reason: 'Issue came back first.' }),
      request(app.server)
        .post(`/api/v1/reports/${reportId}/reopen`)
        .set('Origin', env.APP_ORIGIN)
        .set('Cookie', [cookies.supA!])
        .set('Idempotency-Key', randomUUID())
        .send({ expectedVersion: 5, reason: 'Supervisor reopen simultaneously.' }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 409]);
  });

  it('CONC-05: symmetric concurrent merge A->B vs B->A completes without deadlock', async () => {
    const create = (title: string) =>
      request(app.server)
        .post('/api/v1/reports')
        .set('Origin', env.APP_ORIGIN)
        .set('Cookie', [cookies.citA!])
        .set('Idempotency-Key', randomUUID())
        .send({
          category: 'streetlight',
          title,
          description: 'Pole #14 near Elm Ave crosswalk is completely dark.',
          latitude: 12.9716,
          longitude: 77.5946,
          locationText: 'Elm Ave crosswalk',
        });

    const rA = await create('Duplicate pole report A');
    const rB = await create('Duplicate pole report B');
    expect(rA.status).toBe(201);
    expect(rB.status).toBe(201);

    const idA = rA.body.id as string;
    const idB = rB.body.id as string;

    const [m1, m2] = await Promise.all([
      request(app.server)
        .post(`/api/v1/reports/${idA}/merge`)
        .set('Origin', env.APP_ORIGIN)
        .set('Cookie', [cookies.offA!])
        .set('Idempotency-Key', randomUUID())
        .send({ canonicalReportId: idB, expectedVersion: 1, reason: 'Same pole #14.' }),
      request(app.server)
        .post(`/api/v1/reports/${idB}/merge`)
        .set('Origin', env.APP_ORIGIN)
        .set('Cookie', [cookies.offA!])
        .set('Idempotency-Key', randomUUID())
        .send({ canonicalReportId: idA, expectedVersion: 1, reason: 'Same pole #14.' }),
    ]);

    const statuses = [m1.status, m2.status].sort();
    expect(statuses).toEqual([200, 409]);

    const [merges] = await dbCtx.db
      .select({ count: sql<number>`count(*)::int` })
      .from(reportMerges)
      .where(eq(reportMerges.organisationId, orgAId));
    expect(merges?.count).toBe(1);
  });

  it('enforces cross-tenant 404 isolation on reports, departments, zones, and DLQ', async () => {
    const repA = await request(app.server)
      .post('/api/v1/reports')
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.citA!])
      .set('Idempotency-Key', randomUUID())
      .send({
        category: 'streetlight',
        title: 'Tenant A private report',
        description: 'Should never be accessible to Tenant B users.',
        locationText: 'Tenant A Lane',
      });
    const repAId = repA.body.id as string;

    const dlqAId = randomUUID();
    await dbCtx.db.insert(deadLetterJobs).values({
      id: dlqAId,
      queueName: 'notifications',
      jobId: `job-${suffix}`,
      jobName: 'send_email',
      organisationId: orgAId,
      payloadJson: { reportId: repAId },
      errorMessage: 'SMTP down',
      attemptsMade: 3,
      status: 'open',
    });

    const getRep = await request(app.server)
      .get(`/api/v1/reports/${repAId}`)
      .set('Cookie', [cookies.adminB!]);
    expect(getRep.status).toBe(404);

    const patchDept = await request(app.server)
      .patch(`/api/v1/departments/${deptAId}`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.adminB!])
      .send({ name: 'Hijacked' });
    expect(patchDept.status).toBe(404);

    const patchZone = await request(app.server)
      .patch(`/api/v1/zones/${zoneAId}`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.adminB!])
      .send({ name: 'Hijacked' });
    expect(patchZone.status).toBe(404);

    const dlqReplay = await request(app.server)
      .post(`/api/v1/admin/dlq/${dlqAId}/replay`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.adminB!]);
    expect(dlqReplay.status).toBe(404);

    // Dashboard summary falls back cleanly even if Redis is offline
    const summary = await request(app.server)
      .get('/api/v1/dashboard/summary')
      .set('Cookie', [cookies.offA!]);
    expect(summary.status).toBe(200);
    expect(typeof summary.body.openCount).toBe('number');
  });

  it('supports PATCH /reports/:id for citizen edits and officer coordinate pinning, plus supervisor SLA rule edits', async () => {
    const rep = await request(app.server)
      .post('/api/v1/reports')
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.citA!])
      .set('Idempotency-Key', randomUUID())
      .send({
        category: 'streetlight',
        title: 'Address-only lamp report',
        description: 'Submitted without GPS pin so officer can pin it later.',
        locationText: '12 Pine St',
      });
    expect(rep.status).toBe(201);
    const repId = rep.body.id as string;

    const citEdit = await request(app.server)
      .patch(`/api/v1/reports/${repId}`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.citA!])
      .send({
        expectedVersion: 1,
        title: 'Address-only lamp report updated',
        requiredSkill: 'electrical',
      });
    expect(citEdit.status).toBe(200);
    expect(citEdit.body.version).toBe(2);
    expect(citEdit.body.requiredSkill).toBe('electrical');

    const offPin = await request(app.server)
      .patch(`/api/v1/reports/${repId}`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.offA!])
      .send({
        expectedVersion: 2,
        latitude: 12.9716,
        longitude: 77.5946,
      });
    expect(offPin.status).toBe(200);
    expect(offPin.body.zoneId).toBe(zoneAId);
    expect(offPin.body.version).toBe(3);

    // Supervisor can update SLA rules on department, but cannot rename department
    const supSla = await request(app.server)
      .patch(`/api/v1/departments/${deptAId}`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.supA!])
      .send({ slaRules: { low_hours: 120, medium_hours: 48, high_hours: 12, critical_hours: 4 } });
    expect(supSla.status).toBe(200);

    const supRename = await request(app.server)
      .patch(`/api/v1/departments/${deptAId}`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.supA!])
      .send({ name: 'Should fail' });
    expect(supRename.status).toBe(403);
  });

  it('parses multipart evidenceStage regardless of field order relative to file', async () => {
    const rep = await request(app.server)
      .post('/api/v1/reports')
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.citA!])
      .set('Idempotency-Key', randomUUID())
      .send({
        category: 'streetlight',
        title: 'Multipart stage order test',
        description: 'Testing multipart field order with completion stage after file.',
        locationText: '99 Oak Blvd',
      });
    expect(rep.status).toBe(201);
    const repId = rep.body.id as string;
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      'base64',
    );

    const upload = await request(app.server)
      .post(`/api/v1/reports/${repId}/attachments`)
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [cookies.citA!])
      .attach('file', pngBytes, { filename: 'proof.png', contentType: 'image/png' })
      .field('evidenceStage', 'completion');
    if (upload.status === 201) {
      expect(upload.body.evidenceStage).toBe('completion');
    } else {
      // MinIO offline in local test env returns 503 ATTACHMENT_STORAGE_UNAVAILABLE
      expect(upload.status).toBe(503);
    }
  });
});
