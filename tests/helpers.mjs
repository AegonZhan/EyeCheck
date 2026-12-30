import { once } from 'node:events';
import { createServer } from '../src/server.mjs';
export async function listen(t, server = createServer()) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  return 'http://127.0.0.1:' + server.address().port;
}
export const consent = () => ({ owner_id:'demo', scope:'public-data-cleaning', max_tasks_per_day:3,
  expires_at:new Date(Date.now()+300000).toISOString() });
export const sample = { sample:'clean_landing', viewports:['390x844'] };
export const post = (url, body = sample, headers = {}, signal) => fetch(url, {
  method:'POST', headers:{ 'Content-Type':'application/json',...headers },
  body: typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body), signal
});
