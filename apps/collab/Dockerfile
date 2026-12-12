# syntax=docker/dockerfile:1

FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/api/package.json ./apps/api/
COPY apps/collab/package.json ./apps/collab/
COPY apps/web/package.json ./apps/web/
COPY apps/worker/package.json ./apps/worker/

RUN npm ci --workspace=@interviewr/shared --workspace=@interviewr/collab --include-workspace-root

COPY packages/shared/tsconfig.json ./packages/shared/
COPY packages/shared/src ./packages/shared/src
COPY apps/collab/tsconfig.json ./apps/collab/
COPY apps/collab/src ./apps/collab/src

RUN npm run build --workspace=@interviewr/shared && npm run build --workspace=@interviewr/collab

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/api/package.json ./apps/api/
COPY apps/collab/package.json ./apps/collab/
COPY apps/web/package.json ./apps/web/
COPY apps/worker/package.json ./apps/worker/

RUN npm ci --omit=dev --workspace=@interviewr/shared --workspace=@interviewr/collab --include-workspace-root \
  && npm cache clean --force

COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/apps/collab/dist ./apps/collab/dist

USER node

EXPOSE 4001
CMD ["node", "apps/collab/dist/index.js"]
