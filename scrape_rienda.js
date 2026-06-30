/**
 * scrape_rienda.js
 * Uso: node scrape_rienda.js [--from YYYY-MM-DD] [--to YYYY-MM-DD]
 * Defecto: últimos 7 días.
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

// ── CLI args ──────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
function getArg(name) {
  const i = args.indexOf(name);
  return i !== -1 ? args[i + 1] : null;
}
function dateOnly(d) { return d.toISOString().slice(0, 10); }

const today  = new Date();
const to7ago = new Date(today); to7ago.setDate(today.getDate() - 7);

const FROM_DATE  = getArg('--from')  || dateOnly(to7ago);
const TO_DATE    = getArg('--to')    || dateOnly(today);
const COMPS_ARG  = getArg('--comps') || 'prev,month'; // defaults: prev + month
const AUTO_MODE  = args.includes('--auto');  // no espera login, no abre browser visible

// Duración en días del período seleccionado
const msDay    = 86400000;
const fromMs   = new Date(FROM_DATE).getTime();
const toMs     = new Date(TO_DATE).getTime();
const duration = Math.max(1, Math.round((toMs - fromMs) / msDay));

// Períodos de comparación
function shiftDays(dateStr, days) {
  const d = new Date(dateStr);
  d.setDate(d.getDate() + days);
  return dateOnly(d);
}
function shiftMonths(dateStr, months) {
  const d = new Date(dateStr);
  d.setMonth(d.getMonth() + months);
  return dateOnly(d);
}

const ALL_COMP_PERIODS = {
  prev:  { from: shiftDays(FROM_DATE, -duration),  to: shiftDays(TO_DATE, -duration),  label: 'Período anterior' },
  month: { from: shiftMonths(FROM_DATE, -1),        to: shiftMonths(TO_DATE, -1),        label: 'Mes anterior'     },
  year:  { from: shiftMonths(FROM_DATE, -12),       to: shiftMonths(TO_DATE, -12),       label: 'Año anterior'     },
};
const selectedComps = COMPS_ARG.split(',').map(s => s.trim()).filter(Boolean);
const COMP_PERIODS = Object.fromEntries(
  Object.entries(ALL_COMP_PERIODS).filter(([k]) => selectedComps.includes(k))
);

// ── Paths ─────────────────────────────────────────────────────────────────────
const STATE_FILE = 'C:\\toteat_scraper\\session_state.json';
const DATA_DIR   = 'C:\\toteat_scraper\\data_rienda';
const SHOTS_DIR  = 'C:\\toteat_scraper\\screenshots_rienda';
const TARGET     = 'Rienda Suelta MUT';
const LOGGED_USER = '4938568429207552';

fs.mkdirSync(DATA_DIR,  { recursive: true });
fs.mkdirSync(SHOTS_DIR, { recursive: true });

const SALES_TABS = [
  { name: 'resumen_ventas',      label: 'Resumen Ventas'           },
  { name: 'venta_historica',     label: 'Venta Histórica'          },
  { name: 'venta_por_categoria', label: 'Venta por Categoría'      },
  { name: 'venta_por_productos', label: 'Venta por Productos'      },
  { name: 'venta_por_extras',    label: 'Venta por Extras'         },
  { name: 'turnos_sectores',     label: 'Turnos, Sectores y Mesas' },
  { name: 'delivery',            label: 'Delivery'                 },
  { name: 'app_totem',           label: 'App/Tótem'                },
];

// ── State ─────────────────────────────────────────────────────────────────────
const chartResponses = [];
let capturedAuth = null;   // { cookie, 'x-guesttoken', 'x-csrftoken' }

// ── Filter + date injector ────────────────────────────────────────────────────
function buildModifiedBody(body, fromDate, toDate) {
  const restaurantFilter = { col: 'restaurant_name', op: 'IN', val: [TARGET] };
  const timeRange = `${fromDate} : ${toDate}`;

  if (Array.isArray(body.queries)) {
    for (const q of body.queries) {
      // Restaurant filter
      if (Array.isArray(q.filters)) {
        q.filters = q.filters.filter(x => x.col !== 'restaurant_name');
        q.filters.push(restaurantFilter);
      }
      if (!q.extra_form_data) q.extra_form_data = {};
      const efd = q.extra_form_data;
      if (!Array.isArray(efd.filters)) efd.filters = [];
      efd.filters = efd.filters.filter(x => x.col !== 'restaurant_name');
      efd.filters.push(restaurantFilter);

      // Date range — inject in all Superset time range fields
      q.time_range                = timeRange;
      q.applied_time_extras       = { __time_range: timeRange };
      efd.time_range              = timeRange;
    }
  }

  if (body.form_data) {
    const fd = body.form_data;
    if (Array.isArray(fd.extra_filters))
      fd.extra_filters = fd.extra_filters.filter(x => x.col !== 'restaurant_name');
    if (!fd.extra_form_data) fd.extra_form_data = {};
    const fefd = fd.extra_form_data;
    if (!Array.isArray(fefd.filters)) fefd.filters = [];
    fefd.filters = fefd.filters.filter(x => x.col !== 'restaurant_name');
    fefd.filters.push(restaurantFilter);
    fd.time_range      = timeRange;
    fefd.time_range    = timeRange;
  }

  body.force = true;
  return body;
}

// ── Route interceptor ─────────────────────────────────────────────────────────
async function installInterceptor(page, fromDate, toDate, store) {
  // STEP 1: Intercept requests — capture auth + inject dates/restaurant filter
  await page.route('**/analytics.toteat.com/api/v1/chart/data**', async (route) => {
    const req = route.request();
    if (req.method() !== 'POST') { await route.continue(); return; }

    // Capture auth headers once
    if (!capturedAuth) {
      const h = req.headers();
      if (h['x-guesttoken']) {
        capturedAuth = {
          'cookie':        h['cookie']        || '',
          'x-guesttoken':  h['x-guesttoken']  || '',
          'x-csrftoken':   h['x-csrftoken']   || '',
          'origin':        'https://analytics.toteat.com',
          'referer':       `https://analytics.toteat.com/embedded/190bf31e-57c3-48f0-b607-c18b0fbfbcc9?uiConfig=0&logged_user=${LOGGED_USER}`,
        };
        console.log('  [auth] Headers capturados OK');
      }
    }

    let body;
    try { body = JSON.parse(req.postData() || '{}'); }
    catch { await route.continue(); return; }

    // Inject modified body (dates + restaurant filter) and let browser handle response
    const modified = JSON.stringify(buildModifiedBody(body, fromDate, toDate));
    await route.continue({ postData: modified });
  });

  // STEP 2: Capture responses via event listener — fires regardless of route.continue/fulfill
  page.on('response', async (response) => {
    try {
      if (!response.url().includes('/api/v1/chart/data')) return;
      if (response.request().method() !== 'POST') return;
      if (!response.ok()) return;

      const json = await response.json().catch(() => null);
      if (!json?.result) return;

      for (const r of json.result) {
        if (!r || !r.colnames) continue;
        const tag = r.status === 'success' ? `${r.rowcount} rows` : `ERR: ${r.error || r.status}`;
        console.log(`  [chart] ${(r.colnames).join(', ').slice(0, 60)} — ${tag}`);
        const reqBody = JSON.parse(response.request().postData() || '{}');
        store.push({
          colnames: r.colnames, data: r.data, rowcount: r.rowcount,
          query: r.query, status: r.status, error: r.error,
          requestColumns: reqBody.queries?.[0]?.columns,
          requestMetrics: reqBody.queries?.[0]?.metrics,
        });
      }
    } catch {}
  });
}

