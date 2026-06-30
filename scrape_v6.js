/**
 * scrape_v6.js — Detecta el iframe de Superset y lo abre directo para capturar charts
 */
const { chromium } = require('playwright');
const fs = require('fs');

const OUT = 'C:/toteat_scraper/output/charts';
fs.mkdirSync(OUT, { recursive: true });

const CHART_NAMES = {
  676: 'ventas_por_dia',
  679: 'venta_por_turno',
  682: 'participacion_sector',
  732: 'ventas_por_local',
  866: 'venta_delivery',
  675: 'ticket_sector',
  737: 'ytd',
  758: 'semana_anterior',
  696: 'resumen_sector_local',
  698: 'comensales_turno',
  827: 'venta_sector_hora',
  697: 'mesas_hora',
  727: 'participacion_delivery',
  688: 'mesas_dia',
};

(async () => {
  console.log('Lanzando Chrome...');
  const browser = await chromium.launch({
    headless: false,
    args: ['--start-maximized'],
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  });

  const context = await browser.newContext({ viewport: null });

  // Página 1: Toteat para login y captura de token
  const page = await context.newPage();

  let supersetGuestToken = null;
  let iframeUrl = null;
  const capturedCharts = {};
  let toteatBearer = null;

  // Interceptar requests para capturar el bearer token de Toteat
  page.on('request', (req) => {
    const url = req.url();
    if (url.includes('api.toteat.com') && !url.includes('analytics')) {
      const auth = req.headers()['authorization'] || '';
      if (auth.startsWith('Bearer ') && !toteatBearer) {
        toteatBearer = auth;
        console.log('[TOKEN] Toteat bearer capturado!');
        fs.writeFileSync('C:/toteat_scraper/output/final/bearer_token_new.txt', auth);
      }
    }
  });

  // Interceptar respuestas para capturar el guest token de Superset
  page.on('response', async (resp) => {
    const url = resp.url();
    if (url.includes('api.toteat.com/analytics/login') && resp.status() === 200) {
      try {
        const json = await resp.json();
        const tok = json?.results?.token;
        if (tok && !supersetGuestToken) {
          supersetGuestToken = tok;
          console.log('[TOKEN] Guest token Superset capturado!');
          fs.writeFileSync('C:/toteat_scraper/output/final/superset_guest_token.txt', tok);
        }
      } catch(e) {}
    }
  });

  // Detectar URLs de iframes (frame navigation events)
  context.on('page', newPage => {
    const url = newPage.url();
    if (url.includes('analytics.toteat.com')) {
      console.log('[FRAME PAGE] Nueva página analytics:', url.substring(0, 100));
    }
  });

  // Navegar a Toteat
  console.log('\nNavegando a Toteat...');
  await page.goto('https://res8.toteat.com/#/reportes/sales', {
    waitUntil: 'domcontentloaded', timeout: 30000,
  });

  // Esperar login
  console.log('\n========================================================');
  console.log('ESPERANDO LOGIN — Loguéate en Chrome y avísame');
  console.log('========================================================\n');

  const start = Date.now();
  while (Date.now() - start < 120000) {
    try {
      const body = await page.innerText('body').catch(() => '');
      if (body.includes('Juan Carlos') || body.includes('Rienda Suelta') ||
          body.includes('Consolidado') || body.includes('Resumen de Ventas')) {
        console.log('[LOGIN] Sesión activa detectada!');
        break;
      }
    } catch(e) {}
    const t = Math.round((Date.now() - start) / 1000);
    if (t % 15 === 0 && t > 0) console.log(`  Esperando login... ${t}s`);
    await page.waitForTimeout(2000);
  }

  // Recargar para disparar todas las APIs frescas
  console.log('\nRecargando para disparar APIs...');
  await page.goto('https://res8.toteat.com/#/reportes/sales', {
    waitUntil: 'domcontentloaded', timeout: 30000,
  });
  await page.waitForTimeout(8000);

  // Buscar iframes en la página
  console.log('\nBuscando iframe de Superset...');
  const frames = page.frames();
  console.log(`Frames detectados: ${frames.length}`);
  for (const frame of frames) {
    const fUrl = frame.url() || '';
    console.log('  Frame:', fUrl.substring(0, 100));
    if (fUrl.includes('analytics.toteat.com') || fUrl.includes('superset')) {
      iframeUrl = fUrl;
      console.log('[FRAME] iframe Superset encontrado!');
    }
  }

  // También buscar en el DOM
  if (!iframeUrl) {
    try {
      iframeUrl = await page.evaluate(() => {
        const iframes = Array.from(document.querySelectorAll('iframe'));
        for (const f of iframes) {
          if (f.src && (f.src.includes('analytics') || f.src.includes('superset'))) {
            return f.src;
          }
        }
        return null;
      });
      if (iframeUrl) console.log('[DOM] iframe URL:', iframeUrl.substring(0, 100));
    } catch(e) {}
  }

  // Si hay iframe URL, abrir en nueva página para capturar charts
  if (iframeUrl && iframeUrl.startsWith('http')) {
    console.log('\nAbriendo Superset en página nueva...');
    const supersetPage = await context.newPage();

    supersetPage.on('response', async (resp) => {
      const url = resp.url();
      if (!url.includes('analytics.toteat.com')) return;
      if (resp.status() < 200 || resp.status() >= 300) return;
      try {
        const ct = resp.headers()['content-type'] || '';
        if (!ct.includes('json')) return;
        const json = await resp.json();

        // Chart data
        if (url.includes('/chart/data') || url.includes('slice_id')) {
          const idMatch = url.match(/\/chart\/(\d+)/) || url.match(/slice_id[=%22]+(\d+)/);
          const id = idMatch ? parseInt(idMatch[1]) : null;
          const name = CHART_NAMES[id] || ('chart_' + id);
          const result = json?.result?.[0];
          if (result) {
            const rows = Array.isArray(result.data) ? result.data.length : '?';
            console.log(`[CHART] ${name} (${id}) — ${rows} filas`);
            capturedCharts[name] = { id, rows, cols: result.colnames || [], data: result.data };
            fs.writeFileSync(`${OUT}/${name}.json`, JSON.stringify(json, null, 2));
          }
        }

        // Dashboard info
        if (url.includes('/api/v1/dashboard/')) {
          fs.writeFileSync(`${OUT}/dashboard_info.json`, JSON.stringify(json, null, 2));
          console.log('[DASH] Dashboard info capturado');
        }
      } catch(e) {}
    });

    await supersetPage.goto(iframeUrl, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(e => {
      console.log('Error navegando iframe:', e.message.substring(0, 80));
    });

    console.log('Esperando charts en Superset... (90s)');
    for (let i = 0; i < 9; i++) {
      await supersetPage.waitForTimeout(10000);
      console.log(`  ${(i+1)*10}s — Charts: ${Object.keys(capturedCharts).length}`);
      if (Object.keys(capturedCharts).length >= Object.keys(CHART_NAMES).length) break;
      // Scroll
      try { await supersetPage.evaluate('window.scrollTo(0, document.body.scrollHeight)'); } catch(e) {}
      try { await supersetPage.waitForTimeout(1000); } catch(e) {}
      try { await supersetPage.evaluate('window.scrollTo(0, 0)'); } catch(e) {}
    }
    await supersetPage.screenshot({ path: `${OUT}/superset_screenshot.png`, fullPage: true }).catch(() => {});
  } else {
    console.log('\nNo se encontró iframe de Superset.');
    console.log('Intentando con guest token si fue capturado...');
  }

  // Si tenemos el guest token, intentar abrir el dashboard de Superset directamente
  if (Object.keys(capturedCharts).length === 0 && supersetGuestToken) {
    console.log('\nAbriendo dashboard Superset con guest token...');
    const supersetPage2 = await context.newPage();
    const dashUrl = 'https://analytics.toteat.com/superset/dashboard/190bf31e-57c3-48f0-b607-c18b0fbfbcc9/?standalone=3';

    supersetPage2.on('response', async (resp) => {
      const url = resp.url();
      if (!url.includes('analytics.toteat.com')) return;
      if (resp.status() < 200 || resp.status() >= 300) return;
      try {
        const ct = resp.headers()['content-type'] || '';
        if (!ct.includes('json')) return;
        const json = await resp.json();
        if (url.includes('chart') && json?.result) {
          const idMatch = url.match(/\/chart\/(\d+)/);
          const id = idMatch ? parseInt(idMatch[1]) : null;
          const name = CHART_NAMES[id] || ('chart_' + id);
          const result = json.result[0];
          if (result) {
            const rows = Array.isArray(result.data) ? result.data.length : '?';
            console.log(`[CHART2] ${name} — ${rows} filas`);
            capturedCharts[name] = { id, rows, cols: result.colnames || [], data: result.data };
            fs.writeFileSync(`${OUT}/${name}.json`, JSON.stringify(json, null, 2));
          }
        }
      } catch(e) {}
    });

    // Ir al dashboard
    await supersetPage2.goto(dashUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});

    // Inyectar el guest token en sessionStorage si lo necesita Superset
    await supersetPage2.evaluate((token) => {
      try { sessionStorage.setItem('guest_token', token); } catch(e) {}
      try { localStorage.setItem('guest_token', token); } catch(e) {}
    }, supersetGuestToken);

    await supersetPage2.reload({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});

    console.log('Esperando charts (60s)...');
    for (let i = 0; i < 6; i++) {
      await supersetPage2.waitForTimeout(10000);
      console.log(`  ${(i+1)*10}s — Charts: ${Object.keys(capturedCharts).length}`);
    }
    await supersetPage2.screenshot({ path: `${OUT}/superset2_screenshot.png`, fullPage: true }).catch(() => {});
  }

  // Resumen final
  const n = Object.keys(capturedCharts).length;
  console.log(`\n=== RESULTADO: ${n} charts capturados ===`);
  for (const [k, v] of Object.entries(capturedCharts)) {
    console.log(`  [OK] ${k} — ${v.rows} filas`);
  }
  for (const [id, name] of Object.entries(CHART_NAMES)) {
    if (!capturedCharts[name]) console.log(`  [--] ${name} (id ${id})`);
  }

  if (n > 0) {
    fs.writeFileSync(`${OUT}/summary.json`, JSON.stringify({
      timestamp: new Date().toISOString(),
      captured: n,
      charts: Object.fromEntries(Object.entries(capturedCharts).map(([k,v]) => [k, { rows: v.rows, cols: v.cols }])),
    }, null, 2));
  }

  console.log('\nCerrando en 5s...');
  await page.waitForTimeout(5000).catch(() => {});
  await browser.close();
  console.log('Listo!');
})();
