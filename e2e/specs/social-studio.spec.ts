import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

const EMAIL = process.env.E2E_EMAIL || '';
const PASSWORD = process.env.E2E_PASSWORD || '';
const BASE = process.env.E2E_BASE_URL || 'http://localhost:4420';
const API = '/studio/api/backend/v2';

type Policy = { reviewPending: boolean; emergencyStop: { active: boolean }; channels: Array<{ channel: string; configuredMode: string }> };
type StrategyView = { level: { patch: Record<string, unknown>; version: number } | null };

test.beforeAll(() => {
  expect(EMAIL, 'E2E_EMAIL required').toBeTruthy();
  expect(PASSWORD, 'E2E_PASSWORD required').toBeTruthy();
});

async function json<T>(request: APIRequestContext, url: string): Promise<T> {
  const response = await request.get(API + url);
  expect(response.status(), url).toBe(200);
  return (await response.json()) as T;
}

/** Real login, then a site of the workspace, one with its modes already reviewed if there is any: every call below is scoped to it. */
async function start(browser: import('@playwright/test').Browser) {
  const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1440, height: 900 } });
  expect((await context.request.post('/studio/api/auth/login/password', { data: { email: EMAIL, password: PASSWORD } })).status()).toBe(200);
  const sites = await json<{ items: Array<{ id: string }> }>(context.request, '/sites');
  let siteId = sites.items[0]?.id;
  for (const site of sites.items.slice(0, 20)) {
    if (!(await json<Policy>(context.request, `/sites/${site.id}/social/policy`)).reviewPending) { siteId = site.id; break; }
  }
  expect(siteId, 'the test workspace needs a site').toBeTruthy();
  // The screens work on the active site and the API calls below on this one: make them the same.
  expect((await context.request.post('/studio/api/session/active-site', { data: { siteId } })).status()).toBe(200);
  const page = await context.newPage();
  return { context, page, siteId };
}

const sections = (page: Page) => page.getByRole('navigation', { name: 'Secciones de Redes' });

test('the eight sections of Redes open', async ({ browser }) => {
  const { context, page } = await start(browser);
  await page.goto('/studio/social/overview', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: 'Redes', level: 1 })).toBeVisible();
  const tabs: Array<[string, RegExp, string]> = [
    ['Resumen', /\/studio\/social\/overview$/, 'Resumen'],
    ['Calendario', /\/studio\/social\/calendar$/, 'Calendario'],
    ['Publicaciones', /\/studio\/social(\?.*)?$/, 'Instagram'],
    ['Estrategia', /\/studio\/social\/strategy$/, 'Estrategia'],
    ['Automatización', /\/studio\/social\/automation$/, 'Automatización'],
    ['Prompts', /\/studio\/social\/prompts$/, 'Prompts'],
    ['Resultados', /\/studio\/social\/analytics$/, 'Resultados'],
    ['Conexiones y ajustes', /\/studio\/settings\/social$/, 'Ajustes de redes'],
  ];
  for (const [label, url, heading] of tabs) {
    await sections(page).getByRole('link', { name: label, exact: true }).click();
    await expect(page).toHaveURL(url);
    await expect(page.getByRole('heading', { name: heading, level: 2 }).first()).toBeVisible();
    await expect(sections(page).getByRole('link', { name: label, exact: true })).toHaveAttribute('aria-current', 'page');
  }
  await context.close();
});

test('change the mode of a channel, see the result, and put it back', async ({ browser }) => {
  const { context, page, siteId } = await start(browser);
  // Until the review is accepted the page shows the proposal instead of the selectors, and accepting it is the owner's call.
  test.skip((await json<Policy>(context.request, `/sites/${siteId}/social/policy`)).reviewPending, 'every site is waiting for its mode review');
  const before = await json<Policy>(context.request, `/sites/${siteId}/social/policy`);
  const original = before.channels.find((entry) => entry.channel === 'x')!.configuredMode;
  const next = original === 'manual' ? 'assisted' : 'manual';
  const label = next === 'manual' ? 'Manual' : 'Asistida';
  try {
    await page.goto('/studio/social/automation', { waitUntil: 'networkidle' });
    await page.locator('#mode-x').selectOption(next);
    await expect(page.getByText('Hay cambios sin guardar.')).toBeVisible();
    const saved = page.waitForResponse((r) => r.url().includes('/social/policy') && r.request().method() === 'PUT');
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    expect((await saved).status()).toBe(200);
    await expect(page.locator('article').filter({ has: page.locator('#mode-x') }).getByText(`Ahora: ${label}, por esta red`)).toBeVisible();
    expect((await json<Policy>(context.request, `/sites/${siteId}/social/policy`)).channels.find((entry) => entry.channel === 'x')!.configuredMode).toBe(next);
  } finally {
    const restore = await context.request.put(`${API}/sites/${siteId}/social/policy`, { data: { modes: { x: original } } });
    expect(restore.status()).toBe(200);
  }
  await context.close();
});

