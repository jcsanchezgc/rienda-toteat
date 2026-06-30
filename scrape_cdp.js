const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const dataDir = 'C:\\toteat_scraper\\data';
const screenshotsDir = 'C:\\toteat_scraper\\screenshots';
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(screenshotsDir, { recursive: true });

const pages = [
  { url: 'https://res8.toteat.com/#/reportes/sales',     module: 'sales'     },
  { url: 'https://res8.toteat.com/#/reportes/products',  module: 'products'  },
  { url: 'https://res8.toteat.com/#/reportes/payments',  module: 'payments'  },
  { url: 'https://res8.toteat.com/#/reportes/discounts', module: 'discounts' },
  { url: 'https://res8.toteat.com/#/reportes/cashclose', module: 'cashclose' },
  { url: 'https://res8.toteat.com/#/reportes/stock',     module: 'stock'     },
  { url: 'https://res8.toteat.com/#/reportes/staff',     module: 'staff'     },
];

async function extractTableData(page) {
  let tableData = '';
  const selectors = ['table', '[role="grid"]', '[role="table"]'];

  for (const sel of selectors) {
    try {
      const elements = await page.$$(sel);
      if (elements.length > 0) {
        tableData += `\n--- Selector: ${sel} (${elements.length} elements) ---\n`;
        for (let i = 0; i < elements.length; i++) {
          try {
            const html = await elements[i].innerHTML();
            tableData += `\n[Element ${i + 1}]:\n${html}\n`;
          } catch (e) {}
        }
      }
    } catch (e) {}
  }

  try {
    const rows = await page.$$('tr');
    if (rows.length > 0) {
      tableData += `\n--- Filas TR (${rows.length} total) ---\n`;
      for (let i = 0; i < rows.length; i++) {
        try {
          const text = await rows[i].innerText();
          if (text.trim()) tableData += `Fila ${i + 1}: ${text}\n`;
        } catch (e) {}
      }
    }
  } catch (e) {}

  return tableData || '(sin datos de tabla)';
}

(async () => {
  console.log('Conectando a Chrome via CDP en puerto 9222...');

  let browser;
  try {
    browser = await chromium.connectOverCDP('http://localhost:9222');
    console.log('Conectado exitosamente al Chrome existente!');
  } catch (err) {
    console.error('ERROR: No se pudo conectar al puerto 9222.');
    console.error('Asegurate de haber cerrado Chrome y reabierto con el comando indicado.');
    console.error('Detalle:', err.message);
    process.exit(1);
  }

  // Usar el contexto existente (con las cookies/sesion activa)
  const contexts = browser.contexts();
  console.log(`Contextos disponibles: ${contexts.length}`);

  const context = contexts[0] || await browser.newContext();

  // Buscar el tab de Toteat o crear uno nuevo
  let page;
  const existingPages = context.pages();
  console.log(`Tabs abiertos: ${existingPages.length}`);

  const toteatPage = existingPages.find(p => p.url().includes('toteat.com'));
  if (toteatPage) {
    page = toteatPage;
    console.log(`Usando tab existente de Toteat: ${page.url()}`);
  } else {
    page = await context.newPage();
    console.log('Abriendo nuevo tab hacia Toteat...');
    await page.goto('https://res8.toteat.com', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(3000);
  }

  // Verificar autenticacion y esperar login si es necesario
  const currentUrl = page.url();
  console.log(`URL actual: ${currentUrl}`);

  if (currentUrl.includes('login') || currentUrl.includes('logintoteat')) {
    console.log('');
    console.log('============================================================');
    console.log('NECESITAS INICIAR SESION EN EL CHROME QUE SE ABRIO');
    console.log('Tienes 120 segundos para loguearte en res8.toteat.com');
    console.log('============================================================');
    console.log('');

    const start = Date.now();
    let loggedIn = false;
    while (Date.now() - start < 120000) {
      const url = page.url();
      if (!url.includes('login') && !url.includes('logintoteat') && url.includes('toteat.com')) {
        console.log(`Login detectado! URL: ${url}`);
        loggedIn = true;
        break;
      }
      const secs = Math.round((Date.now() - start) / 1000);
      if (secs % 15 === 0 && secs > 0) {
        console.log(`  Esperando login... ${secs}s / 120s`);
      }
      await page.waitForTimeout(1000);
    }
    if (!loggedIn) {
      console.log('Timeout esperando login. Verifica que iniciaste sesion en el Chrome abierto.');
      process.exit(1);
    }
    console.log('Esperando 5s para que la app cargue...');
    await page.waitForTimeout(5000);
  } else {
    console.log('Sesion activa detectada!');
  }

  const summary = {
    timestamp: new Date().toISOString(),
    pagesVisited: [],
  };

  for (const { url, module } of pages) {
    console.log(`\n--- Procesando: ${module} ---`);
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });

      const afterUrl = page.url();
      if (afterUrl.includes('login')) {
        console.log(`  ADVERTENCIA: Redirigido a login. Sesion expirada?`);
      } else {
        console.log(`  URL OK: ${afterUrl}`);
      }

      try {
        await page.waitForLoadState('networkidle', { timeout: 30000 });
      } catch (e) {
        console.log(`  Timeout networkidle, continuando...`);
      }

      await page.waitForTimeout(3000);

      let bodyText = '';
      try {
        bodyText = await page.innerText('body');
      } catch (e) {
        bodyText = `Error: ${e.message}`;
      }

      const textFile = path.join(dataDir, `${module}_text.txt`);
      fs.writeFileSync(textFile, bodyText, 'utf8');
      console.log(`  Texto guardado: ${textFile} (${bodyText.length} chars)`);

      const screenshotFile = path.join(screenshotsDir, `${module}.png`);
      await page.screenshot({ path: screenshotFile, fullPage: true });
      console.log(`  Screenshot guardado: ${screenshotFile}`);

      const tableData = await extractTableData(page);
      const tableFile = path.join(dataDir, `${module}_tables.txt`);
      fs.writeFileSync(tableFile, tableData, 'utf8');
      console.log(`  Tablas guardadas: ${tableFile} (${tableData.length} chars)`);

      summary.pagesVisited.push({
        module,
        url,
        finalUrl: page.url(),
        authenticated: !page.url().includes('login'),
        textSize: fs.statSync(textFile).size,
        screenshotSize: fs.statSync(screenshotFile).size,
        success: true,
      });

    } catch (err) {
      console.log(`  ERROR en ${module}: ${err.message}`);
      summary.pagesVisited.push({ module, url, error: err.message, success: false });
    }
  }

  const summaryFile = 'C:\\toteat_scraper\\summary.json';
  fs.writeFileSync(summaryFile, JSON.stringify(summary, null, 2), 'utf8');
  console.log(`\nResumen guardado en: ${summaryFile}`);
  console.log('Scraping completo!');

  await browser.close();
})();
