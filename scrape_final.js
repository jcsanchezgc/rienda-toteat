/**
 * scrape_final.js
 * Flujo correcto:
 * 1. Login en Toteat → capturar Toteat bearer token
 * 2. Llamar api.toteat.com/analytics/login → guest token JWT
 * 3. Navegar a Superset /superset/dashboard/{uuid}/embedded/?guest_token={jwt}
 *    → Superset valida el JWT y setea cookies de sesión
 * 4. Usar page.request (con las cookies del contexto) para llamar a la API de charts
 * 5. Guardar todos los datos
 */
const { chromium } = require('playwright');
const https = require('https');
const fs = require('fs');

const OUT = 'C:/toteat_scraper/output/charts';
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync('C:/toteat_scraper/output/final', { recursive: true });

const CHROMIUM = 'C:\\toteat_scraper_setup\\playwright_browsers\\chromium-1217\\chrome-win64\\chrome.exe';
const DASH_UUID = '190bf31e-57c3-48f0-b607-c18b0fbfbcc9';

const CHARTS = [
  { id: 676, name: 'ventas_por_dia',        label: 'Ventas por Dia'           },
  { id: 679, name: 'venta_por_turno',        label: 'Venta por Turno'          },
  { id: 682, name: 'participacion_sector',   label: 'Participacion por Sector' },
  { id: 732, name: 'ventas_por_local',       label: 'Ventas por Local'         },
  { id: 866, name: 'venta_delivery',         label: 'Delivery vs Restaurant'   },
  { id: 675, name: 'ticket_sector',          label: 'Ticket por Sector'        },
  { id: 737, name: 'ytd',                    label: 'YTD'                      },
  { id: 758, name: 'semana_anterior',        label: 'Semana Anterior'          },
  { id: 696, name: 'resumen_sector_local',   label: 'Resumen Sector/Local'     },
  { id: 698, name: 'comensales_turno',       label: 'Comensales por Turno'     },
  { id: 827, name: 'venta_sector_hora',      label: 'Venta Sector/Hora'        },
  { id: 697, name: 'mesas_hora',             label: 'Mesas por Hora'           },
  { id: 727, name: 'participacion_delivery', label: 'Participacion Delivery'   },
  { id: 688, name: 'mesas_dia',              label: 'Mesas por Dia'            },
];

function httpsGet(url, headers) {
  return new Promise((resolve) => {
    const req = https.get(url, { headers }, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(d) }); }
        catch(e) { resolve({ status: res.statusCode, data: null, raw: d.substring(0, 500) }); }
      });
    });
    req.on('error', e => resolve({ status: 0, data: null, raw: e.message }));
    req.setTimeout(15000, () => { req.destroy(); resolve({ status: 0, raw: 'Timeout' }); });
  });
}

