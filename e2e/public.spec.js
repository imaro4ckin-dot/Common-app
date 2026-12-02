import { expect, test } from '@playwright/test';

/** Collect Content-Security-Policy violations and uncaught page errors. */
function watchPage(page) {
  const problems = [];
  page.on('console', msg => {
    if (msg.type() === 'error' && /content security policy/i.test(msg.text())) problems.push(msg.text());
  });
  page.on('pageerror', err => problems.push(`pageerror: ${err.message}`));
  return problems;
}

test.describe('public discovery (signed out)', () => {
  test('loads seeded groups and hides friends-only ones', async ({ page }) => {
    const problems = watchPage(page);
    await page.goto('/');

    await expect(page.getByRole('heading', { level: 1 })).toContainText('Find your people in');
    await expect(page.locator('a.card').first()).toBeVisible();
    expect(await page.locator('a.card').count()).toBeGreaterThanOrEqual(10);
    await expect(page.getByText('Shibuya Dusk Photo Walk')).toBeVisible();
    await expect(page.getByText('Bergheim Friends Coffee')).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test('search narrows results and clearing restores them', async ({ page }) => {
    await page.goto('/');
    const cards = page.locator('a.card');
    await expect(cards.first()).toBeVisible();
    const total = await cards.count();

    await page.locator('#discover-search').fill('Shibuya');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('Shibuya Dusk Photo Walk');

    await page.locator('#discover-search').fill('zzzz-no-such-meetup');
    await expect(page.getByRole('heading', { name: 'No groups match yet' })).toBeVisible();

    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(cards).toHaveCount(total);

    await page.locator('#f-city').selectOption('Tokyo');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('Shibuya Dusk Photo Walk');

    await page.locator('#f-city').selectOption('any');
    await expect(cards).toHaveCount(total);
  });

  test('opens a group detail page from a card', async ({ page }) => {
    await page.goto('/');
    await page.locator('a.card', { hasText: 'Shibuya Dusk Photo Walk' }).click();
    await expect(page).toHaveURL(/#group-tokyo-photo$/);
    await expect(page.getByRole('heading', { name: /Shibuya Dusk Photo Walk/ }).first()).toBeVisible();
  });

  test('AI Discover Concierge recommends matching groups without CSP errors or overflow', async ({ page }) => {
    const problems = watchPage(page);
    await page.goto('/');
    await expect(page.locator('#ai-concierge-form')).toBeVisible();
    await page.locator('#ai-query').fill('free running in Heidelberg');
    await page.locator('#ai-concierge-form button[type="submit"]').click();

    await expect(page.locator('.ai-reply')).toBeVisible();
    const recLink = page.locator('.ai-rec-card', { hasText: 'Easy Tuesday Run' });
    await expect(recLink).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow, 'horizontal overflow after AI recommendation').toBeLessThanOrEqual(1);
    expect(problems).toEqual([]);
  });

  test('map view renders Leaflet without CSP violations', async ({ page }) => {
    const problems = watchPage(page);
    await page.goto('/');
    await page.locator('[data-act="view"][data-val="map"]').click();
    await expect(page.locator('#leaflet-map')).toBeVisible();
    await expect(page.locator('#leaflet-map .leaflet-container, #leaflet-map.leaflet-container')).toBeVisible({ timeout: 20_000 });
    expect(problems).toEqual([]);
  });
});

test.describe('theme, auth gates and shell', () => {
  test('theme toggle flips and persists across reloads', async ({ page }) => {
    await page.goto('/');
    const html = page.locator('html');
    await page.locator('[data-act="toggle-theme"]').click();
    const chosen = await html.getAttribute('data-theme');
    expect(['light', 'dark']).toContain(chosen);

    await page.reload();
    await expect(html).toHaveAttribute('data-theme', chosen);

    await page.locator('[data-act="toggle-theme"]').click();
    await expect(html).not.toHaveAttribute('data-theme', chosen);
  });

  test('protected pages show the sign-in gate with Sign up / Log in actions', async ({ page }) => {
    const gates = { '#my-groups': 'Your week', '#profile': 'Your profile', '#start-group': 'Start a group' };
    for (const [hash, title] of Object.entries(gates)) {
      await page.goto(`/${hash}`);
      const gate = page.locator('.auth-gate');
      await expect(gate.getByRole('heading', { name: title })).toBeVisible();
      await expect(gate.getByRole('button', { name: 'Sign up' })).toBeVisible();
      await expect(gate.getByRole('button', { name: 'Log in' })).toBeVisible();
    }
  });

  test('log in explains that Auth0 is not configured instead of failing silently', async ({ page }) => {
    await page.goto('/');
    await page.locator('[data-act="login"]').first().click();
    await expect(page.locator('#toast')).toContainText(/not configured/i);
  });

  test('no horizontal overflow on any public view', async ({ page }) => {
    for (const hash of ['#discover', '#start-group', '#people']) {
      await page.goto(`/${hash}`);
      await expect(page.locator('main')).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      expect(overflow, `horizontal overflow on ${hash}`).toBeLessThanOrEqual(1);
    }
  });

  test('mobile navigation shows compact labels', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'mobile-only layout check');
    await page.goto('/');
    await expect(page.locator('#nav .lbl-short').first()).toBeVisible();
    await expect(page.locator('#nav .lbl-long').first()).toBeHidden();
  });
});

test.describe('server hardening as seen by a browser', () => {
  test('serves security headers and a strict CSP on the app shell', async ({ request }) => {
    const res = await request.get('/');
    expect(res.status()).toBe(200);
    const headers = res.headers();
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(headers['content-security-policy']).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(headers['x-request-id']).toBeTruthy();
  });

  test('API responses are uncacheable and Open Graph previews redirect into the SPA', async ({ page, request }) => {
    const state = await request.get('/api/state');
    expect(state.headers()['cache-control']).toBe('no-store');

    await page.goto('/g/tokyo-photo');
    await expect(page).toHaveURL(/#group-tokyo-photo$/);
    await expect(page.getByRole('heading', { name: /Shibuya Dusk Photo Walk/ }).first()).toBeVisible();
  });
});
