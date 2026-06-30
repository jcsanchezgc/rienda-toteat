'use strict';
const http  = require('http');
const { spawn } = require('child_process');
const fs    = require('fs');
const url   = require('url');

const PORT = 3001;
const DIR  = 'C:\\toteat_scraper';
const NODE = 'C:\\toteat_scraper_setup\\node-v20.11.1-win-x64\\node.exe';

const CHARTS_FILE = DIR + '\\rienda_charts.json';
const COMP_FILE   = DIR + '\\rienda_comparison.json';
const CONFIG_FILE = DIR + '\\rienda_config.json';
const CACHE_DIR   = DIR + '\\cache';

const sseClients = new Set();
let running = false;

function broadcast(line) {
  const msg = 'data: ' + JSON.stringify(line) + '\n\n';
  for (const r of sseClients) try { r.write(msg); } catch {}
}

function today()    { return new Date().toISOString().slice(0, 10); }
function daysAgo(n) { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); }

// ── Data processing ───────────────────────────────────────────────────────────
function daysBetween(a, b) {
  return Math.max(1, Math.round((new Date(b) - new Date(a)) / 86400000));
}

function extractMetrics(charts, comp, cfg) {
  const find    = col => charts.find(c => c.colnames?.includes(col) && c.status === 'success' && c.data?.length);
  const findAll = col => charts.filter(c => c.colnames?.includes(col) && c.status === 'success' && c.data?.length);
  const met     = (col, key) => { const c = find(col); return c ? (c.data[0][key] ?? 0) : 0; };

  const ventaBruta = met('Venta Bruta',    'Venta Bruta')    || 0;
  const ventaNeta  = met('Venta Neta',     'Venta Neta')     || 0;
  const margenNeto = met('Margen Neto',    'Margen Neto')    || 0;
  const descuento  = met('Discount',       'Discount')       || 0;
  const tax        = met('Tax',            'Tax')            || 0;
  const costoTotal = met('Costo Total',    'Costo Total')    || 0;
  const ordenes    = met('Orders',         'Orders')         || 0;
  const ticketProm = met('Average Ticket', 'Average Ticket') || 0;
  const numDays    = cfg.duration || daysBetween(cfg.fromDate || '', cfg.toDate || '') || 7;

  const cantProds = (() => {
    const all = findAll('Cantidad de Productos');
    const bd  = cfg.fromDate ? all.find(c => c.query?.includes(cfg.fromDate)) : null;
    return (bd || all[0])?.data[0]?.['Cantidad de Productos'] || 0;
  })();

  const tc = charts.find(c =>
    c.colnames?.includes('shift_name') && c.colnames?.includes('Venta Neta') &&
    c.colnames?.includes('order_date') && c.status === 'success');
  const dayMap = {};
  for (const row of (tc?.data || [])) {
    const k = row['order_date'];
    if (!dayMap[k]) dayMap[k] = { date: k, vn: 0, orders: 0, tktSum: 0, n: 0 };
    dayMap[k].vn     += row['Venta Neta']     || 0;
    dayMap[k].orders += row['Órdenes']         || 0;
    dayMap[k].tktSum += row['Ticket Promedio'] || 0;
    dayMap[k].n++;
  }
  const days = Object.values(dayMap)
    .sort((a, b) => a.date - b.date)
    .map(d => ({ date: d.date, vn: d.vn, orders: d.orders, tkt: d.n ? d.tktSum / d.n : 0 }));

  const horaData = find('Hora')?.data || [];

  const prodChart = charts.find(c =>
    c.colnames?.includes('product_name') && c.colnames?.includes('Venta Neta') &&
    c.colnames?.includes('restaurant_name') && c.status === 'success');
  const topProds = (prodChart?.data || [])
    .filter(r => r['Venta Neta'] > 0)
    .sort((a, b) => b['Venta Neta'] - a['Venta Neta'])
    .slice(0, 10);

  const catChart = charts.find(c =>
    c.colnames?.includes('category_0') && c.colnames?.includes('Venta Neta') &&
    c.status === 'success' && c.data?.length > 1);
  const catData = (catChart?.data || [])
    .filter(r => r['Venta Neta'] > 0)
    .sort((a, b) => b['Venta Neta'] - a['Venta Neta']);

  return {
    kpis: { ventaBruta, ventaNeta, margenNeto, descuento, tax, costoTotal, ordenes, ticketProm, cantProds },
    numDays, days, horaData, topProds, catData,
    comparison: comp || {}, config: cfg,
    chartCount: charts.length,
  };
}

function processData(from, to) {
  // 1. Check period-specific cache
  if (from && to) {
    const key        = from + '_' + to;
    const cCharts    = CACHE_DIR + '\\' + key + '_charts.json';
    const cComp      = CACHE_DIR + '\\' + key + '_comparison.json';
    const cCfg       = CACHE_DIR + '\\' + key + '_config.json';
    if (fs.existsSync(cCharts)) {
      try {
        const charts = JSON.parse(fs.readFileSync(cCharts, 'utf8'));
        if (charts.length === 0) return { error: 'no_cache', from, to };
        let comp = {}; try { comp = JSON.parse(fs.readFileSync(cComp, 'utf8')); } catch {}
        let cfg  = { fromDate: from, toDate: to };
        try { cfg = JSON.parse(fs.readFileSync(cCfg, 'utf8')); } catch {}
        const result = extractMetrics(charts, comp, cfg);
        result.lastUpdated = fs.statSync(cCharts).mtime.toISOString();
        result.fromCache    = true;
        return result;
      } catch (e) { return { error: e.message }; }
    }
    return { error: 'no_cache', from, to };
  }

  // 2. Fall back to flat files (legacy / last scrape)
  if (!fs.existsSync(CHARTS_FILE)) return null;
  try {
    const charts = JSON.parse(fs.readFileSync(CHARTS_FILE, 'utf8'));
    if (charts.length === 0) return null;
    let comp = {}; try { comp = JSON.parse(fs.readFileSync(COMP_FILE, 'utf8')); } catch {}
    let cfg  = {}; try { cfg  = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch {}
    const result = extractMetrics(charts, comp, cfg);
    result.lastUpdated = fs.statSync(CHARTS_FILE).mtime.toISOString();
    return result;
  } catch (e) { return { error: e.message }; }
}

function listCache() {
  if (!fs.existsSync(CACHE_DIR)) return [];
  return fs.readdirSync(CACHE_DIR)
    .filter(f => f.endsWith('_charts.json'))
    .map(f => {
      const m = f.match(/^(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})_charts\.json$/);
      if (!m) return null;
      try {
        const charts = JSON.parse(fs.readFileSync(CACHE_DIR + '\\' + f, 'utf8'));
        const stat   = fs.statSync(CACHE_DIR + '\\' + f);
        return { from: m[1], to: m[2], charts: charts.length, mtime: stat.mtime };
      } catch { return null; }
    })
    .filter(Boolean)
    .sort((a, b) => b.from.localeCompare(a.from));
}

