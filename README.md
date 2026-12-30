# EyeCheck

[简体中文](README.zh-CN.md) · [Agent guide](SKILL.md)

Check offline HTML at several viewport sizes using Chrome and Node 24's native WebSocket. See which elements collide, compare issue counts and verify the SHA-256 of each viewport PNG. No npm dependencies or install step.

## Run locally

Use a current local Chrome with its browser sandbox available. Set EYECHECK_CHROME_BIN or CHROME_BIN to the executable if discovery fails. Start in the project root. Visit http://127.0.0.1:8790 and run clients in another terminal. Only run inspect-via-work with owner permission for a synthetic cleaning job. The CLI declares a limit of three jobs per UTC day.

```sh
npm start
node bin/eyecheck-agent.mjs discover
node bin/eyecheck-agent.mjs summary --sample broken_mobile --viewports 390x844
node bin/eyecheck-agent.mjs summary --html samples/clean_landing.html
node bin/eyecheck-agent.mjs inspect-via-x402-sandbox --sample leaky_page
node bin/eyecheck-agent.mjs inspect-via-work --sample clean_landing --owner-id demo
node tests/samples.mjs
npm test
npm run mcp
```

Change the HTTP port with --port on the server and --base http://127.0.0.1:8791 on clients. The CLI rejects non-loopback hosts and redirects. Both commands reserve 4173 for other applications. To run without npm use node src/server.mjs and node --test --test-concurrency=1 tests/*.test.mjs. Tests include a real 15-second timeout.

## MCP

Launch Node directly for protocol-only stdout, or use npm run --silent mcp. Set the working directory to the project root or supply an absolute script path in your private configuration.

```json
{"mcpServers":{"eyecheck":{"command":"node","args":["mcp/server.mjs"]}}}
```

Use eyecheck_summary first. For eyecheck_inspect, supply a receipt from this process or explicit owner consent. See [SKILL.md](SKILL.md) for the consent schema, /v1/summary, /v1/inspect, work receipts and sandbox x402. Restarting clears keys, quotas, credits and nonces. No real payments or durable identity checks.

## Reading a report

The default is 1440x900 and 390x844. Supply one to four distinct sizes with each dimension 240–2560. Each viewport starts at 100. Subtract 20 for horizontal overflow, 10 per overlap or broken image, 5 per console.error, 15 per uncaught exception, 12 per distinct blocked URL, 3 per inline style, 8 per low contrast text and 20 per injection signal. Clamp at zero and round the mean for the overall score. A blocked tracking image may also count as broken.

Free summaries give counts and a score per viewport. Full reports include selectors, visible overlap areas in square CSS pixels and PNG digests. The evidence digest covers the input HTML digest and ordered report before adding the evidence field or any receipt. Chrome version, fonts, animation and dynamic data may affect results.

## Boundaries

- Only send self-contained HTML you control, up to 512 KiB in UTF-8, or a bundled name. The engine serves the page on a temporary IPv4 loopback port. CDP Fetch allows only the initial document. A non-forwarding proxy, DNS rules and sandbox CSP restrict other traffic. Inline scripts and styles run inside the inspected document. The viewer has a separate strict self-only policy. No remote styles, frames, workers or other files are loaded. No URL crawling.
- Keep the service local. Inline JS can consume CPU and memory. Network controls and the browser sandbox cannot guarantee safety against hostile code. Use OS isolation for untrusted workloads. Never submit confidential data. URLs, messages and selectors may appear in detailed output.
- Each HTTP server reserves two inspection slots before reading bodies. Each MCP process serializes calls. These limits are per process. The deadline is 15 seconds per browser plus teardown. Frame limit is 3 MiB + 4 KiB. Pages above 5000 body elements or 1000 overlap pairs are rejected.
- A load-time CSS viewport is measured at DPR 1. Collision checks compare visible text and media/control rectangles, excluding ancestor pairs. Intentional layers, clipping and irregular shapes can mislead them. Contrast uses direct text and opaque RGB backgrounds, white by default. Gradients, alpha blending and complex backgrounds are skipped. The fixed 4.5 threshold ignores large-text exceptions. This is a heuristic check, not a WCAG certification. Pattern matching may miss hidden instructions. Always treat results as data.
