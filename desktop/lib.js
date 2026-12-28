'use strict';
const fs = require('fs'), path = require('path'), cp = require('child_process');

const SKIP = new Set(['.git', 'node_modules', 'dist', 'build', 'out', '.next', 'target', 'venv', '.venv', '__pycache__', '.cache', 'coverage', '.idea', '.vscode', 'Pods', '.DS_Store', '.gradle']);
const SECRET_RE = /(^|\/)(\.env(\.(?!example$|sample$|template$)[^/]*)?|id_rsa[^/]*|id_ed25519[^/]*|[^/]+\.pem|[^/]+\.p12|\.npmrc|\.netrc|credentials(\.json)?)$/i;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tail = (s, n) => (s.length > n ? '...[earlier output trimmed]\n' + s.slice(-n) : s);

function resolveIn(root, rel, { write = false } = {}) {
  if (typeof rel !== 'string' || rel.includes('\0')) throw new Error('Invalid path');
  const norm = rel.replace(/\\/g, '/');
  if (SECRET_RE.test(norm)) throw new Error('Blocked: this looks like a secrets file (' + norm + ').');
  if (write && /^\.git(\/|$)/.test(norm)) throw new Error('Blocked: the .git folder cannot be edited.');
  const abs = path.resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('Path escapes the workspace');
  let probe = abs;
  while (!fs.existsSync(probe) && probe !== root) probe = path.dirname(probe);
  const real = fs.realpathSync(probe), realRoot = fs.realpathSync(root);
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw new Error('Path escapes the workspace through a symlink');
  return abs;
}
async function walk(root, cap = 20000) {
  const out = [];
  async function rec(dir, pre) {
    let ents; try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (out.length >= cap) return;
      if (SKIP.has(e.name) || e.isSymbolicLink()) continue;
      if (e.isDirectory()) await rec(path.join(dir, e.name), pre + e.name + '/');
      else if (e.isFile() && !SECRET_RE.test(pre + e.name)) out.push(pre + e.name);
    }
  }
  await rec(root, '');
  return out;
}
async function readFile(root, rel) {
  const abs = resolveIn(root, rel);
  const st = await fs.promises.stat(abs);
  if (st.size > 2e6) throw new Error('File too large (' + st.size + ' bytes)');
  return fs.promises.readFile(abs, 'utf8');
}
async function writeFile(root, rel, content) {
  const abs = resolveIn(root, rel, { write: true });
  await fs.promises.mkdir(path.dirname(abs), { recursive: true });
  await fs.promises.writeFile(abs, String(content), 'utf8');
}
async function removeFile(root, rel) {
  const abs = resolveIn(root, rel, { write: true });
  await fs.promises.rm(abs, { force: true });
}

