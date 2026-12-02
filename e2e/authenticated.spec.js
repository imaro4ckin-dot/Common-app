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

/**
 * Intercept Auth0 discovery/SDK & Nominatim geocoding cleanly in the browser context
 * so authenticated user journeys run end-to-end without real Auth0 credentials or flaky
 * external geocoder requests.
 */
async function signIn(page, { token, name, email }) {
  await page.route('**/api/auth/config', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        configured: true,
        domain: 'example.auth0.com',
        clientId: 'e2e-spa-client',
        audience: ''
      })
    })
  );

  await page.route('https://cdn.auth0.com/**', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/javascript; charset=utf-8',
      body: `window.auth0 = {
        createAuth0Client: async (opts) => {
          window.__auth0ClientOpts = opts;
          return {
            isAuthenticated: async () => true,
            getUser: async () => (${JSON.stringify({ sub: `auth0|${token}`, name, email })}),
            getTokenSilently: async () => ${JSON.stringify(token)},
            handleRedirectCallback: async () => ({ appState: {} }),
            loginWithRedirect: async () => {},
            logout: () => {}
          };
        }
      };`
    })
  );

  await page.route('https://nominatim.openstreetmap.org/**', route => {
    const reqUrl = route.request().url();
    if (/nominatim\.openstreetmap\.org\/reverse/i.test(reqUrl)) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          display_name: 'Mitte, Berlin, Germany',
          address: { suburb: 'Mitte', city: 'Berlin', country: 'Germany', country_code: 'de' }
        })
      });
    }
    const isTokyo = /tokyo|japan/i.test(reqUrl);
    const payload = isTokyo
      ? [{
        lat: '35.6762',
        lon: '139.6503',
        display_name: 'Tokyo, Kanto, Japan',
        address: { city: 'Tokyo', country: 'Japan', country_code: 'jp' }
      }]
      : [{
        lat: '55.7558',
        lon: '37.6173',
        display_name: 'Moscow, Central Federal District, Russia',
        address: { city: 'Moscow', country: 'Russia', country_code: 'ru' }
      }];
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(payload)
    });
  });
}

