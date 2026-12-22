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

  it('redacts canonical description, attachments, and reporterId for cross-citizen merged viewer', () => {
    const out = projectReportForActor(
      baseReport,
      { ...actorBase, userId: 'cit-other', role: 'citizen' },
      {
        mergedSourceCitizenViewingCanonical: true,
        reporter: { id: 'cit-1', fullName: 'Alice', email: 'a@x.com', phone: '555' },
        attachments: [{ id: 'att-1' }],
        events: sampleEvents,
      },
    );
    expect(out).not.toBeNull();
    expect(out!.reporterId).toBeNull();
    expect(out!.reporter).toBeUndefined();
    expect(out!.attachments).toEqual([]);
    expect(String(out!.description)).toContain('canonical report');
    expect((out!.events as unknown[]).length).toBe(1);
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
});
