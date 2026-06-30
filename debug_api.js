/**
 * debug_api.js — Diagnóstico del acceso a Superset con el guest token
 */
const https = require('https');
const fs = require('fs');

function request(method, url, headers, body) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const bodyStr = body ? JSON.stringify(body) : null;
    const opts = {
      hostname: u.hostname,
      path: u.pathname + u.search,
      method,
      headers: { ...headers, ...(bodyStr ? { 'Content-Length': Buffer.byteLength(bodyStr) } : {}) },
    };
    const req = https.request(opts, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, headers: res.headers, data: JSON.parse(d) }); }
        catch(e) { resolve({ status: res.statusCode, headers: res.headers, data: null, raw: d.substring(0, 1000) }); }
      });
    });
    req.on('error', e => resolve({ status: 0, data: null, raw: e.message }));
    req.setTimeout(20000, () => { req.destroy(); resolve({ status: 0, raw: 'Timeout' }); });
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

(async () => {
  const toteatBearer = fs.readFileSync('C:/toteat_scraper/output/final/bearer_token_new.txt', 'utf8').trim();
  console.log('Toteat token:', toteatBearer.substring(0, 60) + '...\n');

  // Obtener guest token fresco
  console.log('--- Guest token ---');
  const loginRes = await request('GET', 'https://api.toteat.com/analytics/login/?type=sales', {
    'Authorization': toteatBearer, 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0',
  });
  console.log('Status:', loginRes.status);
  if (loginRes.status !== 200) {
    console.log('Error:', JSON.stringify(loginRes.data || loginRes.raw).substring(0, 300));
    return;
  }
  const guestToken = loginRes.data.results.token;
  console.log('Guest token OK:', guestToken.substring(0, 50) + '...\n');

  const H = {
    'Authorization': 'Bearer ' + guestToken,
    'Accept': 'application/json',
    'Content-Type': 'application/json',
    'Referer': 'https://analytics.toteat.com/',
    'User-Agent': 'Mozilla/5.0',
  };

  // 1. Verificar identidad
  console.log('--- GET /api/v1/me/ ---');
  const me = await request('GET', 'https://analytics.toteat.com/api/v1/me/', H);
  console.log('Status:', me.status);
  console.log('User:', JSON.stringify(me.data?.result || me.raw).substring(0, 200), '\n');

  // 2. Dashboard info
  console.log('--- GET /api/v1/dashboard/41 ---');
  const dash = await request('GET', 'https://analytics.toteat.com/api/v1/dashboard/41', H);
  console.log('Status:', dash.status);
  if (dash.data?.result) {
    console.log('Título:', dash.data.result.dashboard_title);
    console.log('Charts:', dash.data.result.charts?.slice(0, 5).join(', '));
  } else {
    console.log('Body:', JSON.stringify(dash.data || dash.raw).substring(0, 300));
  }
  console.log();

  // 3. GET chart/{id} — ver el error 422 exacto
  console.log('--- GET /api/v1/chart/676 ---');
  const chart = await request('GET', 'https://analytics.toteat.com/api/v1/chart/676', H);
  console.log('Status:', chart.status);
  console.log('Body:', JSON.stringify(chart.data || chart.raw).substring(0, 500), '\n');

  // 4. GET charts list filtrado por dashboard
  console.log('--- GET /api/v1/chart/?q=(filters:...) ---');
  const chartList = await request('GET',
    'https://analytics.toteat.com/api/v1/chart/?q=(page_size:5,page:0)',
    H);
  console.log('Status:', chartList.status);
  if (chartList.data?.result) {
    chartList.data.result.forEach(c => console.log(`  [${c.id}] ${c.slice_name}`));
  } else {
    console.log('Body:', JSON.stringify(chartList.data || chartList.raw).substring(0, 400));
  }
  console.log();

  // 5. Intentar endpoint legacy de chart data
  console.log('--- POST /superset/explore_json/ (legacy) ---');
  const legacyRes = await request('POST',
    'https://analytics.toteat.com/superset/explore_json/?slice_id=676&form_data=%7B%22slice_id%22%3A676%7D',
    { ...H, 'Content-Type': 'application/x-www-form-urlencoded' },
    null);
  console.log('Status:', legacyRes.status);
  console.log('Body:', JSON.stringify(legacyRes.data || legacyRes.raw).substring(0, 300), '\n');

  // 6. Probar POST /api/v1/chart/data sin id de chart (endpoint general)
  console.log('--- POST /api/v1/chart/data/ ---');
  const generalData = await request('POST', 'https://analytics.toteat.com/api/v1/chart/data/', H, {
    datasource: { id: 1, type: 'table' },
    force: false,
    queries: [{
      time_range: 'Last month',
      metrics: ['count'],
      columns: [],
      filters: [],
      row_limit: 10,
    }],
    result_format: 'json',
    result_type: 'full',
  });
  console.log('Status:', generalData.status);
  console.log('Body:', JSON.stringify(generalData.data || generalData.raw).substring(0, 300), '\n');

  // 7. Obtener lista de datasources
  console.log('--- GET /api/v1/dataset/ ---');
  const datasets = await request('GET', 'https://analytics.toteat.com/api/v1/dataset/?q=(page_size:10)', H);
  console.log('Status:', datasets.status);
  if (datasets.data?.result) {
    datasets.data.result.forEach(d => console.log(`  [${d.id}] ${d.table_name}`));
  } else {
    console.log('Body:', JSON.stringify(datasets.data || datasets.raw).substring(0, 300));
  }
})();
