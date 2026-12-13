# Mesma imagem em local e produção (Setup & Ambiente).
FROM node:24-alpine AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts

# Migrations: docker build --target migrate. A imagem da API não leva o Prisma nem a
# pasta prisma/; esta roda uma vez por deploy, antes da API nova, e é a única que
# recebe a DATABASE_MIGRATION_URL. O rebuild baixa o schema-engine, que o
# --ignore-scripts deixou de fora.
FROM deps AS migrate
RUN pnpm rebuild @prisma/engines
COPY prisma.config.ts ./
COPY prisma ./prisma
USER node
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

FROM deps AS build
COPY . .
# Sem os mapas de código: o Node da imagem não os lê.
RUN pnpm build && find dist -name '*.map' -delete && pnpm prune --prod --ignore-scripts

# A API e o worker: o alvo padrão, por ser o último.
FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
USER node
EXPOSE 3000
CMD ["node", "dist/main"]
