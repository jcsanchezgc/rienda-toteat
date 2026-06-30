/**
 * scrape_v5.js — Toteat Analytics Extractor
 * Abre Chrome, espera login, intercepta API de Superset, descarga charts
 */
const { chromium } = require('playwright');
const fs = require('fs');

const OUT = 'C:/toteat_scraper/output/charts';
fs.mkdirSync(OUT, { recursive: true });

const CHARTS = [
  { id: 676, name: 'ventas_por_dia',        label: 'Detalle de Ventas por Dia'    },
  { id: 679, name: 'venta_por_turno',        label: 'Venta por Turno'              },
  { id: 682, name: 'participacion_sector',   label: 'Participacion por Sector'     },
  { id: 732, name: 'ventas_por_local',       label: 'Detalle de Ventas por Local'  },
  { id: 866, name: 'venta_delivery',         label: 'Venta Delivery vs Restaurant' },
  { id: 675, name: 'ticket_sector',          label: 'Ticket Promedio por Sector'   },
  { id: 737, name: 'ytd',                    label: 'YTD'                          },
  { id: 758, name: 'semana_anterior',        label: 'Semana Anterior'              },
  { id: 696, name: 'resumen_sector_local',   label: 'Resumen por Sector y Local'   },
  { id: 698, name: 'comensales_turno',       label: 'Comensales por Turno'         },
  { id: 827, name: 'venta_sector_hora',      label: 'Venta por Sector y Hora'      },
  { id: 697, name: 'mesas_hora',             label: 'Mesas por Hora'               },
  { id: 727, name: 'participacion_delivery', label: 'Participacion Delivery'       },
  { id: 688, name: 'mesas_dia',              label: 'Mesas por Dia'                },
];

