import type { ActiveAssignment, AssignmentMineRow, DashboardSla } from './types';

export function normalizeAssignmentRow(row: AssignmentMineRow): ActiveAssignment {
  if (row.report) return row;
  if (!row.reportNumber && !row.title && !row.reportStatus) return row;
  return {
    ...row,
    report: {
      id: row.reportId,
      reportNumber: row.reportNumber ?? row.reportId.slice(0, 8),
      departmentId: null,
      zoneId: null,
      category: row.category ?? 'other',
      title: row.title ?? 'Assigned field task',
      priority: row.priority ?? 'medium',
      safetyCritical: row.safetyCritical ?? false,
      status: row.reportStatus ?? 'assigned',
      latitude: row.latitude ?? null,
      longitude: row.longitude ?? null,
      locationText: row.locationText ?? '',
      dueAt: row.dueAt ?? null,
      version: row.reportVersion ?? 1,
      createdAt: row.createdAt,
    },
  };
}

export function computeSlaTotals(sla: DashboardSla): {
  onTrack: number;
  atRisk: number;
  overdue: number;
} {
  if (
    typeof sla.onTrack === 'number' &&
    typeof sla.atRisk === 'number' &&
    typeof sla.overdue === 'number'
  ) {
    return { onTrack: sla.onTrack, atRisk: sla.atRisk, overdue: sla.overdue };
  }
  const source =
    sla.byPriority && sla.byPriority.length > 0
      ? sla.byPriority
      : (sla.byDepartment ?? []);
  return source.reduce(
    (acc, row) => ({
      onTrack: acc.onTrack + (row.onTrackCount ?? row.onTrack ?? 0),
      atRisk: acc.atRisk + (row.atRiskCount ?? row.atRisk ?? 0),
      overdue: acc.overdue + (row.overdueCount ?? row.overdue ?? 0),
    }),
    { onTrack: 0, atRisk: 0, overdue: 0 },
  );
}
