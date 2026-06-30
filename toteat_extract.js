/**
 * toteat_extract.js
 * Extracción completa de datos Toteat para Rienda Suelta MUT
 *
 * Uso:
 *   TOTEAT_PASSWORD=micontraseña node toteat_extract.js
 *
 * Qué hace:
 *   1. Login automático en res8.toteat.com (captura Bearer token fresco)
 *   2. Obtiene Superset guest tokens para los 7 módulos
 *   3. Descarga todos los charts relevantes filtrados a Rienda Suelta MUT
 *   4. Exporta CSV + genera dashboard HTML en C:\toteat_scraper\reporte\
 */

const { chromium }  = require('playwright');
const { spawnSync } = require('child_process');
const https = require('https');
const fs   = require('fs');
const path = require('path');

// ── Configuración ──────────────────────────────────────────────────────────────
const EMAIL    = process.env.TOTEAT_EMAIL    || 'jcsanchezn@gmail.com';
const PASSWORD = process.env.TOTEAT_PASSWORD || '';
const OUT      = 'C:\\toteat_scraper\\reporte';
const RESTAURANT_FILTER = 'Rienda Suelta MUT';

// Rango de fechas: últimos 30 días
const today    = new Date();
const from30   = new Date(today); from30.setDate(today.getDate() - 30);
const DATE_TO  = today.toISOString().slice(0, 10);
const DATE_FROM= from30.toISOString().slice(0, 10);
const TIME_RANGE = `${DATE_FROM} : ${DATE_TO}`;

// Tipos reales de analytics en Toteat (descubiertos via intercepción de tráfico)
const MODULES = ['sales', 'operations', 'finance', 'inventory'];

// Códigos AngularJS del menú Reportes → tipo analytics
const REPORT_MENU_ITEMS = [
  { code: 205516, name: 'Ventas',      type: 'sales' },
  { code: 205515, name: 'Operaciones', type: 'operations' },
  { code: 205517, name: 'Finanzas',    type: 'finance' },
  { code: 205519, name: 'Inventario',  type: 'inventory' },
];

fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(path.join(OUT, 'csv'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'json'), { recursive: true });

// ── HTTP helpers ───────────────────────────────────────────────────────────────
function httpRequest(method, url, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const bodyStr = body ? JSON.stringify(body) : null;
    const opts = {
      hostname: u.hostname,
      path: u.pathname + u.search,
      method,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': 'application/json',
        ...headers,
        ...(bodyStr ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bodyStr) } : {}),
      },
    };
    const req = https.request(opts, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(d) }); }
        catch (e) { resolve({ status: res.statusCode, data: null, raw: d.substring(0, 300) }); }
      });
    });
    req.on('error', reject);
    req.setTimeout(30000, () => { req.destroy(); reject(new Error('Timeout')); });
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

