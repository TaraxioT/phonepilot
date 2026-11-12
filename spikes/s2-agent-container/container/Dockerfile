# Spike S2 image. Build context: this directory.
FROM node:22-slim
RUN npm install -g pnpm@12.3.4
RUN mkdir -p /app /home/node/workspace && chown -R node:node /app /home/node
USER node
WORKDIR /app
COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod
COPY --chown=node:node server.mjs ./
ENV NODE_ENV=production
EXPOSE 8080
CMD ["node", "server.mjs"]
