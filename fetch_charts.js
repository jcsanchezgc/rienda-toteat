const { chromium } = require('playwright');
const https = require('https');
const fs = require('fs');

const OUT = 'C:/toteat_scraper/output/api';
fs.mkdirSync(OUT, { recursive: true });

function httpsGet(url, headers) {
  return new Promise((resolve, reject) => {
    const r = https.get(url, { headers }, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(d) }); }
        catch(e) { resolve({ status: res.statusCode, data: null, raw: d.substring(0,300) }); }
      });
    });
    r.on('error', reject);
    r.setTimeout(30000, () => { r.destroy(); reject(new Error('Timeout')); });
  });
}

(async () => {
  const browser = await chromium.connectOverCDP('http://localhost:9222');
  const context = browser.contexts()[0];
  const tabs = context.pages();
  const page = tabs.find(p => (p.url()||'').includes('toteat.com')) || tabs[0];

  // Obtener cookies de analytics
  const analyticsCookies = await context.cookies(['https://analytics.toteat.com']);
  const ANALYTICS_COOKIE = analyticsCookies.map(c => c.name + '=' + c.value).join('; ');
  const csrfToken = (analyticsCookies.find(c => c.name === 'csrftoken') || {}).value || '';

  console.log('Analytics cookies:', analyticsCookies.length);
  console.log('CSRF token:', csrfToken.substring(0, 20) + '...');

  const analyticsHeaders = {
    'Cookie': ANALYTICS_COOKIE,
    'Accept': 'application/json',
    'Referer': 'https://analytics.toteat.com/superset/dashboard/190bf31e-57c3-48f0-b607-c18b0fbfbcc9/',
    'User-Agent': 'Mozilla/5.0',
    'X-CSRFToken': csrfToken,
  };

  // Charts clave del dashboard 41 (Ventas Avanzado)
  const KEY_CHARTS = [
    { id: 676, name: 'ventas_por_dia',        label: 'Detalle de Ventas por Dia'    },
    { id: 679, name: 'venta_por_turno',        label: 'Venta por Turno'              },
    { id: 682, name: 'participacion_sector',   label: 'Participacion por Sector'     },
    { id: 732, name: 'ventas_por_local',       label: 'Detalle de Ventas por Local'  },
    { id: 866, name: 'venta_delivery',         label: 'Venta Delivery vs Restaurant' },
    { id: 675, name: 'ticket_sector',          label: 'Ticket Promedio por Sector'   },
    { id: 737, name: 'ytd',                    label: 'YTD'                           },
    { id: 758, name: 'semana_anterior',        label: 'Semana Anterior'               },
    { id: 696, name: 'resumen_sector_local',   label: 'Resumen por Sector y Local'   },
    { id: 698, name: 'comensales_turno',       label: 'Comensales por Turno'          },
    { id: 827, name: 'venta_sector_hora',      label: 'Venta por Sector y Hora'      },
    { id: 697, name: 'mesas_hora',             label: 'Mesas por Hora'               },
    { id: 727, name: 'participacion_delivery', label: 'Participacion Delivery'        },
    { id: 688, name: 'mesas_dia',              label: 'Mesas por Dia'                },
  ];

  const chartResults = {};

  for (const chart of KEY_CHARTS) {
    const url = 'https://analytics.toteat.com/api/v1/chart/' + chart.id + '/data/?force=false';
    console.log('\n[' + chart.id + '] ' + chart.label);
    const r = await httpsGet(url, analyticsHeaders).catch(e => ({status:0, data:null, raw:e.message}));
    console.log('  Status:', r.status);

    if (r.status === 200 && r.data) {
      const result = r.data.result && r.data.result[0];
      if (result) {
        const d = result.data;
        const cols = result.colnames || [];
        const rows = Array.isArray(d) ? d.length : (typeof d === 'object' ? Object.keys(d).length : 0);
        console.log('  Cols:', cols.join(', '));
        console.log('  Rows:', rows);
        if (Array.isArray(d) && d.length > 0) {
          console.log('  First:', JSON.stringify(d[0]).substring(0, 150));
          if (d.length > 1) console.log('  Last:', JSON.stringify(d[d.length-1]).substring(0, 150));
        } else if (typeof d === 'object' && d !== null) {
          const keys = Object.keys(d);
          console.log('  Keys:', keys.slice(0,5).join(', '));
          if (keys.length > 0) console.log('  Example:', JSON.stringify(d[keys[0]]).substring(0, 100));
        }
        chartResults[chart.name] = { id: chart.id, label: chart.label, cols, rows, data: d };
        fs.writeFileSync(OUT + '/chart_' + chart.name + '.json', JSON.stringify(r.data, null, 2));
        console.log('  Guardado!');
      } else {
        console.log('  No result in response. Keys:', Object.keys(r.data || {}).join(', '));
      }
    } else {
      console.log('  Error:', r.raw || JSON.stringify(r.data).substring(0,100));
    }
  }

  // Listar TODOS los dashboards disponibles
  console.log('\n=== Buscando todos los dashboards ===');
  const dashboardsUrl = 'https://analytics.toteat.com/api/v1/dashboard/?q=(page:0,page_size:50)';
  const dashRes = await httpsGet(dashboardsUrl, analyticsHeaders).catch(e => ({status:0, data:null, raw:e.message}));
  console.log('Dashboards status:', dashRes.status);
  if (dashRes.data && dashRes.data.result) {
    dashRes.data.result.forEach(d => {
      console.log('  [' + d.id + '] ' + d.dashboard_title + ' (' + d.status + ')');
    });
    fs.writeFileSync(OUT + '/all_dashboards.json', JSON.stringify(dashRes.data, null, 2));
  } else {
    console.log('Error:', JSON.stringify(dashRes.data || dashRes.raw).substring(0,200));
  }

  await browser.close();
  console.log('\nCompletado!');
})();
