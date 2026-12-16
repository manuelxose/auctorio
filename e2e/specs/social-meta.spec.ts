import { test, expect } from '@playwright/test';

const EMAIL = process.env.E2E_EMAIL || '';
const PASSWORD = process.env.E2E_PASSWORD || '';
const BASE = process.env.E2E_BASE_URL || 'http://localhost:4420';

test.beforeAll(() => {
  expect(EMAIL, 'E2E_EMAIL required').toBeTruthy();
  expect(PASSWORD, 'E2E_PASSWORD required').toBeTruthy();
});

test('social studio: save settings, switch to X and approve an Instagram draft', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1440, height: 900 } });
  expect((await context.request.post('/studio/api/auth/login/password', { data: { email: EMAIL, password: PASSWORD } })).status()).toBe(200);
  // Work on the first site of the workspace, whichever the session opened with.
  const sites = (await (await context.request.get('/studio/api/backend/v2/sites')).json()) as { items: Array<{ id: string }> };
  expect((await context.request.post('/studio/api/session/active-site', { data: { siteId: sites.items[0]?.id } })).status()).toBe(200);
  const page = await context.newPage();
  await page.goto('/studio/settings/social', { waitUntil: 'networkidle' });
  // The work mode moved to Redes > Automatización; this page keeps content and style (the schedule is in Estrategia).
  await expect(page.getByRole('heading', { name: 'Redes', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Ajustes de redes', level: 2 })).toBeVisible();
  await page.getByRole('combobox', { name: 'Estilo de imagen', exact: true }).selectOption('sketch');
  const saved = page.waitForResponse((r) => r.url().includes('/social-settings') && r.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Guardar ajustes' }).click();
  expect((await saved).status()).toBe(200);

  await page.getByRole('navigation', { name: 'Secciones de Redes' }).getByRole('link', { name: 'Publicaciones', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Instagram', level: 2 })).toBeVisible();
  const channels = page.getByRole('navigation', { name: 'Canales de redes' });
  const xPosts = page.waitForResponse((r) => new URL(r.url()).searchParams.get('channel') === 'x');
  await channels.getByRole('link', { name: 'X', exact: true }).click();
  expect((await xPosts).status()).toBe(200);
  await channels.getByRole('link', { name: 'Instagram', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Publicaciones en Instagram' })).toHaveAttribute('aria-busy', 'false');
  const review = page.getByRole('button', { name: /^Por aprobar/ });
  await review.click();

  const draft = page.locator('article.soc-post').filter({ has: page.getByRole('button', { name: 'Aprobar' }) }).first();
  if ((await draft.count()) === 0) {
    // No draft yet: generate one from the newest article (uses the site's text model; keep it at Sonnet medium).
    const projects = await context.request.get('/studio/api/backend/v2/projects?pageSize=1');
    expect(projects.status()).toBe(200);
    const projectId = ((await projects.json()) as { items: Array<{ id: string }> }).items[0]?.id;
    expect(projectId, 'the test site needs at least one article').toBeTruthy();
    const gen = await context.request.post(`/studio/api/backend/v2/projects/${projectId}/social/generate`, { data: { channels: ['instagram'] } });
    expect(gen.status()).toBe(202);
    await expect(async () => {
      await page.reload({ waitUntil: 'networkidle' });
      await review.click();
      expect(await draft.count()).toBeGreaterThan(0);
    }).toPass({ timeout: 240_000, intervals: [10_000] });
  }
  const id = await draft.getAttribute('data-post-id');
  const approval = page.waitForResponse((response) => response.request().method() === 'PATCH' && response.url().includes(`/social/${id}`));
  await draft.getByRole('button', { name: 'Aprobar' }).click();
  expect((await approval).ok()).toBeTruthy();
  await page.goto(`/studio/social?tab=instagram&post=${id}`);
  // Programado with a connected Instagram account; otherwise the page says to connect one.
  await expect(page.locator(`article[data-post-id="${id}"] [data-testid="post-state"]`)).toHaveText(/Programado|conecta una cuenta/);
  await context.close();
});