// ── Función: login + obtención de todos los tokens vía browser ─────────────────
async function loginAndGetTokens() {
  if (!PASSWORD) {
    console.error('\n❌  Falta TOTEAT_PASSWORD. Ejecuta:');
    console.error('    TOTEAT_PASSWORD=tucontraseña node toteat_extract.js\n');
    process.exit(1);
  }

  console.log('🔐  Iniciando sesión en Toteat...');
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page    = await context.newPage();

  let bearerToken = null;

  // Capturar el bearer token desde los headers de requests salientes
  page.on('request', (request) => {
    if (bearerToken) return;
    const url = request.url();
    if (!url.includes('api.toteat.com')) return;
    const auth = request.headers()['authorization'] || request.headers()['Authorization'] || '';
    if (auth && auth.startsWith('Bearer ')) {
      bearerToken = auth;
    }
  });

  // También capturar de respuestas (por si viene en la respuesta de login)
  page.on('response', async (response) => {
    if (bearerToken) return;
    const url = response.url();
    if (!url.includes('api.toteat.com')) return;
    try {
      const ct = response.headers()['content-type'] || '';
      if (!ct.includes('json')) return;
      const json = await response.json().catch(() => null);
      if (!json) return;
      const priority = ['access_token', 'accessToken', 'token'];
      for (const sub of [json, json.results, json.data, json.user, json.auth]) {
        if (!sub || typeof sub !== 'object') continue;
        for (const f of priority) {
          if (sub[f] && typeof sub[f] === 'string' && sub[f].startsWith('eyJ') && sub[f].length < 600) {
            bearerToken = 'Bearer ' + sub[f];
            return;
          }
        }
      }
    } catch (_) {}
  });

  try {
    await page.goto('https://res8.toteat.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(2000);

    // Llenar formulario de login
    const emailInput = await page.$('input[type="email"], input[name="email"], input[placeholder*="email" i], input[placeholder*="usuario" i]');
    if (!emailInput) throw new Error('No se encontró el campo de email en la página de login');
    await emailInput.fill(EMAIL);
    await page.waitForTimeout(500);

    const passInput = await page.$('input[type="password"]');
    if (!passInput) throw new Error('No se encontró el campo de contraseña');
    await passInput.fill(PASSWORD);
    await page.waitForTimeout(500);
    await page.keyboard.press('Enter');

    // Esperar que se cargue la app
    await page.waitForURL('**/res8.toteat.com/**', { timeout: 25000 }).catch(() => {});
    await page.waitForTimeout(4000);

    console.log('   URL post-login:', page.url());

    // ── Interceptar tráfico de analytics mientras el browser navega ──────────
    console.log('   Interceptando tráfico de analytics...');
    const moduleData = {};
    // Inicializar con todos los tipos posibles (el app puede usar tipos que no conocemos)
    MODULES.forEach(m => { moduleData[m] = { supersetToken: null, dashboardUUID: null }; });
    const capturedRequests = [];
    let currentModule = null; // módulo activo mientras navego

    // ── Capturar chart data del iframe de Superset ─────────────────────────
    // Los guest tokens funcionan en el browser (iframe), no en REST API directo.
    // Capturamos los datos de los charts directamente de las respuestas del iframe.
    const iframeChartData = {}; // { modType: { chartId: { name, cols, rows } } }
    const chartMeta = {};       // { chartId: { name } } (de respuestas de metadata)

    // Capturar TODAS las respuestas para debug
    page.on('response', async (iResponse) => {
      const iUrl = iResponse.url();
      if (iUrl.includes('res8.toteat.com') || iUrl.includes('googleapis') || iUrl.includes('gstatic') || iUrl.includes('google')) return;
      // Loguear analytics.toteat.com con más detalle
      if (iUrl.includes('analytics.toteat.com')) {
        const ct2 = iResponse.headers()['content-type'] || '';
        console.log(`   [analytics] ${iUrl.replace('https://analytics.toteat.com', '').substring(0, 70)} (${iResponse.status()}) ${ct2.substring(0,15)}`);
      }
      if (!iUrl.includes('toteat.com') && !iUrl.includes('superset') && !iUrl.includes('preset')) return;
      const ct = iResponse.headers()['content-type'] || '';
      if (!iUrl.includes('analytics.toteat.com')) {
        console.log(`   [resp-other] ${iUrl.substring(0, 100)} (${iResponse.status()})`);
        return;
      }
      try {
        const ct = iResponse.headers()['content-type'] || '';
        if (!ct.includes('json')) return;
        const iJson = await iResponse.json().catch(() => null);
        if (!iJson) return;

        // Capturar metadata de charts individuales (nombre por ID)
        if (iUrl.includes('/api/v1/chart/') && !iUrl.includes('/data')) {
          const idMatch = iUrl.match(/\/chart\/(\d+)/);
          if (idMatch && iJson?.result?.slice_name) {
            chartMeta[idMatch[1]] = { name: iJson.result.slice_name, vizType: iJson.result.viz_type };
          }
        }

        // Capturar nombres de TODOS los charts del dashboard desde el listado completo
        // Este endpoint se llama ANTES que los POST /api/v1/chart/data, así chartMeta
        // ya estará poblado cuando lleguen los datos
        if (/\/api\/v1\/dashboard\/\d+\/charts(\?|$)/.test(iUrl)) {
          const charts = iJson?.result || [];
          charts.forEach(c => {
            if (c.id && c.slice_name) {
              chartMeta[String(c.id)] = { name: c.slice_name, vizType: c.viz_type };
            }
          });
          if (charts.length > 0) console.log(`   [meta] ${charts.length} charts del dashboard`);
        }

        // Capturar datos de charts — fallback para respuestas sin slice_id identificable
        // (el interceptor de requests captura los que tienen form_data.slice_id en el body;
        //  este fallback captura los del batch inicial que vienen sin form_data)
        const isBatchEndpoint = /\/api\/v1\/chart\/data(\?|$)/.test(iUrl);
        const isSingleEndpoint = /\/api\/v1\/chart\/\d+\/data/.test(iUrl);

        if ((isBatchEndpoint || isSingleEndpoint) && currentModule) {
          if (!iframeChartData[currentModule]) iframeChartData[currentModule] = {};

          // Extraer slice_id desde URL form_data si está disponible
          let urlSliceId = null;
          try {
            const pathM = iUrl.match(/\/api\/v1\/chart\/(\d+)\/data/);
            if (pathM) urlSliceId = pathM[1];
            if (!urlSliceId) {
              const searchStr = iUrl.includes('?') ? iUrl.substring(iUrl.indexOf('?')) : '';
              const params = new URLSearchParams(searchStr);
              const fdRaw = params.get('form_data');
              if (fdRaw) {
                const fd = JSON.parse(decodeURIComponent(fdRaw));
                if (fd?.slice_id) urlSliceId = String(fd.slice_id);
              }
            }
          } catch (_) {}

          const results = Array.isArray(iJson?.result) ? iJson.result : null;
          if (!results) return;

          results.forEach((r, idx) => {
            const rows = Array.isArray(r?.data) ? r.data : [];
            const cols = r?.colnames || (rows[0] ? Object.keys(rows[0]) : []);
            const cacheKey = r?.cache_key?.substring(0, 30);
            // slice_id de URL tiene prioridad; si no hay, usar cache_key como fallback único
            const chartId = urlSliceId || cacheKey || `idx_${idx}_${Date.now()}`;

            // Si usamos urlSliceId como clave, eliminar el hash-duplicado del batch inicial
            if (urlSliceId && cacheKey && cacheKey !== urlSliceId) {
              delete iframeChartData[currentModule][cacheKey];
            }

            if (iframeChartData[currentModule][chartId]) return; // ya capturado
            const name = chartMeta[String(chartId)]?.name || cacheKey || `chart_${chartId}`;
            iframeChartData[currentModule][chartId] = { chartId, name, cols, rows, rowCount: rows.length };
            if (rows.length > 0) {
              console.log(`   [iframe✓] "${name}" → ${rows.length} filas (${currentModule})`);
            }
          });
        }
      } catch (_) {}
    });

    // Escuchar requests a api.toteat.com
    let appBearer = null;
    page.on('request', (request) => {
      const url = request.url();
      if (!url.includes('api.toteat.com')) return;
      const headers = request.headers();
      const auth = headers['authorization'] || headers['Authorization'] || '';
      capturedRequests.push({ url: url.substring(0, 120), method: request.method(), auth: auth.substring(0, 40) });
      if (url.includes('/analytics/') && auth.startsWith('Bearer ') && !appBearer) {
        appBearer = auth;
        console.log('   [app-bearer] capturado de analytics request');
      }
    });

    // ── Interceptar requests de chart data para capturar slice_id del POST body ──
    // Superset no incluye el chart ID en la respuesta de /api/v1/chart/data,
    // pero sí lo incluye en el request body (form_data.slice_id).
    // Usamos req.response() para correlacionar request y response y asignar nombres.
    page.on('request', async (req) => {
      const url = req.url();
      if (!url.includes('analytics.toteat.com')) return;
      if (req.method() !== 'POST') return;
      const isBatch  = /\/api\/v1\/chart\/data(\?|$)/.test(url);
      const isSingle = /\/api\/v1\/chart\/\d+\/data/.test(url);
      if (!isBatch && !isSingle) return;

      const moduleAtRequest = currentModule;
      if (!moduleAtRequest) return;

      // Extraer slice_id del request
      let sliceId = null;

      // 1. Desde path URL (/api/v1/chart/{id}/data)
      const pathMatch = url.match(/\/api\/v1\/chart\/(\d+)\/data/);
      if (pathMatch) sliceId = pathMatch[1];

      // 2. Desde query param form_data={"slice_id":XXX}
      if (!sliceId) {
        try {
          const searchStr = url.includes('?') ? url.substring(url.indexOf('?')) : '';
          const params = new URLSearchParams(searchStr);
          const fdRaw = params.get('form_data');
          if (fdRaw) {
            const fd = JSON.parse(decodeURIComponent(fdRaw));
            if (fd?.slice_id) sliceId = String(fd.slice_id);
          }
        } catch (_) {}
      }

      // 3. Desde body del POST (form_data.slice_id o slice_id directo)
      if (!sliceId) {
        try {
          const postData = req.postData();
          if (postData) {
            const body = JSON.parse(postData);
            const sid = body?.form_data?.slice_id || body?.slice_id;
            if (sid) sliceId = String(sid);
          }
        } catch (_) {}
      }

      if (!sliceId) return; // No se pudo identificar el chart

      try {
        const resp = await Promise.race([
          req.response(),
          new Promise(resolve => setTimeout(() => resolve(null), 20000)),
        ]);
        if (!resp || resp.status() !== 200) return;
        const json = await resp.json().catch(() => null);
        const results = Array.isArray(json?.result) ? json.result : null;
        if (!results || results.length === 0) return;

        if (!iframeChartData[moduleAtRequest]) iframeChartData[moduleAtRequest] = {};
        if (iframeChartData[moduleAtRequest][sliceId]) return; // Ya capturado con nombre propio

        const r = results[0]; // Un chart = un resultado
        const rows = Array.isArray(r?.data) ? r.data : [];
        const cols = r?.colnames || (rows[0] ? Object.keys(rows[0]) : []);
        const name = chartMeta[sliceId]?.name || `chart_${sliceId}`;

        // Eliminar la entrada con hash-key si ya existe (capturada antes por el fallback del response handler)
        const cacheKey = r?.cache_key?.substring(0, 30);
        if (cacheKey && iframeChartData[moduleAtRequest][cacheKey]) {
          delete iframeChartData[moduleAtRequest][cacheKey];
        }

        iframeChartData[moduleAtRequest][sliceId] = { chartId: sliceId, name, cols, rows, rowCount: rows.length };
        if (rows.length > 0) {
          console.log(`   [iframe✓] "${name}" (${sliceId}) → ${rows.length} filas (${moduleAtRequest})`);
        }
      } catch (_) {}
    });

    // Detectar si se abre nueva pestaña/ventana (popup)
    context.on('page', async (newPage) => {
      console.log(`   [nueva-pestaña] URL: ${newPage.url()}`);
      // Si se abre analytics.toteat.com en nueva pestaña, capturar sus respuestas también
      newPage.on('response', async (r) => {
        const u = r.url();
        if (!u.includes('analytics.toteat.com')) return;
        console.log(`   [nueva-pestaña-resp] ${u.substring(0, 100)} (${r.status()})`);
        try {
          const ct2 = r.headers()['content-type'] || '';
          if (!ct2.includes('json')) return;
          const j = await r.json().catch(() => null);
          if (!j) return;
          if (u.includes('/api/v1/chart/') && u.includes('/data')) {
            const idMatch = u.match(/\/chart\/(\d+)/);
            const chartId = idMatch?.[1];
            const results = Array.isArray(j?.result) ? j.result : null;
            if (chartId && results && currentModule) {
              if (!iframeChartData[currentModule]) iframeChartData[currentModule] = {};
              const name = chartMeta[chartId]?.name || `chart_${chartId}`;
              const rows = results[0]?.data || [];
              const cols = results[0]?.colnames || (rows[0] ? Object.keys(rows[0]) : []);
              iframeChartData[currentModule][chartId] = { chartId, name, cols, rows, rowCount: rows.length };
              if (rows.length > 0) console.log(`   [nueva-pestaña] chart: "${name}" → ${rows.length} filas`);
            }
          }
        } catch (_) {}
      });
    });

    // Escuchar TODOS los requests a api.toteat.com para debug de tipos
    page.on('request', (reqDebug) => {
      const url = reqDebug.url();
      if (!url.includes('api.toteat.com/analytics/')) return;
      console.log(`   [req] ${url.replace('https://api.toteat.com', '')}`);
    });

    // Escuchar respuestas de analytics/login y analytics/dashboard_id
    page.on('response', async (response) => {
      const url = response.url();
      if (!url.includes('api.toteat.com/analytics/')) return;
      try {
        const ct = response.headers()['content-type'] || '';
        if (!ct.includes('json')) return;
        const json = await response.json().catch(() => null);
        if (!json) return;

        // Capturar superset token de analytics/login
        if (url.includes('/analytics/login/') || url.includes('/analytics/login?')) {
          const typeMatch = url.match(/type=([^&]+)/);
          const modType = typeMatch ? typeMatch[1].toLowerCase() : null;
          const token = json?.results?.token || json?.token;
          if (token && modType) {
            if (!moduleData[modType]) moduleData[modType] = { supersetToken: null, dashboardUUID: null };
            moduleData[modType].supersetToken = token;
            console.log(`   ✓ Superset token capturado: ${modType}`);
          }
        }

        // Capturar dashboard UUID de analytics/dashboard_id
        if (url.includes('/analytics/dashboard_id/') || url.includes('/analytics/dashboard_id?')) {
          const typeMatch = url.match(/type=([^&]+)/);
          const modType = typeMatch ? typeMatch[1].toLowerCase() : null;
          const uuid = json?.dashboard_id || json?.results?.dashboard_id;
          if (modType && uuid) {
            if (!moduleData[modType]) moduleData[modType] = { supersetToken: null, dashboardUUID: null };
            moduleData[modType].dashboardUUID = uuid;
          }
        }
      } catch (_) {}
    });

    // Esperar carga completa de la app
    await page.waitForTimeout(4000);
    let tokensObtained = Object.values(moduleData).filter(m => m.supersetToken).length;

    // Los módulos de reportes están en el acordeón "Reportes" del sidebar.
    // Items activos conocidos: 205515=Operaciones, 205516=Ventas, 205517=Finanzas, 205519=Inventario
    // Estos ítems son los que disparan las llamadas analytics/login

    // Paso 1: Abrir el acordeón "Reportes"
    console.log('   Abriendo acordeón Reportes...');
    const reportesAcordion = await page.$('.acordion:has(span.acordion__title:text("Reportes"))').catch(() => null)
      || await page.$('[titulo="Reportes"]').catch(() => null);

    if (reportesAcordion) {
      await reportesAcordion.click().catch(() => {});
      await page.waitForTimeout(1500);
      console.log('   ✓ Acordeón abierto');
    } else {
      // Intentar clic directo en el texto "Reportes"
      await page.click('text=Reportes').catch(() => {});
      await page.waitForTimeout(1500);
    }

    // Paso 2: Hacer clic en cada sub-ítem de Reportes para disparar analytics/login
    const reportItems = REPORT_MENU_ITEMS;

    for (const item of reportItems) {
      tokensObtained = Object.values(moduleData).filter(m => m.supersetToken).length;
      if (tokensObtained >= REPORT_MENU_ITEMS.length) break;

      console.log(`   Activando ${item.name} (${item.code} → type:${item.type})...`);
      currentModule = item.type; // setear módulo activo para captura de iframe

      try {
        const clicked = await page.evaluate((code) => {
          const el = document.querySelector(`[ng-click="abreOpcion(${code}, $event)"]`)
            || document.querySelector(`[ng-click*="abreOpcion(${code}"]`);
          if (el) { el.click(); return 'click-dom'; }
          try {
            const scope = window.angular?.element(document.querySelector('[ng-controller]') || document.body)?.scope();
            if (scope) { scope.$apply(() => scope.abreOpcion(code, {})); return 'angular-scope'; }
          } catch (_) {}
          return 'not-found';
        }, item.code);

        console.log(`   → ${clicked} | esperando iframe de Superset...`);
        // Esperar que el iframe cargue (primera carga)
        await page.waitForTimeout(8000);

        // Intentar aplicar filtro de restaurante en el iframe de Superset
        const filterApplied = await tryApplyRestaurantFilter(page, RESTAURANT_FILTER);
        if (filterApplied) {
          console.log(`   Esperando recarga con filtro "${RESTAURANT_FILTER}"...`);
          await page.waitForTimeout(8000); // Esperar que charts recarguen con filtro
        }

        // Inspeccionar iframes en el DOM
        const frameInfo = await page.evaluate(() => {
          const iframes = Array.from(document.querySelectorAll('iframe'));
          return iframes.map(f => ({ src: f.src, id: f.id, class: f.className }));
        });
        if (frameInfo.length > 0) {
          console.log(`   [iframes] ${frameInfo.length} encontrado(s):`);
          frameInfo.forEach(f => console.log(`     src=${f.src.substring(0, 80)}`));
        }

        // También listar frames capturados por Playwright
        const frames = page.frames();
        const analyticsFrames = frames.filter(f => f.url().includes('analytics.toteat.com') || f.url().includes('superset'));
        console.log(`   [frames Playwright] ${frames.length} total, ${analyticsFrames.length} de analytics`);
        analyticsFrames.forEach(f => console.log(`     → ${f.url().substring(0, 80)}`));

        await page.waitForTimeout(12000); // 12s más = 20s total

        const after = Object.values(moduleData).filter(m => m.supersetToken).length;
        const chartsCount = Object.keys(iframeChartData[item.type] || {}).length;
        console.log(`   → tokens: ${after} | charts capturados del iframe: ${chartsCount}`);

      } catch (e) {
        console.log(`   ✗ ${item.name}: ${e.message.substring(0, 50)}`);
      }
    }

    tokensObtained = Object.values(moduleData).filter(m => m.supersetToken).length;
    console.log(`   Tokens obtenidos en total: ${tokensObtained}/${REPORT_MENU_ITEMS.length}`);

    console.log('   Resultados por módulo:');
    for (const mod of MODULES) {
      const data = moduleData[mod] || {};
      const ok = data.supersetToken ? '✓' : '✗';
      console.log(`   ${ok} ${mod.padEnd(12)} token:${data.supersetToken ? 'sí' : 'no'} dashboard:${data.dashboardUUID || 'no'}`);
    }

    // Fallback bearer desde storage si no se capturó de request
    if (!bearerToken) {
      bearerToken = await page.evaluate(() => {
        for (let i = 0; i < localStorage.length; i++) {
          const v = localStorage.getItem(localStorage.key(i)) || '';
          if (v.startsWith('eyJ') && v.length < 600) return 'Bearer ' + v;
        }
        return null;
      });
    }

    return { bearer: bearerToken, moduleData, iframeChartData };

  } finally {
    await browser.close();
  }
}

// ── Función: aplicar filtro de restaurante en iframe de Superset ───────────────
async function tryApplyRestaurantFilter(page, restaurantName) {
  // Obtener el frame de analytics.toteat.com
  let frame = null;
  for (const f of page.frames()) {
    if (f.url().includes('analytics.toteat.com')) {
      frame = f;
      break;
    }
  }
  if (!frame) {
    console.log('   [filtro] Frame de analytics no encontrado');
    return false;
  }

  try {
    // Esperar a que el dashboard cargue
    await frame.waitForSelector('body', { timeout: 5000 }).catch(() => {});

    // Intentar abrir el panel de filtros (filter bar toggle)
    const toggleSelectors = [
      '[data-test="filter-bar-toggle-button"]',
      '[data-test="filterbar-toggle-button"]',
      '.filter-bar__collapse-button',
      'button[aria-label*="Filter" i]',
      'button[aria-label*="Filtro" i]',
      '[class*="FilterBarButton"]',
      'div[class*="filter-bar"] button',
    ];

    for (const sel of toggleSelectors) {
      const btn = await frame.$(sel).catch(() => null);
      if (btn) {
        const isVisible = await btn.isVisible().catch(() => false);
        if (isVisible) {
          await btn.click().catch(() => {});
          await page.waitForTimeout(1500);
          console.log(`   [filtro] Panel abierto con: ${sel}`);
          break;
        }
      }
    }

    // Buscar el control de filtro de restaurante (distintos selectores según versión de Superset)
    const filterInputSelectors = [
      'input[id*="restaurant" i]',
      'input[name*="restaurant" i]',
      '[aria-label*="restaurant" i]',
      '[aria-label*="local" i]',
      '[placeholder*="restaurant" i]',
      '[data-test="filter-control"] input',
      '.filter-bar .Select input',
      '[class*="filter-bar"] input',
      '[class*="FilterBar"] input',
      'aside input',
    ];

    for (const sel of filterInputSelectors) {
      const inputs = await frame.$$(sel).catch(() => []);
      for (const input of inputs) {
        try {
          const isVisible = await input.isVisible().catch(() => false);
          if (!isVisible) continue;

          // Escribir para buscar el restaurante
          await input.click();
          await page.waitForTimeout(300);
          await input.fill(restaurantName.substring(0, 6)); // "Rienda"
          await page.waitForTimeout(800);

          // Buscar opción en dropdown
          const optionSelectors = [
            `[class*="option"]:has-text("${restaurantName}")`,
            `[role="option"]:has-text("${restaurantName}")`,
            `li:has-text("${restaurantName}")`,
            `[class*="menu-item"]:has-text("${restaurantName}")`,
            `[class*="MenuItem"]:has-text("${restaurantName}")`,
            `[class*="ant-select-item"]:has-text("${restaurantName}")`,
          ];

          let optionClicked = false;
          for (const optSel of optionSelectors) {
            const option = await frame.$(optSel).catch(() => null);
            if (option) {
              await option.click();
              await page.waitForTimeout(500);
              optionClicked = true;
              break;
            }
          }

          if (optionClicked) {
            // Aplicar filtro si hay botón
            const applySelectors = [
              '[data-test="filter-bar__apply-button"]',
              'button:has-text("Apply")',
              'button:has-text("Aplicar")',
              'button:has-text("Aceptar")',
            ];
            for (const apSel of applySelectors) {
              const applyBtn = await frame.$(apSel).catch(() => null);
              if (applyBtn) {
                await applyBtn.click();
                await page.waitForTimeout(500);
                break;
              }
            }
            console.log(`   [filtro] ✓ "${restaurantName}" aplicado en Superset`);
            return true;
          }

          // Limpiar si no encontramos la opción
          await input.fill('').catch(() => {});
        } catch (_) {}
      }
    }

    console.log('   [filtro] No se encontró control de filtro de restaurante en iframe');
    return false;

  } catch (e) {
    console.log(`   [filtro] Error: ${e.message?.substring(0, 80)}`);
    return false;
  }
}

// ── Función: obtener dashboard ID numérico (fallback vía HTTP externo) ─────────
async function getDashboardIdHTTP(bearer, moduleType) {
  const res = await httpRequest('GET',
    `https://api.toteat.com/analytics/dashboard_id/?type=${moduleType}`,
    { Authorization: bearer }
  );
  if (res.status !== 200 || !res.data?.dashboard_id) {
    throw new Error(`dashboard_id ${moduleType} → ${res.status}`);
  }
  return res.data.dashboard_id;  // UUID
}

// ── Función: obtener charts del dashboard ──────────────────────────────────────
async function getDashboardCharts(supersetToken, dashboardUUID) {
  // Necesitamos el ID numérico; primero buscamos el dashboard por UUID
  const headers = {
    Authorization: 'Bearer ' + supersetToken,
    Referer: 'https://analytics.toteat.com/',
  };

  // Estrategia 1: acceder directo por UUID (Superset moderno soporta esto)
  const directRes = await httpRequest('GET',
    `https://analytics.toteat.com/api/v1/dashboard/${dashboardUUID}`,
    headers
  );
  if (directRes.status === 200 && directRes.data?.result?.id) {
    const dashboardId = directRes.data.result.id;
    const chartsRes = await httpRequest('GET',
      `https://analytics.toteat.com/api/v1/dashboard/${dashboardId}/charts`,
      headers
    );
    if (chartsRes.status === 200) return { dashboardId, charts: chartsRes.data?.result || [] };
  }

  // Estrategia 2: charts por UUID directamente
  const chartsDirectRes = await httpRequest('GET',
    `https://analytics.toteat.com/api/v1/dashboard/${dashboardUUID}/charts`,
    headers
  );
  if (chartsDirectRes.status === 200) {
    return { dashboardId: dashboardUUID, charts: chartsDirectRes.data?.result || [] };
  }

  // Estrategia 3: buscar por filtro UUID
  const listRes = await httpRequest('GET',
    `https://analytics.toteat.com/api/v1/dashboard/?q=(filters:!((col:uuid,opr:DashboardUUID,val:'${dashboardUUID}')))`,
    headers
  );
  let dashboardId = null;
  if (listRes.status === 200 && listRes.data?.result?.length > 0) {
    dashboardId = listRes.data.result[0].id;
  }

  // Estrategia 4: escanear rango ampliado de IDs
  if (!dashboardId) {
    for (let id = 1; id <= 300; id++) {
      const r = await httpRequest('GET', `https://analytics.toteat.com/api/v1/dashboard/${id}`, headers);
      if (r.status === 200 && r.data?.result?.uuid === dashboardUUID) {
        dashboardId = id;
        break;
      }
      // Continuar si es 200/403/404, parar si hay otro error de red
      if (r.status !== 200 && r.status !== 403 && r.status !== 404) break;
    }
  }

  if (!dashboardId) throw new Error(`No se encontró dashboard para UUID ${dashboardUUID} (directRes:${directRes.status} chartsDir:${chartsDirectRes.status} list:${listRes.status})`);

  const chartsRes2 = await httpRequest('GET',
    `https://analytics.toteat.com/api/v1/dashboard/${dashboardId}/charts`,
    headers
  );

  if (chartsRes2.status !== 200) throw new Error(`charts ${dashboardId} → ${chartsRes2.status}`);
  return { dashboardId, charts: chartsRes2.data?.result || [] };
}

// ── Función: descargar datos de un chart ───────────────────────────────────────
async function getChartData(supersetToken, chartId, restaurantFilter) {
  const headers = {
    Authorization: 'Bearer ' + supersetToken,
    'Content-Type': 'application/json',
    Referer: 'https://analytics.toteat.com/',
  };

  // Primero obtener metadata del chart (incluye datasource y query_context)
  const metaRes = await httpRequest('GET',
    `https://analytics.toteat.com/api/v1/chart/${chartId}`,
    headers
  );

  if (metaRes.status !== 200) return null;
  const meta = metaRes.data?.result;
  if (!meta) return null;

  // Construir query_context
  let queryContext = null;
  if (meta.query_context) {
    try { queryContext = JSON.parse(meta.query_context); } catch (_) {}
  }

  if (!queryContext) {
    // Construir contexto básico
    queryContext = {
      datasource: { id: meta.datasource_id, type: meta.datasource_type || 'table' },
      force: false,
      result_format: 'json',
      result_type: 'full',
      queries: [{
        time_range: TIME_RANGE,
        granularity: '__time',
        filters: [],
        extras: { time_grain_sqla: 'P1D', having: '', where: '' },
        applied_time_extras: {},
        columns: [],
        metrics: [],
        row_limit: 50000,
        order_desc: true,
        url_params: {},
      }],
    };
  } else {
    // Actualizar rango de fechas en el query_context existente
    queryContext.force = false;
    queryContext.result_format = 'json';
    queryContext.result_type = 'full';
    if (queryContext.queries) {
      queryContext.queries.forEach(q => {
        q.time_range = TIME_RANGE;
        if (!q.row_limit || q.row_limit < 1000) q.row_limit = 50000;
      });
    }
  }

  // Agregar filtro por restaurante si hay columna restaurant_name
  if (restaurantFilter && queryContext.queries) {
    queryContext.queries.forEach(q => {
      if (!q.filters) q.filters = [];
      const alreadyFiltered = q.filters.some(f => f.col === 'restaurant_name');
      if (!alreadyFiltered) {
        q.filters.push({ col: 'restaurant_name', op: 'IN', val: [restaurantFilter] });
      }
    });
  }

  const dataRes = await httpRequest('POST',
    `https://analytics.toteat.com/api/v1/chart/${chartId}/data/`,
    headers,
    queryContext
  );

  if (dataRes.status !== 200) return null;
  const result = dataRes.data?.result?.[0];
  if (!result) return null;

  return {
    chartId,
    name: meta.slice_name,
    vizType: meta.viz_type,
    cols: result.colnames || [],
    rows: Array.isArray(result.data) ? result.data : [],
    rowCount: Array.isArray(result.data) ? result.data.length : 0,
  };
}

// ── Función: exportar a CSV ────────────────────────────────────────────────────
function toCSV(cols, rows) {
  if (!rows.length) return '';
  const escape = v => {
    if (v == null) return '';
    const s = String(v);
    return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = cols.map(escape).join(',');
  const body   = rows.map(r => cols.map(c => escape(r[c])).join(',')).join('\n');
  return header + '\n' + body;
}

// ── MAIN ───────────────────────────────────────────────────────────────────────
(async () => {
  console.log(`\n${'═'.repeat(60)}`);
  console.log('  TOTEAT EXTRACT — Rienda Suelta MUT');
  console.log(`  Período: ${DATE_FROM} → ${DATE_TO}`);
  console.log(`${'═'.repeat(60)}\n`);

  // 1. Login + captura de datos via browser (iframe de Superset)
  const { bearer, moduleData, iframeChartData } = await loginAndGetTokens();
  if (bearer) fs.writeFileSync(path.join(OUT, 'bearer_token.txt'), bearer);
  console.log('✅  Sesión iniciada\n');

  // 2. Procesar datos capturados del iframe
  const allData = {};
  const summary = { timestamp: new Date().toISOString(), dateRange: { from: DATE_FROM, to: DATE_TO }, modules: {} };

  for (const mod of MODULES) {
    console.log(`▶  Módulo: ${mod.toUpperCase()}`);
    allData[mod] = {};

    const charts = iframeChartData[mod] || {};
    const chartList = Object.values(charts);
    const withData = chartList.filter(c => c.rowCount > 0);

    if (chartList.length === 0) {
      const modInfo = moduleData[mod] || {};
      if (!modInfo.supersetToken) {
        console.log(`   ✗ Sin token de Superset`);
      } else {
        console.log(`   ○ Token obtenido pero sin datos del iframe (el dashboard puede tomar más tiempo en cargar)`);
      }
      summary.modules[mod] = { chartsTotal: 0, chartsWithData: 0, note: 'no iframe data' };
      continue;
    }

    console.log(`   Charts del iframe: ${chartList.length} total, ${withData.length} con datos`);
    let ok = 0;
    for (const rawData of chartList) {
      // Post-filtrado por restaurante si la columna restaurant_name existe
      let data = rawData;
      if (RESTAURANT_FILTER && data.cols.includes('restaurant_name') && data.rowCount > 0) {
        const filteredRows = data.rows.filter(r => r.restaurant_name === RESTAURANT_FILTER);
        if (filteredRows.length !== data.rows.length) {
          console.log(`   [filtrado] "${data.name}": ${data.rowCount} → ${filteredRows.length} filas (solo ${RESTAURANT_FILTER})`);
          data = { ...data, rows: filteredRows, rowCount: filteredRows.length };
        }
      }

      if (data.rowCount > 0) {
        allData[mod][data.name] = data;
        console.log(`   ✓ "${data.name}" — ${data.rowCount} filas`);
        const csvContent = toCSV(data.cols, data.rows);
        const csvName = `${mod}_${data.name.replace(/[^a-zA-Z0-9]/g, '_').substring(0, 40)}.csv`;
        fs.writeFileSync(path.join(OUT, 'csv', csvName), '\uFEFF' + csvContent); // BOM para Excel
        fs.writeFileSync(path.join(OUT, 'json', `${mod}_${data.chartId || data.name}.json`), JSON.stringify(data, null, 2));
        ok++;
      } else {
        console.log(`   ○ "${data.name}" — sin datos${RESTAURANT_FILTER && rawData.cols.includes('restaurant_name') ? ` para ${RESTAURANT_FILTER}` : ''}`);
      }
    }

    summary.modules[mod] = {
      chartsTotal: chartList.length,
      chartsWithData: ok,
      dashboardUUID: moduleData[mod]?.dashboardUUID,
    };
  }

  // 3. Re-fetch vía Superset API para datos faltantes (sales sin iframe + charts filtrados a 0)
  console.log('\n🔄  Re-fetching datos faltantes via API de Superset...');
  let apiTotal = 0;

  for (const mod of MODULES) {
    const modInfo = moduleData[mod];
    if (!modInfo?.supersetToken) continue;

    const iframeCharts = iframeChartData[mod] || {};
    const toFetch = []; // { id, name }

    // Caso A: módulo completo sin datos del iframe (ej. sales en primera iteración)
    if (Object.keys(allData[mod]).length === 0 && modInfo.dashboardUUID) {
      console.log(`   ${mod.toUpperCase()}: sin datos del iframe → obteniendo lista via API...`);
      try {
        const { charts } = await getDashboardCharts(modInfo.supersetToken, modInfo.dashboardUUID);
        for (const chart of charts) {
          if (chart.id) toFetch.push({ id: chart.id, name: chart.slice_name || `chart_${chart.id}` });
        }
      } catch (e) {
        console.log(`   ✗ getDashboardCharts ${mod}: ${e.message?.substring(0, 50)}`);
      }
    }

    // Caso B: charts con restaurant_name pero filtrados a 0 filas (datos de otro restaurante)
    for (const rawData of Object.values(iframeCharts)) {
      if (allData[mod][rawData.name]) continue;        // ya guardado con datos
      if (!rawData.cols.includes('restaurant_name')) continue; // sin columna de restaurante
      const numId = Number(rawData.chartId);
      if (!Number.isFinite(numId) || numId <= 0) continue; // sin ID numérico
      toFetch.push({ id: numId, name: rawData.name });
    }

    if (toFetch.length === 0) { console.log(`   ${mod.toUpperCase()}: nada que re-fetchear`); continue; }
    console.log(`   ${mod.toUpperCase()}: re-fetching ${toFetch.length} chart(s)...`);

    let apiOk = 0;
    for (const { id, name } of toFetch) {
      try {
        const data = await getChartData(modInfo.supersetToken, id, RESTAURANT_FILTER);
        if (!data || data.rowCount === 0) {
          console.log(`   ○ [API] "${name}" — sin datos para ${RESTAURANT_FILTER}`);
          continue;
        }
        allData[mod][data.name] = data;
        console.log(`   ✓ [API] "${data.name}" — ${data.rowCount} filas`);
        const csvContent = toCSV(data.cols, data.rows);
        const csvName = `${mod}_${data.name.replace(/[^a-zA-Z0-9]/g, '_').substring(0, 40)}.csv`;
        fs.writeFileSync(path.join(OUT, 'csv', csvName), '\uFEFF' + csvContent);
        fs.writeFileSync(path.join(OUT, 'json', `${mod}_${data.chartId || id}.json`), JSON.stringify(data, null, 2));
        apiOk++;
        apiTotal++;
      } catch (e) {
        console.log(`   ✗ [API] "${name}": ${e.message?.substring(0, 60)}`);
      }
    }

    // Actualizar summary con nuevos charts obtenidos
    const withDataNow = Object.values(allData[mod]).filter(c => c && c.rowCount > 0).length;
    if (summary.modules[mod]) {
      summary.modules[mod].chartsWithData = withDataNow;
      summary.modules[mod].chartsTotal = Math.max(summary.modules[mod].chartsTotal || 0, Object.keys(allData[mod]).length);
    } else {
      summary.modules[mod] = { chartsTotal: Object.keys(allData[mod]).length, chartsWithData: withDataNow, dashboardUUID: modInfo.dashboardUUID };
    }
  }
  if (apiTotal > 0) console.log(`   Re-fetched ${apiTotal} charts adicionales\n`);

  // 4. Guardar resumen (antes de generar dashboard para que tenga fechas actualizadas)
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));

  // 5. Generar dashboard HTML
  console.log('\n📊  Generando dashboard...');
  const genResult = spawnSync(process.execPath, [path.join(__dirname, 'generar_dashboard.js')], {
    stdio: 'inherit', cwd: __dirname
  });
  if (genResult.status !== 0) console.log('   ⚠  Dashboard: ver errores arriba');

  // 6. Mostrar resumen final
  console.log(`\n${'═'.repeat(60)}`);
  console.log('  RESUMEN FINAL');
  console.log(`${'═'.repeat(60)}`);
  for (const [mod, info] of Object.entries(summary.modules)) {
    if (info.chartsWithData > 0) {
      console.log(`  ✓ ${mod.padEnd(12)} ${info.chartsWithData} charts con datos (de ${info.chartsTotal} total)`);
    } else {
      console.log(`  ○ ${mod.padEnd(12)} 0 charts con datos (${info.note || info.chartsTotal + ' charts sin filas'})`);
    }
  }
  console.log(`\n  📁 Archivos en: ${OUT}`);
  console.log(`  🌐 Reporte:     ${path.join(OUT, 'reporte.html')}`);
  console.log(`  📊 CSV:         ${path.join(OUT, 'csv\\')}`);
  console.log(`${'═'.repeat(60)}\n`);

})().catch(err => {
  console.error('\n💥  Error fatal:', err.message);
  process.exit(1);
});
