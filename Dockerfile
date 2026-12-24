FROM node:22-alpine AS development
WORKDIR /usr/src/app

RUN apk add --no-cache openssl

COPY package*.json ./
COPY prisma ./prisma/

RUN npm install --ignore-scripts
RUN NODE_OPTIONS="--max-old-space-size=256" DATABASE_URL="postgresql://dummy:dummy@localhost:5432/dummy" npx prisma generate

COPY . .

FROM development AS build
RUN NODE_OPTIONS="--max-old-space-size=512" npm run build

RUN npm prune --omit=dev

FROM node:22-alpine AS runner
WORKDIR /usr/src/app

RUN apk add --no-cache openssl

COPY --from=build --chown=node:node /usr/src/app/node_modules ./node_modules
COPY --from=build --chown=node:node /usr/src/app/dist ./dist
COPY --from=build --chown=node:node /usr/src/app/package*.json ./
COPY --from=build --chown=node:node /usr/src/app/prisma ./prisma
COPY --from=build --chown=node:node /usr/src/app/prisma.config.ts ./

USER node

EXPOSE 3000

CMD ["sh", "-c", "npx prisma migrate deploy && node dist/src/main.js"]
