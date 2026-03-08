FROM node:22-bookworm-slim AS base

RUN apt-get update && \
    apt-get install -y --no-install-recommends ffmpeg && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
COPY public ./public
COPY vitest.config.ts ./
COPY README.md ./

RUN npm run build && npm prune --omit=dev

ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/app/data
ENV DB_PATH=/app/data/app.db
ENV UPLOAD_DIR=/app/data/uploads
ENV EXPORT_DIR=/app/data/exports
ENV TEMP_DIR=/app/data/tmp

RUN mkdir -p /app/data/uploads /app/data/exports /app/data/tmp

EXPOSE 3000

CMD ["npm", "run", "start"]
