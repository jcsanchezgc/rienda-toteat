const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const dataDir        = 'C:\\toteat_scraper\\data';
const screenshotsDir = 'C:\\toteat_scraper\\screenshots';
const STATE_FILE     = 'C:\\toteat_scraper\\session_state.json';
const TARGET_RESTAURANT = 'Rienda Suelta MUT';

fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(screenshotsDir, { recursive: true });

const SALES_TABS = [
  { name: 'resumen_ventas',      label: 'Resumen Ventas'          },
  { name: 'venta_historica',     label: 'Venta Histórica'         },
  { name: 'venta_por_categoria', label: 'Venta por Categoría'     },
  { name: 'venta_por_productos', label: 'Venta por Productos'     },
  { name: 'venta_por_extras',    label: 'Venta por Extras'        },
  { name: 'turnos_sectores',     label: 'Turnos, Sectores y Mesas'},
  { name: 'delivery',            label: 'Delivery'                },
  { name: 'app_totem',           label: 'App/Tótem'               },
];

function log(msg) { console.log(`  ${msg}`); }
async function waitMs(page, ms) { await page.waitForTimeout(ms); }

// ── Switch restaurant at APP level (Toteat header) ────────────────────────────

async function switchAppRestaurant(page, targetName) {
  console.log(`\nCambiando restaurante a "${targetName}" en el header de Toteat...`);

  // Take screenshot to see current state
  await page.screenshot({ path: path.join(screenshotsDir, 'before_restaurant_switch.png') });

  // Check if already on the right restaurant
  const bodyText = await page.innerText('body').catch(() => '');
  if (bodyText.includes(targetName) && !bodyText.includes('Gaucha') && !bodyText.includes('Republica')) {
    // Already on Rienda Suelta MUT — but still click to force a fresh selection
    log(`Header shows "${targetName}" — clicking to confirm/refresh selection`);
  }

  // The restaurant name appears in the TOP CENTER of the Toteat header bar.
  // Strategy: find the clickable element in the header that shows a restaurant name.
  const headerSelectors = [
    // Direct text match for any restaurant name in the header
    `header >> text=/Rienda|Gaucha|República|Republica/i`,
    // The Toteat logo + restaurant name area
    `[class*="header"] >> text=/Rienda|Gaucha|República|Republica/i`,
    `[class*="toolbar"] >> text=/Rienda|Gaucha|República|Republica/i`,
    `[class*="topbar"] >> text=/Rienda|Gaucha|República|Republica/i`,
    `[class*="navbar"] >> text=/Rienda|Gaucha|República|Republica/i`,
    // Generic: any clickable text in top area that isn't a button or nav icon
    `nav >> text=/Rienda|Gaucha|República|Republica/i`,
  ];

  let clicked = false;
  for (const sel of headerSelectors) {
    try {
      const el = page.locator(sel).first();
      if (await el.isVisible({ timeout: 2000 }).catch(() => false)) {
        await el.click();
        log(`Clicked header element: ${sel}`);
        await waitMs(page, 1500);
        clicked = true;
        break;
      }
    } catch (e) {}
  }

  // If those failed, try clicking on the center-top area of the page by coordinates
  if (!clicked) {
    log('Trying coordinate click on header center...');
    try {
      const viewport = page.viewportSize();
      const centerX = viewport ? viewport.width / 2 : 700;
      await page.mouse.click(centerX, 20); // top center of page
      await waitMs(page, 1500);
      clicked = true;
    } catch (e) {
      log(`Coordinate click failed: ${e.message.slice(0, 60)}`);
    }
  }

  await page.screenshot({ path: path.join(screenshotsDir, 'after_header_click.png') });
  log('Screenshot saved: after_header_click.png');

  // Now look for a restaurant picker dropdown / modal that opened
  const restaurantListSelectors = [
    `text="${targetName}"`,
    `text=/Rienda Suelta/i`,
    `[class*="restaurant"] >> text=/Rienda/i`,
    `[class*="modal"] >> text=/Rienda/i`,
    `[class*="dropdown"] >> text=/Rienda/i`,
    `[class*="menu"] >> text=/Rienda/i`,
    `li >> text=/Rienda Suelta/i`,
  ];

  for (const sel of restaurantListSelectors) {
    try {
      const opt = page.locator(sel).first();
      if (await opt.isVisible({ timeout: 3000 }).catch(() => false)) {
        await opt.click();
        log(`Selected "${targetName}" from picker`);
        await waitMs(page, 3000); // wait for page reload after restaurant switch
        await page.screenshot({ path: path.join(screenshotsDir, 'after_restaurant_switch.png') });
        log('Screenshot: after_restaurant_switch.png');
        return true;
      }
    } catch (e) {}
  }

  // Screenshot to see what happened
  await page.screenshot({ path: path.join(screenshotsDir, 'restaurant_picker_state.png') });
  log('Restaurant picker screenshot: restaurant_picker_state.png');
  log(`Could not find "${targetName}" in picker — check screenshots`);
  return false;
}

