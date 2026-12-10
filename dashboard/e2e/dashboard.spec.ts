import { expect, test, type Page } from '@playwright/test';

async function fixtures(page: Page, role = 'admin', context: Record<string, unknown> = {}) {
  const calls: string[] = [];
  await page.route('**/auth/context', (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        role,
        canReview: role === 'admin',
        onboarded: true,
        csrf: 'fixture-csrf',
        workspaces: [
          { id: 'local', label: 'Laptop workspace' },
          { id: 'vps', label: 'VPS workspace' }
        ],
        ...context
      }
    })
  );
  await page.route('**/healthz', (route) =>
    route.fulfill({ json: { status: 'ok', version: '0.3.0' } })
  );
  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    const workspace = url.searchParams.get('workspace') ?? 'local';
    const count = workspace === 'vps' ? 3 : 18;
    const root = workspace === 'vps' ? '/var/repos' : '/example/repos';
    const repositories = Array.from({ length: count }, (_, index) => ({
      name: `${workspace}-repo-${index + 1}`,
      path: `${root}/repo-${index + 1}`,
      branch: 'main',
      detached: false,
      changed_files: index === 1 ? 1 : 0,
      ...(index === 0 ? { github_url: 'https://github.com/example/repo' } : {}),
      ...(index < 2 ? { worktree_group: 'shared-fixture' } : {})
    }));
    if (route.request().method() === 'POST') calls.push(`${url.pathname}:${workspace}`);
    if (url.pathname === '/api/snapshot')
      return route.fulfill({
        json: { schema_version: 1, root, scanned_at: '2026-11-08T16:00:00Z', repositories }
      });
    if (url.pathname === '/api/analysis')
      return route.fulfill({
        json: {
          schema_version: 1,
          root,
          snapshot_count: 2,
          period_start: '2026-11-08T15:00:00Z',
          period_end: '2026-11-08T16:00:00Z',
          sources: ['snapshot-fixture.json'],
          repositories: repositories.map((repository) => ({
            ...repository,
            status: 'clean',
            observations: 2,
            failed_observations: 0,
            observed_branch_switches: 0,
            observed_count_changes: 0,
            peak_changed_files: 0,
            latest_changed_files: 0
          }))
        }
      });
    return route.fulfill({ json: { configured: true, summary: null } });
  });
  return calls;
}

test('section selection follows clicks, back navigation and manual scrolling', async ({ page }) => {
  await fixtures(page);
  await page.goto('/');
  await expect(page.getByText('local-repo-18', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'GitHub repository example/repo' })).toHaveAttribute(
    'href',
    'https://github.com/example/repo'
  );
  const nav = page.getByRole('navigation', { name: 'Dashboard navigation' });
  const repos = nav.getByRole('link', { name: /Repositories/ });
  const overview = nav.getByRole('link', { name: /Overview/ });
  const history = nav.getByRole('link', { name: /Saved history/ });
  await repos.click();
  await expect(repos).toHaveAttribute('aria-current', 'location');
  await expect(overview).not.toHaveAttribute('aria-current');
  await history.click();
  await expect(history).toHaveAttribute('aria-current', 'location');
  await page.goBack();
  await expect(repos).toHaveAttribute('aria-current', 'location');
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(overview).toHaveAttribute('aria-current', 'location');
});

