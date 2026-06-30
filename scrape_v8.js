/**
 * scrape_v8.js
 * Usa Chromium de Playwright (no Chrome del sistema).
 * Intercepta el token de auth via preload script.
 * Espera login manual y luego extrae datos de la API.
 */
const { chromium } = require('playwright');
const https = require('https');
const fs = require('fs');

const OUT = 'C:/toteat_scraper/output/charts';
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync('C:/toteat_scraper/output/final', { recursive: true });

const CHARTS = [
  { id: 676, name: 'ventas_por_dia',        label: 'Ventas por Dia'               },
  { id: 679, name: 'venta_por_turno',        label: 'Venta por Turno'              },
  { id: 682, name: 'participacion_sector',   label: 'Participacion por Sector'     },
  { id: 732, name: 'ventas_por_local',       label: 'Ventas por Local'             },
  { id: 866, name: 'venta_delivery',         label: 'Delivery vs Restaurant'       },
  { id: 675, name: 'ticket_sector',          label: 'Ticket por Sector'            },
  { id: 737, name: 'ytd',                    label: 'YTD'                          },
  { id: 758, name: 'semana_anterior',        label: 'Semana Anterior'              },
  { id: 696, name: 'resumen_sector_local',   label: 'Resumen Sector/Local'         },
  { id: 698, name: 'comensales_turno',       label: 'Comensales por Turno'         },
  { id: 827, name: 'venta_sector_hora',      label: 'Venta Sector/Hora'            },
  { id: 697, name: 'mesas_hora',             label: 'Mesas por Hora'               },
  { id: 727, name: 'participacion_delivery', label: 'Participacion Delivery'       },
  { id: 688, name: 'mesas_dia',              label: 'Mesas por Dia'                },
];

function apiRequest(method, url, headers, body) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const bodyStr = body ? JSON.stringify(body) : null;
    const opts = {
      hostname: u.hostname,
      path: u.pathname + u.search,
      method,
      headers: {
        ...headers,
        ...(bodyStr ? { 'Content-Length': Buffer.byteLength(bodyStr) } : {}),
      },
    };
    const req = https.request(opts, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(d) }); }
        catch(e) { resolve({ status: res.statusCode, data: null, raw: d.substring(0, 300) }); }
      });
    });
    req.on('error', e => resolve({ status: 0, data: null, raw: e.message }));
    req.setTimeout(30000, () => { req.destroy(); resolve({ status: 0, data: null, raw: 'Timeout' }); });
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

