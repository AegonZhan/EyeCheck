FROM node:24-slim
LABEL io.modelcontextprotocol.server.name="io.github.AegonZhan/eyecheck"

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends chromium chromium-sandbox fonts-liberation fonts-noto-cjk \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

ENV EYECHECK_CHROME_BIN=/usr/bin/chromium
COPY . /app
RUN chmod -R a-w /app
USER node

RUN test -r mcp/server.mjs && test -w /tmp \
    && test -x "$EYECHECK_CHROME_BIN"

CMD ["node", "mcp/server.mjs"]
