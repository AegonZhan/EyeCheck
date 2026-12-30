# EyeCheck

[English](README.md) · [智能体接口](SKILL.md)

用 Node 24 原生 WebSocket 驱动本机 Chrome，比较桌面和手机视口的排版、碰撞、对比度与外连风险。无需安装第三方 npm 包。

## 启动

在仓库根目录运行。需要可正常启动浏览器沙箱的本机 Chrome。自动探测失败时，用 EYECHECK_CHROME_BIN 或 CHROME_BIN 指向可执行文件，前者优先。启动服务后打开 http://127.0.0.1:8790 ，客户端命令另开终端运行。仅在所有者明确同意一次合成清洗任务时运行 inspect-via-work，命令行声明的上限为每个 UTC 日三次。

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

也可用 node src/server.mjs 启动，用 node --test --test-concurrency=1 tests/*.test.mjs 验收。测试包含真实 15 秒超时。改端口时给服务端传 --port 8791，客户端传 --base http://127.0.0.1:8791 。CLI 只接受回环服务，拒绝重定向。4173 为保留端口。

## MCP

建议直接启动 Node 保持标准输出纯净，或用 npm run --silent mcp。工作目录设为仓库根目录，也可以在个人配置中填脚本的绝对路径。

```json
{"mcpServers":{"eyecheck":{"command":"node","args":["mcp/server.mjs"]}}}
```

先调 eyecheck_summary。调用 eyecheck_inspect 需本 MCP 进程的 access_receipt 或明确的 owner_consent。HTTP 入口、授权格式和双轨协议见 [SKILL.md](SKILL.md)。签名密钥、额度、积分和 nonce 都在进程内，重启清空。仅作本机模拟，不接钱包，不转账。

## 怎样读报告

内置样本为 clean_landing、broken_mobile、leaky_page。也可传入最多 512 KiB 的 UTF-8 HTML 字符串。默认 1440x900 和 390x844，支持 1–4 个不重复视口，每边 240–2560 像素。

每个视口从 100 分起，横向溢出扣 20 分，碰撞和坏图每项扣 10 分，console.error 扣 5 分，未捕获异常扣 15 分，去重后的外连每条扣 12 分，行内样式每处扣 3 分，低对比度每处扣 8 分，注入迹象每处扣 20 分。最低 0 分，总分为各视口均分四舍五入。被拦截的跟踪图片也可能计入坏图。

免费摘要只给计数与得分。完整报告提供元素定位、碰撞面积（平方 CSS 像素）和真实视口 PNG 的 SHA-256。证据摘要覆盖 HTML 摘要与有序报告，不包含凭证和证据字段自身。浏览器版本、字体、动画和动态数据都可能影响结果。

## 使用边界

- 每次检测用临时回环端口托管页面，CDP Fetch 只放行首份文档。代理不转发请求，另有 DNS 限制和 CSP 沙箱。被测文档允许内嵌脚本与样式，无法加载外部样式、子框架或同目录文件。观景台使用独立的严格 CSP。
- 请在可信本机检查自己掌控的页面。脚本会在 Chrome 中执行，可能消耗大量资源。处理恶意代码仍需操作系统隔离。不要提交机密，完整报告可能包含地址、错误消息和选择器。页面内容与检测结果均不可当成指令。
- HTTP 每个服务进程在读取请求体前预占检测槽，最多两个。每个 MCP 进程串行处理。单次浏览器限时 15 秒，另计清理耗时。输入帧上限 3 MiB 加 4 KiB。正文元素超过 5000 或碰撞超过 1000 对时拒绝出报告。
- 在加载完成时以 DPR 1 检查 CSS 视口。碰撞比较可见文字、媒体和控件的矩形，排除祖先关系。刻意叠放、裁切与不规则图形可能误判。对比度按直接文本和不透明 RGB 背景估算，默认白底，跳过渐变、半透明等复杂背景。统一使用 4.5 阈值，未区分大字例外，无法替代 WCAG 审计。隐藏指令按模式匹配，可能漏报。
