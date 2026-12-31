import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { FRAME } from '../src/inspect.mjs';
import { solveWork } from '../web/protocol.js';
import { sample, consent, post, listen } from './helpers.mjs';

function schema(obj) {
  if (obj.type==='object') assert.equal(obj.additionalProperties,false);
  for(const value of Object.values(obj.properties??{})){
    assert.ok(value.description?.trim());
    schema(value);
  }
  if(obj.items) {
    assert.ok(obj.items.description?.trim());
    schema(obj.items);
  }
}
test('MCP documentation JSON parses',async()=>{
  for(const name of ['README.md','README.zh-CN.md','SKILL.md']){
    const text = await readFile(name,'utf8');
    const examples = [...text.matchAll(/```json\n([\s\S]+?)\n```/g)].map(m=>JSON.parse(m[1]));
    assert.ok(examples.some(x=>x.mcpServers?.eyecheck));
  }
});
test('stdio child, bounds and recovery, schema recursion, consent and session credits', {timeout:60000}, async t=>{
  const base = await listen(t);
  const job = await (await post(base+'/v1/work/challenge',{}, {'X-Owner-Consent':JSON.stringify(consent())})).json();
  const {receipt} = await (await post(base+'/v1/work/submit',solveWork(job))).json();
  const proc = spawn(process.execPath,['mcp/server.mjs'],{stdio:'pipe'});
  t.after(()=>proc.kill());
  const lines = createInterface({input:proc.stdout})[Symbol.asyncIterator]();
  const next = async()=>JSON.parse((await lines.next()).value);
  let seq=0;
  async function rpc(method,params={}){
    const id=++seq;
    proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    const result = await next();
    assert.equal(result.id,id);
    assert.equal(result.jsonrpc,'2.0');
    return result;
  }
  proc.stdin.write('x'.repeat(FRAME+1)+'\n{\n');
  assert.equal((await next()).error.code,-32600);
  assert.equal((await next()).error.code,-32700);
  const version='2025-03-26';
  assert.equal((await rpc('initialize',{protocolVersion:version,capabilities:{},clientInfo:{name:'local',version:'1'}})).result.protocolVersion,version);
  assert.equal((await rpc('tools/list')).error.code,-32002);
  proc.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  assert.deepEqual((await rpc('ping')).result,{});
  assert.equal((await rpc('missing')).error.code,-32601);
  assert.equal((await rpc('tools/call')).error.code,-32602);
  const {tools}=(await rpc('tools/list')).result;
  assert.deepEqual(tools.map(x=>x.name),['eyecheck_summary','eyecheck_inspect']);
  assert.ok(tools[0].annotations.readOnlyHint);
  assert.equal(tools[0].annotations.openWorldHint, false);
  assert.deepEqual(tools[1].annotations, {
    readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false,
  });
  for(const {inputSchema} of tools) {
    for(const k of ['oneOf','anyOf','allOf']) assert.ok(!(k in inputSchema));
    schema(inputSchema);
  }
  async function call(args,isError=false,index=1) {
    const {result}=await rpc('tools/call',{name:tools[index].name,arguments:args});
    assert.equal(result.isError,isError,JSON.stringify(result.structuredContent));
    assert.equal(result.structuredContent.data_only,true);
    assert.deepEqual(JSON.parse(result.content[0].text),result.structuredContent);
    return result.structuredContent;
  }
  assert.equal((await call({},false,0)).score,100);
  assert.deepEqual(await call({}), {
    status:'authorization_required', accepted:['access_receipt','owner_consent'], data_only:true,
  });
  await call({viewports:['390x844']},true,0);
  await call(sample,true);
  await call({...sample,access_receipt:receipt},true);
  await call({...sample,owner_consent:{...consent(),extra:1}},true);
  const brief=await call(sample,false,0);
  assert.equal(brief.score,100);
  assert.ok(!JSON.stringify(brief).includes('screenshot_sha256'));
  const full=await call({...sample,owner_consent:consent()});
  assert.match(full.viewports[0].screenshot_sha256,/^[0-9a-f]{64}$/);
  const access_receipt=full.access_receipt;
  assert.equal((await post(base+'/v1/inspect',sample,{'X-Access-Receipt':access_receipt})).status,402);
  await call({...sample,access_receipt});
  await call({...sample,access_receipt});
  await call({...sample,access_receipt},true);
  proc.stdin.end();
  assert.equal((await once(proc,'exit'))[0],0);
});

test('EOF cancels an active browser and removes its profile', {timeout:25000}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-close-'));
  const proc = spawn(process.execPath, ['mcp/server.mjs'], {
    env: { ...process.env, TEMP:dir, TMP:dir, TMPDIR:dir }, windowsHide:true,
  });
  const exit = once(proc, 'exit');
  t.after(async () => {
    proc.stdin.end();
    await exit;
    await rm(dir, {recursive:true, force:true});
  });
  function send(method, params, id) {
    proc.stdin.write(JSON.stringify({jsonrpc:'2.0',method,params,id}) + '\n');
  }
  send('initialize', {protocolVersion:'2025-06-18'}, 1);
  send('notifications/initialized', {});
  send('tools/call', {name:'eyecheck_summary', arguments:{html:'<script>while(true){}</script>'}}, 2);
  const profiles = async () => (await readdir(dir)).filter(s => s.startsWith('eyecheck-'));
  for (let i=0; i<200 && !(await profiles()).length; i++) await sleep(25);
  assert.equal((await profiles()).length, 1);
  const start = Date.now();
  proc.stdin.end();
  assert.equal((await exit)[0], 0);
  assert.deepEqual(await profiles(), []);
  assert.ok(Date.now() - start < 10000, 'should cancel before the inspection deadline');
});

test('shutdown signals close idle stdin cleanly', async () => {
  for (const signal of ['SIGINT', 'SIGTERM']) {
    // Windows process.kill forcibly terminates Node instead of dispatching a signal.
    const code = "process.on('newListener', n => { if (n === process.argv[1]) setImmediate(() => process.emit(n)) }); await import('./mcp/server.mjs')";
    const proc = spawn(process.execPath, ['--input-type=module', '-e', code, signal], { windowsHide:true });
    const exit = once(proc, 'exit');
    const timer = setTimeout(() => proc.kill(), 5000);
    try { assert.equal((await exit)[0], 0); }
    finally { clearTimeout(timer); }
  }
});