// ── Pipeline ──────────────────────────────────────────────────────────────────
function runPipeline(from, to, comps, cb) {
  const sa = ['scrape_rienda.js', '--from', from, '--to', to];
  if (comps?.length) sa.push('--comps', comps.join(','));
  const steps = [
    { label: 'Scraper',   cmd: NODE, args: sa },
    { label: 'Dashboard', cmd: NODE, args: ['build_dashboard.js'] },
  ];
  function next(i) {
    if (i >= steps.length) { cb(null); return; }
    const s = steps[i];
    broadcast('\n── ' + s.label + ' ──');
    const p = spawn(s.cmd, s.args, { cwd: DIR, windowsHide: false });
    p.stdout.on('data', d => d.toString().split('\n').filter(Boolean).forEach(l => broadcast(l)));
    p.stderr.on('data', d => d.toString().split('\n').filter(Boolean).forEach(l => broadcast('⚠ ' + l)));
    p.on('close', code => { code && code !== 0 ? cb(new Error(s.label + ' código ' + code)) : next(i + 1); });
  }
  next(0);
}

// ── SPA ───────────────────────────────────────────────────────────────────────
function buildSPA() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch {}
  const defFrom = cfg.fromDate || daysAgo(7);
  const defTo   = cfg.toDate   || today();

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Rienda Suelta MUT</title>
<style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
:root{
  --bg:#0c0f1a;--bg2:#111827;--bg3:#1a2234;--border:#1e2d42;
  --text:#f1f5f9;--muted:#64748b;--dim:#334155;
  --blue:#3b82f6;--green:#10b981;--red:#ef4444;--amber:#f59e0b;
  --purple:#a855f7;--cyan:#06b6d4;--teal:#14b8a6;--rose:#f43f5e;
  --indigo:#6366f1;--r:10px;
}
body{font-family:'Segoe UI',system-ui,sans-serif;background:var(--bg);color:var(--text);min-height:100vh}

/* Header */
.hdr{position:sticky;top:0;z-index:100;background:rgba(12,15,26,.97);backdrop-filter:blur(8px);border-bottom:1px solid var(--border)}
.hdr-top{display:flex;align-items:center;gap:12px;padding:12px 24px;flex-wrap:wrap}
.brand{font-size:15px;font-weight:700;white-space:nowrap}
.brand em{color:var(--blue);font-style:normal}
.spacer{flex:1;min-width:8px}
.date-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.date-row label{font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px}
.date-row input[type=date]{background:var(--bg3);border:1px solid var(--border);border-radius:6px;padding:6px 10px;color:var(--text);font-size:13px;cursor:pointer;outline:none}
.date-row input[type=date]:focus{border-color:var(--blue)}
.sep{color:var(--dim)}
.btn-run{background:var(--blue);border:none;border-radius:7px;padding:8px 18px;color:#fff;font-size:13px;font-weight:600;cursor:pointer;display:flex;align-items:center;gap:6px;white-space:nowrap;transition:opacity .15s}
.btn-run:hover{opacity:.85}
.btn-run:disabled{opacity:.4;cursor:not-allowed}
.spin{width:13px;height:13px;border:2px solid rgba(255,255,255,.3);border-top-color:#fff;border-radius:50%;animation:spin .6s linear infinite;display:none}
.loading .spin{display:block}
.loading .ico{display:none}
@keyframes spin{to{transform:rotate(360deg)}}

.presets{display:flex;align-items:center;gap:5px;padding:0 24px 10px;flex-wrap:wrap}
.pre-lbl{font-size:11px;color:var(--dim);margin-right:4px}
.p{background:transparent;border:1px solid var(--border);border-radius:5px;padding:3px 9px;color:var(--muted);font-size:11.5px;cursor:pointer;white-space:nowrap;transition:all .15s}
.p:hover,.p.on{background:var(--bg3);border-color:var(--blue);color:var(--blue)}

/* Overlay */
.overlay{position:fixed;inset:0;background:rgba(12,15,26,.93);z-index:200;display:none;align-items:center;justify-content:center;padding:24px}
.overlay.show{display:flex}
.ov-box{background:var(--bg2);border:1px solid var(--border);border-radius:12px;width:100%;max-width:580px;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.5)}
.ov-head{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--border);font-weight:600;font-size:14px}
.log{height:300px;overflow-y:auto;padding:12px 16px;font-family:Consolas,'Courier New',monospace;font-size:11.5px;line-height:1.7;background:#060914}
.ll{color:var(--muted)}
.ll.ok{color:var(--green)}
.ll.er{color:var(--red)}
.ll.in{color:var(--blue)}
.ll.wa{color:var(--amber)}
.ov-foot{padding:12px 18px;border-top:1px solid var(--border);display:flex;justify-content:space-between;font-size:11.5px;color:var(--muted)}

/* Tooltip */
.tip{position:fixed;background:var(--bg3);border:1px solid var(--border);border-radius:7px;padding:8px 12px;font-size:12px;pointer-events:none;z-index:999;opacity:0;transition:opacity .1s;min-width:120px}
.tip.show{opacity:1}
.tip-lbl{color:var(--muted);font-size:10.5px;margin-bottom:3px}
.tip-val{color:var(--text);font-weight:700;font-size:14px}
.tip-sub{color:var(--muted);font-size:11px;margin-top:2px}

/* Main */
main{padding:20px 24px;max-width:1400px;margin:0 auto}

/* Status */
.sbar{display:flex;align-items:center;gap:8px;margin-bottom:18px;font-size:12px;color:var(--muted)}
.dot{width:7px;height:7px;border-radius:50%;background:var(--dim);display:inline-block;flex-shrink:0}
.dot.g{background:var(--green)}
.dot.a{background:var(--amber);animation:pulse .8s ease-in-out infinite}
@keyframes pulse{0%,100%{opacity:1}50%{opacity:.3}}

/* Section */
.sh{font-size:10.5px;text-transform:uppercase;letter-spacing:1px;color:var(--muted);margin-bottom:12px;padding-bottom:7px;border-bottom:1px solid var(--border)}

/* KPI */
.kpi-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(195px,1fr));gap:10px;margin-bottom:22px}
.kc{background:var(--bg2);border:1px solid var(--border);border-radius:var(--r);padding:16px 18px;position:relative;overflow:hidden}
.kc-bar{position:absolute;top:0;left:0;right:0;height:3px;border-radius:var(--r) var(--r) 0 0}
.kc-lbl{font-size:10.5px;color:var(--muted);text-transform:uppercase;letter-spacing:.6px;margin-bottom:7px}
.kc-val{font-size:21px;font-weight:700;color:var(--text);line-height:1.1}
.kc-sub{font-size:10.5px;color:var(--dim);margin-top:5px;margin-bottom:9px}
.kc-comps{border-top:1px solid var(--border);padding-top:7px;display:flex;flex-direction:column;gap:3px}
.cr{display:flex;justify-content:space-between;align-items:center;font-size:10.5px}
.cr-lbl{color:var(--muted)}
.cr-val{font-weight:600;display:flex;align-items:center;gap:3px}
.up{color:var(--green)}
.dn{color:var(--red)}
.fl{color:var(--muted)}

