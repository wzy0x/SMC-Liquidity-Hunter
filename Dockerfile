# ---- 构建阶段 ----
FROM node:22-alpine AS builder
WORKDIR /app

# 启用 corepack 以使用 pnpm（锁定到 v9，与 lockfile 匹配）
RUN corepack enable && corepack prepare pnpm@9 --activate

# 先复制清单文件，获得更好的层缓存
COPY pnpm-workspace.yaml pnpm-lock.yaml tsconfig.json tsconfig.base.json package.json ./
COPY artifacts/api-server/package.json ./artifacts/api-server/
COPY artifacts/liquidity-hunter/package.json ./artifacts/liquidity-hunter/
COPY lib/api-client-react/package.json ./lib/api-client-react/
COPY lib/api-spec/package.json ./lib/api-spec/
COPY lib/api-zod/package.json ./lib/api-zod/
COPY lib/db/package.json ./lib/db/

RUN pnpm install --no-frozen-lockfile

# 复制完整源码
COPY artifacts ./artifacts
COPY lib ./lib
COPY tsconfig.json tsconfig.base.json ./

# 构建 API 服务
RUN pnpm --filter @workspace/api-server run build

# 构建前端（配置加载时需要 PORT + BASE_PATH；PORT 只被 dev server 使用，
# 生产构建时取任意值即可）
RUN PORT=3000 BASE_PATH=/ pnpm --filter @workspace/liquidity-hunter run build

# ---- API 运行时阶段 ----
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

RUN corepack enable && corepack prepare pnpm@9 --activate

# 复制工作区配置 + 构建产物
COPY --from=builder /app/pnpm-workspace.yaml /app/package.json /app/pnpm-lock.yaml ./
COPY --from=builder /app/artifacts/api-server/package.json ./artifacts/api-server/
COPY --from=builder /app/artifacts/api-server/dist ./artifacts/api-server/dist

# 只为服务端安装生产依赖
RUN pnpm install --no-frozen-lockfile --prod --filter @workspace/api-server

# 以基础镜像内置的非 root "node" 用户运行，而非 root。
# 安装后再 chown，因为 pnpm 需要 root 权限在上层目录写 node_modules。
RUN chown -R node:node /app
USER node

# 3001 跑 REST/SSE，3002 跑 MCP（供外部 AI 智能体访问）—— 两者都在用，
# 之前只声明了 3001。
EXPOSE 3001 3002

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3001/api/healthz', r => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"

CMD ["node", "artifacts/api-server/dist/index.mjs"]

# ---- 前端阶段（nginx） ----
FROM nginx:alpine AS frontend

# 从构建阶段复制构建好的前端资源
COPY --from=builder /app/artifacts/liquidity-hunter/dist/public /usr/share/nginx/html

# 复制 nginx 配置
COPY deploy/amd-developer-cloud/nginx/default.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:80/ || exit 1
