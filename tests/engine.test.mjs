import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import http from 'node:http';
import { inspect, source, samples, LIMIT } from '../src/inspect.mjs';
import { withChrome } from '../src/cdp.mjs';
import { listen } from './helpers.mjs';

const digest = /^[0-9a-f]{64}$/;
export function gone({pid, profile}) {
  assert.ok(pid);
  assert.throws(() => process.kill(pid, 0), { code:'ESRCH' });
  assert.equal(existsSync(profile), false);
}
test('UTF-8 byte limit, exclusive input, strict dimensions', async () => {
  for (const data of [{}, {url:'http://example.invalid'}, {html:'https://example.invalid'}, {sample:'../bad'}, {sample:'clean_landing',html:'x'},
    {html:'\ud800'}, {html:'猫'.repeat(180000)}, ...[null,[],['0300x300'],['390X844'],['360x2561'],['239x400'],
      ['300x300','300x300'],['300x300','301x300','302x300','303x300','304x300']].map(viewports=>({html:'x',viewports}))])
    await assert.rejects(source(data));
  assert.equal((await source({html:'a'.repeat(LIMIT)})).html.length, LIMIT);
});

test('four independent viewports, non-HTTP peer interfaces absent', async()=>{
  const viewports=['240x240','360x640','768x1024','1280x720'];
  const html='<script>if (window.RTCPeerConnection || window.WebTransport) console.error("peer enabled")</script><p>Ready</p>';
  const result=await inspect(await source({html,viewports}),true);
  assert.deepEqual(result.viewports.map(v=>v.viewport),viewports);
  assert.equal(result.score,100);
});

test('offline port is mandatory before browser startup', async () => {
  for (const offlinePort of [undefined, null, 0, -1, 65536, 80.5, '80'])
    await assert.rejects(withChrome(() => {}, {offlinePort}), /InvalidOfflinePort/);
});

test('failed Chrome spawn also removes the allocated directory',async()=>{
  const old=process.env.EYECHECK_CHROME_BIN;
  process.env.EYECHECK_CHROME_BIN='eyecheck-nonexistent-binary';
  let profile;
  try {
    await assert.rejects(withChrome(()=>{}, {offlinePort:1, onLaunch:x=>profile=x.profile}),/ChromeExited/);
    assert.ok(profile && !existsSync(profile));
  } finally {
    if(old===undefined) delete process.env.EYECHECK_CHROME_BIN;
    else process.env.EYECHECK_CHROME_BIN=old;
  }
});

for (const sample of samples) test('Chrome ' + sample, async t => {
  let launch;
  const page = await source({sample});
  const report = await inspect(page,false,undefined,{ onLaunch:x => launch=x });
  gone(launch);
  assert.match(report.evidence_sha256,digest);
  assert.equal(report.data_only,true);
  const [d,m] = report.viewports;
  for (const v of [d,m]) assert.match(v.screenshot_sha256,digest);
  t.diagnostic(JSON.stringify([report.score,d.score,m.score,m.horizontal_overflow.pixels,m.element_overlaps,m.low_contrast_texts]));
  if (sample === 'clean_landing') {
    assert.equal(report.score,100);
    assert.deepEqual(await inspect(page,false),report);
  } else if (sample === 'broken_mobile') {
    assert.equal(d.horizontal_overflow.detected,false);
    assert.equal(m.horizontal_overflow.detected,true);
    assert.ok(m.horizontal_overflow.pixels > 0 && m.horizontal_overflow.selectors.length);
    assert.equal(m.element_overlaps.length,2);
    assert.ok(m.element_overlaps.every(p=>p.area>0));
    assert.equal(m.broken_images.length,1);
    assert.equal(m.page_errors.length,1);
  } else {
    assert.equal(m.inline_style_count,1);
    assert.ok(m.low_contrast_texts[0].ratio<4.5);
    assert.equal(m.injection_signals[0].hidden,true);
    assert.deepEqual(m.blocked_external_requests,['https://metrics.invalid/pixel.gif']);
  }
  const brief = await inspect(page,true);
  assert.equal(brief.score,report.score);
  for (const v of brief.viewports) {
    assert.deepEqual(Object.keys(v),['viewport','score','counts']);
    assert.equal(Object.keys(v.counts).length,9);
    assert.ok(Object.values(v.counts).every(Number.isInteger));
  }
});

test('another loopback port receives zero requests, including CSP and Fetch paths',async t=>{
  let hits = 0;
  const url = await listen(t,http.createServer((_,res)=>{hits++;res.end();}));
  const html = '<!doctype html><p>Nested <b>text</b></p><img src="'+url+'/pixel">'+
    '<script>console.error("demo");fetch("'+url+'/api").catch(()=>{})</script>';
  const [v] = (await inspect(await source({html,viewports:['390x844']}),false)).viewports;
  assert.equal(hits,0);
  assert.deepEqual(v.blocked_external_requests,[url+'/api',url+'/pixel']);
  assert.deepEqual(v.console_errors,['demo']);
  assert.equal(v.element_overlaps.length,0);
});

test('exception, cancellation and deadline kill the live browser and clean profiles', async () => {
  for (const mode of ['throw','cancel','timeout']) {
    const ctrl = new AbortController();
    let launch;
    await assert.rejects(withChrome(async c=>{
      await c.send('Browser.getVersion');
      if (mode==='throw') throw Error('test exception');
      if (mode==='cancel') ctrl.abort();
      return new Promise(()=>{});
    },{ offlinePort:1, signal:ctrl.signal, timeout:mode==='timeout'?1500:15000, onLaunch:x=>launch=x }),
    mode==='throw'?/test exception/:mode==='cancel'?/Cancelled/:/InspectionTimeout/);
    gone(launch);
  }
});
