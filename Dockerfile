# OmniGate — 零依赖 Node 网关
FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production \
    OMNIGATE_PORT=8787 \
    OMNIGATE_HOST=0.0.0.0 \
    OMNIGATE_LEDGER=/data/ledger.db

COPY package.json ./
COPY src ./src
COPY ui ./ui
COPY config/providers.example.json ./config/providers.example.json
COPY scripts/mock-run.mjs ./scripts/mock-run.mjs
COPY test/mock-upstream.mjs ./test/mock-upstream.mjs

RUN mkdir -p /data
VOLUME /data
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD node -e "fetch('http://127.0.0.1:8787/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.mjs"]
