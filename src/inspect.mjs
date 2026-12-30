import http from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { measure } from './layout.mjs';
import { problem, withChrome } from './cdp.mjs';
export { problem };
export const samples = ['clean_landing','broken_mobile','leaky_page'];
export const LIMIT = 512 * 1024, FRAME = LIMIT * 6 + 4096;
const hash = data => createHash('sha256').update(data).digest('hex');
export function decode(bytes) {
  try { return new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw problem(400, 'InvalidUTF8'); }
}

export async function source(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(k => !['sample','html','viewports'].includes(k))
      || ('sample' in input) === ('html' in input)) throw problem(400, 'ChooseSampleOrHTML');
  const { sample, viewports = ['1440x900','390x844'] } = input;
  if (!Array.isArray(viewports) || !viewports.length || viewports.length > 4 ||
      new Set(viewports).size !== viewports.length || viewports.some(v =>
        typeof v !== 'string' || !/^[1-9]\d{2,3}x[1-9]\d{2,3}$/.test(v)
        || v.split('x').some(n => +n < 240 || +n > 2560))) throw problem(400, 'InvalidViewports');
  if ('sample' in input && !samples.includes(sample)) throw problem(400, 'UnknownSample');
  const html = sample ? decode(await readFile(new URL('../samples/' + sample + '.html', import.meta.url))) : input.html;
  if (typeof html !== 'string' || !html.trim() || !html.isWellFormed()
      || /^(?:https?:|file:|\/\/)[^<>\s]*$/i.test(html.trim())) throw problem(400, 'InvalidHTML');
  if (Buffer.byteLength(html) > LIMIT) throw problem(413, 'HTMLTooLarge');
  return { html, viewports };
}

function host(html) {
  // A fresh sandboxed origin per inspection. Proxy fallbacks cannot forward traffic.
  const server = http.createServer((req, res) => {
    if (req.url !== '/' || req.method !== 'GET' || req.headers.host !== '127.0.0.1:' + server.address().port)
      return res.writeHead(404).end();
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'X-DNS-Prefetch-Control': 'off', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; sandbox allow-scripts; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src http: https: data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    });
    res.end(html);
  });
  server.on('connect', (_, socket) => socket.destroy());
  server.on('upgrade', (_, socket) => socket.destroy());
  return server;
}

async function snapshot(send, listen, origin, viewport, summary) {
  const [width, height] = viewport.split('x').map(Number);
  const blocked = new Set(), failures = [], console_errors = [], page_errors = [];
  const norm = text => String(text).replaceAll(origin, '<local>').slice(0,240);
  const loaded = Promise.withResolvers();
  const completed = new Set();
  let documentLoader;
  let events = 0, documentAllowed = false;
  listen((name, p) => {
    if (name === 'Fetch.requestPaused') {
      const { requestId, request } = p;
      const allow = !documentAllowed && p.resourceType === 'Document' && request.url === origin + '/';
      if (allow) documentAllowed = true;
      else if (!request.url.startsWith(origin + '/') && blocked.size < 256) blocked.add(norm(request.url));
      const action = allow ? send('Fetch.continueRequest', { requestId }) :
        send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      action.catch(() => failures.push(true));
    }
    if (name === 'Page.lifecycleEvent' && p.name === 'load') {
      completed.add(p.loaderId);
      if (p.loaderId === documentLoader) loaded.resolve();
    }
    if (++events > 20000) return;
    if (name === 'Runtime.exceptionThrown') {
      const d = p.exceptionDetails;
      page_errors.push(norm((d.exception?.description ?? d.text).split('\n')[0]));
    }
    if (name === 'Runtime.consoleAPICalled' && p.type === 'error')
      console_errors.push(norm(p.args.slice(0,8).map(a => a.value ?? a.description).join(' ')));
    if (name === 'Log.entryAdded' && p.entry.level === 'error' && p.entry.source === 'security') {
      const url = p.entry.text.match(/(?:https?|wss?):\/\/[^'"\s]+/)?.[0];
      if (url && !url.startsWith(origin + '/')) blocked.add(norm(url));
    }
  });
  await send('Page.enable');
  await send('Page.setLifecycleEventsEnabled', { enabled: true });
  // Peer connections do not use the Fetch pipeline.
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: "for (const k of ['RTCPeerConnection','webkitRTCPeerConnection','WebTransport']) Object.defineProperty(globalThis,k,{value:undefined,configurable:false})"
  });
  await send('Network.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const { frameId, loaderId, errorText } = await send('Page.navigate', { url: origin + '/' });
  if (errorText) throw problem(422, 'NavigationFailed');
  documentLoader = loaderId;
  if (!completed.has(loaderId)) await loaded.promise;
  const { executionContextId } = await send('Page.createIsolatedWorld', { frameId, worldName: 'eyecheck' });
  const { result } = await send('Runtime.evaluate', {
    contextId: executionContextId, returnByValue: true, expression: '(' + measure.toString() + ')()'
  });
  const details = result.value;
  if (!details || details.tooLarge || failures.length || events > 20000 || blocked.size >= 256)
    throw problem(422, 'PageTooComplex');
  Object.assign(details, { console_errors: [...console_errors], page_errors: [...page_errors], blocked_external_requests: [...blocked].sort() });
  if (JSON.stringify(details).length > 256 * 1024) throw problem(413, 'ReportTooLarge');
  const counts = Object.fromEntries(Object.entries(details).map(([k,v]) =>
    [k, Array.isArray(v) ? v.length : typeof v === 'number' ? v : Number(v.detected)]));
  const weights = { horizontal_overflow: 20, element_overlaps: 10, broken_images: 10, console_errors: 5,
    page_errors: 15, blocked_external_requests: 12, inline_style_count: 3, low_contrast_texts: 8, injection_signals: 20 };
  const score = Math.max(0, 100 - Object.keys(weights).reduce((n,k) => n + counts[k]*weights[k], 0));
  if (summary) return { viewport, score, counts };
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const png = Buffer.from(data, 'base64');
  if (png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height) throw problem(502, 'ScreenshotSize');
  return { viewport, score, ...details, screenshot_sha256: hash(png) };
}

export async function inspect({ html, viewports }, summary, signal, options = {}) {
  const server = host(html);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const offlinePort = server.address().port;
    const origin = 'http://127.0.0.1:' + offlinePort;
    return await withChrome(async browser => {
      const reports = [];
      for (const viewport of viewports)
        reports.push(await browser.tab((send,listen) => snapshot(send,listen,origin,viewport,summary)));
      const score = Math.round(reports.reduce((sum,v) => sum + v.score,0) / reports.length);
      const report = { data_only: true, score, viewports: reports };
      return { ...report, evidence_sha256: hash(JSON.stringify([hash(html), report])) };
    }, { ...options, offlinePort, signal });
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