// ── Direct API call for KPI comparison ───────────────────────────────────────
async function fetchKPIs(context, fromDate, toDate, label) {
  if (!capturedAuth) {
    console.log(`  [comp] Sin auth capturada, saltando ${label}`);
    return null;
  }
  const timeRange = `${fromDate} : ${toDate}`;
  console.log(`  [comp] Fetching ${label} (${timeRange})...`);

  const body = {
    datasource: { id: 128, type: 'table' },
    force: true,
    queries: [{
      granularity: 'order_date',
      time_range: timeRange,
      applied_time_extras: { __time_range: timeRange },
      filters: [{ col: 'restaurant_name', op: 'IN', val: [TARGET] }],
      extras: { having: '', where: '' },
      extra_form_data: {
        filters:    [{ col: 'restaurant_name', op: 'IN', val: [TARGET] }],
        time_range: timeRange,
      },
      columns: [],
      metrics: [
        { expressionType: 'SIMPLE', column: { column_name: 'gross' },     aggregate: 'SUM',            label: 'Venta Bruta',    hasCustomLabel: true, optionName: 'cmp_vb'  },
        { expressionType: 'SIMPLE', column: { column_name: 'net' },       aggregate: 'SUM',            label: 'Venta Neta',     hasCustomLabel: true, optionName: 'cmp_vn'  },
        { expressionType: 'SIMPLE', column: { column_name: 'net' },       aggregate: 'AVG',            label: 'Ticket Prom',    hasCustomLabel: true, optionName: 'cmp_tp'  },
        { expressionType: 'SIMPLE', column: { column_name: 'legacy_id' }, aggregate: 'COUNT_DISTINCT', label: 'Ordenes',        hasCustomLabel: true, optionName: 'cmp_ord' },
        { expressionType: 'SIMPLE', column: { column_name: 'tax' },       aggregate: 'SUM',            label: 'Tax',            hasCustomLabel: true, optionName: 'cmp_tax' },
      ],
      orderby: [], annotation_layers: [], row_limit: 5, series_limit: 0, order_desc: true,
      url_params: { logged_user: LOGGED_USER, uiConfig: '0' },
      custom_params: {}, custom_form_data: {},
    }],
    result_format: 'json', result_type: 'full',
  };

  try {
    const headers = {
      ...capturedAuth,
      'accept': 'application/json',
      'content-type': 'application/json',
    };
    const resp = await context.request.post('https://analytics.toteat.com/api/v1/chart/data', {
      headers,
      data: JSON.stringify(body),
    });
    const json = await resp.json();
    const r = json?.result?.[0];
    if (r?.status === 'success' && r.data?.length) {
      console.log(`  [comp] ${label}: Venta Neta ${r.data[0]['Venta Neta']?.toLocaleString('es-CL')}`);
      return { label, fromDate, toDate, data: r.data[0], status: 'success' };
    }
    console.log(`  [comp] ${label}: sin datos o error`);
    return { label, fromDate, toDate, data: null, status: r?.status || 'empty' };
  } catch (e) {
    console.log(`  [comp] ${label} ERROR: ${e.message.slice(0, 80)}`);
    return { label, fromDate, toDate, data: null, status: 'error', error: e.message };
  }
}

