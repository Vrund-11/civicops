import type { ReportPriority, ScoreBreakdown } from '@civicops/contracts';
import { haversineDistanceKm } from './geo.js';

export interface ScoringReport {
  organisationId: string;
  departmentId: string | null;
  zoneId: string | null;
  priority: ReportPriority;
  safetyCritical: boolean;
  requiredSkill: string | null;
  latitude: number | null;
  longitude: number | null;
}

export interface ScoringCandidate {
  workerId: string;
  organisationId: string;
  departmentId: string | null;
  homeZoneId: string | null;
  userStatus: string;
  membershipStatus: string;
  available: boolean;
  skills: readonly string[];
  activeTasks: number;
  maxActiveTasks: number;
  lastLat: number | null;
  lastLng: number | null;
  homeZoneCentroidLat?: number | null;
  homeZoneCentroidLng?: number | null;
  lastAssignedAt: Date | null;
  preferredZoneIds?: readonly string[];
  orgBoostMatch?: boolean;
}

export interface ScoredCandidate {
  workerId: string;
  score: ScoreBreakdown;
  activeTasks: number;
  distanceKm: number | null;
  lastAssignedAt: Date | null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function hasExactSkill(skills: readonly string[], requiredSkill: string): boolean {
  const needle = requiredSkill.trim().toLowerCase();
  return skills.some((s) => s.trim().toLowerCase() === needle);
}

/**
 * Deterministic 0-100 assignment scoring & 5-level tie-breaking per DATA-MODEL.md §6.
 */
export function scoreCandidate(
  report: ScoringReport,
  candidate: ScoringCandidate,
): ScoredCandidate | null {
  // Hard gate 1: same org and department
  if (candidate.organisationId !== report.organisationId) return null;
  if (!report.departmentId || candidate.departmentId !== report.departmentId) return null;

  // Hard gate 2: active user, active membership, available
  if (
    candidate.userStatus !== 'active' ||
    candidate.membershipStatus !== 'active' ||
    !candidate.available
  ) {
    return null;
  }

  // Hard gate 3: capacity
  if (candidate.maxActiveTasks <= 0 || candidate.activeTasks >= candidate.maxActiveTasks) {
    return null;
  }

  const requiredSkill = report.requiredSkill?.trim() ? report.requiredSkill.trim() : null;
  const skillMatched = requiredSkill ? hasExactSkill(candidate.skills, requiredSkill) : true;

  // Hard gate 4: critical or safety-critical with requiredSkill mandates exact skill
  if ((report.priority === 'critical' || report.safetyCritical) && requiredSkill && !skillMatched) {
    return null;
  }

  // Compute distance (used for score + tie-breaker)
  const workerLat = candidate.lastLat ?? candidate.homeZoneCentroidLat ?? null;
  const workerLng = candidate.lastLng ?? candidate.homeZoneCentroidLng ?? null;
  const distanceKm =
    report.latitude !== null &&
    report.longitude !== null &&
    workerLat !== null &&
    workerLng !== null
      ? round2(haversineDistanceKm(report.latitude, report.longitude, workerLat, workerLng))
      : null;

  // Factor 1: Department / category match (max 20)
  const deptMatch = 20;

  // Factor 2: Zone & distance fit (max 25)
  let zoneDistance: number;
  if (report.zoneId && candidate.homeZoneId && candidate.homeZoneId === report.zoneId) {
    zoneDistance = 25;
  } else if (distanceKm !== null) {
    zoneDistance = round2(25 * Math.max(0, 1 - distanceKm / 20));
  } else {
    zoneDistance = 10;
  }

  // Factor 3: Workload headroom (max 25)
  const workload = round2(25 * (1 - candidate.activeTasks / candidate.maxActiveTasks));

  // Factor 4: Required skill match (max 15)
  const skill = skillMatched ? 15 : 5;

  // Factor 5: SLA priority urgency fit (max 10)
  let slaUrgency: number;
  if (report.priority === 'critical' || report.priority === 'high') {
    if (candidate.activeTasks === 0) slaUrgency = 10;
    else if (candidate.activeTasks === 1) slaUrgency = 6;
    else slaUrgency = 2;
  } else {
    slaUrgency = 5;
  }

  // Factor 6: Org rule bonus (max 5)
  const zoneBoost =
    Boolean(candidate.orgBoostMatch) ||
    Boolean(
      report.zoneId &&
        candidate.preferredZoneIds &&
        candidate.preferredZoneIds.includes(report.zoneId),
    );
  const orgBonus = zoneBoost ? 5 : 0;

  const total = round2(deptMatch + zoneDistance + workload + skill + slaUrgency + orgBonus);

  return {
    workerId: candidate.workerId,
    activeTasks: candidate.activeTasks,
    distanceKm,
    lastAssignedAt: candidate.lastAssignedAt,
    score: {
      total,
      deptMatch,
      zoneDistance,
      workload,
      skill,
      slaUrgency,
      orgBonus,
      activeTasksAtAssign: candidate.activeTasks,
      distanceKm,
    },
  };
}

/**
 * Strict 5-level deterministic tie-breaker:
 * 1. Highest total score
 * 2. Lowest activeTasks
 * 3. Shortest distanceKm (nulls last)
 * 4. Oldest lastAssignedAt (nulls first)
 * 5. Ascending workerId (UUID lexical order)
 */
export function compareScoredCandidates(a: ScoredCandidate, b: ScoredCandidate): number {
  if (a.score.total !== b.score.total) {
    return b.score.total - a.score.total;
  }
  if (a.activeTasks !== b.activeTasks) {
    return a.activeTasks - b.activeTasks;
  }
  if (a.distanceKm !== b.distanceKm) {
    if (a.distanceKm === null) return 1;
    if (b.distanceKm === null) return -1;
    return a.distanceKm - b.distanceKm;
  }
  const aTime = a.lastAssignedAt ? a.lastAssignedAt.getTime() : null;
  const bTime = b.lastAssignedAt ? b.lastAssignedAt.getTime() : null;
  if (aTime !== bTime) {
    if (aTime === null) return -1;
    if (bTime === null) return 1;
    return aTime - bTime;
  }
  return a.workerId.localeCompare(b.workerId);
}

export function rankCandidates(
  report: ScoringReport,
  candidates: readonly ScoringCandidate[],
  minScore = 30,
): ScoredCandidate[] {
  const scored: ScoredCandidate[] = [];
  for (const c of candidates) {
    const res = scoreCandidate(report, c);
    if (res && res.score.total >= minScore) {
      scored.push(res);
    }
  }
  scored.sort(compareScoredCandidates);
  return scored;
}