test('shared theme toggle persists light mode and the access notice is distinct', async ({
  page
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await fixtures(page);
  await page.goto('/');
  const toggle = page.getByRole('button', { name: 'Dark theme', exact: true });
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  const notice = page.getByRole('region', { name: 'Your workspace access' });
  await expect(notice).toBeVisible();
  expect(await notice.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(
    await page
      .locator('.stat')
      .first()
      .evaluate((element) => getComputedStyle(element).backgroundColor)
  );
  await page.screenshot({ path: info.outputPath('dashboard-light.png'), fullPage: false });
  await toggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.screenshot({ path: info.outputPath('dashboard-dark.png'), fullPage: false });
  expect(errors).toEqual([]);
});

test('workspace selection isolates displayed data, survives reload and targets generation', async ({
  page
}) => {
  const calls = await fixtures(page);
  await page.goto('/');
  await expect(page.getByText('local-repo-18', { exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: 'Workspace', exact: true }).selectOption('vps');
  await expect(page.getByText('vps-repo-3', { exact: true })).toBeVisible();
  await expect(page.getByText('local-repo-18', { exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/workspace=vps/);
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Workspace', exact: true })).toHaveValue('vps');
  await expect(page.getByText('vps-repo-3', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Generate summary', exact: true }).click();
  await expect.poll(() => calls.includes('/api/summary:vps')).toBe(true);
  expect(calls.includes('/api/summary:local')).toBe(false);
});

test('viewers can change workspace and read data while admin actions stay disabled', async ({
  page
}) => {
  const calls = await fixtures(page, 'viewer');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?workspace=vps#repositories');
  await expect(page.getByText('vps-repo-3', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Generate summary', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Reload saved data', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true
  );
  await expect(page.getByRole('region', { name: 'Publish a laptop workspace' })).toHaveCount(0);
  expect(calls).toEqual([]);
});

test('anonymous visitors see the public laptop workspace read-only, without VPS', async ({
  page
}) => {
  const calls = await fixtures(page, 'anonymous', {
    authenticated: false,
    canReview: false,
    csrf: '',
    workspaces: [{ id: 'local', label: 'Laptop workspace' }]
  });
  await page.goto('/?workspace=vps#repositories');
  await expect(page.getByText('local-repo-18', { exact: true })).toBeVisible();
  await expect(page.getByText('vps-repo-3', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Workspace', exact: true })).toHaveCount(0);
  const notice = page.getByRole('region', { name: 'Your workspace access' });
  await expect(notice).toContainText('Public view');
  await expect(notice.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
  await expect(page.getByRole('link', { name: 'Account & sign out' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Generate summary', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Reload saved data', exact: true })).toBeDisabled();
  await expect(page.getByRole('region', { name: 'Publish a laptop workspace' })).toHaveCount(0);
  expect(calls).toEqual([]);
});

test('a signed-in account that is not active sees only the laptop workspace', async ({ page }) => {
  await fixtures(page, 'viewer', {
    active: false,
    workspaces: [{ id: 'local', label: 'Laptop workspace' }]
  });
  await page.goto('/?workspace=vps#repositories');
  await expect(page.getByText('local-repo-18', { exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Workspace', exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Your workspace access' })).toContainText(
    'Account not active'
  );
});

test('review approval needs no reason and rejection retains native validation', async ({
  page
}) => {
  const { accessPage } = await import('../../gateway/access-pages.mjs');
  await page.setContent(
    accessPage({ role: 'admin', canReview: true, onboarded: true }, 'csrf-fixture', [
      {
        id: 'fixture-request',
        email: 'fixture@example.test',
        status: 'pending',
        reason: 'Testing review forms.',
        created_at: 0
      }
    ])
  );
  const approve = page
    .locator('form')
    .filter({ has: page.getByRole('button', { name: 'Approve admin', exact: true }) });
  const decline = page
    .locator('form')
    .filter({ has: page.getByRole('button', { name: 'Decline and email reason', exact: true }) });
  expect(await approve.evaluate((form: HTMLFormElement) => form.checkValidity())).toBe(true);
  expect(await decline.evaluate((form: HTMLFormElement) => form.checkValidity())).toBe(false);
  await decline.locator('textarea').fill('Admin tools are restricted to workspace maintainers.');
  expect(await decline.evaluate((form: HTMLFormElement) => form.checkValidity())).toBe(true);
});

test('gateway access pages share navigation, footer and persisted themes at mobile width', async ({
  page
}) => {
  const { page: render, themeAsset } = await import('../../gateway/page.mjs');
  const html = render(
    'Your Observatory access',
    '<p>Your role: viewer.</p><form><label>Reason<textarea required></textarea></label><button>Submit</button></form>'
  );
  await page.route('**/asafarim-theme/*', (route) => {
    const asset = themeAsset(new URL(route.request().url()).pathname);
    return route.fulfill({ body: asset.body, contentType: asset.type });
  });
  await page.route('http://127.0.0.1:5174/access', (route) =>
    route.fulfill({ body: html, contentType: 'text/html' })
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/access');
  await expect(
    page
      .getByRole('navigation', { name: 'Observatory navigation' })
      .getByRole('link', { name: 'Access', exact: true })
  ).toHaveAttribute('aria-current', 'page');
  await expect(
    page
      .getByRole('navigation', { name: 'Footer navigation' })
      .getByRole('link', { name: 'Privacy' })
  ).toBeVisible();
  const toggle = page.getByRole('button', { name: 'Dark theme', exact: true });
  await toggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(render('<script>fixture</script>', '')).not.toContain('<title><script>');
});

test('stale observations and linked worktrees are clearly identified', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-13T16:00:00Z'));
  await fixtures(page);
  await page.goto('/');
  const attention = page.getByRole('region', { name: 'Needs attention' });
  await expect(attention.getByText(/snapshot is stale/i)).toBeVisible();
  await expect(attention.getByText(/uncommitted changes at the last scan/i)).toBeVisible();
  await expect(page.getByRole('row', { name: /Related worktrees: local-repo-1/ })).toBeVisible();
});

test('the project case study loads before any workspace or authentication requests', async ({
  browser
}) => {
  const page = await browser.newPage({ javaScriptEnabled: false });
  try {
    await page.goto('/#overview');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'See what changed across my Git workspace'
    );
    await expect(page.getByText('AI full-stack developer & QA engineer')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Read the summary code' })).toHaveAttribute(
      'href',
      /\/analysis\/observatory_analysis\/ai_summary\.py$/
    );
    await expect(page.getByRole('link', { name: 'Read the CI workflow' })).toHaveAttribute(
      'href',
      /\/\.github\/workflows\/ci\.yml$/
    );
    await page.getByRole('link', { name: 'Explore the dashboard' }).click();
    await expect(page).toHaveURL(/#workspace$/);
    await expect(page.getByRole('heading', { name: 'Workspace overview' })).toBeInViewport();
    await page.getByRole('link', { name: 'AI summary' }).click();
    await expect(page.getByRole('heading', { name: 'AI workspace summary' })).toBeInViewport();
  } finally {
    await page.close();
  }
});

test('the mobile guest case study and dashboard link work when the snapshot is unavailable', async ({
  page
}) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await fixtures(page, 'anonymous', {
    authenticated: false,
    workspaces: [{ id: 'local', label: 'Laptop workspace' }]
  });
  await page.route('**/api/snapshot*', (route) => route.fulfill({ status: 503 }));
  await page.goto('/#overview');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole('link', { name: 'Explore the dashboard' }).click();
  await expect(page).toHaveURL(/#workspace$/);
  await expect(page.getByRole('heading', { name: 'Workspace overview' })).toBeInViewport();
  await expect(page.getByRole('alert')).toContainText(
    'Public observations are temporarily unavailable'
  );
});

test('signed-in visitors see the dashboard while session context is still loading', async ({
  page
}) => {
  const { signedInDashboard } = await import('../../gateway/server.mjs');
  await fixtures(page);
  let releaseContext!: () => void;
  const contextReady = new Promise<void>((resolve) => (releaseContext = resolve));
  await page.route('**/auth/context', async (route) => {
    await contextReady;
    await route.fallback();
  });
  await page.route('http://127.0.0.1:5174/', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: signedInDashboard(await response.text()) });
  });

  await page.goto('/#overview', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Workspace overview' })).toBeVisible();
  await expect(page.getByText('See what changed across my Git workspace')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Reload saved data' })).toBeDisabled();

  releaseContext();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Workspace overview');
  await expect(page.getByText('Admin access', { exact: true })).toBeVisible();
});

test('admins preview and publish a snapshot for a new laptop folder', async ({ page }) => {
  await fixtures(page);
  const next = {
    schema_version: 1,
    root: '/example/other-machine',
    scanned_at: '2026-11-08T16:00:00Z',
    repositories: [
      {
        name: 'new-checkout',
        path: '/example/other-machine/new-checkout',
        branch: 'main',
        detached: false,
        changed_files: 0
      }
    ]
  };
  let published = false;
  await page.route('**/api/workspace/import', async (route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().headers()['x-csrf-token']).toBe('fixture-csrf');
    expect(route.request().postDataJSON()).toEqual(next);
    published = true;
    await route.fulfill({ json: { root: next.root } });
  });
  await page.route('**/api/snapshot', (route) =>
    published ? route.fulfill({ json: next }) : route.fallback()
  );
  await page.goto('/');
  const panel = page.getByRole('region', { name: 'Publish a laptop workspace' });
  await panel.getByLabel('Collector snapshot (JSON)').setInputFiles({
    name: 'snapshot.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(next))
  });
  await expect(panel.getByText(next.root, { exact: true })).toBeVisible();
  expect(published).toBe(false);
  await panel.getByRole('button', { name: 'Publish public snapshot' }).click();
  await expect(panel.getByRole('status')).toContainText(next.root);
  await expect(page.getByText('new-checkout', { exact: true })).toBeVisible();
});

test('the mobile repository directory is readable and usable without horizontal scrolling', async ({
  page
}) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await fixtures(page, 'viewer');
  await page.goto('/#repositories');
  const table = page.getByRole('table', { name: 'Repository status' });
  const button = table.getByRole('button', { name: /local-repo-1(?:\s|$)/ }).first();
  await expect(button).toBeVisible();
  expect(
    await button.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))
  ).toBeGreaterThanOrEqual(16);
  expect(await table.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(320);
  const search = page.getByRole('searchbox', { name: 'Search repositories by name or branch' });
  await search.fill('local-repo-18');
  await expect(button).toHaveCount(0);
  const result = table.getByRole('button', { name: /local-repo-18/ });
  await expect(result).toBeVisible();
  await result.focus();
  await page.keyboard.press('Enter');
  await expect(result).toHaveAttribute('aria-expanded', 'true');
  await expect(table.getByText('/example/repos/repo-18', { exact: true })).toBeVisible();
});

test('GitHub opens in a new tab and preserves directory state', async ({ context, page }) => {
  await fixtures(page);
  await context.route('https://github.com/example/repo', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Repository fixture</title>' })
  );
  await page.goto('/#repositories');
  const search = page.getByRole('searchbox', { name: 'Search repositories by name or branch' });
  await search.fill('local-repo-1');
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'GitHub repository example/repo' }).click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL('https://github.com/example/repo');
  await expect(page).toHaveURL(/#repositories$/);
  await expect(search).toHaveValue('local-repo-1');
  await popup.close();
});
