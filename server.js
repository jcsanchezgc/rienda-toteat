/**
 * server.js - Servidor local para el dashboard Rienda Suelta MUT
 * Uso: node server.js  (o doble clic en server.bat)
 * Abre: http://localhost:3000
 */
const http = require('http');
const fs   = require('fs');
const path = require('path');
const url  = require('url');
const { spawn, exec } = require('child_process');

const PORT = 3000;
const DIR  = 'C:\\toteat_scraper';
const NODE = 'C:\\toteat_scraper_setup\\node-v20.11.1-win-x64\\node.exe';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'application/javascript',
  '.css':  'text/css',
  '.json': 'application/json',
  '.png':  'image/png',
  '.txt':  'text/plain',
};

// ── Estado de auto-actualización ─────────────────────────────────────────────
const AUTO_STATE_FILE = path.join(DIR, 'server_state.json');

const autoState = {
  interval:    60,    // minutos entre auto-actualizaciones
  enabled:     false,
  running:     false,
  lastUpdate:  null,  // ISO string de última actualización exitosa
  lastError:   null,
  lastFrom:    null,
  lastTo:      null,
  timer:       null,
};

// Cargar estado persistido
try {
  const s = JSON.parse(fs.readFileSync(AUTO_STATE_FILE, 'utf8'));
  autoState.interval   = s.interval   || 60;
  autoState.enabled    = s.enabled    || false;
  autoState.lastUpdate = s.lastUpdate || null;
  autoState.lastFrom   = s.lastFrom   || null;
  autoState.lastTo     = s.lastTo     || null;
} catch {}

function saveAutoState() {
  try {
    fs.writeFileSync(AUTO_STATE_FILE, JSON.stringify({
      interval:   autoState.interval,
      enabled:    autoState.enabled,
      lastUpdate: autoState.lastUpdate,
      lastFrom:   autoState.lastFrom,
      lastTo:     autoState.lastTo,
    }), 'utf8');
  } catch {}
}

function dateOnly(d) { return d.toISOString().slice(0, 10); }

function runJob(from, to, onLine, onDone) {
  if (autoState.running) { onDone('already_running'); return; }
  autoState.running = true;

  const scraper = spawn(NODE, [
    'scrape_rienda.js', '--from', from, '--to', to, '--comps', 'prev,month,year', '--auto'
  ], { cwd: DIR });

  const scraperBuf = [];
  scraper.stdout.on('data', d => { d.toString().split('\n').filter(l => l.trim()).forEach(l => { scraperBuf.push(l); onLine(l); }); });
  scraper.stderr.on('data', d => { d.toString().split('\n').filter(l => l.trim()).forEach(l => { scraperBuf.push('! ' + l); onLine('! ' + l); }); });

  scraper.on('close', code => {
    if (code !== 0) {
      autoState.running = false;
      autoState.lastError = `Scraper falló (código ${code})`;
      onDone('scraper_error', scraperBuf);
      return;
    }
    onLine('Generando dashboard...');
    const builder = spawn(NODE, ['build_dashboard.js'], { cwd: DIR });
    builder.stdout.on('data', d => { d.toString().split('\n').filter(l => l.trim()).forEach(l => onLine(l)); });
    builder.on('close', code2 => {
      autoState.running = false;
      if (code2 === 0) {
        autoState.lastUpdate = new Date().toISOString();
        autoState.lastFrom   = from;
        autoState.lastTo     = to;
        autoState.lastError  = null;
        saveAutoState();
        onDone('success');
      } else {
        autoState.lastError = 'Error al generar dashboard';
        onDone('build_error');
      }
    });
  });

  return scraper;
}

// ── Programación de auto-actualización ───────────────────────────────────────
function scheduleNext() {
  clearTimeout(autoState.timer);
  if (!autoState.enabled) return;
  autoState.timer = setTimeout(runAutoJobSilent, autoState.interval * 60000);
  console.log(`[auto] Próxima actualización en ${autoState.interval} min`);
}

function runAutoJobSilent() {
  const today = dateOnly(new Date());
  const from  = autoState.lastFrom || dateOnly(new Date(Date.now() - 30 * 86400000));
  const to    = today;
  console.log(`[auto] Iniciando actualización automática: ${from} → ${to}`);
  runJob(from, to,
    l => console.log('[auto] ' + l),
    (result) => {
      if (result === 'success') {
        console.log('[auto] Actualización completada: ' + autoState.lastUpdate);
      } else {
        console.log('[auto] Error: ' + result);
      }
      scheduleNext();
    }
  );
}