(async () => {
  const CHROMIUM = 'C:\\toteat_scraper_setup\\playwright_browsers\\chromium-1217\\chrome-win64\\chrome.exe';
  console.log('Lanzando Chromium...');
  const browser = await chromium.launch({
    headless: false,
    executablePath: CHROMIUM,
    args: ['--start-maximized', '--disable-blink-features=AutomationControlled'],
  });

  const context = await browser.newContext({ viewport: null });

  // Script que intercepta fetch/XHR para capturar el auth token
  await context.addInitScript(() => {
    window.__toteatAuth = null;
    window.__supersetToken = null;

    // Interceptar fetch
    const origFetch = window.fetch.bind(window);
    window.fetch = function(resource, init = {}) {
      const url = (typeof resource === 'string' ? resource : resource.url) || '';
      const headers = init.headers || {};
      const auth = headers['Authorization'] || headers['authorization'] || '';

      if (auth.startsWith('Bearer ') && url.includes('toteat.com') && !url.includes('analytics.toteat')) {
        window.__toteatAuth = auth;
      }

      const result = origFetch(resource, init);

      // Interceptar respuesta de analytics/login
      if (url.includes('analytics/login') || url.includes('analytics/dashboard_id')) {
        result.then(resp => {
          resp.clone().json().then(json => {
            const tok = json?.results?.token || json?.token;
            if (tok) window.__supersetToken = tok;
          }).catch(() => {});
        }).catch(() => {});
      }

      return result;
    };

    // Interceptar XMLHttpRequest
    const origOpen = XMLHttpRequest.prototype.open;
    const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    const _xhrUrls = new WeakMap();

    XMLHttpRequest.prototype.open = function(method, url) {
      _xhrUrls.set(this, url);
      return origOpen.apply(this, arguments);
    };

    XMLHttpRequest.prototype.setRequestHeader = function(name, value) {
      const url = _xhrUrls.get(this) || '';
      if (name.toLowerCase() === 'authorization' && value.startsWith('Bearer ') && url.includes('toteat.com')) {
        window.__toteatAuth = value;
      }
      return origSetHeader.apply(this, arguments);
    };
  });

  const page = await context.newPage();

  console.log('Navegando a Toteat...');
  await page.goto('https://res8.toteat.com', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});

  console.log('\n================================================');
  console.log('ACCIÓN REQUERIDA:');
  console.log('1. Loguéate en la ventana de Chrome que se abrió');
  console.log('2. Entra a cualquier reporte');
  console.log('Tienes 120 segundos.');
  console.log('================================================\n');

  // Esperar hasta que se capture el auth token
  let toteatAuth = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 120000) {
    try {
      const auth = await page.evaluate(() => window.__toteatAuth);
      const body = await page.innerText('body').catch(() => '');
      if (auth) {
        toteatAuth = auth;
        console.log('[OK] Token Toteat capturado!');
        break;
      }
      if (body.includes('Juan Carlos') || body.includes('Rienda Suelta')) {
        // Logueado pero token no capturado aún — navegar a una página que dispare la API
        await page.goto('https://res8.toteat.com/#/reportes/sales', {
          waitUntil: 'domcontentloaded', timeout: 20000,
        }).catch(() => {});
        await page.waitForTimeout(5000);
      }
    } catch(e) {}
    const t = Math.round((Date.now() - t0) / 1000);
    if (t % 20 === 0 && t > 0) process.stdout.write(`  ${t}s...`);
    await page.waitForTimeout(3000).catch(() => {});
  }

  if (!toteatAuth) {
    // Último intento: leer del storage
    try {
      toteatAuth = await page.evaluate(() => {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          const v = localStorage.getItem(k);
          if (v && v.startsWith('eyJ') && v.length > 100) return 'Bearer ' + v;
          try {
            const j = JSON.parse(v);
            const candidates = [j?.token, j?.access_token, j?.bearer, j?.data?.token];
            for (const c of candidates) {
              if (c && typeof c === 'string' && c.startsWith('eyJ')) return 'Bearer ' + c;
            }
          } catch(e) {}
        }
        return null;
      });
      if (toteatAuth) console.log('[OK] Token desde localStorage!');
    } catch(e) {}
  }

  if (!toteatAuth) {
    console.log('\n[ERROR] No se capturó el token. Verifica que hayas iniciado sesión.');
    await browser.close();
    return;
  }

  console.log('\nToken:', toteatAuth.substring(0, 60) + '...');
  fs.writeFileSync('C:/toteat_scraper/output/final/bearer_token_new.txt', toteatAuth);

  // Obtener guest token de Superset
  console.log('\nObteniendo token de Superset...');
  const loginRes = await apiRequest('GET', 'https://api.toteat.com/analytics/login/?type=sales', {
    'Authorization': toteatAuth,
    'Accept': 'application/json',
    'User-Agent': 'Mozilla/5.0',
  });

  if (loginRes.status !== 200 || !loginRes.data?.results?.token) {
    console.log('Error login:', loginRes.status, JSON.stringify(loginRes.data || loginRes.raw).substring(0, 200));
    await browser.close();
    return;
  }

  const guestToken = loginRes.data.results.token;
  console.log('Guest token OK!');
  fs.writeFileSync('C:/toteat_scraper/output/final/superset_guest_token.txt', guestToken);

  // Obtener metadatos del dashboard para saber los datasource IDs de cada chart
  console.log('\nObteniendo metadatos de charts...');
  const supersetHeaders = {
    'Authorization': 'Bearer ' + guestToken,
    'Accept': 'application/json',
    'Content-Type': 'application/json',
    'Referer': 'https://analytics.toteat.com/',
    'User-Agent': 'Mozilla/5.0',
  };

  // Descargar cada chart usando su query_context guardado
  console.log('\nDescargando charts...');
  const results = {};

  for (const chart of CHARTS) {
    process.stdout.write(`  [${chart.id}] ${chart.label}... `);

    // Obtener metadatos del chart
    const metaRes = await apiRequest('GET',
      `https://analytics.toteat.com/api/v1/chart/${chart.id}`,
      supersetHeaders);

    if (metaRes.status !== 200) {
      console.log(`meta ${metaRes.status}`);
      continue;
    }

    const chartMeta = metaRes.data?.result;
    if (!chartMeta) { console.log('sin meta'); continue; }

    // Intentar con query_context del chart
    let dataRes = null;
    if (chartMeta.query_context && chartMeta.query_context !== 'null' && chartMeta.query_context !== '{}') {
      let qc;
      try { qc = JSON.parse(chartMeta.query_context); } catch(e) {}
      if (qc) {
        dataRes = await apiRequest('POST',
          `https://analytics.toteat.com/api/v1/chart/${chart.id}/data/`,
          supersetHeaders, qc);
      }
    }

    // Si falla, construir query_context mínimo
    if (!dataRes || dataRes.status !== 200) {
      const dsId = chartMeta.datasource_id;
      const dsType = chartMeta.datasource_type || 'table';
      if (dsId) {
        const minQc = {
          datasource: { id: dsId, type: dsType },
          force: false,
          queries: [{
            time_range: 'Last 3 months',
            granularity: 'day',
            filters: [],
            extras: { time_grain_sqla: 'P1D', having: '', where: '' },
            applied_time_extras: {},
            columns: [],
            metrics: [],
            annotation_layers: [],
            row_limit: 50000,
            order_desc: true,
            url_params: {},
            custom_params: {},
            custom_form_data: {},
          }],
          result_format: 'json',
          result_type: 'full',
        };
        dataRes = await apiRequest('POST',
          `https://analytics.toteat.com/api/v1/chart/${chart.id}/data/`,
          supersetHeaders, minQc);
      }
    }

    if (dataRes?.status === 200 && dataRes.data?.result?.[0]) {
      const r = dataRes.data.result[0];
      const rows = Array.isArray(r.data) ? r.data.length : '?';
      console.log(`${rows} filas`);
      if (rows > 0) {
        results[chart.name] = { id: chart.id, label: chart.label, rows, cols: r.colnames || [], data: r.data };
        fs.writeFileSync(`${OUT}/${chart.name}.json`, JSON.stringify(dataRes.data, null, 2));
        // Preview
        if (Array.isArray(r.data) && r.data.length > 0) {
          console.log(`       → ${JSON.stringify(r.data[0]).substring(0, 120)}`);
        }
      } else {
        console.log(`0 filas (sin datos)`);
      }
    } else {
      console.log(`fallo ${dataRes?.status || 'err'}: ${JSON.stringify(dataRes?.data || dataRes?.raw || '').substring(0, 80)}`);
    }
  }

  const n = Object.keys(results).length;
  console.log(`\n=== ${n}/${CHARTS.length} charts descargados ===`);

  if (n > 0) {
    fs.writeFileSync(`${OUT}/summary.json`, JSON.stringify({
      timestamp: new Date().toISOString(),
      captured: n, total: CHARTS.length,
      charts: Object.fromEntries(Object.entries(results).map(([k,v]) => [k, { label: v.label, rows: v.rows, cols: v.cols }])),
    }, null, 2));
    console.log('Datos guardados en C:/toteat_scraper/output/charts/');
  }

  console.log('\nCerrando...');
  await browser.close();
  console.log('Listo!');
})();
