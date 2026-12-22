import { describe, expect, it } from 'vitest';
import {
  REPORT_TRANSITIONS,
  canTransition,
  canonicalJsonStringify,
  formatReportNumber,
  encodeCursor,
  decodeCursor,
} from '../src/index.js';

describe('@civicops/contracts state machine', () => {
  it('defines all core 12-state transitions', () => {
    expect(REPORT_TRANSITIONS.length).toBeGreaterThanOrEqual(24);
  });

  it('allows officer to triage submitted report', () => {
    expect(canTransition('submitted', 'triaged', 'officer').allowed).toBe(true);
  });

  it('blocks citizen from triaging report', () => {
    const res = canTransition('submitted', 'triaged', 'citizen');
    expect(res.allowed).toBe(false);
    expect(res.code).toBe('FORBIDDEN');
  });

  it('blocks invalid jump from submitted to verified', () => {
    const res = canTransition('submitted', 'verified', 'org_admin');
    expect(res.allowed).toBe(false);
    expect(res.code).toBe('INVALID_TRANSITION');
  });

  it('enforces assigned worker on accept and start', () => {
    expect(canTransition('assigned', 'accepted', 'worker', { isAssignedWorker: false }).code).toBe(
      'FORBIDDEN',
    );
    expect(canTransition('assigned', 'accepted', 'worker', { isAssignedWorker: true }).allowed).toBe(
      true,
    );
    expect(
      canTransition('accepted', 'in_progress', 'worker', { isAssignedWorker: true }).allowed,
    ).toBe(true);
  });

  it('enforces completion notes and evidence', () => {
    expect(
      canTransition('in_progress', 'resolved_pending_verification', 'worker', {
        isAssignedWorker: true,
        hasCompletionNotes: false,
      }).code,
    ).toBe('VALIDATION_ERROR');
    expect(
      canTransition('in_progress', 'resolved_pending_verification', 'worker', {
        isAssignedWorker: true,
        hasCompletionNotes: true,
        requireCompletionEvidence: true,
        hasCompletionEvidence: false,
      }).code,
    ).toBe('EVIDENCE_REQUIRED');
    expect(
      canTransition('in_progress', 'resolved_pending_verification', 'worker', {
        isAssignedWorker: true,
        hasCompletionNotes: true,
        requireCompletionEvidence: true,
        hasCompletionEvidence: true,
      }).allowed,
    ).toBe(true);
  });

  it('enforces separation of duties on verify', () => {
    const res = canTransition('resolved_pending_verification', 'verified', 'supervisor', {
      actorUserId: 'u-1',
      lastWorkerId: 'u-1',
    });
    expect(res.allowed).toBe(false);
    expect(res.code).toBe('FORBIDDEN');

    expect(
      canTransition('resolved_pending_verification', 'verified', 'supervisor', {
        actorUserId: 'u-2',
        lastWorkerId: 'u-1',
      }).allowed,
    ).toBe(true);
  });

  it('enforces safety-critical cancel restriction for officers', () => {
    expect(
      canTransition('triaged', 'cancelled', 'officer', {
        reason: 'Duplicate entry',
        safetyCritical: true,
      }).code,
    ).toBe('FORBIDDEN');
    expect(
      canTransition('triaged', 'cancelled', 'supervisor', {
        reason: 'Duplicate entry',
        safetyCritical: true,
      }).allowed,
    ).toBe(true);
  });

  it('enforces citizen reopen window and owner check', () => {
    expect(
      canTransition('verified', 'reopened', 'citizen', {
        isOwner: false,
        withinReopenWindow: true,
        underMaxReopens: true,
      }).code,
    ).toBe('FORBIDDEN');
    expect(
      canTransition('verified', 'reopened', 'citizen', {
        isOwner: true,
        withinReopenWindow: false,
        underMaxReopens: true,
      }).code,
    ).toBe('REOPEN_WINDOW_EXPIRED');
    expect(
      canTransition('verified', 'reopened', 'citizen', {
        isOwner: true,
        withinReopenWindow: true,
        underMaxReopens: true,
      }).allowed,
    ).toBe(true);
    expect(
      canTransition('verified', 'reopened', 'supervisor', {
        withinReopenWindow: false,
        reason: 'Safety follow-up required',
      }).allowed,
    ).toBe(true);
  });

  it('formats report number, canonicalizes JSON, and round-trips cursor', () => {
    expect(formatReportNumber(2026, 42)).toBe('CIV-2026-000042');
    expect(canonicalJsonStringify({ b: 2, a: { d: 4, c: 3 }, skip: undefined })).toBe(
      '{"a":{"c":3,"d":4},"b":2}',
    );
    const cursor = encodeCursor({ v: 1, t: '2026-12-22T12:00:00.000Z', id: 'abc' });
    expect(decodeCursor(cursor)).toEqual({ v: 1, t: '2026-12-22T12:00:00.000Z', id: 'abc' });
    expect(decodeCursor('invalid!!!')).toBeNull();
  });
});
