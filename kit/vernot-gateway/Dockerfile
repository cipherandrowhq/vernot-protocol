# VERNOT gateway container. Build from the repository root:
#   docker build -f kit/vernot-gateway/Dockerfile -t vernot-gateway .
# The build stage runs on the build machine's own platform: its output is one plain JS file, the
# same for every target, so `--platform linux/arm64,linux/amd64` emulates nothing but the final copy.
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY src/vernot ./src/vernot
COPY src/lib/hex.ts ./src/lib/hex.ts
COPY src/auth/limitAddress.ts ./src/auth/limitAddress.ts
COPY kit/vernot-gateway ./kit/vernot-gateway
RUN npx esbuild kit/vernot-gateway/src/server.ts --bundle --platform=node --format=esm --target=node20 --outfile=/out/gateway.mjs

FROM node:22-bookworm-slim
WORKDIR /app
COPY --from=build /out/gateway.mjs ./gateway.mjs
USER node
ENV PORT=8787 HOST=0.0.0.0
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["node", "/app/gateway.mjs"]
