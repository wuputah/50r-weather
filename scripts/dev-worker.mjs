import { spawn } from 'node:child_process';

const children = [];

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
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  process.exit(exitCode);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

start('worker', 'pnpm', ['--dir', 'worker', 'dev', '--port', '8787']);
start('app', 'pnpm', ['dev'], { VITE_API_BASE: 'http://127.0.0.1:8787' });
