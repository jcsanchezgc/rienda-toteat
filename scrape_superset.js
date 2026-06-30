/**
 * scrape_superset.js
 * Usa el bearer token guardado para:
 * 1. Obtener guest token de Superset
 * 2. Navegar al dashboard embedded (establece cookies de sesión)
 * 3. Usar page.request (con cookies) para descargar chart data
 */
const { chromium } = require('playwright');
const https = require('https');
const fs = require('fs');

const OUT = 'C:/toteat_scraper/output/charts';
fs.mkdirSync(OUT, { recursive: true });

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
  // Leer bearer token guardado
  const tokenFile = 'C:/toteat_scraper/output/final/bearer_token_new.txt';
  if (!fs.existsSync(tokenFile)) {
    console.log('[ERROR] No hay bearer token. Ejecuta primero scrape_v8.js y loguéate.');
    return;
  }
  const toteatBearer = fs.readFileSync(tokenFile, 'utf8').trim();
  console.log('Token Toteat:', toteatBearer.substring(0, 60) + '...');

  // Obtener guest token de Superset
  console.log('\nObteniendo guest token de Superset...');
  const loginRes = await httpsGet('https://api.toteat.com/analytics/login/?type=sales', {
    'Authorization': toteatBearer,
    'Accept': 'application/json',
    'User-Agent': 'Mozilla/5.0',
  });
  console.log('Status:', loginRes.status);
  if (loginRes.status !== 200 || !loginRes.data?.results?.token) {
    console.log('Error:', JSON.stringify(loginRes.data || loginRes.raw).substring(0, 200));
    console.log('\n[!] Bearer token expirado. Ejecuta scrape_v8.js para obtener uno nuevo.');
    return;
  }
  const guestToken = loginRes.data.results.token;
  console.log('Guest token OK!');
  fs.writeFileSync('C:/toteat_scraper/output/final/superset_guest_token.txt', guestToken);

  // Lanzar browser
  console.log('\nLanzando Chromium...');
  const browser = await chromium.launch({
    headless: false,
    executablePath: CHROMIUM,
    args: ['--start-maximized'],
  });
  const context = await browser.newContext({ viewport: null });
  const page = await context.newPage();

  // Capturar chart data desde respuestas de red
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

      // chart data
      if (url.includes('/chart/') && (url.includes('/data') || url.includes('data/'))) {
        const m = url.match(/\/chart\/(\d+)/);
        const id = m ? parseInt(m[1]) : null;
        const chart = CHARTS.find(c => c.id === id);
        if (chart && json?.result?.[0]) {
          const r = json.result[0];
          const rows = Array.isArray(r.data) ? r.data.length : '?';
          if (!capturedCharts[chart.name]) {
            console.log(`[RESPONSE] ${chart.label} — ${rows} filas`);
            capturedCharts[chart.name] = { id, label: chart.label, rows, cols: r.colnames || [], data: r.data };
            fs.writeFileSync(`${OUT}/${chart.name}.json`, JSON.stringify(json, null, 2));
          }
        }
      }
    } catch(e) {}
  });

  // Navegar al dashboard embedded con guest token → establece sesión
  const embedUrl = `https://analytics.toteat.com/superset/dashboard/${DASH_UUID}/embedded/?guest_token=${guestToken}&standalone=3`;
  console.log('\nNavegando al dashboard embedded...');
  console.log('URL:', embedUrl.substring(0, 100) + '...\n');

  await page.goto(embedUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(e => {
    console.log('goto error:', e.message.substring(0, 80));
  });

  // Esperar carga inicial y capturar chart responses
  console.log('Esperando carga del dashboard (60s)...');
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(10000).catch(() => {});
    const n = Object.keys(capturedCharts).length;
    console.log(`  ${(i+1)*10}s — Charts via response: ${n}`);
    if (n >= CHARTS.length) break;
    try { await page.evaluate('window.scrollTo(0, document.body.scrollHeight)'); } catch(e) {}
    try { await page.waitForTimeout(2000); } catch(e) {}
    try { await page.evaluate('window.scrollTo(0, 0)'); } catch(e) {}
  }

  // Tomar screenshot del dashboard para ver el estado
  try {
    await page.screenshot({ path: `${OUT}/superset_embed.png`, fullPage: false });
    console.log('\nScreenshot: C:/toteat_scraper/output/charts/superset_embed.png');
  } catch(e) {}

  // Verificar auth con page.request (usa las cookies del contexto)
  console.log('\nVerificando sesión via page.request...');
  const meRes = await page.request.get('https://analytics.toteat.com/api/v1/me/');
  const meData = meRes.status() === 200 ? await meRes.json().catch(() => null) : null;
  console.log(`/api/v1/me/ → ${meRes.status()} | user: ${meData?.result?.username || 'N/A'}`);

  // Si hay sesión activa, descargar charts faltantes vía page.request
  if (meRes.status() === 200) {
    const missing = CHARTS.filter(c => !capturedCharts[c.name]);
    console.log(`\nDescargando ${missing.length} charts restantes via API...`);

    // Obtener CSRF token
    let csrf = '';
    try {
      const csrfRes = await page.request.get('https://analytics.toteat.com/api/v1/security/csrf_token/');
      if (csrfRes.status() === 200) {
        const j = await csrfRes.json();
        csrf = j?.result || '';
        console.log('CSRF token:', csrf.substring(0, 20) + '...');
      }
    } catch(e) {}

    for (const chart of missing) {
      process.stdout.write(`  [${chart.id}] ${chart.label}... `);

      // Obtener metadatos
      const metaRes = await page.request.get(`https://analytics.toteat.com/api/v1/chart/${chart.id}`);
      if (metaRes.status() !== 200) {
        console.log(`meta ${metaRes.status()}`);
        continue;
      }
      const meta = await metaRes.json().catch(() => null);
      const cm = meta?.result;
      if (!cm) { console.log('sin meta'); continue; }

      // Preparar query context
      let qc = null;
      if (cm.query_context && cm.query_context !== 'null' && cm.query_context !== '{}' && cm.query_context !== '') {
        try { qc = JSON.parse(cm.query_context); } catch(e) {}
      }
      if (!qc && cm.datasource_id) {
        qc = {
          datasource: { id: cm.datasource_id, type: cm.datasource_type || 'table' },
          force: false,
          queries: [{
            time_range: 'Last 3 months',
            filters: [],
            extras: { having: '', where: '' },
            columns: [],
            metrics: [],
            row_limit: 50000,
            order_desc: true,
          }],
          result_format: 'json',
          result_type: 'full',
        };
      }

      if (!qc) { console.log('sin query_context'); continue; }

      const extraH = csrf ? { 'X-CSRFToken': csrf } : {};
      const dataRes = await page.request.post(
        `https://analytics.toteat.com/api/v1/chart/${chart.id}/data/`,
        { data: JSON.stringify(qc), headers: { 'Content-Type': 'application/json', ...extraH } }
      );

      if (dataRes.status() === 200) {
        const dj = await dataRes.json().catch(() => null);
        const r = dj?.result?.[0];
        if (r && r.data !== undefined) {
          const rows = Array.isArray(r.data) ? r.data.length : '?';
          console.log(`${rows} filas`);
          capturedCharts[chart.name] = { id: chart.id, label: chart.label, rows, cols: r.colnames || [], data: r.data };
          fs.writeFileSync(`${OUT}/${chart.name}.json`, JSON.stringify(dj, null, 2));
        } else {
          console.log('sin datos en result');
        }
      } else {
        const errText = await dataRes.text().catch(() => '');
        console.log(`${dataRes.status()}: ${errText.substring(0, 80)}`);
      }
    }
  } else {
    console.log('Sin sesión activa. El dashboard puede necesitar más tiempo para cargar.');
    console.log('Revisa el screenshot en:', `${OUT}/superset_embed.png`);
  }

  // Resultado
  const n = Object.keys(capturedCharts).length;
  console.log(`\n=== RESULTADO: ${n}/${CHARTS.length} charts ===`);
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
      charts: Object.fromEntries(Object.entries(capturedCharts).map(([k, v]) => [k, { label: v.label, rows: v.rows, cols: v.cols }])),
    }, null, 2));
  }

  await page.waitForTimeout(3000).catch(() => {});
  await browser.close();
  console.log('Listo!');
})();
