/**
 * Accesibilidad (axe) de las piezas nuevas del recorrido reporte → acción, en tema oscuro y claro,
 * en escritorio y a 390 px: barra de contexto, «Siguiente acción recomendada», formulario de seguimiento
 * (con error), Perfil 360 (tres preguntas y línea de tiempo), asistente de campaña con vista previa,
 * simulación del borrador, embudo de misiones y recibo del canje. Además: sin desborde horizontal a 390 px.
 */
import { expect, test, type Page } from '@playwright/test';
import { axe, DEMO_URL } from '../lib/env.ts';

const idle = (page: Page) => page.waitForFunction(() => !/Cargando…|Calculando/.test(document.querySelector('#view')?.textContent ?? ''), null, { timeout: 60_000 });
async function go(page: Page, slug: string, role: string, theme: string) {
  await page.goto(`${DEMO_URL}#/${slug}?rol=${role}`);
  await page.waitForSelector('#tabs [data-k]', { timeout: 90_000 });
  await page.evaluate((t) => localStorage.setItem('ss1-crm-theme-v1', t), theme);
  await page.reload(); await page.waitForSelector('#tabs [data-k]', { timeout: 90_000 }); await idle(page);
}
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

for (const theme of ['dark', 'light']) for (const w of [1280, 390]) {
  test(`axe ${theme} ${w}px: reporte, seguimiento, Perfil 360, campaña, simulación, embudo y recibo`, async ({ page }) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width: w, height: 900 });
    const v: string[] = [];
    const check = async (name: string, sel = '#view') => { for (const x of await axe(page, sel)) v.push(`${name}: ${x}`); if (w === 390 && !(await noOverflow(page))) v.push(`${name}: desborde horizontal a 390 px`); };
    // reporte con recomendación → formulario de seguimiento con un error de validación
    await go(page, 'analitica', 'crm_analyst', theme);
    await check('analítica + recomendación');
    await page.locator('.nextrec [data-rec-go]').first().click();
    await page.locator('#fuform [name=title]').fill('ab'); await page.locator('#fuform button[type=submit]').click();
    await expect(page.locator('#fu-title-err')).not.toBeEmpty();
    await check('seguimiento con error', '#fudlg');
    await page.locator('#fucancel').click();
    // Perfil 360
    await go(page, 'perfil-360', 'crm_analyst', theme);
    await page.locator('#plist tbody a').first().click(); await page.waitForSelector('.p360q');
    await check('perfil 360', '#pdetail');
    // segmento → campaña con vista previa
    await go(page, 'segmentos', 'crm_analyst', theme);
    await page.locator('#view button', { hasText: 'Usar' }).first().click(); await page.waitForSelector('#segcw');
    await check('segmento + recomendación');
    await page.locator('#segcw').click(); await idle(page);
    await page.locator('#cw [name=name]').fill('Campaña a11y'); await page.locator('#cwprev').click(); await page.waitForSelector('.cwpreview');
    await check('campaña + vista previa + contexto');
    // constructor: plantilla y simulación del borrador
    await page.locator('#btemplates button').first().click(); await idle(page);
    await page.locator('#bsimdraft').click(); await page.waitForSelector('#bsimout .simres');
    await check('constructor + simulación', '#bcard');
    // embudo de misiones
    await go(page, 'gamificacion', 'crm_analyst', theme);
    await check('gamificación + embudo');
    // recibo del canje (jugador)
    await go(page, 'fidelidad', 'support', theme);
    const r = page.locator('#lout [data-redeem]').first();
    if (await r.count()) { await r.click(); await page.waitForSelector('#lout .receipt'); }
    await check('fidelidad + recibo', '#lout');
    expect(v).toEqual([]);
  });
}
