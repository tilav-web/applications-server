# 1-bosqich: Loyihani build qilish
FROM node:22.14-alpine AS builder

WORKDIR /usr/src/app

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build

# 2-bosqich: Production runtime
FROM node:22.14-alpine AS production

WORKDIR /usr/src/app

ENV NODE_ENV=production
ENV PORT=3000
ENV TZ=Asia/Tashkent

RUN apk add --no-cache tzdata

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder --chown=node:node /usr/src/app/dist ./dist
COPY --chown=node:node templates ./templates

USER node

EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/main.js"]