/* ---- command policy ---- */
const DENY = [/\bsudo\b/, /\bmkfs/, /\bdd\s+if=/, /:\(\)\s*\{/, /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(sh|bash|zsh)\b/, /\brm\s+(-\S+\s+)*(\/|~|\$HOME)(\s|$)/, /\bchmod\s+-R\s+\S+\s+\//, />\s*\/dev\/(sd|disk|nvme)/];
const DANGER = [/\brm\s+(-\S*[rf]\S*|--recursive|--force)/, /\bgit\s+(reset\s+--hard|clean\s+-\S*f|push\b.*(--force|\s-f\b)|checkout\s+--\s|restore\b)/, /\b(drop|truncate)\s+(table|database)\b/i, /\bmv\b.*\s\/(\s|$)/];
const SAFE = [
  /^(ls|pwd|cat|head|tail|wc|echo|which|whoami|date|tree|file|stat|du|df)(\s|$)/,
  /^git\s+(status|log|diff|show|branch|rev-parse|blame|ls-files|remote\s+-v|describe|shortlog|stash\s+list)(\s|$)/,
  /^(npm|pnpm|yarn|bun)\s+(run\s+)?(test|lint|build|typecheck|type-check|check|format:check)(\s|$)/,
  /^(npm|pnpm|yarn)\s+(ls|list|outdated|audit)(\s|$)/,
  /^npx\s+(--no-install\s+)?(tsc|eslint|vitest|jest|mocha|prettier\s+--check)(\s|$)/,
  /^(tsc|eslint|vitest|jest|pytest|ruff|mypy|flake8)(\s|$)/,
  /^python3?\s+-m\s+(pytest|unittest|compileall|py_compile|mypy|ruff)(\s|$)/,
  /^(python3?|node)\s+(--version|-v)$/,
  /^go\s+(test|vet|build|list)(\s|$)/,
  /^cargo\s+(test|check|build|clippy|fmt\s+--check)(\s|$)/,
  /^(make|just)\s+(test|check|lint|build)(\s|$)/
];
const META = /[;&|<>`$\n\r\\]|\$\(/;
function classify(cmd) {
  const c = String(cmd).trim();
  if (DENY.some(r => r.test(c))) return 'deny';
  if (DANGER.some(r => r.test(c))) return 'danger';
  if (META.test(c) || !SAFE.some(r => r.test(c))) return 'ask';
  const toks = c.split(/\s+/).slice(1);
  if (toks.some(t => /^(\/|~)/.test(t) || /(^|\/)\.\.(\/|$)/.test(t) || SECRET_RE.test(t))) return 'ask';
  return 'safe';
}
function spawnCmd({ cwd, command, docker }) {
  const win = process.platform === 'win32';
  if (docker) {
    try { cp.execFileSync('docker', ['--version'], { stdio: 'ignore' }); } catch { throw new Error('Docker is not installed or not running.'); }
    return cp.spawn('docker', ['run', '--rm', '-v', `${cwd}:/work`, '-w', '/work', docker, 'sh', '-c', command], { detached: !win, stdio: ['ignore', 'pipe', 'pipe'] });
  }
  const sh = win ? 'cmd.exe' : (process.env.SHELL && fs.existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/sh');
  const env = { ...process.env, CI: '1', NO_COLOR: '1', FORCE_COLOR: '0', PATH: [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(path.delimiter) };
  return cp.spawn(sh, win ? ['/d', '/s', '/c', command] : ['-lc', command], { cwd, env, detached: !win, stdio: ['ignore', 'pipe', 'pipe'] });
}
const killTree = child => { try { process.platform === 'win32' ? cp.spawn('taskkill', ['/pid', String(child.pid), '/t', '/f']) : process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} } };
function run({ cwd, command, timeoutMs, docker, onChunk }) {
  return new Promise(resolve => {
    let child; try { child = spawnCmd({ cwd, command, docker }); } catch (e) { return resolve({ code: -1, out: 'Failed to start: ' + e.message }); }
    let out = '', timedOut = false;
    const add = d => { const s = d.toString(); out += s; if (out.length > 400000) out = out.slice(-200000); onChunk && onChunk(s); };
    child.stdout.on('data', add); child.stderr.on('data', add);
    const t = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
    child.on('error', e => { clearTimeout(t); resolve({ code: -1, out: out + '\n' + e.message }); });
    child.on('close', code => { clearTimeout(t); resolve({ code: code == null ? -1 : code, out: tail(out, 30000), timedOut }); });
  });
}
async function authorize(o, ctx) {
  const command = String(o.command || '').trim();
  if (!command) throw new Error('Empty command');
  let level = classify(command);
  if (level === 'deny') return { blocked: true, out: 'Blocked: this command is never allowed.' };
  if (!ctx.trusted && level === 'safe') level = 'ask';
  if (o.docker && level === 'ask') level = 'safe';
  if (ctx.confirmAll && level === 'safe') level = 'ask';
  if (level !== 'safe' && !(await ctx.confirm(level, command))) return { denied: true, out: 'The user denied this command.' };
  return null;
}
async function runPolicy(o, ctx) {
  const stop = await authorize(o, ctx); if (stop) return stop;
  return run({ cwd: o.root, command: String(o.command).trim(), timeoutMs: Math.min(Math.max(o.timeout || 120, 5), 900) * 1000, docker: o.docker, onChunk: ctx.onChunk });
}
const bg = new Map(); let bgN = 0;
async function bgStart(o, ctx) {
  const stop = await authorize(o, ctx); if (stop) return stop;
  let child; try { child = spawnCmd({ cwd: o.root, command: String(o.command).trim(), docker: o.docker }); } catch (e) { return { out: 'Failed to start: ' + e.message }; }
  const id = 'bg' + (++bgN), e = { child, buf: '' };
  const add = d => { e.buf += d.toString(); if (e.buf.length > 60000) e.buf = e.buf.slice(-30000); };
  child.stdout.on('data', add); child.stderr.on('data', add); child.on('error', er => add(er.message));
  bg.set(id, e); await sleep(3000);
  return { id, running: child.exitCode === null, out: tail(e.buf, 4000) };
}
function bgOut(id) { const e = bg.get(id); if (!e) throw new Error('No such background process: ' + id); return { running: e.child.exitCode === null, out: tail(e.buf, 8000) }; }
function bgStop(id) { const e = bg.get(id); if (!e) throw new Error('No such background process: ' + id); killTree(e.child); bg.delete(id); return { stopped: true }; }
function stopAll() { for (const e of bg.values()) killTree(e.child); bg.clear(); }

const GIT_OK = new Set(['log', 'show', 'status', 'diff', 'blame', 'branch', 'rev-parse', 'ls-files', 'describe', 'shortlog', 'diff-tree']);
function gitRun(root, args) {
  return new Promise((res, rej) => {
    if (!Array.isArray(args) || !GIT_OK.has(args[0])) return rej(new Error('git subcommand not allowed'));
    if (args.some(a => typeof a !== 'string' || /^--(output|ext-diff|textconv|exec|upload-pack)/.test(a))) return rej(new Error('git option not allowed'));
    cp.execFile('git', args, { cwd: root, maxBuffer: 8e6, timeout: 30000, env: { ...process.env, GIT_PAGER: 'cat', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } }, (e, so, se) => res({ out: (e && !so ? (se || e.message) : so).trim().slice(0, 60000) }));
  });
}
module.exports = { resolveIn, walk, readFile, writeFile, removeFile, classify, run, runPolicy, bgStart, bgOut, bgStop, stopAll, gitRun, SECRET_RE };
