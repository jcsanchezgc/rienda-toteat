const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const dataDir = 'C:\\toteat_scraper\\data';
const screenshotsDir = 'C:\\toteat_scraper\\screenshots';
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(screenshotsDir, { recursive: true });

const MODULES = [
  { url: 'https://res8.toteat.com/#/reportes/sales',     module: 'sales',     name: 'Ventas Avanzado'          },
  { url: 'https://res8.toteat.com/#/reportes/products',  module: 'products',  name: 'Mix de Productos'         },
  { url: 'https://res8.toteat.com/#/reportes/payments',  module: 'payments',  name: 'Medios de Pago'           },
  { url: 'https://res8.toteat.com/#/reportes/discounts', module: 'discounts', name: 'Descuentos/Anulaciones'   },
  { url: 'https://res8.toteat.com/#/reportes/cashclose', module: 'cashclose', name: 'Cierres de Caja'          },
  { url: 'https://res8.toteat.com/#/reportes/stock',     module: 'stock',     name: 'Stock/Bodega'             },
  { url: 'https://res8.toteat.com/#/reportes/staff',     module: 'staff',     name: 'Productividad Equipo'     },
];

// Fecha de hoy y hace 30 dias en formato MM/DD/YYYY
function getDateRange() {
  const today = new Date();
  const from = new Date(today);
  from.setDate(from.getDate() - 30);
  const fmt = (d) => `${String(d.getMonth()+1).padStart(2,'0')}/${String(d.getDate()).padStart(2,'0')}/${d.getFullYear()}`;
  return { from: fmt(from), to: fmt(today), fromISO: from.toISOString().split('T')[0], toISO: today.toISOString().split('T')[0] };
}

async function trySetDateAndSearch(page) {
  const { from, to } = getDateRange();
  console.log(`  Intentando establecer fechas: ${from} -> ${to}`);

  // Intentar varios selectores de input de fecha
  const dateInputSelectors = [
    'input[type="date"]',
    'input[placeholder*="fecha"]',
    'input[placeholder*="Fecha"]',
    'input[placeholder*="date"]',
    'input[placeholder*="Date"]',
    'input[placeholder*="DD"]',
    'input[placeholder*="MM"]',
    '.date-picker input',
    '[ng-model*="date"] input',
    '[ng-model*="Date"] input',
    '.datepicker input',
    'input.form-control[type="text"]',
  ];

  let datesSet = false;
  for (const sel of dateInputSelectors) {
    try {
      const inputs = await page.$$(sel);
      if (inputs.length >= 2) {
        await inputs[0].triple_click?.() || await inputs[0].click({ clickCount: 3 });
        await inputs[0].fill(from);
        await page.waitForTimeout(500);
        await inputs[1].triple_click?.() || await inputs[1].click({ clickCount: 3 });
        await inputs[1].fill(to);
        await page.waitForTimeout(500);
        datesSet = true;
        console.log(`  Fechas establecidas con selector: ${sel}`);
        break;
      }
    } catch (e) {}
  }

  // Buscar boton de buscar/filtrar
  const searchBtnSelectors = [
    'button[type="submit"]',
    'button:has-text("Buscar")',
    'button:has-text("Filtrar")',
    'button:has-text("Ver")',
    'button:has-text("Aplicar")',
    'button:has-text("Consultar")',
    '.btn-primary',
    'button.btn-search',
    '[ng-click*="search"]',
    '[ng-click*="buscar"]',
    '[ng-click*="filter"]',
  ];

  for (const sel of searchBtnSelectors) {
    try {
      const btn = await page.$(sel);
      if (btn) {
        const visible = await btn.isVisible();
        if (visible) {
          await btn.click();
          console.log(`  Click en boton de busqueda: ${sel}`);
          await page.waitForTimeout(3000);
          break;
        }
      }
    } catch (e) {}
  }

  return datesSet;
}

async function waitForContent(page, minChars = 500) {
  // Esperar que el body tenga mas contenido que el menu de navegacion
  for (let i = 0; i < 20; i++) {
    try {
      const text = await page.innerText('body');
      if (text.length > minChars) {
        console.log(`  Contenido cargado: ${text.length} chars (intento ${i+1})`);
        return text;
      }
    } catch (e) {}
    await page.waitForTimeout(1500);
    console.log(`  Esperando contenido... intento ${i+1}/20`);
  }
  return await page.innerText('body').catch(() => '');
}

