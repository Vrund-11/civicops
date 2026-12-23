import { describe, expect, it } from 'vitest';
import {
  projectReportForActor,
  type ProjectableEvent,
  type ProjectableReport,
} from '../src/lib/projection.js';
import type { AuthActor } from '../src/plugins/auth.js';

const baseReport: ProjectableReport = {
  id: 'r-1',
  organisationId: 'org-1',
  reportNumber: 'CIV-2026-000001',
  reporterId: 'cit-1',
  departmentId: 'dept-1',
  zoneId: 'zone-1',
  category: 'streetlight',
  requiredSkill: null,
  title: 'Dark crosswalk lamp',
  description: 'Pole 14 is completely dark near school gate.',
  priority: 'high',
  safetyCritical: true,
  status: 'triaged',
  latitude: 12.9716,
  longitude: 77.5946,
  locationText: 'Oak & 4th',
  canonicalReportId: null,
  dueAt: new Date('2026-12-23T12:00:00.000Z'),
  triagedAt: new Date('2026-12-22T12:30:00.000Z'),
  resolvedAt: null,
  verifiedAt: null,
  slaEscalatedAt: new Date('2026-12-23T13:00:00.000Z'),
  reopenCount: 0,
  completionNotes: null,
  version: 2,
  createdAt: new Date('2026-12-22T12:00:00.000Z'),
  updatedAt: new Date('2026-12-22T12:30:00.000Z'),
};

const sampleEvents: ProjectableEvent[] = [
  {
    seq: 1,
    id: 'e-1',
    eventType: 'report.created',
    fromStatus: null,
    toStatus: 'submitted',
    reason: null,
    isInternal: false,
    metadataJson: {},
    actorId: 'cit-1',
    createdAt: new Date('2026-12-22T12:00:00.000Z'),
  },
  {
    seq: 2,
    id: 'e-2',
    eventType: 'ai.reviewed',
    fromStatus: null,
    toStatus: null,
    reason: 'internal officer note',
    isInternal: true,
    metadataJson: { decision: 'modified' },
    actorId: 'off-1',
    createdAt: new Date('2026-12-22T12:15:00.000Z'),
  },
];

const actorBase: Omit<AuthActor, 'userId' | 'role'> = {
  orgId: 'org-1',
  deptId: null,
  zoneId: null,
  platformRole: 'none',
  jti: 'j-1',
};

