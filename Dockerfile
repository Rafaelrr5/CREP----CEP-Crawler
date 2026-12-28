FROM node:22-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine

WORKDIR /app

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/package.json ./

USER node
EXPOSE 3000

# node direto (sem npm) para o SIGTERM chegar ao processo.
# O worker usa a mesma imagem com outro comando: veja docker-compose.yml.
CMD ["node", "dist/index.js"]