async function takeScreenshot(page, filePath) {
  // Primero intentar screenshot de viewport (mas rapido, sin timeout de fuentes)
  try {
    await page.screenshot({ path: filePath, fullPage: false, timeout: 20000 });
    console.log(`  Screenshot viewport guardado`);
    return true;
  } catch (e) {
    console.log(`  Viewport screenshot fallo: ${e.message.split('\n')[0]}`);
  }
  // Si falla, intentar capturar solo el elemento principal
  try {
    const main = await page.$('main, .main-content, [role="main"], #content, .content, .container');
    if (main) {
      await main.screenshot({ path: filePath, timeout: 20000 });
      console.log(`  Screenshot de elemento main guardado`);
      return true;
    }
  } catch (e) {}
  console.log(`  No se pudo tomar screenshot`);
  return false;
}

async function extractAllText(page) {
  let result = '';
  // Texto principal del body
  try { result += await page.innerText('body'); } catch (e) {}
  // Tablas
  try {
    const tables = await page.$$('table, [role="grid"]');
    for (let i = 0; i < tables.length; i++) {
      try {
        const t = await tables[i].innerText();
        result += `\n\n=== TABLA ${i+1} ===\n${t}`;
      } catch (e) {}
    }
  } catch (e) {}
  return result;
}

(async () => {
  console.log('Conectando a Chrome via CDP...');
  let browser;
  try {
    browser = await chromium.connectOverCDP('http://localhost:9222');
    console.log('Conectado al Chrome!');
  } catch (err) {
    console.error('No se pudo conectar al puerto 9222:', err.message);
    process.exit(1);
  }

  const contexts = browser.contexts();
  const context = contexts[0];
  const existingPages = context.pages();
  console.log(`Tabs abiertos: ${existingPages.length}`);

  // Buscar tab de toteat o crear uno
  let page = existingPages.find(p => p.url().includes('toteat.com')) || existingPages[0];
  if (!page) page = await context.newPage();

  // Verificar sesion
  const currentUrl = page.url();
  console.log(`URL actual: ${currentUrl}`);
  if (currentUrl.includes('login') || currentUrl.includes('logintoteat')) {
    console.log('No autenticado - navega a res8.toteat.com en el Chrome abierto y loguéate');
    process.exit(1);
  }
  console.log('Sesion activa!');

  const results = [];
  const { from, to } = getDateRange();

  for (const { url, module, name } of MODULES) {
    console.log(`\n${'='.repeat(60)}`);
    console.log(`MODULO: ${name} (${module})`);
    console.log(`URL: ${url}`);

    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(2000);

      // Intentar networkidle con timeout corto
      try {
        await page.waitForLoadState('networkidle', { timeout: 15000 });
      } catch (e) {
        console.log('  networkidle timeout, continuando...');
      }

      // Ver contenido inicial
      let bodyText = await page.innerText('body').catch(() => '');
      console.log(`  Contenido inicial: ${bodyText.length} chars`);

      // Si hay poco contenido, intentar establecer fechas y buscar
      if (bodyText.length < 600) {
        await trySetDateAndSearch(page);
        // Esperar que cargue
        try {
          await page.waitForLoadState('networkidle', { timeout: 15000 });
        } catch (e) {}
        await page.waitForTimeout(3000);
      }

      // Esperar contenido real
      bodyText = await waitForContent(page, 600);

      // Scroll para cargar elementos lazy
      try {
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight / 2));
        await page.waitForTimeout(2000);
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.waitForTimeout(1000);
      } catch (e) {}

      // Extraer todo el texto
      const fullText = await extractAllText(page);

      // Guardar texto
      const textFile = path.join(dataDir, `${module}_text.txt`);
      fs.writeFileSync(textFile, fullText, 'utf8');
      console.log(`  Texto guardado: ${fullText.length} chars -> ${textFile}`);

      // Screenshot
      const screenshotFile = path.join(screenshotsDir, `${module}.png`);
      await takeScreenshot(page, screenshotFile);

      // HTML completo para analisis
      try {
        const html = await page.content();
        const htmlFile = path.join(dataDir, `${module}_page.html`);
        fs.writeFileSync(htmlFile, html, 'utf8');
        console.log(`  HTML guardado: ${html.length} chars`);
      } catch (e) {}

      results.push({ module, name, url, textLength: fullText.length, success: true });

    } catch (err) {
      console.log(`  ERROR: ${err.message.split('\n')[0]}`);
      results.push({ module, name, url, error: err.message, success: false });
    }
  }

  // Resumen
  const summary = {
    timestamp: new Date().toISOString(),
    dateRange: { from, to },
    results,
  };
  fs.writeFileSync('C:\\toteat_scraper\\summary.json', JSON.stringify(summary, null, 2));

  console.log('\n' + '='.repeat(60));
  console.log('RESUMEN FINAL:');
  for (const r of results) {
    const status = r.success ? `OK (${r.textLength} chars)` : `ERROR: ${r.error?.split('\n')[0]}`;
    console.log(`  ${r.module}: ${status}`);
  }
  console.log('Scraping completo!');
  await browser.close();
})();
