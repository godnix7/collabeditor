FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build

FROM node:22-slim
# The server only needs the docker command line, to start run containers on the host.
COPY --from=docker:28-cli /usr/local/bin/docker /usr/local/bin/docker
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY --from=build /app/public ./public
COPY server.js ./
COPY lib ./lib
COPY shared ./shared
EXPOSE 3000
CMD ["node", "server.js"]
