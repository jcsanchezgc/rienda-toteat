const { chromium } = require('playwright');
const fs = require('fs');

const OUT = 'C:/toteat_scraper/output/final';
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await chromium.connectOverCDP('http://localhost:9222');
  const context = browser.contexts()[0];
  const tabs = context.pages();
  const page = tabs.find(p => (p.url()||'').includes('toteat.com')) || tabs[0];

  const allApiData = [];

  page.on('response', async (response) => {
    const url = response.url();
    if (!url.includes('analytics.toteat.com') && !url.includes('api.toteat.com/analytics')) return;
    try {
      const ct = response.headers()['content-type'] || '';
      if (!ct.includes('json')) return;
      const json = await response.json().catch(() => null);
      if (!json) return;
      const shortUrl = url.replace('https://analytics.toteat.com','').replace('https://api.toteat.com','');
      allApiData.push({ url: shortUrl.substring(0,100), status: response.status(), data: json });
      process.stdout.write('[' + allApiData.length + ']');
    } catch(e) {}
  });

  // Navegar a sales directamente y esperar bastante tiempo
  console.log('Navegando a sales y esperando 30s...');
  await page.goto('https://res8.toteat.com/#/reportes/sales', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(()=>{});
  await page.waitForTimeout(30000);
  console.log('\nCapturado:', allApiData.length, 'responses');

  if (allApiData.length === 0) {
    // Si no hubo responses, intentar forzar reload del iframe
    console.log('Sin datos. Intentando reload de la pagina...');
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(()=>{});
    await page.waitForTimeout(20000);
    console.log('Tras reload:', allApiData.length, 'responses');
  }

  if (allApiData.length > 0) {
    // Mostrar resumen
    const chartDataResponses = allApiData.filter(r => r.url.includes('chart/data') && r.url.includes('slice_id'));
    console.log('\nKPI charts:', chartDataResponses.length);
    chartDataResponses.forEach(r => {
      const sliceMatch = r.url.match(/slice_id%22%3A(\d+)/);
      const sliceId = sliceMatch ? sliceMatch[1] : '?';
      const result = r.data && r.data.result && r.data.result[0];
      if (result && result.data && Array.isArray(result.data) && result.data.length > 0) {
        const row = result.data[0];
        const cols = result.colnames || [];
        const mainCol = cols.find(c => !c.includes('year ago') && c !== 'index');
        if (mainCol) console.log('  Slice ' + sliceId + ' ' + mainCol + ': ' + row[mainCol]);
      }
    });

    fs.writeFileSync(OUT + '/analytics_data2.json', JSON.stringify(allApiData, null, 2));
    console.log('\nGuardado!');
  } else {
    console.log('No se capturaron datos de analytics. El dashboard puede no estar cargando.');
    // Verificar estado de la pagina
    const state = await page.evaluate(() => ({
      url: window.location.href,
      iframes: document.querySelectorAll('iframe').length,
      bodyLen: document.body.textContent.length
    }));
    console.log('Estado pagina:', JSON.stringify(state));
  }

  await browser.close();
})();
