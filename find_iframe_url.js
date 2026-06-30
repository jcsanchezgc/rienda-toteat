/**
 * find_iframe_url.js — Encuentra la URL real del iframe de Superset que carga Toteat
 */
const { chromium } = require('playwright');
const fs = require('fs');

const CHROMIUM = 'C:\\toteat_scraper_setup\\playwright_browsers\\chromium-1217\\chrome-win64\\chrome.exe';

(async () => {
  const browser = await chromium.launch({
    headless: false,
    executablePath: CHROMIUM,
    args: ['--start-maximized'],
  });
  const context = await browser.newContext({ viewport: null });
  const page = await context.newPage();

  const analyticsUrls = new Set();
  const allRequests = [];

  // Capturar TODOS los requests que vayan a analytics.toteat.com
  context.on('request', req => {
    const url = req.url();
    if (url.includes('analytics.toteat.com') || url.includes('superset')) {
      analyticsUrls.add(url.split('?')[0]); // sin query params
      allRequests.push(url);
    }
  });

  // Capturar navegaciones de frames (iframes)
  context.on('page', p => {
    const u = p.url();
    if (u && u.includes('analytics')) {
      console.log('[NEW PAGE]', u);
    }
  });

  page.on('framenavigated', frame => {
    const u = frame.url();
    if (u && (u.includes('analytics') || u.includes('superset'))) {
      console.log('[FRAME NAV]', u.substring(0, 150));
    }
  });

  console.log('Abriendo Toteat...\n');
  await page.goto('https://res8.toteat.com/#/reportes/sales', {
    waitUntil: 'domcontentloaded', timeout: 30000,
  }).catch(() => {});

  console.log('LOGUÉATE SI ES NECESARIO — esperando 120s...\n');

  for (let i = 0; i < 24; i++) {
    await page.waitForTimeout(5000).catch(() => {});

    // Buscar iframes en el DOM
    const iframes = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('iframe, embed, object')).map(el => ({
        tag: el.tagName,
        src: el.src || el.data || '',
        id: el.id,
        class: el.className,
      }));
    }).catch(() => []);

    if (iframes.length > 0) {
      console.log(`[${(i+1)*5}s] Iframes encontrados:`, JSON.stringify(iframes));
    }

    // Buscar en los frames de Playwright
    const frames = page.frames();
    for (const f of frames) {
      const u = f.url();
      if (u && u.includes('analytics')) {
        console.log(`[${(i+1)*5}s] Frame Playwright:`, u.substring(0, 150));
      }
    }

    // Log de requests capturados
    if (analyticsUrls.size > 0) {
      console.log(`[${(i+1)*5}s] URLs analytics capturadas: ${analyticsUrls.size}`);
      analyticsUrls.forEach(u => console.log('  ', u));
    }

    // Si ya encontramos algo útil, salir antes
    if (analyticsUrls.size > 3) break;
  }

  console.log('\n=== TODOS LOS REQUESTS A ANALYTICS ===');
  allRequests.forEach(u => console.log(' ', u.substring(0, 150)));

  fs.writeFileSync('C:/toteat_scraper/output/final/analytics_requests.json',
    JSON.stringify({ urls: [...analyticsUrls], all: allRequests }, null, 2));
  console.log('\nGuardado en analytics_requests.json');

  // Screenshot final
  await page.screenshot({ path: 'C:/toteat_scraper/output/charts/toteat_sales_page.png' }).catch(() => {});

  await page.waitForTimeout(3000).catch(() => {});
  await browser.close();
  console.log('Listo!');
})();
