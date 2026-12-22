import { test, expect, type Browser, type Page } from '@playwright/test';

const RUN_FULL_E2E = process.env.E2E_FULL === '1';
const DEMO_PW = process.env.SEED_DEMO_PASSWORD ?? 'CivicDev123!';

// Minimal valid 1x1 transparent PNG (67 bytes) passing magic-byte + size verification.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

async function signInAs(page: Page, email: string) {
  await page.goto('/login');
  await page.fill('#login-email', email);
  await page.fill('#login-password', DEMO_PW);
  await page.fill('#login-org', 'metro-city');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}

async function createRolePage(
  browser: Browser,
  viewport: { width: number; height: number } = { width: 1280, height: 800 },
) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  const pageErrors: string[] = [];
  const serverErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('response', (res) => {
    if (res.status() >= 500) {
      serverErrors.push(`${res.status()} ${res.url()}`);
    }
  });
  return { ctx, page, pageErrors, serverErrors };
}

test.describe('CivicOps Live Full-Stack E2E Workflow', () => {
  test.skip(!RUN_FULL_E2E, 'Requires live API, Worker, Postgres, Redis, and MinIO (E2E_FULL=1)');

  test('citizen submit -> officer triage & auto-assign -> worker 375px complete -> supervisor verify -> dashboard', async ({
    browser,
  }) => {
    const uniqueTitle = `E2E Streetlight Dark ${Date.now()}`;
    let reportUrl = '';
    let reportNumber = '';

    // 1. Citizen submits report with address fallback & PNG evidence
    const citizen = await createRolePage(browser);
    try {
      await signInAs(citizen.page, 'citizen@metro-city.example');
      await citizen.page.goto('/reports/new');
      await citizen.page.getByRole('button', { name: 'Streetlight' }).click();
      await citizen.page.fill('#rep-title', uniqueTitle);
      await citizen.page.fill(
        '#rep-desc',
        'Dark lamp post #88 with live sparks near school crosswalk at night.',
      );
      await citizen.page.fill('#rep-location', 'Oak Ave & 4th St North Gate');
      await citizen.page.setInputFiles('input[type="file"]', {
        name: 'initial-pole.png',
        mimeType: 'image/png',
        buffer: TINY_PNG,
      });
      await citizen.page.getByRole('button', { name: 'Submit report' }).click();

      await citizen.page.waitForURL(/\/reports\/[0-9a-f-]+$/);
      reportUrl = new URL(citizen.page.url()).pathname;
      await expect(citizen.page.getByRole('heading', { name: uniqueTitle })).toBeVisible();
      const numText = await citizen.page.locator('span.tabular-nums').first().textContent();
      reportNumber = numText?.trim() ?? '';
      expect(reportNumber).toMatch(/^CIV-\d{4}-\d{6}$/);
      expect(citizen.pageErrors).toEqual([]);
      expect(citizen.serverErrors).toEqual([]);
    } finally {
      await citizen.ctx.close();
    }

    // 2. Officer triages (seeing worker AI rule suggestion) & auto-assigns atomically
    const officer = await createRolePage(browser);
    try {
      await signInAs(officer.page, 'officer@metro-city.example');
      await officer.page.goto(reportUrl);
      await expect(officer.page.getByRole('heading', { name: uniqueTitle })).toBeVisible();

      // Wait briefly for worker outbox relay to save keyword-rules-v1 suggestion
      await expect(officer.page.getByText('Rule-based · keyword-rules-v1')).toBeVisible({
        timeout: 15_000,
      });

      await officer.page.getByRole('button', { name: 'Triage report' }).click();
      await officer.page.selectOption('#tr-pri', 'high');
      await officer.page.getByRole('button', { name: 'Save triage' }).click();
      await expect(officer.page.getByText('Triaged', { exact: true }).first()).toBeVisible();

      await officer.page.getByRole('button', { name: 'Assign worker' }).click();
      await officer.page.getByRole('button', { name: 'Auto-assign' }).click();
      await expect(officer.page.getByText('Assigned', { exact: true }).first()).toBeVisible();
      expect(officer.pageErrors).toEqual([]);
      expect(officer.serverErrors).toEqual([]);
    } finally {
      await officer.ctx.close();
    }

    // 3. Field Worker completes task on 375x812 mobile viewport with completion PNG photo
    const worker = await createRolePage(browser, { width: 375, height: 812 });
    try {
      await signInAs(worker.page, 'worker@metro-city.example');
      await worker.page.goto('/tasks');
      await expect(worker.page.getByText(reportNumber).first()).toBeVisible();
      await worker.page.getByText(reportNumber).first().click();

      await worker.page.waitForURL(/\/tasks\/[0-9a-f-]+$/);
      await worker.page.getByRole('button', { name: 'Accept Task' }).click();
      await worker.page.getByRole('button', { name: 'Start Work' }).click();

      await worker.page.setInputFiles('input[type="file"]', {
        name: 'repaired-pole.png',
        mimeType: 'image/png',
        buffer: TINY_PNG,
      });
      await expect(worker.page.getByText('repaired-pole.png').first()).toBeVisible();
      await worker.page.fill('#comp-notes', 'Replaced ballast and tested dusk sensor.');
      await worker.page.getByRole('button', { name: 'Complete Task' }).click();
      await expect(worker.page.getByText('Pending Verification').first()).toBeVisible();
      expect(worker.pageErrors).toEqual([]);
      expect(worker.serverErrors).toEqual([]);
    } finally {
      await worker.ctx.close();
    }

    // 4. Supervisor verifies evidence and opens operations dashboard
    const supervisor = await createRolePage(browser);
    try {
      await signInAs(supervisor.page, 'supervisor@metro-city.example');
      await supervisor.page.goto('/verify');
      const reportLink = supervisor.page.getByRole('link', { name: reportNumber });
      await expect(reportLink).toBeVisible();
      const targetCard = supervisor.page
        .locator('div.rounded-xl')
        .filter({ has: reportLink })
        .filter({ has: supervisor.page.getByRole('button', { name: 'Verify resolution' }) })
        .last();
      await expect(targetCard.getByText('repaired-pole.png')).toBeVisible();
      await targetCard.getByRole('button', { name: 'Verify resolution' }).click();
      await expect(supervisor.page.getByText(`${reportNumber} verified`).first()).toBeVisible();

      await supervisor.page.goto('/dashboard');
      await expect(supervisor.page.getByRole('heading', { name: 'Operations analytics' })).toBeVisible();
      await expect(supervisor.page.locator('.recharts-wrapper').first()).toBeVisible();
      expect(supervisor.pageErrors).toEqual([]);
      expect(supervisor.serverErrors).toEqual([]);
    } finally {
      await supervisor.ctx.close();
    }

    // 5. Citizen confirms verified status & audit timeline
    const citizenVerify = await createRolePage(browser);
    try {
      await signInAs(citizenVerify.page, 'citizen@metro-city.example');
      await citizenVerify.page.goto(reportUrl);
      await expect(citizenVerify.page.getByText('Verified').first()).toBeVisible();
      await expect(citizenVerify.page.getByText('Immutable audit timeline')).toBeVisible();
      expect(citizenVerify.pageErrors).toEqual([]);
      expect(citizenVerify.serverErrors).toEqual([]);
    } finally {
      await citizenVerify.ctx.close();
    }
  });
});
