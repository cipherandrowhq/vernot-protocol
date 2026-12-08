# VERNOT gateway container. Build from the repository root:
#   docker build -f kit/vernot-gateway/Dockerfile -t vernot-gateway .
FROM node:26-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY src/vernot ./src/vernot
COPY src/lib/hex.ts ./src/lib/hex.ts
COPY kit/vernot-gateway ./kit/vernot-gateway
RUN npx esbuild kit/vernot-gateway/src/server.ts --bundle --platform=node --format=esm --target=node20 --outfile=/out/gateway.mjs

FROM node:26-bookworm-slim
WORKDIR /app
COPY --from=build /out/gateway.mjs ./gateway.mjs
USER node
ENV PORT=8787 HOST=0.0.0.0
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["node", "/app/gateway.mjs"]
