FROM node:20-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci

FROM node:20-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:20-alpine
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY --from=build /app/public ./public
COPY --from=build /app/app ./app
COPY --from=build /app/next.config.mjs ./next.config.mjs
COPY server.js db.js realtime.js ./
COPY middleware ./middleware
COPY routes ./routes
COPY workers ./workers
COPY package.json ./
EXPOSE 8000 3000
CMD ["npm", "run", "start:runtime"]
