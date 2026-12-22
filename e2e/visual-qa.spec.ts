import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';

const SAVE_SCREENSHOTS = process.env.SAVE_SCREENSHOTS === '1';

function collectErrors(page: Page, options?: { allowUnauth401?: boolean }) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (text.includes('tile.openstreetmap.org')) return;
      if (options?.allowUnauth401 && text.includes('status of 401')) return;
      consoleErrors.push(text);
    }
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));
  return { consoleErrors, pageErrors };
}

async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);
}

async function mockAuthAndApi(page: Page, role: 'officer' | 'worker' | 'supervisor' = 'officer') {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const userId = '01940000-0000-7000-8000-000000000001';
  const orgId = '01940000-0000-7000-8000-000000000010';
  const deptId = '01940000-0000-7000-8000-000000000020';
  const zoneId = '01940000-0000-7000-8000-000000000030';

  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/api\/v1/, '');

    if (path === '/auth/me') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          user: { id: userId, email: `${role}@metro-city.example`, fullName: 'Demo Operator', platformRole: 'none' },
          organisation: { id: orgId, name: 'Metro City Works', slug: 'metro-city', timezone: 'UTC' },
          membership: { id: 'm1', role, departmentId: deptId, zoneId, status: 'active' },
        }),
      });
    }
    if (path === '/notifications') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [], page: { nextCursor: null, hasMore: false, limit: 20 }, unreadCount: 0 }),
      });
    }
    if (path === '/departments') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [{ id: deptId, name: 'Street Lighting', code: 'LIGHTING', active: true }] }),
      });
    }
    if (path === '/zones') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [{ id: zoneId, name: 'North District', code: 'NORTH-01', active: true }] }),
      });
    }
    if (path === '/assignments/mine') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            {
              id: '01940000-0000-7000-8000-000000000099',
              reportId: '01940000-0000-7000-8000-000000000088',
              workerId: userId,
              assignedBy: 'off-1',
              status: 'in_progress',
              assignmentMode: 'auto',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              reportNumber: 'CIV-2026-000042',
              title: 'Streetlight out near Oak & 4th crosswalk',
              category: 'streetlight',
              priority: 'high',
              safetyCritical: true,
              reportStatus: 'in_progress',
              reportVersion: 4,
              locationText: 'Oak Ave & 4th St crosswalk',
              latitude: 12.9716,
              longitude: 77.5946,
              dueAt: new Date(Date.now() + 8 * 3600_000).toISOString(),
            },
          ],
          page: { nextCursor: null, hasMore: false, limit: 20 },
        }),
      });
    }
    if (path === '/dashboard/summary') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          openCount: 14,
          slaCompliancePct: 91.5,
          avgTriageSeconds: 1800,
          avgResolveSeconds: 16200,
          reopenedRatePct: 4.2,
          duplicateCount: 2,
          openByCategory: [
            { category: 'streetlight', count: 5 },
            { category: 'pothole', count: 4 },
            { category: 'water_leak', count: 3 },
            { category: 'garbage', count: 2 },
          ],
          openByZone: [
            { zoneId, zoneName: 'North District', count: 6 },
            { zoneId: 'z2', zoneName: 'Central District', count: 5 },
            { zoneId: 'z3', zoneName: 'South District', count: 3 },
          ],
          generatedAt: new Date().toISOString(),
        }),
      });
    }
    if (path === '/dashboard/sla') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          byPriority: [
            { priority: 'high', total: 8, onTrackCount: 6, atRiskCount: 1, overdueCount: 1 },
            { priority: 'medium', total: 6, onTrackCount: 5, atRiskCount: 1, overdueCount: 0 },
          ],
          byDepartment: [],
          byZone: [],
          generatedAt: new Date().toISOString(),
        }),
      });
    }
    if (path === '/dashboard/daily-summary') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          source: 'deterministic_sql_template',
          metricDate: '2026-12-22',
          summary: '14 active reports with 91.5% SLA compliance across 3 municipal zones.',
          bullets: ['North District holds 6 open reports.', '1 high-priority lighting task currently overdue.'],
        }),
      });
    }
    if (path === '/workers') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            {
              workerId: userId,
              fullName: 'Priya Lighting Tech',
              departmentId: deptId,
              homeZoneId: zoneId,
              available: true,
              maxActiveTasks: 5,
              activeTasks: 2,
              skills: ['electrical', 'streetlight'],
            },
          ],
          page: { nextCursor: null, hasMore: false, limit: 20 },
        }),
      });
    }
    if (path === '/reports') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            {
              id: '01940000-0000-7000-8000-000000000088',
              organisationId: orgId,
              reportNumber: 'CIV-2026-000042',
              reporterId: userId,
              departmentId: deptId,
              zoneId,
              category: 'streetlight',
              title: 'Streetlight out near Oak & 4th crosswalk',
              description: 'Pole #14 has been completely dark for 3 nights.',
              priority: 'high',
              safetyCritical: true,
              status: 'submitted',
              latitude: 12.9716,
              longitude: 77.5946,
              locationText: 'Oak Ave & 4th St crosswalk',
              dueAt: new Date(Date.now() + 8 * 3600_000).toISOString(),
              version: 1,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
          page: { nextCursor: null, hasMore: false, limit: 30 },
        }),
      });
    }
    if (path === '/stream/events') {
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: ': ping\n\n',
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
}

