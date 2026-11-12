# Agent SDK server. Build context = repo root (cloud/wrangler.jsonc image_build_context ".."; see /.dockerignore).
FROM node:22-slim AS base
RUN npm install -g pnpm@12.3.4
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY contracts/package.json contracts/
COPY packages/core/package.json packages/core/
COPY agent/package.json agent/

FROM base AS build
RUN pnpm install --frozen-lockfile --filter "@esp-auto/agent..."
COPY contracts contracts
COPY packages/core packages/core
COPY agent agent
RUN pnpm --filter @esp-auto/agent build

FROM base AS prod
# Runtime needs only the Agent SDK (contracts, core and zod are bundled into dist/main.mjs).
RUN pnpm install --frozen-lockfile --prod --filter "@esp-auto/agent"

FROM node:22-slim
ENV NODE_ENV=production PORT=8080
RUN mkdir -p /app /home/node/workspace && chown -R node:node /app /home/node
COPY --from=prod --chown=node:node /repo/node_modules /app/node_modules
COPY --from=prod --chown=node:node /repo/agent/node_modules /app/agent/node_modules
COPY --from=build --chown=node:node /repo/agent/dist /app/agent/dist
COPY --chown=node:node agent/workspace /home/node/workspace
USER node
WORKDIR /app/agent
EXPOSE 8080
CMD ["node", "dist/main.mjs"]