test('preview a strategy, save a change, restore the earlier version and leave it as it was', async ({ browser }) => {
  const { context, page, siteId } = await start(browser);
  const original = (await json<StrategyView>(context.request, `/sites/${siteId}/social/strategy?level=site`)).level?.patch ?? {};
  try {
    await page.goto('/studio/social/strategy', { waitUntil: 'networkidle' });

    // The preview plans nothing and calls no AI.
    await page.getByRole('button', { name: 'Ver cómo quedaría' }).click(); // the tab
    const preview = page.waitForResponse((r) => r.url().includes('/social/strategy/preview'));
    await page.locator('app-strategy-preview').getByRole('button', { name: 'Ver cómo quedaría' }).click(); // the button inside it
    expect((await preview).status()).toBe(200);

    const stamp = Date.now();
    const tones = [`prueba e2e A ${stamp}`, `prueba e2e B ${stamp}`];
    for (const tone of tones) {
      await page.getByRole('button', { name: 'Estrategia', exact: true }).click();
      await page.getByLabel('Tono', { exact: true }).fill(tone);
      await page.getByLabel('Tono', { exact: true }).blur(); // the field commits when the person leaves it; the save bar appears then
      await page.getByLabel('Nota del cambio (opcional)').fill('prueba e2e');
      const saved = page.waitForResponse((r) => r.url().includes('/social/strategy') && r.request().method() === 'PUT');
      await page.getByRole('button', { name: 'Guardar estrategia' }).click();
      expect((await saved).status()).toBe(200);
      await expect(page.getByLabel('Tono', { exact: true })).toHaveValue(tone);
    }

    await page.getByRole('button', { name: 'Versiones', exact: true }).click();
    const restored = page.waitForResponse((r) => r.url().includes('/strategy/restore') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Restaurar' }).first().click();
    await page.getByRole('dialog', { name: /Restaurar la versión/ }).getByRole('button', { name: 'Restaurar' }).click(); // restoring asks first
    expect((await restored).status()).toBe(200);
    await page.getByRole('button', { name: 'Estrategia', exact: true }).click();
    await expect(page.getByLabel('Tono', { exact: true })).toHaveValue(tones[0]);
  } finally {
    // Versions are append-only: storing the original sections again makes the effective strategy the same as before.
    const back = await context.request.put(`${API}/sites/${siteId}/social/strategy`, { data: { level: 'site', patch: original, note: 'prueba e2e: vuelta al estado anterior' } });
    expect(back.status()).toBe(200);
  }
  await context.close();
});

test('create a post with no article and see why it is blocked', async ({ browser }) => {
  test.skip(!process.env.E2E_ALLOW_AI, 'writes one real post with the text model of the site: set E2E_ALLOW_AI=1 to pay for it');
  const { context, page, siteId } = await start(browser);
  let postId: string | null = null;
  try {
    await page.goto('/studio/social/calendar', { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'Nueva publicación' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Tema').fill(`Prueba e2e ${Date.now()}`);
    const created = page.waitForResponse((r) => r.url().includes(`/sites/${siteId}/social/posts`) && r.request().method() === 'POST');
    await dialog.getByRole('button', { name: 'Crear y escribir' }).click();
    const response = await created;
    expect(response.status()).toBe(201);
    postId = ((await response.json()) as { id: string }).id;

    // Whatever the writer does next, a new post is not approved yet, so something always stops it.
    await expect(page).toHaveURL(new RegExp(`post=${postId}`));
    const { blockers } = await json<{ blockers: Array<{ code: string; message: string }> }>(context.request, `/social/${postId}/blockers`);
    expect(blockers.length).toBeGreaterThan(0);
    // Approval is shown next to the Aprobar button, so the list under the actions leaves it out.
    const shown = blockers.filter((item) => item.code !== 'awaiting_approval');
    if (shown.length) {
      await expect(page.getByRole('heading', { name: 'Qué la frena' })).toBeVisible();
      await expect(page.getByText(shown[0].message).first()).toBeVisible();
    } else {
      await expect(page.getByRole('button', { name: 'Aprobar' })).toBeVisible();
    }
  } finally {
    if (postId) await context.request.delete(`${API}/social/${postId}`);
  }
  await context.close();
});

test('the emergency stop goes on and off', async ({ browser }) => {
  const { context, page, siteId } = await start(browser);
  try {
    await page.goto('/studio/social/automation', { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'Activar la parada de emergencia' }).click();
    await page.getByLabel('Motivo (opcional)').fill('prueba e2e');
    const on = page.waitForResponse((r) => r.url().includes('/automation/emergency-stop') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Confirmar la parada' }).click();
    expect((await on).status()).toBe(200);
    await expect(page.getByText(/Parada activada/)).toBeVisible();
    expect((await json<Policy>(context.request, `/sites/${siteId}/social/policy`)).emergencyStop.active).toBe(true);

    await page.getByRole('button', { name: 'Levantar la parada' }).click();
    const off = page.waitForResponse((r) => r.url().includes('/automation/emergency-stop') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Levantar la parada' }).click();
    expect((await off).status()).toBe(200);
    await expect(page.getByText(/Parada activada/)).toHaveCount(0);
    expect((await json<Policy>(context.request, `/sites/${siteId}/social/policy`)).emergencyStop.active).toBe(false);
  } finally {
    await context.request.post(`${API}/automation/emergency-stop`, { data: { active: false, siteId } });
  }
  await context.close();
});
