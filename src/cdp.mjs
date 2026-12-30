import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { once } from 'node:events';

export const problem = (status, message) => Object.assign(new Error(message), { status });

function executable() {
  const env = process.env;
  const override = env.EYECHECK_CHROME_BIN || env.CHROME_BIN;
  if (override) return override;
  const bins = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA]
    .filter(Boolean).map(base => join(base, 'Google/Chrome/Application/chrome.exe'));
  if (process.platform === 'darwin') bins.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  for (const dir of (env.PATH || '').split(delimiter).filter(Boolean)) {
    for (const name of ['google-chrome','google-chrome-stable','chromium','chromium-browser','chrome.exe'])
      bins.push(join(dir, name));
  }
  const path = bins.find(path => existsSync(path));
  if (!path) throw problem(503, 'ChromeUnavailable');
  return path;
}

function connect(url, signal) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const pending = new Map();
    const listeners = new Set();
    let seq = 0;
    function close() {
      const reason = signal.reason ?? problem(502, 'ChromeDisconnected');
      reject(reason);
      for (const op of pending.values()) op.reject(reason);
      pending.clear();
      socket.close();
    }
    signal.addEventListener('abort', close, { once: true });
    socket.onerror = socket.onclose = close;
    socket.onmessage = ({ data }) => {
      const msg = JSON.parse(data);
      if (!msg.id) {
        for (const fn of listeners) fn(msg);
        return;
      }
      const op = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) op?.reject(problem(502, 'ChromeCommandFailed'));
      else op?.resolve(msg.result);
    };
    function send(method, params = {}, sessionId) {
      return new Promise((resolve, reject) => {
        if (socket.readyState !== 1) throw signal.reason ?? problem(502, 'ChromeDisconnected');
        const id = ++seq;
        socket.send(JSON.stringify({ id, method, params, sessionId }));
        pending.set(id, { resolve, reject });
      });
    }
    socket.onopen = () => resolve({ close, send, async tab(fn) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const events = new Set();
      const dispatch = m => {
        if (m.sessionId === sessionId) for (const handler of events) handler(m.method, m.params);
      };
      listeners.add(dispatch);
      try {
        return await fn((method, params) => send(method, params, sessionId), handler => events.add(handler));
      } finally {
        listeners.delete(dispatch);
        await send('Target.closeTarget', { targetId }).catch(() => {});
      }
    } });
  });
}

async function terminate(child, exited) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    await new Promise(done => execFile(join(process.env.SystemRoot, 'System32/taskkill.exe'),
      ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 2500 }, done));
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }
  await exited;
}

// One deadline covers startup, all targets and screenshots. Only our own process tree is killed.
export async function withChrome(run, { signal, timeout = 15000, onLaunch, offlinePort } = {}) {
  if (!Number.isInteger(offlinePort) || offlinePort < 1 || offlinePort > 65535)
    throw problem(400, 'InvalidOfflinePort');
  signal?.throwIfAborted();
  const bin = executable();
  const profile = await mkdtemp(join(tmpdir(), 'eyecheck-'));
  const controller = new AbortController();
  const stop = controller.signal;
  const cancel = () => controller.abort(problem(499, 'Cancelled'));
  const timer = setTimeout(() => controller.abort(problem(504, 'InspectionTimeout')), timeout);
  let child, exited, client, killing;
  const kill = () => killing ??= terminate(child, exited);
  try {
    signal?.throwIfAborted();
    signal?.addEventListener('abort', cancel, { once: true });
    const flags = [
      '--headless=new','--disable-background-networking','--disable-sync','--disable-extensions',
      '--disable-default-apps','--disable-component-update','--no-first-run','--no-default-browser-check',
      '--disable-breakpad','--disable-gpu','--disable-crash-reporter','--disable-quic',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--disable-features=Prerender2,SpeculationRulesPrefetch,MediaRouter,OptimizationHints',
      '--remote-debugging-port=0','--user-data-dir=' + profile,
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--proxy-server=http://127.0.0.1:' + offlinePort, '--proxy-bypass-list=<-loopback>;127.0.0.1:' + offlinePort,
    ];
    child = spawn(bin, [...flags, 'about:blank'], {
      detached: process.platform !== 'win32', stdio: 'ignore', windowsHide: true,
    });
    exited = once(child, 'exit').catch(() => {});
    exited.then(() => controller.abort(problem(503, 'ChromeExited')));
    const aborted = new Promise((_, reject) => stop.addEventListener('abort', () => {
      void kill();
      reject(stop.reason);
    }, { once: true }));
    onLaunch?.({ profile, pid: child.pid });
    async function start() {
      while (!stop.aborted) {
        const text = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
        const [port, path] = text.trim().split(/\r?\n/);
        if (/^\d+$/.test(port) && /^\/devtools\/browser\/[\da-f-]{36}$/.test(path)) {
          stop.throwIfAborted();
          client = await connect('ws://127.0.0.1:' + port + path, stop);
          return run(client, stop);
        }
        await sleep(25);
      }
      throw stop.reason;
    }
    return await Promise.race([start(), aborted]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    try {
      client?.close();
    } finally {
      try { await kill(); }
      finally { await rm(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 60 }); }
    }
  }
}
