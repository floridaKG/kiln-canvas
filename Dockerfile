# The whole product in one process: the authority serves the built canvas.
#
# One stage on purpose. The authority runs TypeScript directly (Node 26 strips types) and
# the canvas has to be built before it can be served, so the image carries the workspace
# and its installed dependencies either way; a build/runtime split would copy the same
# node_modules twice to save nothing a demo image cares about.
#
# The build is the README's own cold-start pair, from the lockfile, so an image and a
# fresh clone cannot drift.
FROM node:26-bookworm-slim

RUN corepack enable
WORKDIR /app

COPY . .
RUN pnpm install --frozen-lockfile && pnpm build

# The SQLite file is the only state this product has, so it lives on a volume and outlives
# the container. Everything the authority needs to answer on one port is in the image.
ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    KILN_DB=/data/kiln.sqlite \
    KILN_WEB_DIST=/app/apps/web/dist

RUN mkdir -p /data && chown -R node:node /data /app
USER node
VOLUME ["/data"]
EXPOSE 8787

CMD ["node", "apps/server/src/main.ts"]