// ── Intercept analytics iframe and inject restaurant filter in URL ─────────────

async function installRestaurantRouteFilter(page, restaurantName) {
  const encoded = encodeURIComponent(restaurantName);
  await page.route('**/analytics.toteat.com/**', async (route) => {
    const url = route.request().url();
    // Only modify the initial HTML page load, not API/JSON sub-requests
    if (url.includes('/embedded/') && !url.includes('/api/')) {
      const separator = url.includes('?') ? '&' : '?';
      // Try the parameter names Metabase typically uses for filter slugs
      const newUrl = `${url}${separator}Restaurante=${encoded}`;
      console.log(`  [route] Injecting filter: ${newUrl.slice(0, 120)}`);
      await route.continue({ url: newUrl }).catch(() => route.continue());
    } else {
      await route.continue();
    }
  });
}

// ── Get analytics iframe ──────────────────────────────────────────────────────

async function getAnalyticsFrame(page, waitSecs = 30) {
  const end = Date.now() + waitSecs * 1000;
  while (Date.now() < end) {
    for (const f of page.frames()) {
      if (f.url().includes('analytics.toteat.com') || f.url().includes('embedded')) {
        log(`iframe: ${f.url().slice(0, 90)}`);
        return f;
      }
    }
    await waitMs(page, 800);
  }
  return null;
}

// ── Click a sub-tab ───────────────────────────────────────────────────────────

async function clickTab(frame, label) {
  for (const sel of [
    `[role="tab"]:has-text("${label}")`,
    `a:has-text("${label}")`,
    `span:has-text("${label}")`,
    `[class*="tab"]:has-text("${label}")`,
  ]) {
    try {
      const tab = frame.locator(sel).first();
      if (await tab.isVisible({ timeout: 1500 }).catch(() => false)) {
        await tab.click();
        log(`Clicked tab: "${label}"`);
        await waitMs(frame, 4000);
        return true;
      }
    } catch (e) {}
  }
  log(`Tab not found: "${label}"`);
  return false;
}

// ── Capture data from the analytics iframe ────────────────────────────────────

async function captureFrame(frame, page, name) {
  // Wait for content to settle
  await waitMs(frame, 2000);

  const text = await frame.innerText('body').catch(e => `Error: ${e.message}`);

  let tables = '';
  try {
    const rows = await frame.$$('tr');
    if (rows.length > 0) {
      tables = `--- ${rows.length} rows ---\n`;
      for (const row of rows) {
        try { tables += (await row.innerText()).replace(/\n/g, '\t') + '\n'; } catch (e) {}
      }
    }
  } catch (e) {}

  fs.writeFileSync(path.join(dataDir, `${name}_text.txt`), text, 'utf8');
  fs.writeFileSync(path.join(dataDir, `${name}_tables.txt`), tables || '(no tables)', 'utf8');
  await page.screenshot({ path: path.join(screenshotsDir, `${name}.png`), fullPage: true });

  // Verify restaurant in captured data
  const hasTarget = text.includes(TARGET_RESTAURANT);
  const hasWrong  = text.includes('Gaucha') || text.includes('Republica');
  const restaurant = hasTarget ? `✓ ${TARGET_RESTAURANT}` : hasWrong ? '✗ República Gaucha' : '? (sin filtro)';

  log(`[${name}] ${text.length} chars | ${tables.length} table chars | Restaurante: ${restaurant}`);
  return { textChars: text.length, tableChars: tables.length, restaurant };
}

// ── Main ──────────────────────────────────────────────────────────────────────

