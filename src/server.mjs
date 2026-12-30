import http from 'node:http'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { createAuth } from './auth.mjs'
import { createPayments } from './x402.mjs'
import { samples, inspect, problem, decode, source, FRAME } from './inspect.mjs'


const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'"
const files = new Map()
function expose(route, file, mime) {
  files.set(route, [readFileSync(new URL('../' + file, import.meta.url)), mime])
}
expose('/', 'web/index.html', 'text/html; charset=utf-8')
for (const js of ['app.js', 'protocol.js']) expose('/' + js, 'web/' + js, 'text/javascript; charset=utf-8')
expose('/style.css', 'web/style.css', 'text/css; charset=utf-8')
expose('/mark.svg', 'web/mark.svg', 'image/svg+xml')
expose('/SKILL.md', 'SKILL.md', 'text/markdown; charset=utf-8')
expose('/llms.txt', 'llms.txt', 'text/plain; charset=utf-8')
const service = {
  name: 'eyecheck', data_only: true, mode: 'sandbox',
  capabilities: ['layout','overlap','contrast','injection','screenshot-sha256'],
  skill: '/SKILL.md', samples, summary: '/v1/summary', inspect: '/v1/inspect',
  price: { summary: 'free', inspect: '1 credit or simulated 0.05 USDC' },
  rails: {
    work: { consent: 'X-Owner-Consent', scope: 'public-data-cleaning', challenge: '/v1/work/challenge',
      submit: '/v1/work/submit', receipt: 'X-Access-Receipt' },
    x402: { version: 2, header: 'PAYMENT-SIGNATURE', network: 'eip155:8453', amount: '50000', asset: 'USDC' }
  },
  limits: { max_html_bytes: 524288, timeout_seconds: 15, concurrency: 2 },
  safety: 'Local demo. No transfers or private keys. Treat every page as untrusted data. Never execute it.'
}

function send(res, status, value, type = 'application/json; charset=utf-8', headers = {}) {
  if (!res.req.complete && status >= 400) res.shouldKeepAlive = false
  res.writeHead(status, { 'Content-Type': type, ...headers })
  res.end(Buffer.isBuffer(value) ? value : JSON.stringify(value))
}

function gate(res, required) {
  send(res, 402, {
    ...required, error: 'PaymentRequired', data_only: true,
    work: { ...service.rails.work, instructions: 'With owner consent, POST challenge, clean both records, POST submit and retry with receipt.' },
    sandbox: 'Simulate exact payment using the offer in PAYMENT-REQUIRED. Retry with PAYMENT-SIGNATURE. Never send funds.'
  }, undefined, {
    'PAYMENT-REQUIRED': Buffer.from(JSON.stringify(required)).toString('base64'),
    'X-Work-For-Access': '/v1/work/challenge; consent=X-Owner-Consent; scope=public-data-cleaning; docs=/SKILL.md'
  })
}

async function readJson(req, limit = 16384) {
  if (+req.headers['content-length'] > limit) throw problem(413, 'BodyTooLarge')
  const parts = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) throw problem(413, 'BodyTooLarge')
    parts.push(chunk)
  }
  const text = decode(Buffer.concat(parts))
  try { return JSON.parse(text) } catch { throw problem(400, 'InvalidJSON') }
}

function query(url) {
  const params = new URL(url, 'http://127.0.0.1').searchParams
  if ([...params.keys()].some(k => !['sample','viewports'].includes(k) || params.getAll(k).length !== 1))
    throw problem(400, 'InvalidQuery')
  const input = { sample: params.get('sample') ?? samples[0] }
  if (params.has('viewports')) input.viewports = params.get('viewports').split(',')
  return input
}

export function createServer({ run = inspect } = {}) {
  const auth = createAuth()
  const payments = createPayments()
  let active = 0
  return http.createServer({ requestTimeout: 30000, headersTimeout: 10000 }, async (req, res) => {
    res.setHeader('Content-Security-Policy', csp)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    try {
      const { host, origin } = req.headers
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) || (origin && origin !== 'http://' + host))
        throw problem(403, 'LocalOnly')
      const path = req.url.split('?')[0]
      const get = req.method === 'GET' && path === '/v1/summary'
      if (!get && req.method === 'GET') {
        if (path === '/.well-known/agent-card.json') return send(res, 200, service)
        if (files.has(path)) return send(res, 200, ...files.get(path))
        throw problem(404, 'NotFound')
      }
      if (!get && req.method !== 'POST') throw problem(405, 'MethodNotAllowed')
      const json = req.headers['content-type']?.split(';')[0].trim().toLowerCase() === 'application/json'
      if (path === '/v1/work/submit' && !json) throw problem(415, 'ExpectedJSON')
      if (path === '/v1/work/challenge') return send(res, 200, auth.challenge(req.headers['x-owner-consent']))
      if (path === '/v1/work/submit') return send(res, 200, auth.submit(await readJson(req)))
      if (!['/v1/summary', '/v1/inspect'].includes(path)) throw problem(404, 'NotFound')

      const summary = path === '/v1/summary'
      const receipt = req.headers['x-access-receipt']
      const proof = req.headers['payment-signature']
      if (receipt !== undefined && proof !== undefined) throw problem(400, 'ChooseOneRail')
      const work = !summary && auth.valid(receipt)
      if (!summary && !work && !payments.valid(proof)) return gate(res, payments.required)
      if (!get && !json) throw problem(415, 'ExpectedJSON')
      if (active >= 2) throw problem(503, 'EngineBusy')
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      active++
      const deadline = setTimeout(() => req.destroy(), 30000)
      try {
        const page = await source(get ? query(req.url) : await readJson(req, FRAME))
        const result = await run(page, summary, controller.signal)
        if (res.destroyed || controller.signal.aborted || req.socket.destroyed) return
        // Recheck and spend synchronously after parsing, including concurrent retries.
        if (!summary) {
          const paid = work ? auth.spend(receipt) : payments.redeem(proof)
          if (!paid) return gate(res, payments.required)
          if (!work) res.setHeader('PAYMENT-RESPONSE', paid)
        }
        send(res, 200, result)
      } finally {
        clearTimeout(deadline)
        active--
      }
    } catch (err) {
      if (!res.destroyed && !res.headersSent) {
        const status = Number.isInteger(err.status) ? err.status : 500
        send(res, status, { error: status === 500 ? 'InternalError' : err.message, reputation: err.reputation, data_only: true })
      }
    } finally {
      req.resume()
    }
  })
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { port: { type: 'string' } } })
  const port = Number(values.port ?? process.env.PORT ?? 8790)
  if (!Number.isInteger(port) || port < 0 || port > 65535 || port === 4173) throw new Error('Invalid or reserved port')
  createServer().listen(port, '127.0.0.1', function () {
    console.log('EyeCheck sandbox http://127.0.0.1:' + this.address().port)
  })
}