(async () => {
  const browser = await chromium.launch({
    headless: false,
    executablePath: CHROMIUM,
    args: ['--start-maximized'],
  });
  const context = await browser.newContext({ viewport: null });
  const page = await context.newPage();

  // Interceptar auth token via request events (enfoque que funcionó en v8)
  let toteatAuth = null;
  page.on('request', (req) => {
    const url = req.url();
    if (url.includes('api.toteat.com') && !url.includes('analytics.toteat')) {
      const auth = req.headers()['authorization'] || '';
      if (auth.startsWith('Bearer ') && !toteatAuth) {
        toteatAuth = auth;
        console.log('\n[OK] Auth token capturado via request!');
        fs.writeFileSync('C:/toteat_scraper/output/final/bearer_token_new.txt', auth);
      }
    }
  });

  // --- PASO 1: Login en Toteat ---
  console.log('Abriendo Toteat...');
  await page.goto('https://res8.toteat.com', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});

  console.log('\n====================================================');
  console.log('LOGUÉATE EN TOTEAT — tienes 120 segundos');
  console.log('====================================================\n');

  // Esperar login (detectar texto de sesión)
  const t0 = Date.now();
  let loggedIn = false;
  while (Date.now() - t0 < 120000) {
    try {
      const body = await page.innerText('body').catch(() => '');
      if (body.includes('Juan Carlos') || body.includes('Rienda Suelta') ||
          body.includes('Resumen de Ventas') || body.includes('Consolidado')) {
        loggedIn = true; break;
      }
    } catch(e) {}
    const elapsed = Math.round((Date.now() - t0) / 1000);
    if (elapsed % 20 === 0 && elapsed > 0) process.stdout.write(`${elapsed}s `);
    await page.waitForTimeout(2000).catch(() => {});
  }

  if (!loggedIn) console.log('\nTimeout — intentando de todos modos...');
  else console.log('\nLogin detectado!');

  // Navegar por múltiples módulos para forzar llamadas frescas a la API
  const modules = [
    'https://res8.toteat.com/#/reportes/sales',
    'https://res8.toteat.com/#/reportes/products',
    'https://res8.toteat.com/#/reportes/payments',
  ];

  for (const url of modules) {
    if (toteatAuth) break;
    console.log('Navegando a', url.split('#')[1], '...');
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(5000);
  }

  if (!toteatAuth) {
    console.log('\n[ERROR] No se capturó el auth token.');
    await browser.close();
    return;
  }

  // --- PASO 2: Obtener guest token de Superset ---
  console.log('\nObteniendo guest token...');
  const loginRes = await httpsGet('https://api.toteat.com/analytics/login/?type=sales', {
    'Authorization': toteatAuth, 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0',
  });
  if (loginRes.status !== 200 || !loginRes.data?.results?.token) {
    console.log('[ERROR] Login Superset falló:', JSON.stringify(loginRes.data || loginRes.raw).substring(0, 200));
    await browser.close();
    return;
  }
  const guestToken = loginRes.data.results.token;
  console.log('[OK] Guest token obtenido!');
  fs.writeFileSync('C:/toteat_scraper/output/final/superset_guest_token.txt', guestToken);

  // --- PASO 3: Navegar al dashboard embedded para setear cookies ---
  const embedUrl = `https://analytics.toteat.com/superset/dashboard/${DASH_UUID}/embedded/?guest_token=${guestToken}`;
  console.log('\nNavegando al dashboard embedded de Superset...');

  // Capturar respuestas de chart data desde el dashboard
  const capturedCharts = {};
  page.on('response', async (resp) => {
    const url = resp.url();
    if (!url.includes('analytics.toteat.com')) return;
    if (resp.status() < 200 || resp.status() >= 300) return;
    try {
      const ct = resp.headers()['content-type'] || '';
      if (!ct.includes('json')) return;
      const json = await resp.json().catch(() => null);
      if (!json) return;

      if (url.includes('/chart/') && (url.includes('/data') || url.includes('data/'))) {
        const m = url.match(/\/chart\/(\d+)/);
        const id = m ? parseInt(m[1]) : null;
        const chart = CHARTS.find(c => c.id === id);
        if (chart && json?.result?.[0]) {
          const r = json.result[0];
          const rows = Array.isArray(r.data) ? r.data.length : '?';
          console.log(`[CHART] ${chart.label} — ${rows} filas`);
          capturedCharts[chart.name] = { id, label: chart.label, rows, cols: r.colnames || [], data: r.data };
          fs.writeFileSync(`${OUT}/${chart.name}.json`, JSON.stringify(json, null, 2));
        }
      }
    } catch(e) {}
  });

  await page.goto(embedUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(e => {
    console.log('goto error:', e.message.substring(0, 80));
  });

  console.log('URL actual:', page.url().substring(0, 100));
  console.log('Esperando que Superset cargue (60s)...');

  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(10000).catch(() => {});
    const n = Object.keys(capturedCharts).length;
    console.log(`  ${(i+1)*10}s — Charts desde respuestas: ${n}`);
    if (n >= CHARTS.length) break;
    try { await page.evaluate('window.scrollTo(0, document.body.scrollHeight)'); } catch(e) {}
    try { await page.waitForTimeout(1000); } catch(e) {}
    try { await page.evaluate('window.scrollTo(0, 0)'); } catch(e) {}
  }

  // --- PASO 4: Llamar API de charts usando cookies del contexto ---
  const missingCharts = CHARTS.filter(c => !capturedCharts[c.name]);
  if (missingCharts.length > 0) {
    console.log(`\nUsando page.request para ${missingCharts.length} charts faltantes...`);

    // Obtener el CSRF token desde la página de Superset
    let csrfToken = '';
    try {
      const csrfRes = await page.request.get('https://analytics.toteat.com/api/v1/security/csrf_token/');
      if (csrfRes.status() === 200) {
        const csrfJson = await csrfRes.json();
        csrfToken = csrfJson?.result || '';
        console.log('CSRF token obtenido:', csrfToken.substring(0, 20) + '...');
      }
    } catch(e) { console.log('Sin CSRF:', e.message.substring(0, 50)); }

    // Verificar autenticación
    const meRes = await page.request.get('https://analytics.toteat.com/api/v1/me/');
    const meData = meRes.status() === 200 ? await meRes.json().catch(() => null) : null;
    console.log(`Auth check: status ${meRes.status()} | user: ${meData?.result?.username || 'N/A'}`);

    if (meRes.status() === 200) {
      // Listar charts disponibles
      const chartsListRes = await page.request.get('https://analytics.toteat.com/api/v1/chart/?q=(page_size:5)');
      if (chartsListRes.status() === 200) {
        const cl = await chartsListRes.json().catch(() => null);
        console.log('Charts en Superset:', cl?.count, '| Primeros:', cl?.result?.slice(0,3).map(c => `[${c.id}] ${c.slice_name}`).join(', '));
      }

      for (const chart of missingCharts) {
        process.stdout.write(`  [${chart.id}] ${chart.label}... `);

        // Obtener metadatos del chart
        const metaRes = await page.request.get(`https://analytics.toteat.com/api/v1/chart/${chart.id}`);
        if (metaRes.status() !== 200) {
          console.log(`meta ${metaRes.status()}`);
          continue;
        }
        const meta = await metaRes.json().catch(() => null);
        const chartMeta = meta?.result;
        if (!chartMeta) { console.log('sin meta'); continue; }

        // Preparar body de POST
        let qc = null;
        if (chartMeta.query_context && chartMeta.query_context !== 'null' && chartMeta.query_context !== '{}') {
          try { qc = JSON.parse(chartMeta.query_context); } catch(e) {}
        }
        if (!qc && chartMeta.datasource_id) {
          qc = {
            datasource: { id: chartMeta.datasource_id, type: chartMeta.datasource_type || 'table' },
            force: false,
            queries: [{ time_range: 'Last 3 months', filters: [], extras: { having: '', where: '' }, columns: [], metrics: [], row_limit: 50000, order_desc: true }],
            result_format: 'json', result_type: 'full',
          };
        }

        if (!qc) { console.log('sin query_context'); continue; }

        const extraHeaders = csrfToken ? { 'X-CSRFToken': csrfToken } : {};
        const dataRes = await page.request.post(
          `https://analytics.toteat.com/api/v1/chart/${chart.id}/data/`,
          { data: JSON.stringify(qc), headers: { 'Content-Type': 'application/json', ...extraHeaders } }
        );

        if (dataRes.status() === 200) {
          const dataJson = await dataRes.json().catch(() => null);
          const r = dataJson?.result?.[0];
          if (r) {
            const rows = Array.isArray(r.data) ? r.data.length : '?';
            console.log(`${rows} filas`);
            capturedCharts[chart.name] = { id: chart.id, label: chart.label, rows, cols: r.colnames || [], data: r.data };
            fs.writeFileSync(`${OUT}/${chart.name}.json`, JSON.stringify(dataJson, null, 2));
          } else {
            console.log('sin resultado');
          }
        } else {
          const errBody = await dataRes.text().catch(() => '');
          console.log(`${dataRes.status()}: ${errBody.substring(0, 100)}`);
        }
      }
    } else {
      console.log('Sin acceso a Superset API. Tomando screenshot del dashboard...');
      try { await page.screenshot({ path: `${OUT}/dashboard.png`, fullPage: true }); console.log('Screenshot guardado.'); } catch(e) {}
    }
  }

  // Resultado final
  const n = Object.keys(capturedCharts).length;
  console.log(`\n=== RESULTADO FINAL: ${n}/${CHARTS.length} charts ===`);
  for (const [k, v] of Object.entries(capturedCharts)) {
    console.log(`  [OK] ${v.label} — ${v.rows} filas`);
  }
  for (const c of CHARTS.filter(c => !capturedCharts[c.name])) {
    console.log(`  [--] ${c.label}`);
  }

  if (n > 0) {
    fs.writeFileSync(`${OUT}/summary.json`, JSON.stringify({
      timestamp: new Date().toISOString(),
      captured: n, total: CHARTS.length,
      charts: Object.fromEntries(Object.entries(capturedCharts).map(([k,v]) => [k, { label: v.label, rows: v.rows, cols: v.cols }])),
    }, null, 2));
  }

  await page.waitForTimeout(3000).catch(() => {});
  await browser.close();
  console.log('\nListo!');
})();
