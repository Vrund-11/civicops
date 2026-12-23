import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';

async function setupMockSession(page: Page, role: 'citizen' | 'officer' | 'worker' | 'supervisor') {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const userId = '01940000-0000-7000-8000-000000000001';
  const orgId = '01940000-0000-7000-8000-000000000010';
  const deptId = '01940000-0000-7000-8000-000000000020';
  const zoneId = '01940000-0000-7000-8000-000000000030';

  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, '');
    if (path === '/stream/events') {
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': ping\n\n' });
    }
    if (path === '/auth/me') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          user: { id: userId, email: `${role}@metro-city.example`, fullName: 'A11y Tester', platformRole: 'none' },
          organisation: { id: orgId, name: 'Metro City Works', slug: 'metro-city', timezone: 'UTC' },
          membership: { id: 'm1', role, departmentId: deptId, zoneId, status: 'active' },
        }),
      });
    }
    if (path === '/notifications') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [], page: { nextCursor: null, hasMore: false, limit: 20 }, unreadCount: 0 }) });
    }
    if (path === '/departments') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [{ id: deptId, name: 'Street Lighting', code: 'LIGHTING', active: true }] }) });
    }
    if (path === '/zones') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [{ id: zoneId, name: 'North District', code: 'NORTH-01', active: true }] }) });
    }
    if (path === '/dashboard/summary') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          openCount: 4,
          slaCompliancePct: 95,
          avgTriageSeconds: 900,
          avgResolveSeconds: 7200,
          reopenedRatePct: 0,
          duplicateCount: 1,
          openByCategory: [{ category: 'streetlight', count: 4 }],
          openByZone: [{ zoneId, zoneName: 'North District', count: 4 }],
          generatedAt: new Date().toISOString(),
        }),
      });
    }
    if (path === '/dashboard/sla') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ byPriority: [{ priority: 'medium', total: 4, onTrackCount: 4, atRiskCount: 0, overdueCount: 0 }], byDepartment: [], byZone: [], generatedAt: new Date().toISOString() }),
      });
    }
    if (path === '/dashboard/daily-summary') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ source: 'deterministic_sql_template', metricDate: '2026-12-22', summary: 'All SLAs on track.', bullets: ['4 open reports'] }) });
    }
    if (path === '/workers' || path === '/assignments/mine' || path === '/reports') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [], page: { nextCursor: null, hasMore: false, limit: 20 } }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
}

async function assertZeroCriticalOrSeriousA11y(page: Page, routePath: string) {
  await page.goto(routePath);
  await page.waitForLoadState('domcontentloaded');
  await expect(page.locator('h1, h2').first()).toBeVisible();
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .exclude('.leaflet-container')
    .analyze();
  const bad = results.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious');
  expect(bad, `WCAG violations on ${routePath}: ${JSON.stringify(bad.map((b) => ({ id: b.id, impact: b.impact, nodes: b.nodes.length })))}`).toEqual([]);
}

test.describe('WCAG 2.1 AA Accessibility Audit (@axe-core/playwright)', () => {
  test('public routes have zero critical/serious accessibility violations', async ({ page }) => {
    await page.route('**/api/v1/**', (route) =>
      route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Not signed in.' }, requestId: 'req-a11y' }) }),
    );
    await assertZeroCriticalOrSeriousA11y(page, '/');
    await assertZeroCriticalOrSeriousA11y(page, '/login');
    await assertZeroCriticalOrSeriousA11y(page, '/register');
  });

  test('authenticated operational routes have zero critical/serious violations', async ({ page }) => {
    await setupMockSession(page, 'citizen');
    await assertZeroCriticalOrSeriousA11y(page, '/reports/new');
    await assertZeroCriticalOrSeriousA11y(page, '/my-reports');

    await setupMockSession(page, 'officer');
    await assertZeroCriticalOrSeriousA11y(page, '/triage');

    await page.setViewportSize({ width: 375, height: 812 });
    await setupMockSession(page, 'worker');
    await assertZeroCriticalOrSeriousA11y(page, '/tasks');

    await page.setViewportSize({ width: 1280, height: 800 });
    await setupMockSession(page, 'supervisor');
    await assertZeroCriticalOrSeriousA11y(page, '/verify');
    await assertZeroCriticalOrSeriousA11y(page, '/dashboard');
  });
});
