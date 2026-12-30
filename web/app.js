import { sandboxSignature, solveWork } from './protocol.js';
const $ = id => document.getElementById(id);
const words = {
  tag:['LOCAL  /  CHROME  •  OFFLINE','本机  /  CHROME  •  离线'],
  title:['Check the small screen.','小屏也要看得清。'],
  intro:['Compare layout, contrast and blocked requests across viewports.','对照不同视口的排版、对比度和被拦截的外连。'],
  source:['Page','页面'], clean:['Print archive · Clean','版画馆 · 正常'], broken:['Ticket desk · Broken mobile','售票处 · 手机错位'],
  leak:['Newsletter · Leaks','订阅页 · 外连风险'], custom:['Paste HTML · 512 KiB','粘贴 HTML · 512 KiB'],
  sizes:['Viewports · width x height','视口 · 宽 x 高'],summary:['Run free summary','免费摘要'],inspect:['Full inspection','完整体检'],
  report:['Results','检测结果'],ready:['Ready','就绪'],busy:['Scanning…','检测中…'],done:['Complete','完成'],error:['Check input or retry','请检查输入或重试'],
  gate:['Choose local access. No funds move.','请选择本地授权方式，不涉及真实资金。'],required:['Access required','需要授权'],
  sandbox:['Simulate x402','模拟 x402'],consent:['I allow one synthetic cleaning job (3/day).','我同意执行一次合成清洗任务（每天最多 3 次）。'],
  work:['Earn credits and inspect','用任务积分体检'],raw:['Evidence JSON','证据 JSON'],foot:['Local sandbox · Data only','本地沙盒 · 仅作数据'],
  score:['Score','得分'],horizontal_overflow:['Overflow','横向溢出'],element_overlaps:['Collisions','元素碰撞'],
  broken_images:['Broken images','坏图'],console_errors:['Console errors','控制台错误'],page_errors:['Page errors','脚本异常'],
  blocked_external_requests:['Blocked requests','外连拦截'],inline_style_count:['Inline styles','行内样式'],
  low_contrast_texts:['Low contrast','低对比度'],injection_signals:['Injection signals','注入迹象']
};
let language = 0, receipt, offer, busy = false;
const t = key => words[key][language];
const status = key => { $('status').textContent = t(key); };
function clearReport() {
  $('results').replaceChildren();
  $('score').textContent = '—';
  $('raw').hidden = true;
  $('raw').open = false;
  $('json').textContent = '';
}
function expire() {
  receipt = offer = undefined;
  $('gate').hidden = true;
  $('consent').checked = false;
}
function reset() {
  clearReport();
  expire();
  status('ready');
  $('html').hidden = $('sample').value !== 'custom';
}
function translate() {
  document.documentElement.lang = language ? 'zh-CN' : 'en';
  $('lang').textContent = language ? 'EN' : '中文';
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
  reset();
}
function report(data) {
  const table = document.createElement('table');
  function row(values, header = false) {
    const tr = table.insertRow();
    for (const value of values) {
      const cell = document.createElement(header ? 'th' : 'td');
      cell.textContent = value;
      tr.append(cell);
    }
  }
  row([t('score'), ...data.viewports.map(v => v.viewport + ' · ' + v.score)], true);
  for (const key of ['horizontal_overflow','element_overlaps','broken_images','console_errors','page_errors',
    'blocked_external_requests','inline_style_count','low_contrast_texts','injection_signals']) {
    row([t(key), ...data.viewports.map(v => v.counts?.[key] ??
      (key === 'horizontal_overflow' ? v[key].pixels + ' px' : v[key].length ?? v[key]))]);
  }
  $('results').replaceChildren(table);
  $('score').textContent = data.score;
  $('json').textContent = JSON.stringify(data, null, 2);
  $('raw').hidden = false;
  status('done');
}
async function post(path, data, headers = {}) {
  const response = await fetch('/v1/' + path, { method:'POST', headers:{'Content-Type':'application/json', ...headers},
    redirect:'error', signal:AbortSignal.timeout(20000), body:JSON.stringify(data) });
  const result = await response.json();
  if (response.status === 402) {
    expire();
    offer = result;
    $('gate').hidden = false;
    status('required');
    return;
  }
  if (!response.ok) throw Error();
  return result;
}
async function run(action) {
  if (busy) return;
  busy = true;
  const controls = document.querySelectorAll('button,input,select,textarea');
  controls.forEach(el => el.disabled = true);
  clearReport();
  status('busy');
  try {
    const data = $('html').hidden ? { sample:$('sample').value } : { html:$('html').value };
    data.viewports = $('sizes').value.split(',').map(s => s.trim());
    if (action === 'work') {
      if (!$('consent').checked) throw Error();
      $('consent').checked = false;
      const consent = { owner_id:'local-demo', scope:'public-data-cleaning', max_tasks_per_day:3,
        expires_at:new Date(Date.now() + 120000).toISOString() };
      const job = await post('work/challenge', {}, { 'X-Owner-Consent':JSON.stringify(consent) });
      receipt = (await post('work/submit', solveWork(job))).receipt;
    }
    const headers = action === 'sandbox' ? { 'PAYMENT-SIGNATURE':sandboxSignature(offer) }
      : receipt && action !== 'summary' ? { 'X-Access-Receipt':receipt } : {};
    const result = await post(action === 'summary' ? 'summary' : 'inspect', data, headers);
    if (result) {
      offer = undefined;
      $('gate').hidden = true;
      $('consent').checked = false;
      report(result);
    }
  } catch {
    expire();
    status('error');
  } finally {
    busy = false;
    controls.forEach(el => el.disabled = false);
  }
}
$('lang').onclick = () => { language = 1 - language; translate(); };
$('sample').onchange = () => { $('html').value = ''; reset(); };
$('sizes').oninput = $('html').oninput = reset;
for (const id of ['summary','inspect','work','sandbox']) $(id).onclick = () => run(id);
translate();
