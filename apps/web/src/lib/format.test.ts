import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatCategory,
  formatDurationSeconds,
  formatPercent,
  formatSlaCountdown,
  formatStatus,
  getSlaState,
  isStaffRole,
  mapsUrlForCoords,
  roleHomePath,
  safeHttpUrl,
} from './format';

describe('format helpers', () => {
  it('maps roles to correct workspace home paths', () => {
    expect(roleHomePath('citizen')).toBe('/my-reports');
    expect(roleHomePath('worker')).toBe('/tasks');
    expect(roleHomePath('officer')).toBe('/triage');
    expect(roleHomePath('supervisor')).toBe('/dashboard');
    expect(roleHomePath('org_admin')).toBe('/dashboard');
    expect(roleHomePath(null, 'platform_admin')).toBe('/platform/orgs');
    expect(roleHomePath(null)).toBe('/login');
  });

  it('identifies staff roles accurately', () => {
    expect(isStaffRole('officer')).toBe(true);
    expect(isStaffRole('supervisor')).toBe(true);
    expect(isStaffRole('org_admin')).toBe(true);
    expect(isStaffRole('worker')).toBe(false);
    expect(isStaffRole('citizen')).toBe(false);
  });

  it('formats category and status labels cleanly', () => {
    expect(formatCategory('water_leak')).toBe('Water Leak');
    expect(formatCategory('safety_hazard')).toBe('Safety Hazard');
    expect(formatStatus('resolved_pending_verification')).toBe('Pending Verification');
    expect(formatStatus('reassignment_requested')).toBe('Reassign Requested');
  });

  it('computes SLA states and countdowns accurately', () => {
    const base = Date.parse('2026-12-22T12:00:00.000Z');
    const overdue = '2026-12-22T10:00:00.000Z';
    const atRisk = '2026-12-22T14:30:00.000Z';
    const onTrack = '2026-12-23T12:00:00.000Z';

    expect(getSlaState(null, 'submitted', base)).toBe('none');
    expect(getSlaState(overdue, 'verified', base)).toBe('met');
    expect(getSlaState(overdue, 'in_progress', base)).toBe('overdue');
    expect(getSlaState(atRisk, 'assigned', base)).toBe('at_risk');
    expect(getSlaState(onTrack, 'triaged', base)).toBe('on_track');

    expect(formatSlaCountdown(overdue, 'in_progress', base)).toBe('Overdue 2h 0m');
    expect(formatSlaCountdown(atRisk, 'assigned', base)).toBe('2h 30m left');
    expect(formatSlaCountdown(overdue, 'verified', base)).toBe('Closed');
  });

  it('blocks unsafe URL schemes in safeHttpUrl', () => {
    expect(safeHttpUrl('https://minio.local/bucket/file.jpg')).toBe(
      'https://minio.local/bucket/file.jpg',
    );
    expect(safeHttpUrl('http://localhost:9000/a.png')).toBe('http://localhost:9000/a.png');
    expect(safeHttpUrl('/api/v1/reports/1/attachments/2')).toBe('/api/v1/reports/1/attachments/2');
    expect(safeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(safeHttpUrl('//evil.example')).toBeNull();
    expect(safeHttpUrl('//evil.example/phish')).toBeNull();
  });

  it('formats durations, bytes, percentages, and OSM URLs', () => {
    expect(formatDurationSeconds(null)).toBe('—');
    expect(formatDurationSeconds(45)).toBe('45s');
    expect(formatDurationSeconds(1800)).toBe('30m');
    expect(formatDurationSeconds(7200)).toBe('2.0h');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(2 * 1024 * 1024)).toBe('2.0 MB');
    expect(formatPercent(0.925)).toBe('92.5%');
    expect(formatPercent(88)).toBe('88%');
    expect(mapsUrlForCoords(12.9716, 77.5946)).toContain('openstreetmap.org');
  });
});