/* Card */
.card{background:var(--bg2);border:1px solid var(--border);border-radius:var(--r);padding:18px 20px}
.card-t{font-size:11.5px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px;margin-bottom:14px;font-weight:600}

/* Charts layout */
.charts-row{display:grid;grid-template-columns:2fr 1fr;gap:14px;margin-bottom:20px}
@media(max-width:860px){.charts-row{grid-template-columns:1fr}}
.two-col{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:20px}
@media(max-width:860px){.two-col{grid-template-columns:1fr}}

/* Table */
.tbl{width:100%;border-collapse:collapse;font-size:12.5px}
.tbl th{text-align:left;padding:7px 10px;color:var(--muted);font-size:10.5px;text-transform:uppercase;letter-spacing:.5px;border-bottom:1px solid var(--border);font-weight:500}
.tbl td{padding:8px 10px;border-bottom:1px solid #0f1520}
.tbl tr:last-child td{border-bottom:none}
.tbl tr:hover td{background:var(--bg3)}
.num{text-align:right;font-weight:600;font-variant-numeric:tabular-nums}
.br{border-left:2px solid var(--green)!important;background:rgba(16,185,129,.04)}
.wr{border-left:2px solid var(--amber)!important;background:rgba(245,158,11,.04)}

/* Bar items */
.bi{display:flex;align-items:center;gap:10px;padding:5px 0;font-size:12px}
.bi-lbl{flex:0 0 145px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bi-track{flex:1;background:var(--bg);border-radius:3px;height:7px;overflow:hidden}
.bi-fill{height:100%;border-radius:3px}
.bi-val{flex:0 0 85px;text-align:right;font-weight:600;font-size:12px}

/* Fin summary */
.fin-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:20px}
.fin-row{display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid var(--border);font-size:13px}
.fin-row:last-child{border-bottom:none}
.fin-lbl{color:var(--muted)}
.fin-val{font-weight:600}

/* Empty */
.empty{text-align:center;padding:80px 24px}
.empty h2{font-size:20px;font-weight:600;margin-bottom:8px}
.empty p{color:var(--muted);font-size:14px;margin-bottom:24px}
.empty .btn-run{margin:0 auto;display:inline-flex}

footer{text-align:center;font-size:11px;color:var(--dim);padding:20px;border-top:1px solid var(--border);margin-top:8px}
</style>
</head>
<body>

<div class="hdr">
  <div class="hdr-top">
    <div class="brand">Rienda Suelta <em>MUT</em></div>
    <div class="spacer"></div>
    <div class="date-row">
      <label>Desde</label>
      <input type="date" id="iFrom" value="${defFrom}">
      <span class="sep">→</span>
      <label>Hasta</label>
      <input type="date" id="iTo" value="${defTo}">
    </div>
    <button class="btn-run" id="btnRun" onclick="doUpdate()">
      <span class="ico">↻</span><div class="spin"></div> Actualizar
    </button>
  </div>
  <div class="presets">
    <span class="pre-lbl">Período:</span>
    <button class="p" data-k="today">Hoy</button>
    <button class="p" data-k="yesterday">Ayer</button>
    <button class="p" data-k="thisweek">Esta semana</button>
    <button class="p" data-k="lastweek">Sem. pasada</button>
    <button class="p" data-k="thismonth">Este mes</button>
    <button class="p" data-k="lastmonth">Mes pasado</button>
    <button class="p" data-k="7d">7 días</button>
    <button class="p" data-k="30d">30 días</button>
    <button class="p" data-k="90d">90 días</button>
    <button class="p" data-k="thisyear">Este año</button>
  </div>
</div>

<div class="overlay" id="overlay">
  <div class="ov-box">
    <div class="ov-head"><span class="dot a" id="ovDot"></span><span id="ovTitle">Actualizando datos...</span></div>
    <div class="log" id="logBox"></div>
    <div class="ov-foot"><span id="ovStatus">Iniciando...</span><span id="ovTimer"></span></div>
  </div>
</div>

<div class="tip" id="tip">
  <div class="tip-lbl" id="tipLbl"></div>
  <div class="tip-val" id="tipVal"></div>
  <div class="tip-sub" id="tipSub"></div>
</div>

<main id="main">
  <div class="empty" id="emptyState" style="display:none">
    <h2>Sin datos</h2>
    <p>Selecciona un período y haz clic en Actualizar para extraer datos de Toteat.</p>
    <button class="btn-run" onclick="doUpdate()"><span class="ico">↻</span> Actualizar ahora</button>
  </div>
  <div id="dash" style="display:none"></div>
</main>
<footer id="ft"></footer>

<script>
(function() {
'use strict';

var data = null;
var evtSrc = null;
var timerInt = null;

function g(id) { return document.getElementById(id); }

// ── Formatters ───────────────────────────────────────────────────────────────
function clp(n) {
  return '$' + Math.round(n || 0).toLocaleString('es-CL');
}
function pct(n, d) {
  return d ? (n / d * 100).toFixed(1) + '%' : '\u2014';
}
function fmtTs(ts) {
  var d = new Date(ts);
  var dias = ['Dom','Lun','Mar','Mi\xe9','Jue','Vie','S\xe1b'];
  var mes  = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
  return dias[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + mes[d.getUTCMonth()];
}
function fmtDate(s) {
  if (!s) return '\u2014';
  var d = new Date(s + 'T00:00:00');
  var mes = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
  return d.getDate() + ' ' + mes[d.getMonth()] + ' ' + d.getFullYear();
}
function dlt(cur, prev) {
  if (!prev) return '';
  var p = (cur - prev) / Math.abs(prev) * 100;
  if (Math.abs(p) < 0.05) return '<span class="fl">\u2192 0%</span>';
  var cls = p > 0 ? 'up' : 'dn';
  var arr = p > 0 ? '\u2191' : '\u2193';
  var sign = p > 0 ? '+' : '';
  return '<span class="' + cls + '">' + arr + ' ' + sign + p.toFixed(1) + '%</span>';
}
function isoDate(d) { return d.toISOString().slice(0, 10); }

// ── Presets ───────────────────────────────────────────────────────────────────
var presetMap = {
  today:     function() { var t=isoDate(new Date()); return [t,t]; },
  yesterday: function() { var d=new Date(); d.setDate(d.getDate()-1); var s=isoDate(d); return [s,s]; },
  thisweek:  function() {
    var now=new Date(); var dow=now.getDay()||7;
    var s=new Date(now); s.setDate(now.getDate()-dow+1);
    return [isoDate(s), isoDate(now)];
  },
  lastweek:  function() {
    var now=new Date(); var dow=now.getDay()||7;
    var e=new Date(now); e.setDate(now.getDate()-dow);
    var s=new Date(e);   s.setDate(e.getDate()-6);
    return [isoDate(s), isoDate(e)];
  },
  thismonth: function() {
    var n=new Date(); return [isoDate(new Date(n.getFullYear(),n.getMonth(),1)), isoDate(n)];
  },
  lastmonth: function() {
    var n=new Date();
    var s=new Date(n.getFullYear(),n.getMonth()-1,1);
    var e=new Date(n.getFullYear(),n.getMonth(),0);
    return [isoDate(s), isoDate(e)];
  },
  '7d':      function() { var n=new Date(); var s=new Date(n); s.setDate(n.getDate()-7); return [isoDate(s),isoDate(n)]; },
  '30d':     function() { var n=new Date(); var s=new Date(n); s.setDate(n.getDate()-30); return [isoDate(s),isoDate(n)]; },
  '90d':     function() { var n=new Date(); var s=new Date(n); s.setDate(n.getDate()-90); return [isoDate(s),isoDate(n)]; },
  thisyear:  function() { var n=new Date(); return [isoDate(new Date(n.getFullYear(),0,1)), isoDate(n)]; },
};

document.querySelectorAll('.p').forEach(function(btn) {
  btn.addEventListener('click', function() {
    var k = btn.dataset.k;
    var range = presetMap[k];
    if (!range) return;
    var r = range();
    g('iFrom').value = r[0];
    g('iTo').value   = r[1];
    document.querySelectorAll('.p').forEach(function(b) { b.classList.remove('on'); });
    btn.classList.add('on');
    loadData(r[0], r[1]);
  });
});

// ── Update ────────────────────────────────────────────────────────────────────
function doUpdate() {
  var from = g('iFrom').value;
  var to   = g('iTo').value;
  if (!from || !to)  { alert('Selecciona ambas fechas.'); return; }
  if (from > to)     { alert('La fecha de inicio debe ser anterior al cierre.'); return; }

  var overlay = g('overlay');
  overlay.classList.add('show');
  g('logBox').innerHTML = '';
  g('ovDot').className = 'dot a';
  g('ovTitle').textContent = 'Actualizando datos\u2026';
  g('ovStatus').textContent = 'Iniciando scraper\u2026';

  var btn = g('btnRun');
  btn.disabled = true;
  btn.classList.add('loading');

  var t0 = Date.now();
  clearInterval(timerInt);
  timerInt = setInterval(function() {
    g('ovTimer').textContent = Math.round((Date.now()-t0)/1000) + 's';
  }, 1000);

  if (evtSrc) { evtSrc.close(); evtSrc = null; }
  evtSrc = new EventSource('/api/events');
  evtSrc.onmessage = function(e) {
    var text;
    try { text = JSON.parse(e.data); } catch(x) { text = e.data; }
    addLog(text);
  };
  evtSrc.onerror = function() {};

  fetch('/api/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: from, to: to, comps: ['prev', 'month'] }),
  })
  .then(function(r) { return r.json(); })
  .then(function(res) {
    clearInterval(timerInt);
    if (evtSrc) { evtSrc.close(); evtSrc = null; }
    btn.disabled = false;
    btn.classList.remove('loading');
    if (res.ok) {
      g('ovDot').className = 'dot g';
      g('ovTitle').textContent = '\u2713 Datos actualizados';
      g('ovStatus').textContent = 'Cargando dashboard\u2026';
      addLog('\u2713 Completado.', 'ok');
      setTimeout(function() {
        overlay.classList.remove('show');
        loadData(from, to);
      }, 700);
    } else {
      g('ovDot').className = 'dot';
      g('ovTitle').textContent = '\u2717 Error';
      g('ovStatus').textContent = res.error || 'Error desconocido';
      addLog('\u2717 ' + (res.error || 'Error'), 'er');
    }
  })
  .catch(function(err) {
    clearInterval(timerInt);
    if (evtSrc) { evtSrc.close(); evtSrc = null; }
    btn.disabled = false;
    btn.classList.remove('loading');
    g('ovStatus').textContent = 'Error: ' + err.message;
    addLog('Error: ' + err.message, 'er');
  });
}

function addLog(text, cls) {
  var box = g('logBox');
  var el  = document.createElement('div');
  el.className = 'll';
  if (!cls) {
    if (/ERROR|error|\u2717/.test(text)) cls = 'er';
    else if (/\u2713|OK|Listo/.test(text)) cls = 'ok';
    else if (/\u26a0|WARN|\u26a0/.test(text)) cls = 'wa';
    else if (/\u2192|Per\xedodo|──/.test(text)) cls = 'in';
  }
  if (cls) el.classList.add(cls);
  el.textContent = text;
  box.appendChild(el);
  box.scrollTop = box.scrollHeight;
}

// ── Load data ─────────────────────────────────────────────────────────────────
function loadData(from, to) {
  var qs   = (from && to) ? '?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to) : '';

  // Load dashboard data + cached periods list in parallel
  Promise.all([
    fetch('/api/data' + qs).then(function(r) { return r.json(); }),
    fetch('/api/cache').then(function(r) { return r.json(); }),
  ])
  .then(function(results) {
    data = results[0];
    var cached = results[1];

    if (data.error === 'no_cache' || data.error === 'no_data' || !data.kpis) {
      g('emptyState').style.display = '';
      g('dash').style.display = 'none';
      g('ft').textContent = '';
      showNoCacheState(from, to, cached);
    } else {
      g('emptyState').style.display = 'none';
      g('dash').style.display = '';
      renderDash(cached);
    }
  })
  .catch(function(e) { console.error(e); });
}

function showNoCacheState(from, to, cached) {
  var es = g('emptyState');
  var fmtD = function(s) {
    if (!s) return '';
    var d = new Date(s + 'T00:00:00');
    var mes = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
    return d.getDate() + ' ' + mes[d.getMonth()] + ' ' + d.getFullYear();
  };
  var periodStr = (from && to) ? fmtD(from) + ' \u2192 ' + fmtD(to) : 'el per\xedodo seleccionado';
  var cachedHTML = '';
  if (cached && cached.length) {
    cachedHTML = '<div style="margin-top:28px;text-align:left;max-width:400px;margin-left:auto;margin-right:auto">' +
      '<div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px;margin-bottom:10px">Per\xedodos en cach\xe9 (carga instant\xe1nea):</div>';
    cached.forEach(function(c) {
      if (!c.charts) return;
      var label = fmtD(c.from) + ' \u2192 ' + fmtD(c.to);
      cachedHTML += '<button onclick="loadCached(\'' + c.from + '\',\'' + c.to + '\')" style="display:flex;align-items:center;justify-content:space-between;width:100%;background:var(--bg3);border:1px solid var(--border);border-radius:7px;padding:9px 14px;margin-bottom:6px;cursor:pointer;text-align:left">' +
        '<span style="font-size:13px;color:var(--text)">' + label + '</span>' +
        '<span style="font-size:11px;color:var(--muted)">' + c.charts + ' gr\xe1ficos</span>' +
        '</button>';
    });
    cachedHTML += '</div>';
  }
  es.innerHTML = '<h2>Sin datos para ' + periodStr + '</h2>' +
    '<p>Haz clic en Actualizar para extraer los datos de Toteat.</p>' +
    '<button class="btn-run" onclick="doUpdate()" style="margin:0 auto;display:inline-flex"><span class="ico">\u21bb</span> Actualizar ahora</button>' +
    cachedHTML;
}

function loadCached(from, to) {
  g('iFrom').value = from;
  g('iTo').value   = to;
  document.querySelectorAll('.p').forEach(function(b) { b.classList.remove('on'); });
  loadData(from, to);
}

// ── Render dashboard ──────────────────────────────────────────────────────────
var COLORS = ['#3b82f6','#10b981','#a855f7','#f59e0b','#06b6d4','#f43f5e','#14b8a6','#6366f1','#ec4899','#84cc16'];

function renderDash(cached) {
  var d    = data;
  var k    = d.kpis;
  var comp = d.comparison || {};
  var nd   = d.numDays || 7;
  var cfg  = d.config  || {};
  var days = d.days    || [];

  var dlbl = (cfg.fromDate && cfg.toDate)
    ? fmtDate(cfg.fromDate) + ' \u2192 ' + fmtDate(cfg.toDate) : '\u2014';

  // Comparison badges
  function badges(cur, key, fmtFn) {
    var fmt  = fmtFn || clp;
    var rows = [];
    var entries = Object.entries ? Object.entries(comp) : Object.keys(comp).map(function(k){return [k,comp[k]];});
    for (var i = 0; i < entries.length; i++) {
      var p = entries[i][1];
      if (!p || p.status !== 'success' || !p.data) continue;
      var pv = p.data[key];
      if (pv == null) continue;
      rows.push(
        '<div class="cr"><span class="cr-lbl">' + p.label + '</span>' +
        '<span class="cr-val">' + fmt(pv) + ' ' + dlt(cur, pv) + '</span></div>'
      );
    }
    return rows.length ? '<div class="kc-comps">' + rows.join('') + '</div>' : '';
  }

  function fmtOrd(n) { return Math.round(n).toLocaleString('es-CL'); }

  // KPI definitions
  var kpis = [
    { lbl:'Venta Neta',      val:k.ventaNeta,  color:COLORS[0], sub:'Prom: '+clp(k.ventaNeta/nd)+'/d\xeda', key:'Venta Neta' },
    { lbl:'Venta Bruta',     val:k.ventaBruta, color:COLORS[1], sub:'IVA incluido', key:'Venta Bruta' },
    { lbl:'Margen Neto',     val:k.margenNeto, color:COLORS[2], sub:pct(k.margenNeto,k.ventaNeta)+' s/Neta', key:null },
    { lbl:'Costo Total',     val:k.costoTotal, color:COLORS[8], sub:pct(k.costoTotal,k.ventaNeta)+' s/Neta', key:null },
    { lbl:'\xd3rdenes',      val:k.ordenes,    color:COLORS[3], sub:'\u2248 '+Math.round(k.ordenes/nd)+'/d\xeda', key:'Ordenes', fmt:fmtOrd },
    { lbl:'Ticket Prom.',    val:k.ticketProm, color:COLORS[4], sub:'Bruto: '+clp(k.ventaBruta/(k.ordenes||1)), key:'Ticket Prom' },
    { lbl:'IVA',             val:k.tax,        color:COLORS[5], sub:pct(k.tax,k.ventaBruta)+' s/Bruta', key:'Tax' },
    { lbl:'Productos Vend.', val:k.cantProds,  color:COLORS[7], sub:(k.ordenes?(k.cantProds/k.ordenes).toFixed(2):0)+'/orden', key:null, fmt:fmtOrd },
  ];

  var kpiHTML = kpis.map(function(kpi) {
    var fv = kpi.fmt ? kpi.fmt(kpi.val) : clp(kpi.val);
    var bf = kpi.key ? badges(kpi.val, kpi.key, kpi.fmt || null) : '';
    return '<div class="kc">' +
      '<div class="kc-bar" style="background:' + kpi.color + '"></div>' +
      '<div class="kc-lbl">' + kpi.lbl + '</div>' +
      '<div class="kc-val">' + fv + '</div>' +
      '<div class="kc-sub">' + kpi.sub + '</div>' +
      bf + '</div>';
  }).join('');

  // Day table
  var sortedDays = days.slice().sort(function(a,b){return b.vn-a.vn;});
  var best  = sortedDays[0];
  var worst = sortedDays[sortedDays.length-1];
  var avgVN = days.length ? k.ventaNeta / days.length : 0;
  var dayRowsHTML = sortedDays.map(function(day) {
    var diff = avgVN ? ((day.vn - avgVN) / avgVN * 100) : 0;
    var ds = diff >= 0
      ? '<span class="up">+' + diff.toFixed(1) + '%</span>'
      : '<span class="' + (diff < -20 ? 'fl' : 'dn') + '">' + diff.toFixed(1) + '%</span>';
    var rc = (best && day.vn === best.vn) ? ' class="br"' : (worst && day.vn === worst.vn) ? ' class="wr"' : '';
    return '<tr' + rc + '><td>' + fmtTs(day.date) + '</td>' +
      '<td class="num">' + clp(day.vn) + '</td>' +
      '<td class="num">' + (day.orders||'\u2014') + '</td>' +
      '<td class="num">' + (day.tkt?clp(day.tkt):'\u2014') + '</td>' +
      '<td class="num">' + ds + '</td></tr>';
  }).join('');

  // Products
  var maxP = d.topProds[0] ? d.topProds[0]['Venta Neta'] : 1;
  var prodsHTML = d.topProds.map(function(p, i) {
    var w = (p['Venta Neta'] / maxP * 100).toFixed(1);
    var name = p['product_name'];
    if (name.length > 28) name = name.slice(0, 26) + '\u2026';
    return '<div class="bi"><div class="bi-lbl" title="' + p['product_name'] + '">' + name + '</div>' +
      '<div class="bi-track"><div class="bi-fill" style="width:' + w + '%;background:' + (COLORS[i]||'#475569') + '"></div></div>' +
      '<div class="bi-val">' + clp(p['Venta Neta']) + '</div></div>';
  }).join('');

  // Categories
  var catData = d.catData || [];
  var maxC = catData[0] ? catData[0]['Venta Neta'] : 1;
  var catsHTML = catData.map(function(c, i) {
    var w = (c['Venta Neta'] / maxC * 100).toFixed(1);
    return '<div class="bi"><div class="bi-lbl">' + (c['category_0']||'\u2014') + '</div>' +
      '<div class="bi-track"><div class="bi-fill" style="width:' + w + '%;background:' + (COLORS[i]||'#475569') + '"></div></div>' +
      '<div class="bi-val">' + clp(c['Venta Neta']) + '</div></div>';
  }).join('');

  // Hourly
  var horaData = d.horaData || [];
  var maxH = 1;
  for (var i = 0; i < horaData.length; i++) if ((horaData[i]['Cantidad']||0) > maxH) maxH = horaData[i]['Cantidad'];
  var sortedHora = horaData.slice().sort(function(a,b) {
    function n(h) { var v=parseInt(h); return v+(h.indexOf('PM')>-1&&v!==12?12:0); }
    return n(a['Hora']) - n(b['Hora']);
  });
  var horaHTML = sortedHora.map(function(h, i) {
    var w = (h['Cantidad'] / maxH * 100).toFixed(1);
    return '<div class="bi"><div class="bi-lbl">' + h['Hora'].trim() + '</div>' +
      '<div class="bi-track"><div class="bi-fill" style="width:' + w + '%;background:' + (COLORS[i%COLORS.length]) + '"></div></div>' +
      '<div class="bi-val">' + h['Cantidad'] + ' uds</div></div>';
  }).join('');

  // Financial summary
  var finRows = [
    ['Venta Bruta', clp(k.ventaBruta), ''],
    ['\u2212 Descuentos', k.descuento > 0 ? '\u2212'+clp(k.descuento) : '$0', k.descuento>0?'color:var(--red)':'color:var(--dim)'],
    ['\u2212 IVA', '\u2212'+clp(k.tax), 'color:var(--red)'],
    ['Venta Neta', clp(k.ventaNeta), 'color:var(--green)'],
    ['\u2212 Costo', '\u2212'+clp(k.costoTotal), 'color:var(--red)'],
    ['Margen Neto', clp(k.margenNeto), 'color:var(--green);font-size:15px'],
  ].map(function(r) {
    return '<div class="fin-row"><span class="fin-lbl">'+r[0]+'</span><span class="fin-val" style="'+r[2]+'">'+r[1]+'</span></div>';
  }).join('');

  var ratioRows = [
    ['Margen / Neta', pct(k.margenNeto, k.ventaNeta)],
    ['Costo / Neta',  pct(k.costoTotal, k.ventaNeta)],
    ['IVA / Bruta',   pct(k.tax, k.ventaBruta)],
    ['Ticket neto',   clp(k.ticketProm)],
    ['Ticket bruto',  clp(k.ventaBruta/(k.ordenes||1))],
    ['Neta / d\xeda', clp(k.ventaNeta/nd)],
  ].map(function(r) {
    return '<div class="fin-row"><span class="fin-lbl">'+r[0]+'</span><span class="fin-val">'+r[1]+'</span></div>';
  }).join('');

  var lu = d.lastUpdated ? new Date(d.lastUpdated).toLocaleString('es-CL') : '\u2014';

  g('dash').innerHTML =
    '<div class="sbar"><span class="dot g"></span>' +
    '<span>Per\xedodo: <strong>' + dlbl + '</strong> &nbsp;\xb7&nbsp; ' + nd + ' d\xedas &nbsp;\xb7&nbsp; Actualizado: ' + lu +
    (d.fromCache ? ' &nbsp;\xb7&nbsp; <span style="color:var(--green);font-size:11px">\u26a1 desde cach\xe9</span>' : '') + '</span></div>' +

    (cached && cached.length > 1 ? buildCacheTabs(cached, cfg.fromDate, cfg.toDate) : '') +

    '<div class="sh">KPIs Principales</div>' +
    '<div class="kpi-grid">' + kpiHTML + '</div>' +

    (days.length ? '<div class="sh">Tendencia Diaria \u2014 Venta Neta</div>' +
    '<div class="charts-row">' +
      '<div class="card"><div class="card-t">Venta Neta por d\xeda</div><div id="lineChart"></div></div>' +
      '<div class="card"><div class="card-t">Categor\xedas</div>' + (catsHTML||'<p style="color:var(--muted);font-size:12px">Sin datos</p>') + '</div>' +
    '</div>' : '') +

    (days.length ? '<div class="sh">Desglose por D\xeda</div>' +
    '<div class="card" style="margin-bottom:20px;overflow-x:auto">' +
      '<table class="tbl"><thead><tr>' +
      '<th>D\xeda</th><th style="text-align:right">Venta Neta</th><th style="text-align:right">\xd3rdenes</th><th style="text-align:right">Ticket</th><th style="text-align:right">vs Prom.</th>' +
      '</tr></thead><tbody>' + dayRowsHTML + '</tbody></table>' +
      '<p style="font-size:11px;color:var(--dim);margin-top:9px">Prom. diario: ' + clp(avgVN) + ' \xb7 Verde = mejor \xb7 Naranja = peor</p>' +
    '</div>' : '') +

    '<div class="two-col">' +
      '<div class="card"><div class="card-t">Top 10 Productos</div>' + (prodsHTML||'<p style="color:var(--muted);font-size:12px">Sin datos</p>') + '</div>' +
      '<div class="card"><div class="card-t">Distribuci\xf3n Horaria</div>' + (horaHTML||'<p style="color:var(--muted);font-size:12px">Sin datos</p>') + '</div>' +
    '</div>' +

    '<div class="sh">Estado de Resultados</div>' +
    '<div class="card" style="margin-bottom:20px"><div class="fin-grid">' +
      '<div><div style="font-size:10.5px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px;margin-bottom:10px">Resultados</div>' + finRows + '</div>' +
      '<div><div style="font-size:10.5px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px;margin-bottom:10px">Ratios</div>' + ratioRows + '</div>' +
    '</div></div>';

  g('ft').textContent = 'Generado: ' + lu + ' \xb7 Per\xedodo: ' + dlbl + ' \xb7 Toteat Analytics \xb7 Rienda Suelta MUT';

  if (days.length) renderLine();
}

// ── Cache tabs ────────────────────────────────────────────────────────────────
function buildCacheTabs(cached, activeFrom, activeTo) {
  var html = '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:18px">';
  var fmtShort = function(s) {
    if (!s) return '';
    var d = new Date(s + 'T00:00:00');
    var mes = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
    return d.getDate() + ' ' + mes[d.getMonth()];
  };
  cached.forEach(function(c) {
    if (!c.charts) return;
    var isActive = c.from === activeFrom && c.to === activeTo;
    var lbl = fmtShort(c.from) + ' \u2013 ' + fmtShort(c.to);
    html += '<button onclick="loadCached(\'' + c.from + '\',\'' + c.to + '\')" style="' +
      'border:1px solid ' + (isActive ? 'var(--blue)' : 'var(--border)') + ';' +
      'background:' + (isActive ? 'rgba(59,130,246,.15)' : 'var(--bg3)') + ';' +
      'color:' + (isActive ? 'var(--blue)' : 'var(--muted)') + ';' +
      'border-radius:6px;padding:4px 10px;font-size:11.5px;cursor:pointer;white-space:nowrap">' +
      lbl + '</button>';
  });
  html += '</div>';
  return html;
}

// ── Line chart ────────────────────────────────────────────────────────────────
function renderLine() {
  var container = g('lineChart');
  if (!container || !data.days || !data.days.length) return;

  var days = data.days.slice().sort(function(a,b){return a.date-b.date;});
  var vals = days.map(function(d){return d.vn;});
  var maxV = Math.max.apply(null, vals);
  var minV = 0;
  var range = maxV - minV || 1;

  var W = 600, H = 200;
  var pL=58, pR=16, pT=16, pB=38;
  var cW = W-pL-pR, cH = H-pT-pB;

  function xp(i) { return pL + (days.length > 1 ? i/(days.length-1)*cW : cW/2); }
  function yp(v) { return pT + cH - ((v-minV)/range)*cH; }

  // Grid
  var gridHTML = '';
  var gVals = [0.25,0.5,0.75,1.0];
  for (var gi = 0; gi < gVals.length; gi++) {
    var gv = minV + gVals[gi]*range;
    var gy = yp(gv);
    var gl = gv >= 1000000 ? (gv/1000000).toFixed(1)+'M' : gv >= 1000 ? Math.round(gv/1000)+'K' : Math.round(gv);
    gridHTML += '<line x1="'+pL+'" y1="'+gy+'" x2="'+(W-pR)+'" y2="'+gy+'" stroke="#1a2640" stroke-dasharray="4,3"/>' +
      '<text x="'+(pL-6)+'" y="'+(gy+4)+'" text-anchor="end" fill="#4b5563" font-size="10">'+gl+'</text>';
  }

  // Path points
  var pts = days.map(function(d,i){return xp(i)+','+yp(d.vn);}).join(' ');
  var area = 'M'+xp(0)+','+(pT+cH)+' '+days.map(function(d,i){return 'L'+xp(i)+','+yp(d.vn);}).join(' ')+' L'+xp(days.length-1)+','+(pT+cH)+' Z';

  // X labels
  var step = Math.max(1, Math.ceil(days.length/7));
  var xlbls = '';
  for (var xi = 0; xi < days.length; xi++) {
    if (xi % step !== 0 && xi !== days.length-1) continue;
    var xd = new Date(days[xi].date);
    var xl = (xd.getUTCDate()) + '/' + (xd.getUTCMonth()+1);
    xlbls += '<text x="'+xp(xi)+'" y="'+(pT+cH+18)+'" text-anchor="middle" fill="#4b5563" font-size="10">'+xl+'</text>';
  }

  // Dots with hit targets
  var dotsHTML = '';
  for (var di = 0; di < days.length; di++) {
    var dx = xp(di), dy = yp(days[di].vn);
    dotsHTML += '<circle cx="'+dx+'" cy="'+dy+'" r="3.5" fill="#3b82f6" opacity=".85"/>';
    dotsHTML += '<circle class="hit" cx="'+dx+'" cy="'+dy+'" r="12" fill="transparent"' +
      ' data-vn="'+days[di].vn+'" data-date="'+days[di].date+'" data-ord="'+days[di].orders+'"' +
      ' onmouseenter="showTip(event,this)" onmouseleave="hideTip()"/>';
  }

  container.innerHTML = '<svg viewBox="0 0 '+W+' '+H+'" width="100%" height="'+H+'" style="display:block;overflow:visible">' +
    '<defs>' +
    '<linearGradient id="ag" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0%" stop-color="#3b82f6" stop-opacity=".22"/>' +
    '<stop offset="100%" stop-color="#3b82f6" stop-opacity="0"/>' +
    '</linearGradient>' +
    '<clipPath id="cc"><rect x="'+pL+'" y="'+pT+'" width="'+cW+'" height="'+cH+'"/></clipPath>' +
    '</defs>' +
    gridHTML +
    '<g clip-path="url(#cc)">' +
    '<path d="'+area+'" fill="url(#ag)"/>' +
    '<polyline points="'+pts+'" stroke="#3b82f6" fill="none" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>' +
    '</g>' +
    dotsHTML + xlbls +
    '</svg>';
}

// ── Tooltip ───────────────────────────────────────────────────────────────────
window.showTip = function(e, el) {
  var tt  = g('tip');
  var vn  = parseFloat(el.dataset.vn);
  var ord = el.dataset.ord;
  var ts  = parseInt(el.dataset.date);
  g('tipLbl').textContent = fmtTs(ts);
  g('tipVal').textContent = clp(vn);
  g('tipSub').textContent = ord + ' \xf3rdenes';
  tt.style.left = (e.clientX + 14) + 'px';
  tt.style.top  = (e.clientY - 30) + 'px';
  tt.classList.add('show');
};
window.hideTip = function() { g('tip').classList.remove('show'); };

// ── Boot ──────────────────────────────────────────────────────────────────────
window.doUpdate    = doUpdate;
window.loadCached  = loadCached;
loadData();

})();
</script>
</body>
</html>`;
}

// ── HTTP Server ───────────────────────────────────────────────────────────────
const server = http.createServer(function(req, res) {
  const { pathname } = url.parse(req.url);

  if (pathname === '/' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(buildSPA());
    return;
  }

  if (pathname === '/api/data' && req.method === 'GET') {
    const q = url.parse(req.url, true).query;
    const d = processData(q.from || null, q.to || null);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(d || { error: 'no_data' }));
    return;
  }

  if (pathname === '/api/cache' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(listCache()));
    return;
  }

  if (pathname === '/api/events' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });
    res.write(': ok\n\n');
    sseClients.add(res);
    req.on('close', function() { sseClients.delete(res); });
    return;
  }

  if (pathname === '/api/refresh' && req.method === 'POST') {
    if (running) {
      res.writeHead(409);
      res.end(JSON.stringify({ ok: false, error: 'Ya hay un proceso en ejecución' }));
      return;
    }
    let body = '';
    req.on('data', function(d) { body += d; });
    req.on('end', function() {
      let params = {};
      try { params = JSON.parse(body); } catch {}
      const from  = params.from  || daysAgo(7);
      const to    = params.to    || today();
      const comps = params.comps || ['prev', 'month'];
      running = true;
      broadcast('Período: ' + from + ' → ' + to);
      runPipeline(from, to, comps, function(err) {
        running = false;
        if (err) {
          broadcast('ERROR: ' + err.message);
          res.writeHead(200);
          res.end(JSON.stringify({ ok: false, error: err.message }));
        } else {
          broadcast('\n✓ Completado.');
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true }));
        }
      });
    });
    return;
  }

  if (pathname === '/api/status' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ running: running }));
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.on('error', function(err) {
  if (err.code === 'EADDRINUSE') {
    console.error('\nERROR: El puerto ' + PORT + ' ya está en uso.');
    console.error('Cierra la sesión anterior del launcher o reinicia el PC.\n');
    console.error('Para forzar el cierre ejecuta en PowerShell:');
    console.error('  Stop-Process -Id (Get-NetTCPConnection -LocalPort ' + PORT + ').OwningProcess -Force\n');
  } else {
    console.error('\nERROR al iniciar servidor:', err.message);
  }
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', function() {
  console.log('\nRienda Suelta MUT — Dashboard');
  console.log('Abre: http://localhost:' + PORT);
  console.log('Ctrl+C para detener.\n');
  const { exec } = require('child_process');
  exec('start "" "http://localhost:' + PORT + '"');
});
