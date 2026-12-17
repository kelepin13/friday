# --- build -------------------------------------------------------------------
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json nest-cli.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# --- run ---------------------------------------------------------------------
FROM node:22-slim
ENV NODE_ENV=production
# ffmpeg turns Gemini's speech audio into Telegram voice notes (OGG/Opus).
# A static build (one binary, includes libopus) instead of apt's ffmpeg, which pulls ~400 MB of X11/GL libraries.
COPY --from=mwader/static-ffmpeg:9.0.2-1 /ffmpeg /usr/local/bin/ffmpeg
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --chown=node:node migrations ./migrations
COPY package.json ./
USER node
EXPOSE 8085
CMD ["node", "dist/main.js"]
