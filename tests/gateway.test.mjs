import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { createAuth } from '../src/auth.mjs';
import { createPayments } from '../src/x402.mjs';
import { createServer } from '../src/server.mjs';
import { inspect, LIMIT } from '../src/inspect.mjs';
import { solveWork, sandboxSignature } from '../web/protocol.js';
import { listen, post, sample, consent } from './helpers.mjs';

test('calendar dates, daily quota, canary, expiry, signatures and process isolation',()=>{
  let now = Date.now();
  const auth = createAuth(()=>now);
  for (const expires_at of ['2099-02-29T00:00:00Z','2099-04-31T01:02:03Z','2099-01-01','2099-01-01T24:00:00Z'])
    assert.throws(()=>auth.challenge(JSON.stringify({...consent(),expires_at})),/OwnerConsent/);
  const issue = ()=>auth.challenge(JSON.stringify(consent()));
  const wrong = solveWork(issue());
  wrong.canary.code='XX-11';
  assert.throws(()=>auth.submit(wrong),/CanaryFailed/);
  assert.throws(()=>auth.submit(wrong),/InvalidOrUsed/);
  const {receipt} = auth.submit(solveWork(issue()));
  assert.equal(auth.valid(receipt),true);
  assert.equal(auth.valid(receipt+'a'),false);
  assert.equal(createAuth().valid(receipt),false);
  issue();
  assert.throws(issue,/DailyQuota/);
  now+=3600001;
  assert.equal(auth.valid(receipt),false);
});

test('10,000 live nonces are never evicted',()=>{
  let now = Date.now();
  const payments = createPayments(()=>now);
  const issue = ()=>sandboxSignature(payments.required);
  const first = issue();
  assert.ok(payments.redeem(first));
  for(let i=1;i<10000;i++) assert.ok(payments.redeem(issue()));
  const last = issue();
  assert.throws(()=>payments.redeem(last),/VoucherCapacity/);
  assert.equal(payments.redeem(first),false);
  now+=300001;
  assert.equal(payments.valid(last),false);
  assert.ok(payments.redeem(issue()));
});

test('pre-body limit of two and slot return after disconnect and invalid UTF-8',async t=>{
  const server = createServer({run:async()=>({data_only:true})});
  const url = await listen(t,server)+'/v1/summary';
  const slow = [];
  for(let i=0;i<2;i++){
    const accepted = once(server,'request');
    const req = http.request(url,{method:'POST',headers:{'Content-Type':'application/json'}});
    req.on('error',()=>{});
    req.write('{');
    slow.push(req);
    await accepted;
  }
  assert.equal((await post(url)).status,503);
  for(const req of slow) req.destroy();
  await sleep(80);
  for(const data of [Buffer.from([255]),'{"html":"\\ud800"}','{}','{"url":"http://example.invalid"}'])
    assert.equal((await post(url,data)).status,400);
  assert.deepEqual(await Promise.all([post(url),post(url)]).then(a=>a.map(r=>r.status)),[200,200]);
});

test('abort and real 15 s deadline release HTTP slots after Chrome cleanup', {timeout:35000}, async t=>{
  const launches = [];
  const ready = Promise.withResolvers();
  const server = createServer({run:(page,brief,signal)=>inspect(page,brief,signal,{
    onLaunch:x=>{launches.push(x); if (launches.length===2) ready.resolve();}
  })});
  const url = await listen(t,server)+'/v1/summary';
  const hang = {html:'<script>while(true){}</script>',viewports:['390x844']};
  const ctrl = new AbortController();
  const started = Date.now();
  const timeout = post(url,hang);
  const cancelled = post(url,hang,{},ctrl.signal).catch(err=>err.name);
  await ready.promise;
  await sleep(800);
  assert.equal((await post(url)).status,503);
  ctrl.abort();
  assert.equal(await cancelled,'AbortError');
  for(let i=0;i<100 && !launches.some(x=>!existsSync(x.profile));i++) await sleep(50);
  assert.equal((await post(url)).status,200);
  assert.equal((await timeout).status,504);
  const elapsed = Date.now()-started;
  t.diagnostic('Deadline + teardown: '+elapsed+' ms');
  assert.ok(elapsed>=14900 && elapsed<24000);
  assert.deepEqual((await Promise.all([post(url),post(url)])).map(r=>r.status),[200,200]);
  for (const {pid,profile} of launches) {
    assert.equal(existsSync(profile),false);
    assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
  }
});

