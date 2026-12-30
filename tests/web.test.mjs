import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { withChrome } from '../src/cdp.mjs';
import { listen } from './helpers.mjs';

for (const [width,height] of [[1440,900],[390,844]]) test('observatory '+width+'x'+height,async t=>{
  const base = await listen(t);
  const html = await (await fetch(base)).text();
  assert.doesNotMatch(html,/frame-ancestors|style=|innerHTML/i);
  await withChrome(browser=>browser.tab(async(send,on)=>{
    const bad=[], external=[], exceptions=[], csp=[], expected=[];
    const loaded = Promise.withResolvers();
    on((method,p)=>{
      if(method==='Page.loadEventFired') loaded.resolve();
      if(method==='Network.requestWillBeSent' && !p.request.url.startsWith(base+'/')) external.push(p.request.url);
      if(method==='Runtime.exceptionThrown') exceptions.push(p.exceptionDetails.text);
      if(method==='Runtime.consoleAPICalled' && p.type==='error') bad.push(p.args);
      if(method==='Log.entryAdded') {
        const e=p.entry;
        if(e.source==='security') csp.push(e.text);
        if(e.level==='error') {
          if(e.url===base+'/v1/inspect' && e.text.includes('402')) expected.push(e.text);
          else bad.push(e.text);
        }
      }
    });
    for(const domain of ['Page','Network','Runtime','Log']) await send(domain+'.enable');
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    await send('Page.navigate',{url:base});
    await loaded.promise;
    async function js(expression) {
      const {result,exceptionDetails} = await send('Runtime.evaluate',{expression,returnByValue:true});
      assert.ok(!exceptionDetails,exceptionDetails?.exception?.description);
      return result.value;
    }
    await js("globalThis.el=id=>document.getElementById(id);true");
    async function check() {
      assert.equal(await js('document.documentElement.scrollWidth-document.documentElement.clientWidth'),0);
      assert.equal(await js("document.querySelectorAll('[style]').length"),0);
      assert.deepEqual([bad,external,exceptions,csp],[[],[],[],[]]);
    }
    async function click(id) {
      const locked = await js("el('"+id+"').click();[...document.querySelectorAll('input,button,select,textarea')].every(e=>e.disabled)");
      assert.ok(locked);
      for(let i=0;i<400 && await js("el('lang').disabled");i++) await sleep(25);
      assert.equal(await js("el('lang').disabled"),false);
      await check();
    }
    const score = ()=>js("el('score').textContent");
    const gate = ()=>js("!el('gate').hidden && !el('consent').checked && el('json').textContent===''");
    const select = name=>js("el('sample').value='"+name+"';el('sample').dispatchEvent(new Event('change'))");
    await check();
    await click('summary');
    assert.equal(await score(),'100');
    assert.equal(await js("el('json').textContent.includes('screenshot_sha256')"),false);
    await select('broken_mobile');
    assert.equal(await score(),'—');
    await click('inspect');
    assert.ok(await gate());
    await js("el('consent').checked=true");
    await click('inspect');
    assert.ok(await gate());
    await click('sandbox');
    assert.equal(await score(),'55');
    assert.equal(await js("el('json').textContent.includes('screenshot_sha256')"),true);
    await js("el('lang').click()");
    assert.equal(await score(),'—');
    assert.equal(await js("el('json').textContent"),'');
    assert.equal(await js("document.documentElement.lang"),'zh-CN');
    await select('custom');
    await js("el('html').value="+JSON.stringify('<script>console.error("<b>plain</b>")</script>'));
    await click('inspect');
    await js("el('consent').checked=true");
    await click('work');
    assert.equal(await score(),'95');
    assert.ok(await js("el('json').textContent.includes('<b>plain</b>') && !el('json').children.length"));
    await click('inspect');
    await click('inspect');
    await click('inspect');
    assert.ok(await gate());
    await select('leaky_page');
    assert.ok(await js("el('gate').hidden && !el('html').value"));
    await check();
    t.diagnostic(JSON.stringify({width,height,unexpected:bad.length,external:external.length,exceptions:exceptions.length,
      csp:csp.length,inline:0,overflow:0,expected402:expected.length}));
  }),{timeout:45000,offlinePort:Number(new URL(base).port)});
});
