/**
 * scrape_v7.js
 * Usa el perfil guardado de Chrome para acceder con sesión existente.
 * Si la sesión expiró, espera login manual (60 segundos).
 * Captura charts de Superset directamente.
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

const capturedCharts = {};
let supersetGuestToken = null;
let supersetIframeUrl = null;

function setupResponseCapture(targetPage, label) {
  targetPage.on('response', async (resp) => {
    const url = resp.url();
    const status = resp.status();
    if (status < 200 || status >= 300) return;

    try {
      // Capturar guest token de Toteat → Superset
      if (url.includes('api.toteat.com/analytics/login') && !supersetGuestToken) {
        const json = await resp.json().catch(() => null);
        const tok = json?.results?.token;
        if (tok) {
          supersetGuestToken = tok;
          console.log(`[${label}] Guest token capturado!`);
          fs.writeFileSync('C:/toteat_scraper/output/final/superset_guest_token.txt', tok);
        }
        return;
      }

      // Capturar datos de charts desde analytics.toteat.com
      if (!url.includes('analytics.toteat.com')) return;
      const ct = resp.headers()['content-type'] || '';
      if (!ct.includes('json')) return;
      const json = await resp.json().catch(() => null);
      if (!json) return;

      // Chart data — varios formatos de URL posibles
      if (url.includes('chart') || url.includes('slice')) {
        const idMatch = url.match(/\/chart\/(\d+)/) ||
                        url.match(/slice_id[^0-9]*(\d+)/) ||
                        url.match(/sliceId[^0-9]*(\d+)/);
        const id = idMatch ? parseInt(idMatch[1]) : null;
        const name = CHART_NAMES[id] || ('chart_' + id);
        const result = (json?.result || [])[0] || json?.result;

        if (result?.data !== undefined) {
          const rows = Array.isArray(result.data) ? result.data.length : Object.keys(result.data || {}).length;
          if (rows > 0 || (result.colnames && result.colnames.length > 0)) {
            console.log(`[${label}] Chart ${name} (${id}) — ${rows} filas`);
            if (!capturedCharts[name]) {
              capturedCharts[name] = { id, rows, cols: result.colnames || [], data: result.data };
              fs.writeFileSync(`${OUT}/${name}.json`, JSON.stringify(json, null, 2));
            }
          }
        }
      }

      // Dashboard info / KPIs
      if (url.includes('/api/v1/dashboard/')) {
        fs.writeFileSync(`${OUT}/dashboard_info.json`, JSON.stringify(json, null, 2));
      }
    } catch(e) {}
  });
}

(async () => {
  const PROFILE = 'C:\\toteat_scraper\\chrome_profile';
  const CHROME  = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

  console.log('Lanzando Chrome con perfil guardado...');
  console.log('IMPORTANTE: Cierra todas las ventanas de Chrome antes de ejecutar.\n');

  // launchPersistentContext usa el perfil con la sesión guardada
  const context = await chromium.launchPersistentContext(PROFILE, {
    headless: false,
    executablePath: CHROME,
    args: ['--start-maximized', '--no-first-run', '--no-default-browser-check'],
    viewport: null,
  });

  const page = await context.newPage();
  setupResponseCapture(page, 'TOTEAT');

  console.log('Navegando a Sales...');
  await page.goto('https://res8.toteat.com/#/reportes/sales', {
    waitUntil: 'domcontentloaded', timeout: 30000,
  }).catch(() => {});

  // Verificar si hay sesión o necesita login
  await page.waitForTimeout(4000);
  const bodyText = await page.innerText('body').catch(() => '');
  const needsLogin = bodyText.includes('Iniciar') || bodyText.includes('Ingresar') ||
                     page.url().includes('login');

  if (needsLogin) {
    console.log('\nSesión expirada. Loguéate en los próximos 90 segundos...');
    const t0 = Date.now();
    while (Date.now() - t0 < 90000) {
      const body2 = await page.innerText('body').catch(() => '');
      if (body2.includes('Juan Carlos') || body2.includes('Rienda Suelta') ||
          body2.includes('Consolidado')) {
        console.log('Login detectado!');
        break;
      }
      await page.waitForTimeout(3000);
    }
    // Recargar para disparar APIs frescas
    await page.goto('https://res8.toteat.com/#/reportes/sales', {
      waitUntil: 'domcontentloaded', timeout: 30000,
    }).catch(() => {});
  } else {
    console.log('Sesión activa! Recargando para APIs frescas...');
    await page.goto('https://res8.toteat.com/#/reportes/sales', {
      waitUntil: 'domcontentloaded', timeout: 30000,
    }).catch(() => {});
  }

  // Esperar a que cargue el iframe de Superset y detectar su URL
  console.log('\nEsperando carga del iframe Superset...');
  for (let i = 0; i < 5; i++) {
    await page.waitForTimeout(4000);
    const frames = page.frames();
    for (const f of frames) {
      const fUrl = f.url() || '';
      if (fUrl.includes('analytics.toteat.com') || fUrl.includes('superset')) {
        supersetIframeUrl = fUrl;
        console.log('iframe Superset detectado:', fUrl.substring(0, 100));
      }
    }
    // Buscar en DOM
    if (!supersetIframeUrl) {
      supersetIframeUrl = await page.evaluate(() => {
        const iframes = Array.from(document.querySelectorAll('iframe'));
        for (const f of iframes) {
          if (f.src && (f.src.includes('analytics') || f.src.includes('superset') || f.src.includes('embedded'))) {
            return f.src;
          }
        }
        return null;
      }).catch(() => null);
      if (supersetIframeUrl) console.log('iframe en DOM:', supersetIframeUrl.substring(0, 100));
    }
    if (supersetIframeUrl) break;
  }

  // Si encontramos el iframe, abrir en nueva página
  if (supersetIframeUrl && supersetIframeUrl.startsWith('http')) {
    console.log('\nAbriendo Superset directo en nueva página...');
    const sp = await context.newPage();
    setupResponseCapture(sp, 'SUPERSET');

    await sp.goto(supersetIframeUrl, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(e => {
      console.log('Error:', e.message.substring(0, 80));
    });

    console.log('Esperando charts...');
    for (let i = 0; i < 12; i++) {
      await sp.waitForTimeout(10000);
      const n = Object.keys(capturedCharts).length;
      console.log(`  ${(i+1)*10}s — Charts: ${n}/${Object.keys(CHART_NAMES).length}`);
      if (n >= Object.keys(CHART_NAMES).length) break;
      try {
        await sp.evaluate('window.scrollTo(0, document.body.scrollHeight)');
        await sp.waitForTimeout(1000);
        await sp.evaluate('window.scrollTo(0, 0)');
      } catch(e) {}
    }
    try { await sp.screenshot({ path: `${OUT}/superset_page.png`, fullPage: true }); } catch(e) {}
  }

  // Si tenemos guest token pero no iframe URL, intentar dashboard directo
  if (Object.keys(capturedCharts).length === 0 && supersetGuestToken) {
    console.log('\nIntentando con URL del dashboard de Superset...');
    const sp2 = await context.newPage();
    setupResponseCapture(sp2, 'DASH');

    const dashUrl = 'https://analytics.toteat.com/superset/dashboard/190bf31e-57c3-48f0-b607-c18b0fbfbcc9/?standalone=3';
    await sp2.goto(dashUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});

    console.log('Esperando charts...');
    for (let i = 0; i < 9; i++) {
      await sp2.waitForTimeout(10000);
      const n = Object.keys(capturedCharts).length;
      console.log(`  ${(i+1)*10}s — Charts: ${n}`);
      if (n >= Object.keys(CHART_NAMES).length) break;
    }
    try { await sp2.screenshot({ path: `${OUT}/superset_dash.png`, fullPage: true }); } catch(e) {}
  }

  // Resultado
  const n = Object.keys(capturedCharts).length;
  console.log(`\n=== RESULTADO: ${n} charts capturados ===`);
  for (const [k, v] of Object.entries(capturedCharts)) {
    console.log(`  [OK] ${k} — ${v.rows} filas`);
  }
  for (const [id, name] of Object.entries(CHART_NAMES)) {
    if (!capturedCharts[name]) console.log(`  [--] ${name}`);
  }

  if (n > 0) {
    fs.writeFileSync(`${OUT}/summary.json`, JSON.stringify({
      timestamp: new Date().toISOString(),
      captured: n,
      charts: Object.fromEntries(Object.entries(capturedCharts).map(([k, v]) => [k, { rows: v.rows, cols: v.cols }])),
    }, null, 2));
  }

  console.log('\nTerminado. Cerrando...');
  await page.waitForTimeout(3000).catch(() => {});
  await context.close();
  console.log('Listo!');
})();
