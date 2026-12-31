# Stage 1: build the website, if /client is in the repo.
FROM node:24-slim AS website
WORKDIR /app
COPY . .
RUN mkdir -p client/dist \
  && if [ -f client/package.json ]; then cd client && npm ci && npm run build; fi

# Stage 2: the server. Node 24 runs the TypeScript files directly.
FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY shared ./shared
COPY server/src ./server/src
COPY server/public ./server/public
COPY --from=website /app/client/dist ./client/dist
# Mount a persistent disk here, or all data is lost on every deploy.
ENV DATA_DIR=/var/data
EXPOSE 3000
CMD ["node", "server/src/index.ts"]
