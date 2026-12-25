import { spawn } from 'node:child_process';
import { networkInterfaces } from 'node:os';

function getLanIp() {
  for (const addrs of Object.values(networkInterfaces())) {
    for (const addr of addrs ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        return addr.address;
      }
    }
  }
  return '127.0.0.1';
}

const children = [];
let cronTimer = null;
let initialCronTimer = null;

function start(name, cmd, args, extraEnv = {}) {
  const child = spawn(cmd, args, {
    stdio: ['inherit', 'pipe', 'pipe'],
    env: { ...process.env, ...extraEnv },
  });

  const prefix = `[${name}] `;
  for (const stream of [child.stdout, child.stderr]) {
    let buf = '';
    stream?.on('data', (chunk) => {
      buf += chunk.toString();
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        process.stdout.write(`${prefix}${line}\n`);
      }
    });
    stream?.on('end', () => {
      if (buf) process.stdout.write(`${prefix}${buf}\n`);
    });
  }

  child.on('exit', (code) => {
    shutdown(code ?? 0);
  });

  children.push(child);
  return child;
}

let shuttingDown = false;
function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (initialCronTimer) {
    clearTimeout(initialCronTimer);
    initialCronTimer = null;
  }
  if (cronTimer) {
    clearInterval(cronTimer);
    cronTimer = null;
  }
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  process.exit(exitCode);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

const apiBase = process.env.VITE_API_BASE || `http://${getLanIp()}:8787`;
const CRON_INTERVAL_MS = 5 * 60 * 1000;
const INITIAL_CRON_RETRY_MS = 500;
const INITIAL_CRON_MAX_ATTEMPTS = 60;

async function triggerLocalCron({ quietConnectionError = false } = {}) {
  if (shuttingDown) return false;
  try {
    const res = await fetch('http://127.0.0.1:8787/cdn-cgi/local/scheduled');
    if (res.ok) {
      process.stdout.write('[cron] refreshed local Worker snapshot\n');
      return true;
    }
    process.stdout.write(`[cron] refresh failed: HTTP ${res.status}\n`);
    return true;
  } catch (err) {
    if (!quietConnectionError) {
      process.stdout.write(`[cron] refresh error: ${err instanceof Error ? err.message : String(err)}\n`);
    }
    return false;
  }
}

function startCronSchedule() {
  if (shuttingDown || cronTimer) return;
  cronTimer = setInterval(() => {
    void triggerLocalCron();
  }, CRON_INTERVAL_MS);
}

async function runInitialLocalCron(attempt = 1) {
  initialCronTimer = null;
  if (shuttingDown) return;

  const reached = await triggerLocalCron({ quietConnectionError: attempt < INITIAL_CRON_MAX_ATTEMPTS });
  if (reached || attempt >= INITIAL_CRON_MAX_ATTEMPTS) {
    startCronSchedule();
    return;
  }

  initialCronTimer = setTimeout(() => {
    void runInitialLocalCron(attempt + 1);
  }, INITIAL_CRON_RETRY_MS);
}

start('worker', 'pnpm', ['--dir', 'worker', 'dev', '--ip', '0.0.0.0', '--port', '8787']);
start('app', 'pnpm', ['dev'], { VITE_API_BASE: apiBase });

// Wrangler doesn't auto-fire Cron Triggers in local dev; refresh on startup and every */5 * * * *
void runInitialLocalCron();
