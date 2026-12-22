import { describe, expect, it } from 'vitest';
import {
  compareScoredCandidates,
  rankCandidates,
  scoreCandidate,
  type ScoringCandidate,
  type ScoringReport,
} from '../src/lib/scoring.js';

const baseReport: ScoringReport = {
  organisationId: 'org-1',
  departmentId: 'dept-lighting',
  zoneId: 'zone-north',
  priority: 'high',
  safetyCritical: false,
  requiredSkill: 'electrical',
  latitude: 12.9716,
  longitude: 77.5946,
};

function makeCandidate(overrides: Partial<ScoringCandidate> = {}): ScoringCandidate {
  return {
    workerId: 'w-0001',
    organisationId: 'org-1',
    departmentId: 'dept-lighting',
    homeZoneId: 'zone-north',
    userStatus: 'active',
    membershipStatus: 'active',
    available: true,
    skills: ['electrical', 'wiring'],
    activeTasks: 0,
    maxActiveTasks: 5,
    lastLat: 12.9716,
    lastLng: 77.5946,
    lastAssignedAt: null,
    ...overrides,
  };
}

describe('assignment scoring formula & hard gates', () => {
  it('computes exact 100-point max score with org bonus', () => {
    const res = scoreCandidate(
      baseReport,
      makeCandidate({ preferredZoneIds: ['zone-north'] }),
    );
    expect(res).not.toBeNull();
    expect(res!.score).toEqual({
      total: 100,
      deptMatch: 20,
      zoneDistance: 25,
      workload: 25,
      skill: 15,
      slaUrgency: 10,
      orgBonus: 5,
      activeTasksAtAssign: 0,
      distanceKm: 0,
    });
  });

  it('disqualifies wrong org, wrong dept, unavailable, inactive, or at-capacity workers', () => {
    expect(scoreCandidate(baseReport, makeCandidate({ organisationId: 'org-2' }))).toBeNull();
    expect(scoreCandidate(baseReport, makeCandidate({ departmentId: 'dept-roads' }))).toBeNull();
    expect(scoreCandidate(baseReport, makeCandidate({ available: false }))).toBeNull();
    expect(scoreCandidate(baseReport, makeCandidate({ userStatus: 'suspended' }))).toBeNull();
    expect(scoreCandidate(baseReport, makeCandidate({ membershipStatus: 'inactive' }))).toBeNull();
    expect(scoreCandidate(baseReport, makeCandidate({ activeTasks: 5, maxActiveTasks: 5 }))).toBeNull();
  });

  it('enforces required skill hard gate on critical and safety-critical reports', () => {
    const unskilled = makeCandidate({ skills: ['general'] });
    // Non-critical allows unskilled fallback (5 pts)
    const normal = scoreCandidate(baseReport, unskilled);
    expect(normal).not.toBeNull();
    expect(normal!.score.skill).toBe(5);

    // Critical + requiredSkill disqualifies unskilled
    expect(scoreCandidate({ ...baseReport, priority: 'critical' }, unskilled)).toBeNull();
    // Safety-critical + requiredSkill disqualifies unskilled
    expect(scoreCandidate({ ...baseReport, safetyCritical: true }, unskilled)).toBeNull();
    // Safety-critical without requiredSkill still allows worker
    expect(
      scoreCandidate({ ...baseReport, safetyCritical: true, requiredSkill: null }, unskilled),
    ).not.toBeNull();
  });

  it('computes distance decay when worker is outside home zone and 10 pts when coords unavailable', () => {
    const far = scoreCandidate(
      baseReport,
      makeCandidate({ homeZoneId: 'zone-south', lastLat: 13.0616, lastLng: 77.5946 }),
    );
    expect(far).not.toBeNull();
    expect(far!.score.zoneDistance).toBeCloseTo(12.49, 1);

    const noCoords = scoreCandidate(
      baseReport,
      makeCandidate({ homeZoneId: 'zone-south', lastLat: null, lastLng: null }),
    );
    expect(noCoords!.score.zoneDistance).toBe(10);
  });

  it('applies SLA urgency tiers correctly for high/critical vs medium/low', () => {
    expect(scoreCandidate(baseReport, makeCandidate({ activeTasks: 0 }))!.score.slaUrgency).toBe(10);
    expect(scoreCandidate(baseReport, makeCandidate({ activeTasks: 1 }))!.score.slaUrgency).toBe(6);
    expect(scoreCandidate(baseReport, makeCandidate({ activeTasks: 2 }))!.score.slaUrgency).toBe(2);
    expect(
      scoreCandidate({ ...baseReport, priority: 'medium' }, makeCandidate({ activeTasks: 0 }))!
        .score.slaUrgency,
    ).toBe(5);
  });

  it('enforces all 5 deterministic tie-breaking levels', () => {
    const makeScored = (
      workerId: string,
      total: number,
      activeTasks: number,
      distanceKm: number | null,
      lastAssignedAt: Date | null,
    ) => ({
      workerId,
      activeTasks,
      distanceKm,
      lastAssignedAt,
      score: {
        total,
        deptMatch: 20,
        zoneDistance: 25,
        workload: 25,
        skill: 15,
        slaUrgency: 10,
        orgBonus: 0,
        activeTasksAtAssign: activeTasks,
        distanceKm,
      },
    });

    const t1 = new Date('2026-01-01T00:00:00.000Z');
    const t2 = new Date('2026-01-02T00:00:00.000Z');

    // 1. Highest total
    expect(
      compareScoredCandidates(
        makeScored('b', 90, 2, 5, t2),
        makeScored('a', 85, 0, 0, null),
      ),
    ).toBeLessThan(0);

    // 2. Lowest activeTasks
    expect(
      compareScoredCandidates(
        makeScored('b', 90, 1, 5, t2),
        makeScored('a', 90, 2, 1, t1),
      ),
    ).toBeLessThan(0);

    // 3. Shortest distanceKm (nulls last)
    expect(
      compareScoredCandidates(
        makeScored('b', 90, 1, 1.5, t2),
        makeScored('a', 90, 1, null, t1),
      ),
    ).toBeLessThan(0);

    // 4. Oldest lastAssignedAt (nulls first)
    expect(
      compareScoredCandidates(
        makeScored('b', 90, 1, 1.5, null),
        makeScored('a', 90, 1, 1.5, t1),
      ),
    ).toBeLessThan(0);
    expect(
      compareScoredCandidates(
        makeScored('b', 90, 1, 1.5, t1),
        makeScored('a', 90, 1, 1.5, t2),
      ),
    ).toBeLessThan(0);

    // 5. Ascending workerId lexical
    expect(
      compareScoredCandidates(
        makeScored('0000-a', 90, 1, 1.5, t1),
        makeScored('0000-b', 90, 1, 1.5, t1),
      ),
    ).toBeLessThan(0);
  });

  it('filters below minScore threshold in rankCandidates', () => {
    const candidates = [
      makeCandidate({ workerId: 'w-1', activeTasks: 0 }),
      makeCandidate({ workerId: 'w-2', activeTasks: 1 }),
    ];
    expect(rankCandidates(baseReport, candidates, 99)).toEqual([]);
    const ranked = rankCandidates(baseReport, candidates, 50);
    expect(ranked.map((r) => r.workerId)).toEqual(['w-1', 'w-2']);
  });
});
