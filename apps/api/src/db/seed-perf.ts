import { createHash } from 'node:crypto';
import { loadDotEnvFile, loadEnv } from '@civicops/config';
import { CATEGORY_VALUES, PRIORITY_VALUES, formatReportNumber } from '@civicops/contracts';
import { createDb } from './client.js';
import {
  DEFAULT_ORG_SETTINGS,
  assignments,
  departments,
  memberships,
  organisationCounters,
  organisations,
  reportEvents,
  reports,
  users,
  workerProfiles,
  zones,
} from './schema/index.js';
import { hashPassword } from '../lib/crypto.js';

/** Deterministic xorshift32 PRNG for reproducible 50k synthetic seeding. */
function makeRng(seed = 20261222) {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x100000000;
  };
}

function detId(key: string): string {
  const h = createHash('sha256').update(`civicops-perf:${key}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

loadDotEnvFile();
const env = loadEnv();
const TOTAL_REPORTS = Number(process.env.PERF_SEED_REPORTS ?? 50_000);
const { pool, db } = createDb(env.DATABASE_URL, 8);
const rng = makeRng();

try {
  const passwordHash = await hashPassword(env.SEED_DEMO_PASSWORD);
  const orgDefs = [
    { slug: 'metro-city', name: 'Metro City Works', targetReports: Math.round(TOTAL_REPORTS * 0.9), baseLat: 12.9716, baseLng: 77.5946 },
    { slug: 'perf-north', name: 'North County Ops', targetReports: Math.round(TOTAL_REPORTS * 0.025), baseLat: 13.0827, baseLng: 80.2707 },
    { slug: 'perf-west', name: 'West Valley Works', targetReports: Math.round(TOTAL_REPORTS * 0.025), baseLat: 19.076, baseLng: 72.8777 },
    { slug: 'perf-east', name: 'East Harbor Works', targetReports: Math.round(TOTAL_REPORTS * 0.025), baseLat: 22.5726, baseLng: 88.3639 },
    { slug: 'perf-south', name: 'South Ridge Ops', targetReports: TOTAL_REPORTS - Math.round(TOTAL_REPORTS * 0.9) - 3 * Math.round(TOTAL_REPORTS * 0.025), baseLat: 17.385, baseLng: 78.4867 },
  ];

  const statuses = [
    'submitted', 'triaged', 'assigned', 'accepted', 'in_progress', 'blocked',
    'reassignment_requested', 'resolved_pending_verification', 'verified', 'reopened', 'rejected', 'cancelled',
  ] as const;

  let totalInserted = 0;
  for (const org of orgDefs) {
    const orgId = org.slug === 'metro-city'
      ? createHash('sha256').update('civicops-seed:org:metro-city').digest('hex').replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, '$1-$2-4$3-a$4-$5')
      : detId(`org:${org.slug}`);

    await db.insert(organisations).values({
      id: orgId,
      name: org.name,
      slug: org.slug,
      timezone: 'UTC',
      status: 'active',
      settingsJson: DEFAULT_ORG_SETTINGS,
    }).onConflictDoNothing();

    const deptIds: string[] = [];
    for (let d = 0; d < 2; d += 1) {
      const id = detId(`dept:${org.slug}:${d}`);
      deptIds.push(id);
      await db.insert(departments).values({
        id,
        organisationId: orgId,
        name: d === 0 ? 'General Works' : 'Utilities Ops',
        code: `PERF_D${d}`,
        categoryRulesJson: { categories: [...CATEGORY_VALUES], keywords: ['perf'] },
        slaRulesJson: { low_hours: 168, medium_hours: 72, high_hours: 24, critical_hours: 6 },
        active: true,
      }).onConflictDoNothing();
    }

    const zoneIds: string[] = [];
    for (let z = 0; z < 5; z += 1) {
      const id = detId(`zone:${org.slug}:${z}`);
      zoneIds.push(id);
      const cLat = org.baseLat + (z - 2) * 0.01;
      const cLng = org.baseLng + (z - 2) * 0.01;
      await db.insert(zones).values({
        id,
        organisationId: orgId,
        name: `Perf Zone ${z + 1}`,
        code: `PZ-${z + 1}`,
        minLat: cLat - 0.02,
        maxLat: cLat + 0.02,
        minLng: cLng - 0.02,
        maxLng: cLng + 0.02,
        centroidLat: cLat,
        centroidLng: cLng,
        boundaryGeometry: { type: 'Polygon', coordinates: [[[cLng - 0.02, cLat - 0.02], [cLng + 0.02, cLat - 0.02], [cLng + 0.02, cLat + 0.02], [cLng - 0.02, cLat + 0.02], [cLng - 0.02, cLat - 0.02]]] },
        active: true,
      }).onConflictDoNothing();
    }

    const citizenIds: string[] = [];
    const citizenBatch: Array<typeof users.$inferInsert> = [];
    const memBatch: Array<typeof memberships.$inferInsert> = [];
    const citizenCount = org.slug === 'metro-city' ? 200 : 25;
    for (let c = 0; c < citizenCount; c += 1) {
      const uid = detId(`cit:${org.slug}:${c}`);
      citizenIds.push(uid);
      citizenBatch.push({ id: uid, email: `perf.cit.${org.slug}.${c}@civicops.example`, passwordHash, fullName: `Perf Citizen ${c}`, platformRole: 'none', status: 'active' });
      memBatch.push({ id: detId(`mem:cit:${org.slug}:${c}`), organisationId: orgId, userId: uid, role: 'citizen', status: 'active' });
    }
    const workerIds: string[] = [];
    const wpBatch: Array<typeof workerProfiles.$inferInsert> = [];
    const workerCount = org.slug === 'metro-city' ? 40 : 10;
    for (let w = 0; w < workerCount; w += 1) {
      const uid = detId(`wrk:${org.slug}:${w}`);
      const mid = detId(`mem:wrk:${org.slug}:${w}`);
      workerIds.push(uid);
      citizenBatch.push({ id: uid, email: `perf.wrk.${org.slug}.${w}@civicops.example`, passwordHash, fullName: `Perf Worker ${w}`, platformRole: 'none', status: 'active' });
      memBatch.push({ id: mid, organisationId: orgId, userId: uid, role: 'worker', departmentId: deptIds[w % deptIds.length], zoneId: zoneIds[w % zoneIds.length], status: 'active' });
      wpBatch.push({ membershipId: mid, organisationId: orgId, skills: ['electrical', 'pothole'], maxActiveTasks: 10, homeZoneId: zoneIds[w % zoneIds.length], lastLat: org.baseLat, lastLng: org.baseLng, available: true });
    }
    await db.insert(users).values(citizenBatch).onConflictDoNothing();
    await db.insert(memberships).values(memBatch).onConflictDoNothing();
    await db.insert(workerProfiles).values(wpBatch).onConflictDoNothing();

    const CHUNK = 1000;
    const baseOffset = org.slug === 'metro-city' ? 1000 : 1;
    const now = Date.now();
    for (let start = 0; start < org.targetReports; start += CHUNK) {
      const end = Math.min(start + CHUNK, org.targetReports);
      const rRows: Array<typeof reports.$inferInsert> = [];
      const eRows: Array<typeof reportEvents.$inferInsert> = [];
      const aRows: Array<typeof assignments.$inferInsert> = [];
      for (let i = start; i < end; i += 1) {
        const num = baseOffset + i;
        const reportId = detId(`rep:${org.slug}:${num}`);
        const status = statuses[Math.floor(rng() * statuses.length)]!;
        const category = CATEGORY_VALUES[Math.floor(rng() * CATEGORY_VALUES.length)]!;
        const priority = PRIORITY_VALUES[Math.floor(rng() * PRIORITY_VALUES.length)]!;
        const createdAt = new Date(now - Math.floor(rng() * 180 * 86400 * 1000));
        const reporterId = citizenIds[Math.floor(rng() * citizenIds.length)]!;
        const workerId = workerIds[Math.floor(rng() * workerIds.length)]!;
        rRows.push({
          id: reportId,
          organisationId: orgId,
          reportNumber: formatReportNumber(2026, num),
          reporterId,
          departmentId: deptIds[i % deptIds.length],
          zoneId: zoneIds[i % zoneIds.length],
          category,
          title: `Perf synthetic ${category} issue #${num}`,
          description: `Synthetic performance benchmark report ${num} near sector ${(i % 25) + 1} street pole and curb.`,
          priority,
          safetyCritical: rng() < 0.08,
          status,
          latitude: org.baseLat + (rng() - 0.5) * 0.04,
          longitude: org.baseLng + (rng() - 0.5) * 0.04,
          locationText: `Sector ${(i % 25) + 1} Avenue #${num}`,
          dueAt: new Date(createdAt.getTime() + 24 * 3600 * 1000),
          createdAt,
          updatedAt: createdAt,
          version: 1,
        });
        eRows.push({
          id: detId(`ev:${org.slug}:${num}:1`),
          organisationId: orgId,
          reportId,
          actorId: reporterId,
          eventType: 'report.created',
          fromStatus: null,
          toStatus: 'submitted',
          isInternal: false,
          metadataJson: { seededPerf: true },
          createdAt,
        });
        if (['assigned', 'accepted', 'in_progress', 'resolved_pending_verification', 'verified'].includes(status)) {
          aRows.push({
            id: detId(`asn:${org.slug}:${num}`),
            organisationId: orgId,
            reportId,
            workerId,
            assignedBy: workerIds[0]!,
            status: status === 'resolved_pending_verification' || status === 'verified' ? 'completed' : status,
            assignmentMode: 'auto',
            createdAt,
            updatedAt: createdAt,
          });
        }
      }
      await db.insert(reports).values(rRows).onConflictDoNothing();
      await db.insert(reportEvents).values(eRows).onConflictDoNothing();
      if (aRows.length > 0) {
        await db.insert(assignments).values(aRows).onConflictDoNothing();
      }
      totalInserted += rRows.length;
    }

    await db.insert(organisationCounters).values({
      organisationId: orgId,
      counterYear: 2026,
      lastValue: baseOffset + org.targetReports,
    }).onConflictDoNothing();
  }

  console.log(`Perf seed complete: processed ${totalInserted} reports across ${orgDefs.length} organisations.`);
} finally {
  await pool.end();
}