(async () => {
  console.log('Lanzando Chrome...');
  const browser = await chromium.launch({
    headless: false,
    args: ['--start-maximized', '--disable-blink-features=AutomationControlled'],
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  });

  const context = await browser.newContext({ viewport: null });
  const page = await context.newPage();

  // Interceptar respuestas de la API de Toteat y Superset
  let toteatBearer = null;
  let supersetToken = null;
  const capturedCharts = {};

  page.on('response', async (response) => {
    const url = response.url();
    if (!url.includes('toteat.com')) return;
    const status = response.status();
    if (status < 200 || status >= 300) return;

    try {
      const ct = response.headers()['content-type'] || '';
      if (!ct.includes('json')) return;
      const json = await response.json();

      // Capturar token de Toteat
      if (url.includes('api.toteat.com/analytics/login')) {
        const tok = json?.results?.token;
        if (tok) {
          supersetToken = tok;
          console.log('\n[AUTH] Token Superset capturado!');
        }
      }

      // Capturar datos de charts de Superset
      if (url.includes('analytics.toteat.com/api/v1/chart/') && url.includes('/data/')) {
        const match = url.match(/\/chart\/(\d+)\//);
        if (match) {
          const chartId = parseInt(match[1]);
          const chart = CHARTS.find(c => c.id === chartId);
          if (chart && json?.result?.[0]) {
            const res = json.result[0];
            const rows = Array.isArray(res.data) ? res.data.length : '?';
            console.log(`[CHART] ${chart.label} — ${rows} filas`);
            capturedCharts[chart.name] = {
              id: chart.id, label: chart.label,
              rows, cols: res.colnames || [], data: res.data,
            };
            fs.writeFileSync(`${OUT}/${chart.name}.json`, JSON.stringify(json, null, 2));
          }
        }
      }

      // Capturar KPIs del dashboard
      if (url.includes('analytics.toteat.com/api/v1/dashboard/') && json?.result) {
        fs.writeFileSync(`${OUT}/dashboard_info.json`, JSON.stringify(json, null, 2));
      }

    } catch(e) { /* silencio */ }
  });

  // Capturar Authorization header de los requests de Superset
  page.on('request', (request) => {
    const url = request.url();
    if (!url.includes('toteat.com')) return;
    const auth = request.headers()['authorization'] || '';
    if (auth && auth.startsWith('Bearer ') && !toteatBearer && url.includes('api.toteat.com') && !url.includes('analytics')) {
      toteatBearer = auth;
      console.log('\n[AUTH] Bearer Toteat capturado!');
      fs.writeFileSync('C:/toteat_scraper/output/final/bearer_token_new.txt', auth);
    }
    if (auth && url.includes('analytics.toteat.com') && !supersetToken) {
      supersetToken = auth.replace('Bearer ', '');
      console.log('\n[AUTH] Bearer Superset capturado desde request!');
    }
  });

  // Navegar directamente a la página de ventas
  console.log('Navegando a Toteat...');
  await page.goto('https://res8.toteat.com/#/reportes/sales', { waitUntil: 'domcontentloaded', timeout: 30000 });

  // Esperar login — detectar cuando aparece el nombre del usuario en el DOM
  console.log('\n========================================================');
  console.log('ESPERANDO LOGIN — Tienes 120 segundos para loguearte');
  console.log('Cuando veas tu nombre en pantalla, el script continúa');
  console.log('========================================================\n');

  const start = Date.now();
  let loggedIn = false;
  while (Date.now() - start < 120000) {
    try {
      // Detectar sesión activa: aparece el nombre de usuario o el menú de reportes
      const bodyText = await page.innerText('body').catch(() => '');
      if (bodyText.includes('Juan Carlos') || bodyText.includes('Rienda Suelta') ||
          bodyText.includes('Resumen de Ventas') || bodyText.includes('Consolidado')) {
        console.log('Sesión activa detectada!');
        loggedIn = true;
        break;
      }
    } catch(e) {}
    const elapsed = Math.round((Date.now() - start) / 1000);
    if (elapsed % 15 === 0) console.log(`  Esperando login... (${elapsed}s)`);
    await page.waitForTimeout(2000);
  }

  if (!loggedIn) {
    console.log('Continuando de todos modos...');
  }

  // Recargar la página de ventas para que carguen los charts frescos
  console.log('\nRecargando #/reportes/sales para cargar charts...');
  await page.goto('https://res8.toteat.com/#/reportes/sales', { waitUntil: 'domcontentloaded', timeout: 30000 });

  console.log('Esperando que carguen los charts (60 seg)...');
  // Esperar y hacer scroll para activar todos los charts
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(10000);
    const found = Object.keys(capturedCharts).length;
    console.log(`  ${(i+1)*10}s — Charts capturados: ${found}/${CHARTS.length}`);
    if (found >= CHARTS.length) break;
    // Scroll para activar charts lazy
    try {
      await page.evaluate('window.scrollTo(0, document.body.scrollHeight)');
      await page.waitForTimeout(1000);
      await page.evaluate('window.scrollTo(0, 0)');
    } catch(e) {}
  }

  const captured = Object.keys(capturedCharts).length;
  console.log(`\n=== Charts capturados: ${captured}/${CHARTS.length} ===`);

  // Si tenemos el token de Superset pero faltan charts, intentar fetch directo
  if (captured < CHARTS.length && supersetToken) {
    console.log('\nIntentando fetch directo de charts faltantes...');
    const https = require('https');
    const missing = CHARTS.filter(c => !capturedCharts[c.name]);

    for (const chart of missing) {
      const url = `https://analytics.toteat.com/api/v1/chart/${chart.id}/data/?force=false`;
      const result = await new Promise((resolve) => {
        const bearer = supersetToken.startsWith('Bearer ') ? supersetToken : 'Bearer ' + supersetToken;
        const req = https.get(url, {
          headers: {
            'Authorization': bearer,
            'Accept': 'application/json',
            'Referer': 'https://analytics.toteat.com/',
            'User-Agent': 'Mozilla/5.0',
          }
        }, res => {
          let d = '';
          res.on('data', c => d += c);
          res.on('end', () => {
            try { resolve({ status: res.statusCode, data: JSON.parse(d) }); }
            catch(e) { resolve({ status: res.statusCode, data: null }); }
          });
        });
        req.on('error', () => resolve({ status: 0, data: null }));
        req.setTimeout(15000, () => { req.destroy(); resolve({ status: 0, data: null }); });
      });

      if (result.status === 200 && result.data?.result?.[0]) {
        const res = result.data.result[0];
        const rows = Array.isArray(res.data) ? res.data.length : '?';
        console.log(`  [OK] ${chart.label} — ${rows} filas`);
        capturedCharts[chart.name] = { id: chart.id, label: chart.label, rows, cols: res.colnames || [], data: res.data };
        fs.writeFileSync(`${OUT}/${chart.name}.json`, JSON.stringify(result.data, null, 2));
      } else {
        console.log(`  [FAIL ${result.status}] ${chart.label}`);
      }
    }
  }

  // Guardar resumen
  const summary = {
    timestamp: new Date().toISOString(),
    chartsCapturados: Object.keys(capturedCharts).length,
    chartsTotales: CHARTS.length,
    charts: Object.fromEntries(
      Object.entries(capturedCharts).map(([k, v]) => [k, { label: v.label, rows: v.rows, cols: v.cols }])
    ),
  };
  fs.writeFileSync(`${OUT}/summary.json`, JSON.stringify(summary, null, 2));

  console.log('\nResumen:');
  for (const [name, c] of Object.entries(capturedCharts)) {
    console.log(`  [OK] ${c.label} — ${c.rows} filas`);
  }
  for (const chart of CHARTS.filter(c => !capturedCharts[c.name])) {
    console.log(`  [--] ${chart.label} — sin datos`);
  }

  console.log('\nCerrando en 5 segundos...');
  await page.waitForTimeout(5000);
  await browser.close();
  console.log('Listo!');
})();