// ── Direct API: costo por producto ───────────────────────────────────────────
async function fetchProductCosts(context, fromDate, toDate) {
  if (!capturedAuth) {
    console.log('  [costos] Sin auth capturada, saltando');
    return [];
  }
  const timeRange = `${fromDate} : ${toDate}`;
  console.log(`  [costos] Consultando costo por producto (${timeRange})...`);

  // Column objects matching exact format captured from Toteat's own chart requests
  const COL_QTY  = { advanced_data_type: null, certification_details: null, certified_by: null, column_name: 'product_quantity', description: null, expression: null, filterable: true, groupby: true, id: 1082, is_certified: false, is_dttm: false, python_date_format: null, type: 'DOUBLE', type_generic: 0, verbose_name: 'Cantidad Producto', warning_markdown: null };
  const COL_NET  = { advanced_data_type: null, certification_details: null, certified_by: null, column_name: 'net',              description: null, expression: null, filterable: true, groupby: true, id: 1073, is_certified: false, is_dttm: false, python_date_format: null, type: 'DOUBLE', type_generic: 0, verbose_name: 'Venta Neta',       warning_markdown: null };
  const COL_VB   = { advanced_data_type: null, certification_details: null, certified_by: null, column_name: 'gross_minus_discount', description: null, expression: null, filterable: true, groupby: true, id: 1067, is_certified: false, is_dttm: false, python_date_format: null, type: 'DOUBLE', type_generic: 0, verbose_name: 'Venta Bruta sin Descuentos', warning_markdown: null };
  const COL_COST = { advanced_data_type: null, certification_details: null, certified_by: null, column_name: 'cost',             description: null, expression: null, filterable: true, groupby: true, id: 2016, is_certified: false, is_dttm: false, python_date_format: null, type: 'DOUBLE', type_generic: 0, verbose_name: 'Costo',             warning_markdown: null };

  const body = {
    datasource: { id: 128, type: 'table' },
    force: true,
    queries: [{
      granularity: 'order_date',
      time_range: timeRange,
      applied_time_extras: { __time_range: timeRange },
      filters: [{ col: 'restaurant_name', op: 'IN', val: [TARGET] }],
      extras: { having: '', where: '' },
      extra_form_data: {
        filters:    [{ col: 'restaurant_name', op: 'IN', val: [TARGET] }],
        time_range: timeRange,
      },
      columns: ['product_name', 'restaurant_name'],
      metrics: [
        { aggregate: 'SUM', column: COL_QTY,  datasourceWarning: false, expressionType: 'SIMPLE', hasCustomLabel: true, label: 'Cantidad',   optionName: 'metric_8zecl8foabn_6jd0rzyrwsn', sqlExpression: null },
        { aggregate: 'SUM', column: COL_NET,  datasourceWarning: false, expressionType: 'SIMPLE', hasCustomLabel: true, label: 'Venta Neta', optionName: 'metric_1o313ulxvhp_ckusoqdqk78', sqlExpression: null },
        { aggregate: 'SUM', column: COL_VB,   datasourceWarning: false, expressionType: 'SIMPLE', hasCustomLabel: true, label: 'Venta Bruta sin Descuentos', optionName: 'metric_dxwjhu2bzc_cqyj3fz4o7g', sqlExpression: null },
        { aggregate: 'SUM', column: COL_COST, datasourceWarning: false, expressionType: 'SIMPLE', hasCustomLabel: true, label: 'Costo Total', optionName: 'metric_3qpuozxsljg_04vdlnoxlhno', sqlExpression: null },
      ],
      orderby: [[{ aggregate: 'SUM', column: COL_NET, datasourceWarning: false, expressionType: 'SIMPLE', hasCustomLabel: true, label: 'Venta Neta', optionName: 'metric_1o313ulxvhp_ckusoqdqk78', sqlExpression: null }, false]],
      row_limit: 1000,
      series_limit: 0,
      order_desc: true,
      url_params: { logged_user: LOGGED_USER, uiConfig: '0' },
      custom_params: {}, custom_form_data: {},
    }],
    result_format: 'json', result_type: 'full',
  };

  try {
    const headers = { ...capturedAuth, 'accept': 'application/json', 'content-type': 'application/json' };
    const resp = await context.request.post('https://analytics.toteat.com/api/v1/chart/data', { headers, data: JSON.stringify(body) });
    const json = await resp.json();
    console.log(`  [costos] HTTP ${resp.status()} | keys: ${Object.keys(json||{}).join(', ')}`);
    const r = json?.result?.[0];
    if (r) console.log(`  [costos] result[0]: status=${r.status} rowcount=${r.rowcount} error=${r.error||''} query=${(r.query||'').slice(0,120)}`);
    else console.log('  [costos] json:', JSON.stringify(json).slice(0, 300));
    if (r?.status === 'success' && r.data?.length) {
      console.log(`  [costos] OK — ${r.data.length} productos con costo`);
      return r.data;
    }
    console.log(`  [costos] Sin datos o error: ${r?.status} ${r?.error || ''}`);
    return [];
  } catch (e) {
    console.log(`  [costos] ERROR: ${e.message.slice(0, 100)}`);
    return [];
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────
async function getFrame(page, secs = 40) {
  const end = Date.now() + secs * 1000;
  while (Date.now() < end) {
    for (const f of page.frames()) {
      const u = f.url();
      if (u.includes('analytics.toteat.com') && u.includes('embedded')) {
        console.log(`  iframe: ${u.slice(0, 80)}`);
        return f;
      }
    }
    await page.waitForTimeout(600);
  }
  return null;
}

async function clickTab(frame, label) {
  for (const sel of [
    `[role="tab"]:has-text("${label}")`,
    `a:has-text("${label}")`,
    `span:has-text("${label}")`,
    `[class*="tab"]:has-text("${label}")`,
  ]) {
    try {
      const el = frame.locator(sel).first();
      if (await el.isVisible({ timeout: 1500 }).catch(() => false)) {
        await el.click(); return true;
      }
    } catch {}
  }
  return false;
}

async function captureTab(frame, page, name, waitMs = 8000) {
  const before = chartResponses.length;
  await page.waitForTimeout(waitMs);
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline && chartResponses.length === before)
    await page.waitForTimeout(500);
  await page.waitForTimeout(2000);

  const text = await frame.innerText('body').catch(e => `Error: ${e.message}`);
  fs.writeFileSync(path.join(DATA_DIR, `${name}_text.txt`), text, 'utf8');
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`), fullPage: true });

  const newCharts = chartResponses.length - before;
  const hasTarget = text.includes(TARGET);
  console.log(`  ${name}: ${text.length} chars | +${newCharts} charts | ${hasTarget ? '✓ Rienda Suelta MUT' : '?'}`);
  return { textChars: text.length, newCharts, hasTarget };
}

// ── Main ──────────────────────────────────────────────────────────────────────
(async () => {
  console.log(`\n${'═'.repeat(60)}`);
  console.log(`Rienda Suelta MUT — Scraper`);
  console.log(`Período principal: ${FROM_DATE} → ${TO_DATE} (${duration} días)`);
  const compLabels = Object.values(COMP_PERIODS).map(p => p.label).join(', ') || 'ninguna';
  console.log(`Comparación: ${compLabels}`);
  console.log(`${'═'.repeat(60)}\n`);

  const hasSession = fs.existsSync(STATE_FILE);

  if (AUTO_MODE && !hasSession) {
    console.log('ERROR: Modo automatico requiere sesion guardada. Ejecuta el scraper manualmente primero para iniciar sesion.');
    process.exit(2);
  }

  const browser = await chromium.launch({
    headless: AUTO_MODE,
    args: AUTO_MODE ? [] : ['--start-maximized'],
  });
  const context = await browser.newContext({
    viewport: null,
    storageState: hasSession ? STATE_FILE : undefined,
  });
  const page = await context.newPage();

  // Login check
  console.log('Abriendo Toteat...');
  await page.goto('https://res8.toteat.com', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2000);

  const isLoginPage = () => {
    const u = page.url();
    return u.includes('login') || u.includes('auth') || u.includes('signin') || u === 'https://res8.toteat.com/';
  };

  if (isLoginPage()) {
    if (AUTO_MODE) {
      console.log('ERROR: Sesion expirada. Abre el dashboard manualmente y presiona "Actualizar" para renovar la sesion.');
      await browser.close();
      process.exit(2);
    }

    console.log('\n' + '═'.repeat(60));
    console.log('  ⚠  ACCION REQUERIDA: INICIA SESION EN EL BROWSER');
    console.log('  El browser se abrió en Toteat. Haz login ahora.');
    console.log('  El scraper continuará solo cuando detecte que entraste.');
    console.log('  Tienes hasta 5 minutos.');
    console.log('═'.repeat(60) + '\n');

    const deadline = Date.now() + 300000; // 5 minutos
    let logged = false;
    while (Date.now() < deadline) {
      await page.waitForTimeout(1500);
      if (!isLoginPage()) {
        logged = true;
        console.log('  ✓ Login detectado — esperando que cargue el dashboard...');
        await page.waitForTimeout(4000);
        break;
      }
      const remaining = Math.ceil((deadline - Date.now()) / 60000);
      process.stdout.write(`\r  Esperando login... ${remaining} min restantes   `);
    }
    if (!logged) {
      console.log('\n✗ Tiempo agotado sin detectar login. Abortando.');
      await browser.close(); process.exit(1);
    }
    await context.storageState({ path: STATE_FILE });
    console.log('  Sesion guardada en session_state.json\n');
  } else {
    console.log(`  Sesion activa: ${page.url()}`);
  }

  // ── Install interceptor BEFORE navigating ──────────────────────────────────
  console.log(`\nInstalando interceptor (${FROM_DATE} → ${TO_DATE}, restaurante: ${TARGET})...`);
  await installInterceptor(page, FROM_DATE, TO_DATE, chartResponses);

  // ── Navigate to sales reports ──────────────────────────────────────────────
  console.log('\nNavegando a /reportes/sales...');
  await page.goto('https://res8.toteat.com/#/reportes/sales', { waitUntil: 'domcontentloaded', timeout: 30000 });

  console.log('Esperando iframe de analytics...');
  const frame = await getFrame(page, 40);
  const summary = { timestamp: new Date().toISOString(), fromDate: FROM_DATE, toDate: TO_DATE, modules: [] };

  if (!frame) {
    console.log('ERROR: iframe no encontrado');
    await page.screenshot({ path: path.join(SHOTS_DIR, 'error_no_iframe.png') });
  } else {
    // ── Navigate all tabs ────────────────────────────────────────────────────
    console.log('\n→ Resumen Ventas');
    summary.modules.push({ module: 'resumen_ventas', ...await captureTab(frame, page, 'resumen_ventas', 10000) });

    for (const tab of SALES_TABS.slice(1)) {
      console.log(`\n→ ${tab.label}`);
      const clicked = await clickTab(frame, tab.label);
      if (clicked) {
        summary.modules.push({ module: tab.name, ...await captureTab(frame, page, tab.name, 5000) });
      } else {
        console.log(`  Tab no encontrado: "${tab.label}"`);
        summary.modules.push({ module: tab.name, error: 'tab not found' });
      }
    }
  }

  // ── Fetch comparison data ─────────────────────────────────────────────────
  console.log('\n' + '─'.repeat(60));
  console.log('Capturando datos de comparación...');
  const comparison = {};
  for (const [key, p] of Object.entries(COMP_PERIODS)) {
    comparison[key] = await fetchKPIs(context, p.from, p.to, p.label);
    await page.waitForTimeout(1000);
  }

  // ── Fetch per-product cost ────────────────────────────────────────────────
  console.log('\n' + '─'.repeat(60));
  console.log('Capturando costo por producto...');
  const productCosts = await fetchProductCosts(context, FROM_DATE, TO_DATE);
  await page.waitForTimeout(500);

  // ── Save ──────────────────────────────────────────────────────────────────
  const CACHE_DIR  = 'C:\\toteat_scraper\\cache';
  const cacheKey   = `${FROM_DATE}_${TO_DATE}`;
  fs.mkdirSync(CACHE_DIR, { recursive: true });

  const config = {
    fromDate: FROM_DATE, toDate: TO_DATE, duration,
    generatedAt: new Date().toISOString(),
    compPeriods: COMP_PERIODS,
  };

  console.log('\n' + '═'.repeat(60));
  console.log('RESULTADOS');
  console.log('═'.repeat(60));
  console.log(`Período: ${FROM_DATE} → ${TO_DATE}`);
  console.log(`Gráficos capturados: ${chartResponses.length}`);
  for (const m of summary.modules) {
    const ok = m.error ? '✗' : '✓';
    console.log(`  ${ok} ${(m.module || '').padEnd(22)} ${m.textChars || 0} chars | ${m.newCharts || 0} charts`);
  }

  // Diagnóstico de inyección de fechas — muestra si el SQL capturado refleja las fechas pedidas
  const sampleChart = chartResponses.find(c => c.query && c.query.includes(FROM_DATE));
  if (sampleChart) {
    console.log(`\n✓ Inyección de fechas OK — SQL contiene ${FROM_DATE}`);
  } else if (chartResponses.length > 0) {
    const anyQuery = chartResponses.find(c => c.query);
    const dateInQuery = anyQuery?.query?.match(/\d{4}-\d{2}-\d{2}/)?.[0] || '?';
    console.log(`\n⚠ Inyección de fechas: SQL usa ${dateInQuery} (pedido: ${FROM_DATE})`);
    console.log('  → Toteat puede estar ignorando el time_range inyectado');
    console.log('  → Los datos corresponden al período predeterminado del dashboard, no al pedido');
  }

  if (chartResponses.length > 0) {
    // Guardar en caché por período
    fs.writeFileSync(`${CACHE_DIR}\\${cacheKey}_charts.json`,     JSON.stringify(chartResponses, null, 2), 'utf8');
    fs.writeFileSync(`${CACHE_DIR}\\${cacheKey}_comparison.json`, JSON.stringify(comparison,     null, 2), 'utf8');
    fs.writeFileSync(`${CACHE_DIR}\\${cacheKey}_config.json`,     JSON.stringify(config,         null, 2), 'utf8');
    // También actualizar archivos planos (compatibilidad)
    fs.writeFileSync('C:\\toteat_scraper\\rienda_charts.json',       JSON.stringify(chartResponses, null, 2), 'utf8');
    fs.writeFileSync('C:\\toteat_scraper\\rienda_comparison.json',   JSON.stringify(comparison,     null, 2), 'utf8');
    fs.writeFileSync('C:\\toteat_scraper\\rienda_config.json',       JSON.stringify(config,         null, 2), 'utf8');
    if (productCosts.length) {
      fs.writeFileSync('C:\\toteat_scraper\\rienda_product_costs.json', JSON.stringify(productCosts, null, 2), 'utf8');
      console.log(`✓ Costos por producto guardados: ${productCosts.length} productos`);
    }
    console.log(`\n✓ Caché guardado: cache\\${cacheKey} (${chartResponses.length} gráficos)`);
  } else {
    console.log('\n⚠ 0 gráficos capturados — caché existente NO sobrescrito');
    console.log('  Posibles causas:');
    console.log('  1. Sesión de Toteat expirada (requiere login manual)');
    console.log('  2. iframe de analytics no cargó dentro del timeout');
    console.log('  3. Las fechas inyectadas no tienen datos en Toteat para ese período');
    process.exitCode = 1;
  }

  fs.writeFileSync('C:\\toteat_scraper\\rienda_summary.json', JSON.stringify(summary, null, 2), 'utf8');

  console.log('\nComparación:');
  for (const [k, v] of Object.entries(comparison)) {
    const vn = v?.data?.['Venta Neta'];
    console.log(`  ${v?.label || k}: ${vn ? '$' + Math.round(vn).toLocaleString('es-CL') : 'sin datos'}`);
  }

  await page.waitForTimeout(3000);
  await browser.close();
  console.log('\nListo.\n');
})().catch(err => {
  console.error('\nERROR FATAL:', err.message);
  console.error(err.stack);
  process.exit(1);
});
