import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { loadDotEnvFile, loadEnv } from '@civicops/config';
import { formatReportNumber } from '@civicops/contracts';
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

/** Deterministic UUIDv4-formatted ID derived from a namespace key so seed is 100% idempotent. */
function seedId(key: string): string {
  const h = createHash('sha256').update(`civicops-seed:${key}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

loadDotEnvFile();
const env = loadEnv();
const { pool, db } = createDb(env.DATABASE_URL, 4);

try {
  const passwordHash = await hashPassword(env.SEED_DEMO_PASSWORD);
  const year = 2026;

  // Platform admin
  await db
    .insert(users)
    .values({
      id: seedId('user:platform'),
      email: 'platform@civicops.example',
      passwordHash,
      fullName: 'Platform Administrator',
      platformRole: 'platform_admin',
      status: 'active',
    })
    .onConflictDoNothing();

  const orgSpecs = [
    {
      key: 'metro-city',
      name: 'Metro City Works',
      slug: 'metro-city',
      timezone: 'UTC',
      baseLat: 12.9716,
      baseLng: 77.5946,
      workers: [
        { email: 'worker@metro-city.example', name: 'Priya Lighting Tech', dept: 'LIGHTING', zone: 'NORTH-01', skills: ['electrical', 'streetlight', 'wiring'] },
        { email: 'worker2@metro-city.example', name: 'Marco Roads Crew', dept: 'ROADS', zone: 'CENTRAL-01', skills: ['pothole', 'asphalt', 'drainage'] },
      ],
    },
    {
      key: 'campus-east',
      name: 'Campus East Facilities',
      slug: 'campus-east',
      timezone: 'UTC',
      baseLat: 37.4275,
      baseLng: -122.1697,
      workers: [
        { email: 'worker@campus-east.example', name: 'Sam Campus Tech', dept: 'LIGHTING', zone: 'NORTH-01', skills: ['electrical', 'plumbing'] },
      ],
    },
  ] as const;

  const deptDefs = [
    { code: 'LIGHTING', name: 'Street Lighting', categories: ['streetlight', 'safety_hazard'], keywords: ['lamp', 'light', 'dark', 'pole'] },
    { code: 'ROADS', name: 'Roads & Drainage', categories: ['pothole', 'drainage'], keywords: ['pothole', 'road', 'crack', 'drain', 'flood'] },
    { code: 'WATER', name: 'Water Supply', categories: ['water_leak'], keywords: ['water', 'leak', 'pipe', 'hydrant'] },
    { code: 'SANITATION', name: 'Sanitation & Waste', categories: ['garbage', 'noise', 'other'], keywords: ['garbage', 'trash', 'waste', 'bin'] },
  ];

  const zoneDefs = [
    { code: 'NORTH-01', name: 'North District', dLat: 0.02, dLng: 0.0 },
    { code: 'CENTRAL-01', name: 'Central District', dLat: 0.0, dLng: 0.0 },
    { code: 'SOUTH-01', name: 'South District', dLat: -0.02, dLng: 0.0 },
  ];

  for (const orgSpec of orgSpecs) {
    const orgId = seedId(`org:${orgSpec.key}`);
    await db
      .insert(organisations)
      .values({
        id: orgId,
        name: orgSpec.name,
        slug: orgSpec.slug,
        timezone: orgSpec.timezone,
        status: 'active',
        settingsJson: DEFAULT_ORG_SETTINGS,
      })
      .onConflictDoNothing();

    const deptIds: Record<string, string> = {};
    for (const d of deptDefs) {
      const id = seedId(`dept:${orgSpec.key}:${d.code}`);
      deptIds[d.code] = id;
      await db
        .insert(departments)
        .values({
          id,
          organisationId: orgId,
          name: d.name,
          code: d.code,
          categoryRulesJson: { categories: d.categories, keywords: d.keywords },
          slaRulesJson: { low_hours: 168, medium_hours: 72, high_hours: 24, critical_hours: 6 },
          active: true,
        })
        .onConflictDoNothing();
    }

    const zoneIds: Record<string, string> = {};
    for (const z of zoneDefs) {
      const id = seedId(`zone:${orgSpec.key}:${z.code}`);
      zoneIds[z.code] = id;
      const cLat = orgSpec.baseLat + z.dLat;
      const cLng = orgSpec.baseLng + z.dLng;
      const minLat = cLat - 0.015;
      const maxLat = cLat + 0.015;
      const minLng = cLng - 0.02;
      const maxLng = cLng + 0.02;
      await db
        .insert(zones)
        .values({
          id,
          organisationId: orgId,
          name: z.name,
          code: z.code,
          minLat,
          maxLat,
          minLng,
          maxLng,
          centroidLat: cLat,
          centroidLng: cLng,
          boundaryGeometry: {
            type: 'Polygon',
            coordinates: [
              [
                [minLng, minLat],
                [maxLng, minLat],
                [maxLng, maxLat],
                [minLng, maxLat],
                [minLng, minLat],
              ],
            ],
          },
          active: true,
        })
        .onConflictDoNothing();
    }

    const roleAccounts: Array<{
      key: string;
      email: string;
      name: string;
      role: 'org_admin' | 'supervisor' | 'officer' | 'citizen';
      dept?: string;
      zone?: string;
    }> = [
      { key: 'admin', email: `admin@${orgSpec.slug}.example`, name: `${orgSpec.name} Admin`, role: 'org_admin' },
      { key: 'supervisor', email: `supervisor@${orgSpec.slug}.example`, name: `${orgSpec.name} Supervisor`, role: 'supervisor' },
      { key: 'officer', email: `officer@${orgSpec.slug}.example`, name: `${orgSpec.name} Officer`, role: 'officer', dept: 'LIGHTING' },
      { key: 'citizen', email: `citizen@${orgSpec.slug}.example`, name: `${orgSpec.name} Citizen`, role: 'citizen' },
    ];

    for (const acc of roleAccounts) {
      const userId = seedId(`user:${orgSpec.key}:${acc.key}`);
      const membershipId = seedId(`membership:${orgSpec.key}:${acc.key}`);
      await db
        .insert(users)
        .values({
          id: userId,
          email: acc.email,
          passwordHash,
          fullName: acc.name,
          platformRole: 'none',
          status: 'active',
        })
        .onConflictDoNothing();
      await db
        .insert(memberships)
        .values({
          id: membershipId,
          organisationId: orgId,
          userId,
          role: acc.role,
          departmentId: acc.dept ? deptIds[acc.dept] : null,
          zoneId: acc.zone ? zoneIds[acc.zone] : null,
          status: 'active',
        })
        .onConflictDoNothing();
    }

    for (const [idx, w] of orgSpec.workers.entries()) {
      const userId = seedId(`user:${orgSpec.key}:worker${idx + 1}`);
      const membershipId = seedId(`membership:${orgSpec.key}:worker${idx + 1}`);
      await db
        .insert(users)
        .values({
          id: userId,
          email: w.email,
          passwordHash,
          fullName: w.name,
          platformRole: 'none',
          status: 'active',
        })
        .onConflictDoNothing();
      await db
        .insert(memberships)
        .values({
          id: membershipId,
          organisationId: orgId,
          userId,
          role: 'worker',
          departmentId: deptIds[w.dept],
          zoneId: zoneIds[w.zone],
          status: 'active',
        })
        .onConflictDoNothing();
      await db
        .insert(workerProfiles)
        .values({
          membershipId,
          organisationId: orgId,
          skills: [...w.skills],
          maxActiveTasks: 5,
          homeZoneId: zoneIds[w.zone],
          lastLat: orgSpec.baseLat + (idx === 0 ? 0.018 : 0.001),
          lastLng: orgSpec.baseLng + (idx === 0 ? 0.002 : -0.002),
          available: true,
        })
        .onConflictDoNothing();
    }
  }

  // Seed 15 realistic sample reports in metro-city across statuses
  const metroOrgId = seedId('org:metro-city');
  const metroCitizenId = seedId('user:metro-city:citizen');
  const metroOfficerId = seedId('user:metro-city:officer');
  const metroWorker1Id = seedId('user:metro-city:worker1');
  const metroWorker2Id = seedId('user:metro-city:worker2');
  const now = Date.now();
  const h = (hrs: number) => new Date(now + hrs * 3600 * 1000);

  const sampleReports: Array<{
    num: number;
    category: string;
    dept: string;
    zone: string;
    priority: string;
    status: string;
    title: string;
    desc: string;
    loc: string;
    dLat: number;
    dLng: number;
    safety?: boolean;
    workerId?: string;
    assignStatus?: string;
  }> = [
    { num: 1, category: 'streetlight', dept: 'LIGHTING', zone: 'NORTH-01', priority: 'high', status: 'submitted', title: 'Streetlight out near Oak & 4th crosswalk', desc: 'Pole #14 has been completely dark for 3 nights right by the school crosswalk.', loc: 'Oak Ave & 4th St crosswalk', dLat: 0.021, dLng: 0.002, safety: true },
    { num: 2, category: 'pothole', dept: 'ROADS', zone: 'CENTRAL-01', priority: 'high', status: 'triaged', title: 'Deep pothole blocking right lane on Main St', desc: 'About 2 feet wide pothole near bus stop causing cyclists and cars to swerve.', loc: '210 Main St near Central Bus Stop', dLat: 0.001, dLng: -0.003 },
    { num: 3, category: 'water_leak', dept: 'WATER', zone: 'SOUTH-01', priority: 'critical', status: 'assigned', title: 'Burst water main pooling on Elm Rd', desc: 'Constant clean water surging from sidewalk valve and flooding curb lane.', loc: '88 Elm Rd South', dLat: -0.019, dLng: 0.004, safety: true, workerId: metroWorker1Id, assignStatus: 'assigned' },
    { num: 4, category: 'garbage', dept: 'SANITATION', zone: 'CENTRAL-01', priority: 'medium', status: 'in_progress', title: 'Overflowing market waste bin at Plaza East', desc: 'Bins have not been emptied since Friday; waste spilling onto pedestrian path.', loc: 'Plaza East Market Entrance', dLat: 0.003, dLng: 0.005, workerId: metroWorker2Id, assignStatus: 'in_progress' },
    { num: 5, category: 'streetlight', dept: 'LIGHTING', zone: 'NORTH-01', priority: 'medium', status: 'accepted', title: 'Flickering lamp post outside library steps', desc: 'Lamp flashes rapidly every evening making steps hard to judge.', loc: 'North Branch Library, 15 Pine St', dLat: 0.023, dLng: -0.004, workerId: metroWorker1Id, assignStatus: 'accepted' },
    { num: 6, category: 'drainage', dept: 'ROADS', zone: 'SOUTH-01', priority: 'high', status: 'resolved_pending_verification', title: 'Storm drain grate clogged with silt', desc: 'Water stands ankle deep after light rain near pedestrian crossing.', loc: 'Riverwalk & 9th St', dLat: -0.022, dLng: -0.002, workerId: metroWorker2Id, assignStatus: 'completed' },
    { num: 7, category: 'streetlight', dept: 'LIGHTING', zone: 'CENTRAL-01', priority: 'low', status: 'verified', title: 'Dim LED fixture in Cedar Alley', desc: 'Light output noticeably lower than adjacent poles along alley walkway.', loc: 'Cedar Alley behind 42 King St', dLat: -0.002, dLng: 0.001, workerId: metroWorker1Id, assignStatus: 'completed' },
    { num: 8, category: 'pothole', dept: 'ROADS', zone: 'NORTH-01', priority: 'medium', status: 'reassignment_requested', title: 'Cracked asphalt strip by school pickup', desc: 'Series of small potholes along curb lane used during morning drop-off.', loc: 'Westview Elementary Curb Lane', dLat: 0.019, dLng: -0.006, workerId: metroWorker2Id, assignStatus: 'rejected' },
    { num: 9, category: 'safety_hazard', dept: 'LIGHTING', zone: 'SOUTH-01', priority: 'critical', status: 'blocked', title: 'Exposed junction box cover near park gate', desc: 'Metal utility box door is missing and internal wires are exposed to rain.', loc: 'South Park Gate 2', dLat: -0.018, dLng: 0.001, safety: true, workerId: metroWorker1Id, assignStatus: 'in_progress' },
    { num: 10, category: 'garbage', dept: 'SANITATION', zone: 'NORTH-01', priority: 'low', status: 'rejected', title: 'Private yard waste pile behind fence', desc: 'Reported heap appears to sit inside private residential property boundary.', loc: '104 Birch Ln', dLat: 0.025, dLng: 0.003 },
    { num: 11, category: 'water_leak', dept: 'WATER', zone: 'CENTRAL-01', priority: 'medium', status: 'reopened', title: 'Recurring meter box seep on 2nd Ave', desc: 'Patch held for two days before water started pooling around meter lid again.', loc: '74 2nd Ave', dLat: 0.004, dLng: -0.001 },
    { num: 12, category: 'noise', dept: 'SANITATION', zone: 'SOUTH-01', priority: 'low', status: 'cancelled', title: 'After-hours generator noise near clinic', desc: 'Duplicate call cleared after temporary clinic maintenance finished.', loc: 'South Clinic Annex', dLat: -0.024, dLng: 0.006 },
    { num: 13, category: 'pothole', dept: 'ROADS', zone: 'CENTRAL-01', priority: 'medium', status: 'submitted', title: 'Sunken manhole cover clanking loudly', desc: 'Loose iron cover drops slightly whenever heavy vehicles roll over it.', loc: 'Central Blvd & 6th St', dLat: -0.001, dLng: 0.004 },
    { num: 14, category: 'drainage', dept: 'ROADS', zone: 'NORTH-01', priority: 'high', status: 'triaged', title: 'Blocked culvert backing water onto bike lane', desc: 'Debris jam forcing standing water completely across northbound bike track.', loc: 'North Creek Greenway Trail', dLat: 0.022, dLng: 0.007 },
    { num: 15, category: 'other', dept: 'SANITATION', zone: 'SOUTH-01', priority: 'low', status: 'submitted', title: 'Damaged park bench slats near playground', desc: 'Two wooden slats cracked with protruding bolt heads requiring replacement.', loc: 'South Meadow Playground', dLat: -0.021, dLng: -0.005 },
  ];

  for (const r of sampleReports) {
    const reportId = seedId(`report:metro-city:${r.num}`);
    const deptId = seedId(`dept:metro-city:${r.dept}`);
    const zoneId = seedId(`zone:metro-city:${r.zone}`);
    const reportNumber = formatReportNumber(year, r.num);

    const inserted = await db
      .insert(reports)
      .values({
        id: reportId,
        organisationId: metroOrgId,
        reportNumber,
        reporterId: metroCitizenId,
        departmentId: deptId,
        zoneId,
        category: r.category,
        title: r.title,
        description: r.desc,
        priority: r.priority,
        safetyCritical: Boolean(r.safety),
        status: r.status,
        latitude: 12.9716 + r.dLat,
        longitude: 77.5946 + r.dLng,
        locationText: r.loc,
        dueAt: r.status === 'submitted' ? null : h(r.priority === 'critical' ? 6 : 24),
        triagedAt: r.status === 'submitted' ? null : h(-12),
        resolvedAt:
          r.status === 'resolved_pending_verification' || r.status === 'verified' ? h(-2) : null,
        verifiedAt: r.status === 'verified' ? h(-1) : null,
        completionNotes:
          r.status === 'resolved_pending_verification' || r.status === 'verified'
            ? 'Issue repaired and site inspected.'
            : null,
        reopenCount: r.status === 'reopened' ? 1 : 0,
        version: r.status === 'submitted' ? 1 : 2,
      })
      .onConflictDoNothing()
      .returning({ id: reports.id });

    if (inserted.length > 0) {
      await db.insert(reportEvents).values({
        id: seedId(`event:metro-city:${r.num}:created`),
        organisationId: metroOrgId,
        reportId,
        actorId: metroCitizenId,
        eventType: 'report.created',
        fromStatus: null,
        toStatus: 'submitted',
        isInternal: false,
        metadataJson: { reportNumber, seeded: true },
      });

      if (r.workerId && r.assignStatus) {
        await db
          .insert(assignments)
          .values({
            id: seedId(`assignment:metro-city:${r.num}`),
            organisationId: metroOrgId,
            reportId,
            workerId: r.workerId,
            assignedBy: metroOfficerId,
            status: r.assignStatus,
            assignmentMode: 'manual',
            acceptedAt:
              r.assignStatus === 'accepted' ||
              r.assignStatus === 'in_progress' ||
              r.assignStatus === 'completed'
                ? h(-8)
                : null,
            startedAt:
              r.assignStatus === 'in_progress' || r.assignStatus === 'completed' ? h(-6) : null,
            completedAt: r.assignStatus === 'completed' ? h(-2) : null,
          })
          .onConflictDoNothing();
      }
    }
  }

  // Ensure metro-city counter starts at >= 15
  await db
    .insert(organisationCounters)
    .values({ organisationId: metroOrgId, counterYear: year, lastValue: 15 })
    .onConflictDoNothing();

  // Seed 2 reports in campus-east for cross-tenant isolation tests
  const campusOrgId = seedId('org:campus-east');
  const campusCitizenId = seedId('user:campus-east:citizen');
  for (const num of [1, 2]) {
    const reportId = seedId(`report:campus-east:${num}`);
    await db
      .insert(reports)
      .values({
        id: reportId,
        organisationId: campusOrgId,
        reportNumber: formatReportNumber(year, num),
        reporterId: campusCitizenId,
        departmentId: seedId('dept:campus-east:LIGHTING'),
        zoneId: seedId('zone:campus-east:NORTH-01'),
        category: 'streetlight',
        title: `Campus East Lamp Outage #${num}`,
        description: `Walkway pole #${num} near engineering quad is out after sunset.`,
        priority: 'medium',
        safetyCritical: false,
        status: 'submitted',
        latitude: 37.4275 + num * 0.001,
        longitude: -122.1697,
        locationText: `Engineering Quad Path ${num}`,
        version: 1,
      })
      .onConflictDoNothing();
  }
  await db
    .insert(organisationCounters)
    .values({ organisationId: campusOrgId, counterYear: year, lastValue: 2 })
    .onConflictDoNothing();

  // Quick check print
  const metroCount = await db
    .select({ id: reports.id })
    .from(reports)
    .where(eq(reports.organisationId, metroOrgId));
  const campusCount = await db
    .select({ id: reports.id })
    .from(reports)
    .where(and(eq(reports.organisationId, campusOrgId)));
  console.log(`Seed complete: metro-city reports=${metroCount.length}, campus-east reports=${campusCount.length}`);
} finally {
  await pool.end();
}