(async () => {
  console.log('Launching browser...');
  const browser = await chromium.launch({ headless: false, args: ['--start-maximized'] });

  const hasSession = fs.existsSync(STATE_FILE);
  const contextOptions = { viewport: null };
  if (hasSession) {
    contextOptions.storageState = STATE_FILE;
    console.log(`Session reuse: ${STATE_FILE}`);
  }

  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();

  // ── Login ──────────────────────────────────────────────────────────────────
  console.log('Navigating to Toteat...');
  await page.goto('https://res8.toteat.com', { waitUntil: 'domcontentloaded', timeout: 30000 });

  let loggedIn = !page.url().includes('login');
  if (!loggedIn) {
    console.log('\n======================================================');
    console.log('LOGIN REQUERIDO — Tienes 3 minutos');
    console.log('======================================================\n');
    const start = Date.now();
    while (Date.now() - start < 180000) {
      if (!page.url().includes('login')) { loggedIn = true; break; }
      const s = Math.round((Date.now() - start) / 1000);
      if (s % 15 === 0) process.stdout.write(`  Esperando login... ${s}s\r`);
      await waitMs(page, 1000);
    }
  } else {
    console.log(`Sesión activa: ${page.url()}`);
  }

  if (loggedIn) {
    await context.storageState({ path: STATE_FILE });
    console.log(`Sesión guardada.`);
  }

  await waitMs(page, 3000);

  // ── Install route filter BEFORE navigating to reports ─────────────────────
  console.log('\nInstalando filtro de ruta para inyectar restaurante en iframe...');
  await installRestaurantRouteFilter(page, TARGET_RESTAURANT);

  // ── Navigate to sales reports ──────────────────────────────────────────────
  console.log('\n' + '═'.repeat(60));
  console.log('REPORTES DE VENTAS');
  console.log('═'.repeat(60));

  await page.goto('https://res8.toteat.com/#/reportes/sales', {
    waitUntil: 'domcontentloaded', timeout: 30000,
  });
  log(`URL: ${page.url()}`);

  log('Esperando iframe de analytics (30s)...');
  await waitMs(page, 3000);
  const salesFrame = await getAnalyticsFrame(page, 30);

  const summary = {
    timestamp: new Date().toISOString(),
    restaurant: TARGET_RESTAURANT,
    routeFilterInstalled: true,
    sessionReused: hasSession,
    modules: [],
  };

  if (salesFrame) {
    await waitMs(salesFrame, 4000); // let data load

    // Verify which restaurant the analytics iframe shows
    const iframeBody = await salesFrame.innerText('body').catch(() => '');
    const iframeRestaurant = iframeBody.includes(TARGET_RESTAURANT)
      ? TARGET_RESTAURANT
      : iframeBody.includes('Gaucha') ? 'República Gaucha' : 'desconocido';
    console.log(`\n  Restaurante en analytics iframe: ${iframeRestaurant}`);

    if (iframeRestaurant !== TARGET_RESTAURANT) {
      console.log(`  AVISO: El iframe todavía muestra "${iframeRestaurant}"`);
      console.log(`  Verifica restaurant_picker_state.png y after_restaurant_switch.png`);
    }

    // Capture default tab (Resumen Ventas)
    log('\nCapturando: Resumen Ventas');
    const d0 = await captureFrame(salesFrame, page, 'resumen_ventas');
    summary.modules.push({ module: 'resumen_ventas', ...d0 });

    // Navigate through remaining tabs
    for (const tab of SALES_TABS.slice(1)) {
      console.log(`\n  → ${tab.label}`);
      const clicked = await clickTab(salesFrame, tab.label);
      if (clicked) {
        const data = await captureFrame(salesFrame, page, tab.name);
        summary.modules.push({ module: tab.name, ...data });
      } else {
        summary.modules.push({ module: tab.name, error: 'tab not found' });
      }
    }
  } else {
    log('ERROR: No se encontró el iframe de analytics');
    await page.screenshot({ path: path.join(screenshotsDir, 'error_no_iframe.png') });
    summary.modules.push({ module: 'sales', error: 'iframe not found' });
  }

  // ── Summary ────────────────────────────────────────────────────────────────
  const summaryFile = 'C:\\toteat_scraper\\summary.json';
  fs.writeFileSync(summaryFile, JSON.stringify(summary, null, 2), 'utf8');

  console.log('\n' + '═'.repeat(60));
  console.log('RESULTADOS');
  console.log('═'.repeat(60));
  for (const m of summary.modules) {
    const ok = !m.error ? '✓' : '✗';
    console.log(`  ${ok} ${(m.module || '').padEnd(22)} ${m.textChars || 0} chars  ${m.restaurant || m.error || ''}`);
  }
  console.log(`\nResumen: ${summaryFile}`);
  console.log('Screenshots en: C:\\toteat_scraper\\screenshots\\');

  await waitMs(page, 5000);
  await browser.close();
  console.log('Listo.');
})();