test.describe('Visual & Responsive UI Audit', () => {
  test('public landing, login, and register render cleanly at 1440px and 375px', async ({ page }) => {
    const { consoleErrors, pageErrors } = collectErrors(page, { allowUnauth401: true });
    if (process.env.E2E_FULL !== '1') {
      await page.route('**/api/v1/**', (route) =>
        route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Not signed in.' }, requestId: 'req-e2e' }),
        }),
      );
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('a.skip-link')).toHaveAttribute('href', '#main-content');
    const fontFamily = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
    expect(fontFamily).toContain('Atkinson Hyperlegible');
    await assertNoHorizontalOverflow(page);

    if (SAVE_SCREENSHOTS) {
      mkdirSync(join(process.cwd(), '.omc', 'screenshots'), { recursive: true });
      await page.screenshot({ path: join(process.cwd(), '.omc', 'screenshots', 'landing-desktop.png'), fullPage: false });
    }

    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page);

    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Sign in to CivicOps' })).toBeVisible();
    await assertNoHorizontalOverflow(page);

    await page.goto('/register');
    await expect(page.getByRole('heading', { name: 'Register an organisation' })).toBeVisible();
    await assertNoHorizontalOverflow(page);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('authenticated operational views (worker 375px, triage, dashboard) render cleanly', async ({ page }) => {
    const { consoleErrors, pageErrors } = collectErrors(page);
    await mockAuthAndApi(page, 'worker');

    // Mobile 375px worker task view
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/tasks');
    await expect(page.getByText('CIV-2026-000042')).toBeVisible();
    await assertNoHorizontalOverflow(page);

    await page.goto('/tasks/01940000-0000-7000-8000-000000000099');
    const completeBtn = page.getByRole('button', { name: 'Complete Task' });
    await expect(completeBtn).toBeVisible();
    const box = await completeBtn.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    await assertNoHorizontalOverflow(page);

    if (SAVE_SCREENSHOTS) {
      mkdirSync(join(process.cwd(), '.omc', 'screenshots'), { recursive: true });
      await page.screenshot({ path: join(process.cwd(), '.omc', 'screenshots', 'mobile-tasks.png'), fullPage: false });
    }

    // Desktop supervisor dashboard + charts + triage queue
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockAuthAndApi(page, 'supervisor');
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Operations analytics' })).toBeVisible();
    await expect(page.getByText('91.5%', { exact: true })).toBeVisible();
    await expect(page.getByText('North District holds 6 open reports.')).toBeVisible();
    await assertNoHorizontalOverflow(page);

    await page.goto('/triage');
    await expect(page.getByRole('heading', { name: 'Triage queue' })).toBeVisible();
    await expect(page.getByText('Streetlight out near Oak & 4th crosswalk')).toBeVisible();
    await assertNoHorizontalOverflow(page);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
