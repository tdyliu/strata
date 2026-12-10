# Strata signaling server: introduces collaborators' devices to each other. Stores no notes.
FROM node:24-alpine
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile
COPY shared ./shared
COPY node ./node
USER node
ENV PORT=8788
EXPOSE 8788
HEALTHCHECK CMD wget -qO- http://127.0.0.1:${PORT}/ || exit 1
CMD ["node", "node/main.ts"]
