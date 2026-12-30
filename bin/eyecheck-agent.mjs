#!/usr/bin/env node
import { open, lstat } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { source, LIMIT, decode } from '../src/inspect.mjs';
import { sandboxSignature, solveWork } from '../web/protocol.js';

function requireThat(value, message = 'InvalidArguments') {
  if (!value) throw Error(message);
}
async function localFile(file) {
  requireThat(file && !/^(?:[\\/]{2}|[a-z][a-z+.-]*:\/\/)/i.test(file), 'LocalFilesOnly');
  const stat = await lstat(file);
  requireThat(stat.isFile(), 'LocalFilesOnly');
  requireThat(stat.size <= LIMIT, 'HTMLTooLarge');
  const fd = await open(file, 'r');
  try {
    const info = await fd.stat();
    requireThat(info.isFile() && info.size <= LIMIT, 'HTMLTooLarge');
    const buf = Buffer.alloc(LIMIT + 1);
    let size = 0;
    while (size <= LIMIT) {
      const { bytesRead } = await fd.read(buf, size, buf.length - size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    requireThat(size <= LIMIT, 'HTMLTooLarge');
    return decode(buf.subarray(0, size));
  } finally { await fd.close(); }
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const work = cmd === 'inspect-via-work', discover = cmd === 'discover';
  requireThat(work || discover || cmd === 'summary' || cmd === 'inspect-via-x402-sandbox');
  const flags = ['base', ...discover ? [] : ['sample','html','viewports'], ...work ? ['owner-id'] : []];
  const { values, tokens } = parseArgs({ args, tokens: true,
    options: Object.fromEntries(flags.map(k => [k, { type: 'string' }])) });
  requireThat(tokens.length === Object.keys(values).length);
  const base = values.base ?? process.env.EYECHECK_BASE_URL ?? 'http://127.0.0.1:8790';
  requireThat(/^http:\/\/(?:127\.0\.0\.1|localhost)(?::[1-9]\d{0,4})?$/.test(base)
    && new URL(base).port !== '4173', 'LoopbackOnly');
  const request = async (path, body, headers = {}, expected = 200) => {
    const res = await fetch(base + path, { redirect: 'error', signal: AbortSignal.timeout(20000),
      method: body ? 'POST' : 'GET', headers: { 'Content-Type':'application/json', ...headers },
      body: body && JSON.stringify(body) });
    requireThat(res.status === expected, 'HTTP' + res.status);
    return res.json();
  };
  if (discover) return request('/.well-known/agent-card.json');
  requireThat(('sample' in values) !== ('html' in values));
  const input = 'html' in values ? { html: await localFile(values.html) } : { sample: values.sample };
  if ('viewports' in values) input.viewports = values.viewports.split(',');
  await source(input);
  if (cmd === 'summary') return request('/v1/summary', input);
  if (work) requireThat(/^[\w.-]{1,80}$/.test(values['owner-id'] ?? ''));
  const offer = await request('/v1/inspect', input, {}, 402);
  if (!work) return request('/v1/inspect', input, { 'PAYMENT-SIGNATURE': sandboxSignature(offer) });
  const consent = { owner_id: values['owner-id'], scope: 'public-data-cleaning',
    max_tasks_per_day: 3, expires_at: new Date(Date.now() + 120000).toISOString() };
  const job = await request('/v1/work/challenge', {}, { 'X-Owner-Consent': JSON.stringify(consent) });
  const grant = await request('/v1/work/submit', solveWork(job));
  return request('/v1/inspect', input, { 'X-Access-Receipt': grant.receipt });
}

try { console.log(JSON.stringify(await main())); }
catch (e) {
  console.error(/^(?:HTTP\d+|LoopbackOnly|LocalFilesOnly|HTMLTooLarge|Invalid\w+|UnknownSample)$/.test(e.message)
    ? e.message : 'EyeCheck request failed. See README.md.');
  process.exitCode = 1;
}
