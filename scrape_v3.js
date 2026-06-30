/**
 * Toteat Scraper v3
 * - Intercepta llamadas API para capturar datos en JSON
 * - Usa page.evaluate() para extraer TODO el texto (visible e invisible)
 * - Interactua con el formulario de fechas
 * - Guarda HTML, JSON de API, y texto plano
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const dataDir = 'C:\\toteat_scraper\\data_v3';
const screenshotsDir = 'C:\\toteat_scraper\\screenshots_v3';
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(screenshotsDir, { recursive: true });

const MODULES = [
  { url: 'https://res8.toteat.com/#/reportes/sales',     module: 'sales',     name: 'Ventas Avanzado'        },
  { url: 'https://res8.toteat.com/#/reportes/products',  module: 'products',  name: 'Mix de Productos'       },
  { url: 'https://res8.toteat.com/#/reportes/payments',  module: 'payments',  name: 'Medios de Pago'         },
  { url: 'https://res8.toteat.com/#/reportes/discounts', module: 'discounts', name: 'Descuentos/Anulaciones' },
  { url: 'https://res8.toteat.com/#/reportes/cashclose', module: 'cashclose', name: 'Cierres de Caja'        },
  { url: 'https://res8.toteat.com/#/reportes/stock',     module: 'stock',     name: 'Stock/Bodega'           },
  { url: 'https://res8.toteat.com/#/reportes/staff',     module: 'staff',     name: 'Productividad Equipo'   },
];

// Hoy y hace 30 dias
const today = new Date();
const from30 = new Date(today); from30.setDate(from30.getDate() - 30);
const fmtDate = d => `${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}/${d.getFullYear()}`;
const DATE_FROM = fmtDate(from30);
const DATE_TO = fmtDate(today);
console.log(`Rango de fechas: ${DATE_FROM} -> ${DATE_TO}`);

// Extrae TODO el texto del DOM incluyendo elementos ocultos
const EXTRACT_ALL_TEXT = `() => {
  function getTextFromNode(node, depth) {
    if (depth > 30) return '';
    if (node.nodeType === Node.TEXT_NODE) return node.textContent.trim();
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const tag = node.tagName.toLowerCase();
    if (['script','style','noscript','head'].includes(tag)) return '';
    let text = '';
    for (const child of node.childNodes) {
      const t = getTextFromNode(child, depth + 1);
      if (t) text += t + ' ';
    }
    return text.trim();
  }
  return getTextFromNode(document.body, 0);
}`;

// Extrae todas las tablas con texto
const EXTRACT_TABLES = `() => {
  const results = [];
  const tables = document.querySelectorAll('table');
  tables.forEach((tbl, idx) => {
    const rows = [];
    tbl.querySelectorAll('tr').forEach(tr => {
      const cells = [];
      tr.querySelectorAll('td, th').forEach(cell => {
        cells.push(cell.textContent.trim().replace(/\\s+/g, ' '));
      });
      if (cells.some(c => c.length > 0)) rows.push(cells.join(' | '));
    });
    if (rows.length > 0) results.push({ table: idx+1, rows });
  });
  return results;
}`;

// Intenta interactuar con filtros de fecha
async function interactWithFilters(page) {
  console.log('  Buscando filtros de fecha...');

  // Buscar inputs de fecha con varios patrones
  const found = await page.evaluate(`() => {
    const inputs = Array.from(document.querySelectorAll('input'));
    return inputs.map(inp => ({
      type: inp.type,
      placeholder: inp.placeholder,
      ngModel: inp.getAttribute('ng-model'),
      name: inp.name,
      id: inp.id,
      classes: inp.className
    }));
  }`);

  console.log(`  Inputs encontrados: ${found.length}`);
  const dateInputs = found.filter(i =>
    i.type === 'date' ||
    (i.placeholder && (i.placeholder.toLowerCase().includes('fecha') || i.placeholder.includes('DD'))) ||
    (i.ngModel && i.ngModel.toLowerCase().includes('date'))
  );
  console.log(`  Inputs de fecha: ${JSON.stringify(dateInputs.slice(0,3))}`);

  // Buscar botones
  const buttons = await page.evaluate(`() => {
    return Array.from(document.querySelectorAll('button, [type="submit"], a.btn'))
      .map(b => ({ text: b.textContent.trim().substring(0,50), type: b.type, classes: b.className.substring(0,50) }))
      .filter(b => b.text.length > 0);
  }`);
  console.log(`  Botones: ${JSON.stringify(buttons.slice(0,10))}`);

  // Intentar hacer click en el primer boton que parece de busqueda
  for (const btn of buttons) {
    const t = btn.text.toLowerCase();
    if (t.includes('buscar') || t.includes('filtrar') || t.includes('ver') || t.includes('aplicar') || t.includes('generar')) {
      try {
        console.log(`  Haciendo click en boton: "${btn.text}"`);
        await page.click(`button:has-text("${btn.text.substring(0,20)}")`);
        await page.waitForTimeout(3000);
        return true;
      } catch(e) { console.log(`  Error click: ${e.message.split('\\n')[0]}`); }
    }
  }
  return false;
}

async function scrapePage(page, { url, module, name }) {
  console.log(`\n${'='.repeat(60)}`);
  console.log(`MODULO: ${name} (${module})`);

  const apiResponses = [];

  // Interceptar respuestas de API
  const responseHandler = async (response) => {
    const url = response.url();
    if (url.includes('api') || url.includes('/rep') || url.includes('/report') || url.includes('toteat')) {
      try {
        const ct = response.headers()['content-type'] || '';
        if (ct.includes('json')) {
          const json = await response.json().catch(() => null);
          if (json) {
            apiResponses.push({ url, status: response.status(), data: json });
            console.log(`  API: ${url.replace('https://res8.toteat.com','').substring(0,60)} [${response.status()}]`);
          }
        }
      } catch(e) {}
    }
  };
  page.on('response', responseHandler);

  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });

    try { await page.waitForLoadState('networkidle', { timeout: 20000 }); } catch(e) {}
    await page.waitForTimeout(3000);

    // Ver contenido inicial
    let initialText = await page.evaluate(EXTRACT_ALL_TEXT).catch(() => '');
    console.log(`  Texto inicial: ${initialText.length} chars`);

    // Intentar interactuar con filtros
    await interactWithFilters(page);

    // Esperar carga adicional
    try { await page.waitForLoadState('networkidle', { timeout: 15000 }); } catch(e) {}
    await page.waitForTimeout(4000);

    // Scroll
    await page.evaluate('window.scrollTo(0, document.body.scrollHeight)').catch(()=>{});
    await page.waitForTimeout(2000);
    await page.evaluate('window.scrollTo(0, 0)').catch(()=>{});
    await page.waitForTimeout(1000);

    // Extraer texto completo (incluyendo hidden)
    const allText = await page.evaluate(EXTRACT_ALL_TEXT).catch(() => '');
    console.log(`  Texto total (incl. hidden): ${allText.length} chars`);

    // Extraer tablas
    const tables = await page.evaluate(EXTRACT_TABLES).catch(() => []);
    let tableText = '';
    for (const t of tables) {
      tableText += `\n=== TABLA ${t.table} (${t.rows.length} filas) ===\n`;
      tableText += t.rows.join('\n') + '\n';
    }
    console.log(`  Tablas: ${tables.length} (${tableText.length} chars)`);

    // Guardar archivos
    fs.writeFileSync(path.join(dataDir, `${module}_text.txt`), allText, 'utf8');
    if (tableText) fs.writeFileSync(path.join(dataDir, `${module}_tables.txt`), tableText, 'utf8');

    // Guardar respuestas API
    if (apiResponses.length > 0) {
      fs.writeFileSync(path.join(dataDir, `${module}_api.json`), JSON.stringify(apiResponses, null, 2), 'utf8');
      console.log(`  API responses guardadas: ${apiResponses.length}`);
    }

    // Guardar HTML completo
    const html = await page.content().catch(() => '');
    if (html) fs.writeFileSync(path.join(dataDir, `${module}_page.html`), html, 'utf8');

    // Screenshot - solo viewport, sin esperar fuentes
    try {
      await page.screenshot({
        path: path.join(screenshotsDir, `${module}.png`),
        fullPage: false,
        timeout: 15000,
        animations: 'disabled'
      });
      console.log(`  Screenshot guardado`);
    } catch(e) {
      console.log(`  Screenshot error: ${e.message.split('\n')[0]}`);
      // Intentar con captura de elemento especifico
      try {
        const el = await page.$('main, .content, .reports-container, md-content, [role="main"]');
        if (el) {
          await el.screenshot({ path: path.join(screenshotsDir, `${module}.png`), timeout: 10000 });
          console.log(`  Screenshot de elemento guardado`);
        }
      } catch(e2) {}
    }

    page.off('response', responseHandler);
    return { module, name, textLength: allText.length, tableCount: tables.length, apiCount: apiResponses.length, success: true };

  } catch(err) {
    page.off('response', responseHandler);
    console.log(`  ERROR: ${err.message.split('\n')[0]}`);
    return { module, name, error: err.message.split('\n')[0], success: false };
  }
}

(async () => {
  console.log('Conectando a Chrome via CDP...');
  let browser;
  try {
    browser = await chromium.connectOverCDP('http://localhost:9222');
    console.log('Conectado!');
  } catch (err) {
    console.error('No se pudo conectar:', err.message);
    process.exit(1);
  }

  const context = browser.contexts()[0];
  const pages = context.pages();
  console.log(`Tabs: ${pages.length}`);

  let page = pages.find(p => p.url().includes('toteat.com')) || pages[0];
  if (!page) page = await context.newPage();

  const curUrl = page.url();
  console.log(`URL actual: ${curUrl}`);
  if (curUrl.includes('login')) {
    console.log('No autenticado. Porfavor loguéate primero en el Chrome abierto.');
    process.exit(1);
  }

  const results = [];
  for (const mod of MODULES) {
    const r = await scrapePage(page, mod);
    results.push(r);
  }

  const summary = {
    timestamp: new Date().toISOString(),
    dateRange: { from: DATE_FROM, to: DATE_TO },
    results,
  };
  fs.writeFileSync('C:\\toteat_scraper\\summary_v3.json', JSON.stringify(summary, null, 2));

  console.log('\n' + '='.repeat(60));
  console.log('RESUMEN:');
  for (const r of results) {
    if (r.success) {
      console.log(`  ${r.module}: texto=${r.textLength}c, tablas=${r.tableCount}, api=${r.apiCount}`);
    } else {
      console.log(`  ${r.module}: ERROR - ${r.error}`);
    }
  }

  await browser.close();
  console.log('Listo!');
})();