// Si auto estaba habilitado, arrancar
if (autoState.enabled) scheduleNext();

// ── Servidor HTTP ─────────────────────────────────────────────────────────────
const server = http.createServer((req, res) => {
  const parsed   = url.parse(req.url, true);
  const pathname = parsed.pathname;

  res.setHeader('Access-Control-Allow-Origin',  '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  // ── GET /ping ───────────────────────────────────────────────────────────────
  if (req.method === 'GET' && pathname === '/ping') {
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  // ── GET /status ─────────────────────────────────────────────────────────────
  if (req.method === 'GET' && pathname === '/status') {
    const nextUpdate = autoState.enabled && autoState.lastUpdate
      ? new Date(new Date(autoState.lastUpdate).getTime() + autoState.interval * 60000).toISOString()
      : null;
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({
      lastUpdate:   autoState.lastUpdate,
      running:      autoState.running,
      autoEnabled:  autoState.enabled,
      autoInterval: autoState.interval,
      nextUpdate,
      lastError:    autoState.lastError,
      lastFrom:     autoState.lastFrom,
      lastTo:       autoState.lastTo,
    }));
    return;
  }

  // ── GET|POST /config ────────────────────────────────────────────────────────
  if (pathname === '/config') {
    if (req.method === 'GET') {
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({ interval: autoState.interval, enabled: autoState.enabled }));
      return;
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', () => {
        try {
          const obj = JSON.parse(body);
          if (typeof obj.interval === 'number' && obj.interval >= 15) {
            autoState.interval = Math.round(obj.interval);
          }
          if (typeof obj.enabled === 'boolean') {
            autoState.enabled = obj.enabled;
            if (obj.enabled) scheduleNext();
            else { clearTimeout(autoState.timer); autoState.timer = null; }
          }
          saveAutoState();
          res.writeHead(200, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({ ok: true, interval: autoState.interval, enabled: autoState.enabled }));
        } catch {
          res.writeHead(400, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({ error: 'JSON invalido' }));
        }
      });
      return;
    }
  }

  // ── POST /actualizar ────────────────────────────────────────────────────────
  if (req.method === 'POST' && pathname === '/actualizar') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      let from, to;
      try { ({ from, to } = JSON.parse(body)); } catch {}

      if (!from || !to || from > to) {
        res.writeHead(400, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({ error: 'Fechas invalidas' }));
        return;
      }

      res.writeHead(200, {
        'Content-Type':  'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection':    'keep-alive',
      });

      const send = (msg, extra) => {
        const payload = Object.assign({ msg }, extra || {});
        res.write('data: ' + JSON.stringify(payload) + '\n\n');
      };

      send('Iniciando extraccion: ' + from + ' -> ' + to);
      send('El browser se abrira si la sesion expiro. Ingresa tus credenciales si aparece.');

      const proc = runJob(from, to,
        l  => send(l),
        (result, buf) => {
          if (result === 'already_running') {
            send('Ya hay una actualizacion en curso. Espera a que termine.', { done: true, error: true });
            res.end();
          } else if (result === 'success') {
            send('Dashboard actualizado correctamente.', { done: true, success: true });
            res.end();
          } else if (result === 'scraper_error') {
            send('', { done: true, error: true, errorDetail: (buf || []).slice(-5).join('\n') });
            res.end();
          } else {
            send('Error al generar el dashboard.', { done: true, error: true });
            res.end();
          }
        }
      );

      req.on('close', () => {
        try { if (proc && proc.kill) proc.kill(); } catch {}
      });
    });
    return;
  }

  // ── Archivos estaticos ──────────────────────────────────────────────────────
  let filePath = pathname === '/' ? '/dashboard.html' : pathname;
  filePath = path.normalize(path.join(DIR, filePath));

  if (!filePath.startsWith(DIR)) {
    res.writeHead(403); res.end(); return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('');
  console.log('  Rienda Suelta MUT -- Dashboard');
  console.log('  http://localhost:' + PORT);
  console.log('  Auto-update: ' + (autoState.enabled ? `cada ${autoState.interval} min` : 'deshabilitado'));
  console.log('  Ctrl+C para detener');
  console.log('');
  setTimeout(() => exec('start http://localhost:' + PORT), 600);
});
