import { describe, expect, it } from 'vitest';
import { computeSlaTotals, normalizeAssignmentRow } from './normalize';
import type { AssignmentMineRow } from './types';

describe('contract normalizers', () => {
  it('normalizes flat /assignments/mine rows into nested report objects', () => {
    const flat: AssignmentMineRow = {
      id: 'assign-1',
      reportId: 'report-1',
      status: 'assigned',
      assignmentMode: 'auto',
      createdAt: '2026-12-22T10:00:00.000Z',
      reportNumber: 'RPT-2026-0001',
      title: 'Broken streetlight on Main St',
      category: 'streetlight',
      priority: 'high',
      safetyCritical: true,
      reportStatus: 'assigned',
      reportVersion: 3,
      locationText: '12 Main St',
      latitude: 12.9716,
      longitude: 77.5946,
      dueAt: '2026-12-23T10:00:00.000Z',
    };

    const normalized = normalizeAssignmentRow(flat);
    expect(normalized.report).toMatchObject({
      id: 'report-1',
      reportNumber: 'RPT-2026-0001',
      title: 'Broken streetlight on Main St',
      category: 'streetlight',
      priority: 'high',
      safetyCritical: true,
      status: 'assigned',
      version: 3,
      locationText: '12 Main St',
      latitude: 12.9716,
      longitude: 77.5946,
      dueAt: '2026-12-23T10:00:00.000Z',
    });
  });

  it('preserves already nested report objects from /assignments/mine', () => {
    const nested: AssignmentMineRow = {
      id: 'assign-2',
      reportId: 'report-2',
      status: 'accepted',
      assignmentMode: 'manual',
      createdAt: '2026-12-22T10:00:00.000Z',
      report: {
        id: 'report-2',
        reportNumber: 'RPT-2026-0002',
        departmentId: 'dept-1',
        zoneId: 'zone-1',
        category: 'pothole',
        title: 'Deep pothole',
        priority: 'medium',
        safetyCritical: false,
        status: 'accepted',
        latitude: null,
        longitude: null,
        locationText: 'Oak Ave',
        dueAt: null,
        version: 2,
        createdAt: '2026-12-22T09:00:00.000Z',
      },
    };
    expect(normalizeAssignmentRow(nested).report).toBe(nested.report);
  });

  it('sums SLA counts across byPriority when top-level totals are absent', () => {
    expect(
      computeSlaTotals({
        byPriority: [
          { priority: 'high', onTrackCount: 3, atRiskCount: 1, overdueCount: 2 },
          { priority: 'low', onTrackCount: 5, atRiskCount: 0, overdueCount: 1 },
        ],
      }),
    ).toEqual({ onTrack: 8, atRisk: 1, overdue: 3 });
  });

  it('falls back to byDepartment when byPriority is empty', () => {
    expect(
      computeSlaTotals({
        byPriority: [],
        byDepartment: [
          { departmentId: 'd1', departmentName: 'Roads', onTrackCount: 4, atRiskCount: 2, overdueCount: 1 },
        ],
      }),
    ).toEqual({ onTrack: 4, atRisk: 2, overdue: 1 });
  });
});