function uniqueId(prefix, testInfo) {
  return `${prefix}-${testInfo.project.name.slice(0, 4)}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

async function assertTopbarNoOverlap(page) {
  const navStartBox = await page.locator('#nav a.nav-start').boundingBox();
  const topUtilsBox = await page.locator('#top-utils').boundingBox();
  expect(navStartBox).toBeTruthy();
  expect(topUtilsBox).toBeTruthy();
  expect(navStartBox.x + navStartBox.width).toBeLessThanOrEqual(topUtilsBox.x + 1);

  const navLinks = page.locator('#nav a');
  const count = await navLinks.count();
  let prevBox = null;
  for (let i = 0; i < count; i++) {
    const box = await navLinks.nth(i).boundingBox();
    expect(box).toBeTruthy();
    if (prevBox) {
      expect(prevBox.x + prevBox.width).toBeLessThanOrEqual(box.x + 1);
    }
    prevBox = box;
  }
}

test.describe('authenticated user journeys', () => {
  test('new user completes 3-step onboarding and lands on personalised Discover', async ({ page }, testInfo) => {
    const problems = watchPage(page);
    const tok = uniqueId('e2e-new-ob', testInfo);
    await signIn(page, { token: tok, name: 'E2E Newcomer', email: `${tok}@example.com` });

    await page.goto('/');
    const authOpts = await page.evaluate(() => window.__auth0ClientOpts);
    expect(authOpts.cacheLocation).toBe('localstorage');
    expect(authOpts.useRefreshTokens).toBe(true);
    expect(authOpts.useRefreshTokensFallback).toBe(true);
    const ob = page.locator('#onboarding');
    await expect(ob).toBeVisible();

    // Step 1: Country & city
    await page.locator('#ob-country').selectOption('Japan');
    await page.locator('#ob-city').fill('Tokyo');
    await ob.locator('[data-act="ob-next"][data-step="1"]').click();

    // Step 2: Interests
    await ob.locator('input[name="interests"][value="Running"]').check();
    await ob.locator('[data-act="ob-next"][data-step="2"]').click();

    // Step 3: Availability
    await ob.locator('input[name="availability"][value="2"]').check();
    await ob.locator('[data-act="ob-next"][data-step="3"]').click();

    await expect(ob).toBeHidden();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Tokyo, Japan');
    await expect(page.locator('#f-country')).toHaveValue('Japan');
    await expect(page.getByText('Shibuya Dusk Photo Walk')).toBeVisible();
    await expect(page.getByText('Easy Tuesday Run')).toHaveCount(0);

    await page.locator('#f-country').selectOption('any');
    await expect(page.getByText('Easy Tuesday Run')).toBeVisible();

    await page.reload();
    await expect(ob).toBeHidden();
    await expect(page.locator('#f-country')).toHaveValue('Japan');
    expect(problems).toEqual([]);
  });

  test('starts a new group with global location search and persists after reload', async ({ page }, testInfo) => {
    const problems = watchPage(page);
    await signIn(page, { token: 'e2e-tok-me', name: 'Alex', email: 'me@example.com' });

    const groupName = `Moscow Walk ${testInfo.project.name} ${Date.now()}`;
    await page.goto('/#my-groups');
    await expect(page.locator('#main .hub-card').first()).toBeVisible();
    const myGroupsOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(myGroupsOverflow, 'horizontal overflow on #my-groups').toBeLessThanOrEqual(1);
    if (!testInfo.project.name.includes('mobile')) {
      await assertTopbarNoOverlap(page);
    }
    await page.locator('#main a[href="#start-group"]').click();
    await expect(page).toHaveURL(/#start-group$/);
    await expect(page.locator('#start-form')).toBeVisible();
    await expect(page.locator('#s-loc-map.leaflet-container')).toBeVisible({ timeout: 20_000 });

    await page.locator('#s-name').fill(groupName);
    await page.locator('#s-country').selectOption('Russia');
    await page.locator('#s-city').fill('Moscow');
    await page.locator('#s-place').fill('Gorky Park Gate');

    await page.locator('#s-loc-search').fill('Moscow');
    await page.locator('#s-loc-btn').click();
    const firstResult = page.locator('#s-loc-results .loc-result').first();
    await expect(firstResult).toBeVisible();
    await firstResult.click();

    await page.locator('#start-form button[type="submit"]').click();
    await expect(page).toHaveURL(/#group-/);
    await expect(page.getByRole('heading', { name: groupName })).toBeVisible();

    await page.reload();
    await expect(page.getByRole('heading', { name: groupName })).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('toggles RSVP, posts chat message, reacts, and pins as host', async ({ page }, testInfo) => {
    const problems = watchPage(page);
    await signIn(page, { token: 'e2e-tok-lena', name: 'Lena', email: 'lena@example.com' });

    await page.goto('/#group-run');
    await page.evaluate(() => {
      window.__copiedText = '';
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async text => { window.__copiedText = text; } }
      });
    });
    await page.locator('[data-act="copy-invite-msg"]').click();
    await expect(page.locator('#toast')).toContainText(/WhatsApp \/ Telegram/i);
    const copiedInvite = await page.evaluate(() => window.__copiedText);
    expect(copiedInvite).toContain('Easy Tuesday Run');
    expect(copiedInvite).toContain('/g/run');

    const rsvpGoing = page.locator('#main [data-act="rsvp"][data-val="going"]').first();
    await expect(rsvpGoing).toBeVisible();
    await rsvpGoing.click();
    await expect(rsvpGoing).toHaveAttribute('aria-pressed', 'true');

    const msgText = `E2E Run Note ${testInfo.project.name} ${Date.now()}`;
    await page.locator('#chat-input').fill(msgText);
    await page.locator('#chat-form button[type="submit"]').click();

    const msgItem = page.locator('#chat-list li.msg', { hasText: msgText });
    await expect(msgItem).toBeVisible();

    await msgItem.locator('[data-act="msg-react"][data-emoji="👍"]').click();
    await expect(msgItem.locator('button.react-pill[data-emoji="👍"]')).toBeVisible();

    await msgItem.locator('[data-act="msg-pin"]').click();
    await expect(msgItem.getByRole('button', { name: 'Unpin' })).toBeVisible();

    await page.reload();
    const reloadedMsg = page.locator('#chat-list li.msg', { hasText: msgText });
    await expect(reloadedMsg).toBeVisible();
    await expect(reloadedMsg.locator('button.react-pill[data-emoji="👍"]')).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('sends a 1-to-1 Direct Message to a groupmate', async ({ page }, testInfo) => {
    const problems = watchPage(page);
    await signIn(page, { token: 'e2e-tok-me', name: 'Alex', email: 'me@example.com' });

    await page.goto('/#people');
    const dmBtn = page.locator('[data-act="open-dm"][data-uid="kofi"]').first();
    await expect(dmBtn).toBeVisible();
    await dmBtn.click();

    await expect(page.locator('#dm-form')).toBeVisible();
    const dmText = `Hey Kofi E2E ${testInfo.project.name} ${Date.now()}`;
    await page.locator('#dm-input').fill(dmText);
    await page.locator('#dm-form button[type="submit"]').click();

    await expect(page.locator('#dm-list')).toContainText(dmText);
    expect(problems).toEqual([]);
  });

  test('edits profile country, city, and intro and persists across reload', async ({ page }, testInfo) => {
    const problems = watchPage(page);
    const tok = uniqueId('e2e-new-prof', testInfo);
    await signIn(page, { token: tok, name: 'Иван Александрович Марочкин', email: `${tok}@example.com` });

    await page.goto('/');
    const skipBtn = page.locator('#onboarding [data-act="ob-skip"]');
    await expect(skipBtn).toBeVisible();
    await skipBtn.click();
    await expect(page.locator('#onboarding')).toBeHidden();
    await page.reload();
    await expect(page.locator('#onboarding')).toBeHidden();

    await page.goto('/#profile');
    await expect(page.locator('#profile-form')).toBeVisible();
    await expect(page.locator('#p-loc-map.leaflet-container')).toBeVisible({ timeout: 20_000 });
    const profileLayoutCheck = await page.evaluate(() => {
      const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      const fieldsets = [...document.querySelectorAll('#profile-form fieldset')];
      const fsGap = fieldsets.length >= 2
        ? fieldsets[1].getBoundingClientRect().top - fieldsets[0].getBoundingClientRect().bottom
        : 0;
      const mapEl = document.getElementById('p-loc-map');
      const topbarEl = document.querySelector('.topbar');
      const mapStyle = mapEl ? getComputedStyle(mapEl) : null;
      const topbarStyle = topbarEl ? getComputedStyle(topbarEl) : null;
      return {
        overflow,
        fsCount: fieldsets.length,
        fsGap,
        mapIsolation: mapStyle?.isolation || '',
        mapZ: Number(mapStyle?.zIndex || 0),
        topbarZ: Number(topbarStyle?.zIndex || 0)
      };
    });
    expect(profileLayoutCheck.overflow, 'horizontal overflow on #profile').toBeLessThanOrEqual(1);
    expect(profileLayoutCheck.fsCount).toBeGreaterThanOrEqual(2);
    expect(profileLayoutCheck.fsGap).toBeGreaterThanOrEqual(12);
    expect(profileLayoutCheck.mapIsolation).toBe('isolate');
    expect(profileLayoutCheck.mapZ).toBeLessThan(profileLayoutCheck.topbarZ);

    // Clicking the map reverse-geocodes and updates City / Neighbourhood immediately
    const mapBox = await page.locator('#p-loc-map').boundingBox();
    expect(mapBox).toBeTruthy();
    await page.locator('#p-loc-map').click({
      position: { x: Math.round(mapBox.width * 0.75), y: Math.round(mapBox.height * 0.5) }
    });
    await expect(page.locator('#p-city')).toHaveValue('Berlin');
    await expect(page.locator('#p-area')).toHaveValue('Mitte');

    const savedIntro = `Exploring meetups from Moscow (${testInfo.project.name})`;
    await page.locator('#p-country').selectOption('Russia');
    await page.locator('#p-city').fill('Moscow');
    await page.locator('#p-area').fill('');
    await page.locator('#p-intro').fill(savedIntro);
    await page.locator('#profile-form button[type="submit"]').click();
    await expect(page.locator('#toast')).toContainText(/saved|updated/i);

    await page.reload();
    await expect(page.locator('#onboarding')).toBeHidden();
    await expect(page.locator('#p-country')).toHaveValue('Russia');
    await expect(page.locator('#p-city')).toHaveValue('Moscow');
    await expect(page.locator('#p-intro')).toHaveValue(savedIntro);

    await page.goto('/#discover');
    await expect(page.locator('#f-country')).toHaveValue('Russia');
    await expect(page.getByText('Easy Tuesday Run')).toHaveCount(0);
    if (!testInfo.project.name.includes('mobile')) {
      await assertTopbarNoOverlap(page);
    }
    expect(problems).toEqual([]);
  });

  test('deletes own account from Profile Account panel', async ({ page }, testInfo) => {
    const problems = watchPage(page);
    const tok = uniqueId('e2e-new-del', testInfo);
    await signIn(page, { token: tok, name: 'Delete Me User', email: `${tok}@example.com` });

    await page.goto('/');
    await page.locator('#onboarding [data-act="ob-skip"]').click();
    await expect(page.locator('#onboarding')).toBeHidden();

    await page.goto('/#profile');
    await expect(page.locator('#profile-form')).toBeVisible();

    await page.locator('[data-act="delete-account-prompt"]').click();
    await expect(page.locator('[data-act="delete-account-confirm"]')).toBeVisible();
    await page.locator('[data-act="delete-account-cancel"]').click();
    await expect(page.locator('[data-act="delete-account-prompt"]')).toBeVisible();

    await page.locator('[data-act="delete-account-prompt"]').click();
    await page.locator('[data-act="delete-account-confirm"]').click();
    await expect(page.locator('#toast')).toContainText(/deleted/i);
    await expect(page).toHaveURL(/#discover$/);
    await expect(page.locator('#top-utils [data-act="login"]')).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('AI Discover Concierge hands off a new-group draft into Start a group', async ({ page }) => {
    const problems = watchPage(page);
    await signIn(page, { token: 'e2e-tok-me', name: 'Alex', email: 'me@example.com' });

    await page.goto('/');
    await expect(page.locator('#ai-concierge-form')).toBeVisible();
    await page.locator('#ai-query').fill('midnight underwater chess in Reykjavik');
    await page.locator('#ai-concierge-form button[type="submit"]').click();

    const startDraftBtn = page.locator('[data-act="ai-start-draft"]');
    await expect(startDraftBtn).toBeVisible();
    await startDraftBtn.click();

    await expect(page).toHaveURL(/#start-group$/);
    await expect(page.locator('#start-form')).toBeVisible();
    await expect(page.locator('#s-name')).toHaveValue(/Reykjavik/i);
    expect(problems).toEqual([]);
  });
});