describe('report visibility projection', () => {
  it('returns null for cross-tenant actors', () => {
    const out = projectReportForActor(baseReport, {
      ...actorBase,
      orgId: 'org-2',
      userId: 'off-2',
      role: 'officer',
    });
    expect(out).toBeNull();
  });

  it('strips reporter PII, internal events, and AI suggestions for owning citizen', () => {
    const out = projectReportForActor(
      baseReport,
      { ...actorBase, userId: 'cit-1', role: 'citizen' },
      {
        reporter: { id: 'cit-1', fullName: 'Alice', email: 'a@x.com', phone: '555' },
        aiSuggestions: [{ id: 'ai-1' }],
        events: sampleEvents,
      },
    );
    expect(out).not.toBeNull();
    expect(out!.reporter).toBeUndefined();
    expect(out!.aiSuggestions).toBeUndefined();
    expect(out!.slaEscalatedAt).toBeUndefined();
    expect(out!.reporterId).toBe('cit-1');
    const events = out!.events as Array<{ eventType: string; actorId: string | null }>;
    expect(events).toHaveLength(1);
    expect(events[0]!.eventType).toBe('report.created');
    expect(events[0]!.actorId).toBeNull();
  });

  it('redacts canonical description, attachments, activeAssignment, completionNotes, location, and metadata for cross-citizen merged viewer', () => {
    const out = projectReportForActor(
      { ...baseReport, completionNotes: 'Fixed pole 14 wiring directly.' },
      { ...actorBase, userId: 'cit-other', role: 'citizen' },
      {
        mergedSourceCitizenViewingCanonical: true,
        reporter: { id: 'cit-1', fullName: 'Alice', email: 'a@x.com', phone: '555' },
        activeAssignment: {
          id: 'a-1',
          workerId: 'w-1',
          workerName: 'Bob Worker',
          scoreSnapshot: { total: 88 },
        },
        attachments: [{ id: 'att-1' }],
        events: [
          {
            seq: 1,
            id: 'e-1',
            eventType: 'assignment.created',
            fromStatus: 'triaged',
            toStatus: 'assigned',
            reason: null,
            isInternal: false,
            metadataJson: {
              assignmentMode: 'auto',
              workerId: 'w-1',
              assignmentId: 'a-1',
              scoreSnapshot: { total: 88 },
              reportNumber: 'CIV-2026-000001',
            },
            actorId: 'off-1',
            createdAt: new Date('2026-12-22T12:00:00.000Z'),
          },
          sampleEvents[1]!,
        ],
      },
    );
    expect(out).not.toBeNull();
    expect(out!.reporterId).toBeNull();
    expect(out!.reporter).toBeUndefined();
    expect(out!.activeAssignment).toBeUndefined();
    expect(out!.completionNotes).toBeUndefined();
    expect(out!.locationText).toBeUndefined();
    expect(out!.latitude).toBeUndefined();
    expect(out!.longitude).toBeUndefined();
    expect(out!.zoneId).toBe('zone-1');
    expect(out!.category).toBe('streetlight');
    expect(out!.reportNumber).toBe('CIV-2026-000001');
    expect(out!.attachments).toEqual([]);
    expect(String(out!.description)).toContain('canonical report');
    const events = out!.events as Array<{ metadata: Record<string, unknown> }>;
    expect(events).toHaveLength(1);
    expect(events[0]!.metadata).toEqual({
      assignmentMode: 'auto',
      reportNumber: 'CIV-2026-000001',
    });
  });

  it('strips activeAssignment, completionNotes, and exact location on public feed for non-owner citizen while rounding coordinates to 3 decimals', () => {
    const out = projectReportForActor(
      { ...baseReport, completionNotes: 'Internal crew fix note.' },
      { ...actorBase, userId: 'cit-stranger', role: 'citizen' },
      {
        publicFeedEnabled: true,
        activeAssignment: { id: 'a-1', workerId: 'w-1', workerName: 'Bob Worker' },
      },
    );
    expect(out).not.toBeNull();
    expect(out!.reporterId).toBeNull();
    expect(out!.activeAssignment).toBeUndefined();
    expect(out!.completionNotes).toBeUndefined();
    expect(out!.locationText).toBeUndefined();
    expect(out!.latitude).toBe(12.972);
    expect(out!.longitude).toBe(77.595);
    expect(out!.zoneId).toBe('zone-1');
  });

  it('exposes full fields, reporter, AI suggestions, and internal events to staff', () => {
    const out = projectReportForActor(
      { ...baseReport, canonicalReportId: 'canon-1' },
      { ...actorBase, userId: 'off-1', role: 'officer' },
      {
        reporter: { id: 'cit-1', fullName: 'Alice', email: 'a@x.com', phone: '555' },
        aiSuggestions: [{ id: 'ai-1' }],
        events: sampleEvents,
        canonicalReport: {
          id: 'canon-1',
          reportNumber: 'CIV-2026-000099',
          status: 'in_progress',
          reporterId: 'cit-2',
        },
      },
    );
    expect(out).not.toBeNull();
    expect(out!.reporter).toEqual({ id: 'cit-1', fullName: 'Alice', email: 'a@x.com', phone: '555' });
    expect(out!.aiSuggestions).toEqual([{ id: 'ai-1' }]);
    expect((out!.events as unknown[]).length).toBe(2);
    expect(out!.isMerged).toBe(true);
    expect(out!.canonicalReport).toEqual({
      id: 'canon-1',
      reportNumber: 'CIV-2026-000099',
      status: 'in_progress',
      url: '/api/v1/reports/canon-1',
    });
  });

  it('restricts unassigned workers from viewing reports', () => {
    const out = projectReportForActor(
      baseReport,
      { ...actorBase, userId: 'w-99', role: 'worker' },
      { isAssignedWorker: false },
    );
    expect(out).toBeNull();
  });

  it('enforces dept/zone jurisdiction for officer and supervisor while preserving null-dept visibility', () => {
    const otherDept = projectReportForActor(
      { ...baseReport, departmentId: 'dept-2' },
      { ...actorBase, userId: 'off-1', role: 'officer', deptId: 'dept-1' },
    );
    expect(otherDept).toBeNull();

    const sameDept = projectReportForActor(
      baseReport,
      { ...actorBase, userId: 'off-1', role: 'officer', deptId: 'dept-1', zoneId: 'zone-1' },
    );
    expect(sameDept).not.toBeNull();

    const unassignedDept = projectReportForActor(
      { ...baseReport, departmentId: null },
      { ...actorBase, userId: 'off-1', role: 'officer', deptId: 'dept-1' },
    );
    expect(unassignedDept).not.toBeNull();
  });

  it('computes withinReopenWindow and canReopen for verified reports', () => {
    const recentVerified = new Date(Date.now() - 2 * 86400 * 1000);
    const expiredVerified = new Date(Date.now() - 20 * 86400 * 1000);

    const openWindow = projectReportForActor(
      { ...baseReport, status: 'verified', verifiedAt: recentVerified, reopenCount: 0 },
      { ...actorBase, userId: 'cit-1', role: 'citizen' },
      { orgSettings: { reopen_window_days: 7, max_reopens: 2 } },
    );
    expect(openWindow!.withinReopenWindow).toBe(true);
    expect(openWindow!.canReopen).toBe(true);

    const closedWindow = projectReportForActor(
      { ...baseReport, status: 'verified', verifiedAt: expiredVerified, reopenCount: 0 },
      { ...actorBase, userId: 'cit-1', role: 'citizen' },
      { orgSettings: { reopen_window_days: 7, max_reopens: 2 } },
    );
    expect(closedWindow!.withinReopenWindow).toBe(false);
    expect(closedWindow!.canReopen).toBe(false);
  });
});