test('failed work does not charge and concurrent final spends have one winner per rail',async t=>{
  let fail = true;
  const base = await listen(t,createServer({run:async()=>{
    await sleep(50);
    if(fail) throw Error('private');
    return {data_only:true};
  }}));
  const url = base+'/v1/inspect';
  const demand = await post(url);
  assert.equal(demand.status,402);
  const proof = {'PAYMENT-SIGNATURE':sandboxSignature(await demand.json())};
  const job = await (await post(base+'/v1/work/challenge',{}, {'X-Owner-Consent':JSON.stringify(consent())})).json();
  const grant = await (await post(base+'/v1/work/submit',solveWork(job))).json();
  const work = {'X-Access-Receipt':grant.receipt};
  assert.equal((await post(url,sample,{...proof,...work})).status,400);
  for(const headers of [proof,work]) assert.equal((await post(url,sample,headers)).status,500);
  fail=false;
  for(let i=0;i<2;i++) assert.equal((await post(url,sample,work)).status,200);
  for(const headers of [proof,work]){
    const results = await Promise.all([post(url,sample,headers),post(url,sample,headers)]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,402]);
    if (headers===proof) assert.ok(results.find(r=>r.ok).headers.get('PAYMENT-RESPONSE'));
  }
});

const cli = (...args)=>promisify(execFile)(process.execPath,['bin/eyecheck-agent.mjs',...args],{timeout:25000});
test('discovery, GET and CLI both rails through real Chrome',async t=>{
  const base = await listen(t);
  for (const path of ['/SKILL.md','/llms.txt','/.well-known/agent-card.json']) {
    const res = await fetch(base+path);
    assert.equal(res.status,200);
    assert.doesNotMatch(await res.text(),/[A-Z]:[\\/]|\/Users\//);
  }
  const summary = await fetch(base+'/v1/summary?sample=broken_mobile&viewports=390x844');
  assert.equal((await summary.json()).viewports[0].counts.element_overlaps,2);
  for (const cmd of ['summary','inspect-via-work','inspect-via-x402-sandbox']){
    const args = cmd==='summary'?['--html','samples/clean_landing.html']:['--sample','clean_landing'];
    if(cmd==='inspect-via-work') args.push('--owner-id','cli');
    const {stdout} = await cli(cmd,'--base',base,...args,'--viewports','390x844');
    const v = JSON.parse(stdout).viewports[0];
    assert.equal(v.score,100);
    assert.equal(!!v.screenshot_sha256,cmd!=='summary');
  }
});

test('CLI rejects redirects, non-loopback, invalid arguments and oversize files before transmission',async t=>{
  let hits=0;
  const base = await listen(t,http.createServer((req,res)=>{hits++;res.writeHead(302,{Location:'/next'}).end();}));
  await assert.rejects(cli('discover','--base',base));
  assert.equal(hits,1);
  const dir = await mkdtemp(join(tmpdir(),'cli-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file = join(dir,'test.html');
  await writeFile(file,Buffer.alloc(LIMIT+1));
  for (const args of [['--html',file],['--sample','bad'],['--sample','clean_landing','--sample','leaky_page'],
    ['--sample','clean_landing','--viewports','1x1'],['--url','example']])
    await assert.rejects(cli('summary','--base',base,...args),e=>e.code===1);
  assert.equal(hits,1);
  for (const url of ['http://example.invalid','http://127.0.0.1@evil.invalid','http://localhost:4173','http://127.1'])
    await assert.rejects(cli('discover','--base',url),e=>e.stderr.includes('LoopbackOnly'));
});

test('receipt outlives the challenge but never the owner consent', () => {
  let now = Date.now();
  const auth = createAuth(() => now);
  const expires_at = new Date(now + 180000).toISOString();
  const header = JSON.stringify({ ...consent(), expires_at });
  const grant = auth.submit(solveWork(auth.challenge(header)));
  assert.equal(grant.expires_at, expires_at);
  now += 179999;
  assert.ok(auth.valid(grant.receipt));
  now++;
  assert.equal(auth.spend(grant.receipt), false);
});
