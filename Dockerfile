# Production image of the Grimmory MCP server. It speaks MCP over stdio, so run it with -i, never with -t:
#   docker run -i --rm -e GRIMMORY_URL -e GRIMMORY_USERNAME -e GRIMMORY_PASSWORD grimmory-mcp
# Its login command, in a terminal, keeps the session in a volume at /config instead of a password:
#   docker run -it --rm -v grimmory-mcp:/config -e GRIMMORY_URL grimmory-mcp login
# and with single sign-on, the port the provider sends the browser back to published:
#   docker run -it --rm -p 127.0.0.1:53640:53640 -v grimmory-mcp:/config -e GRIMMORY_URL grimmory-mcp login --sso
# With http, it serves MCP over HTTP on port 6061 instead, for clients that send the token in GRIMMORY_MCP_HTTP_TOKEN:
#   docker run -d -p 127.0.0.1:6061:6061 -v grimmory-mcp:/config -e GRIMMORY_URL -e GRIMMORY_MCP_HTTP_TOKEN grimmory-mcp http
# Every stage uses node:24-alpine, pinned to the digest of its multi-arch index, not of one platform's image.
# No install scripts run: no production dependency has one, and fsevents, the only dependency with one, is an
# optional macOS-only development dependency.

# Compiled on the platform that runs the build: dist/ is plain JavaScript, the same for every platform, so a
# multi-platform build does not run tsc under emulation.
FROM --platform=$BUILDPLATFORM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json ./
COPY src/ ./src/
RUN npm run build

# The production dependencies, installed for the platform of the image. Changes in src/ reuse this stage.
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f

# The last label tells the MCP Registry that this image belongs to the entry in server.json.
LABEL org.opencontainers.image.title="grimmory-mcp" \
      org.opencontainers.image.description="MCP server for Grimmory book management (stdio and Streamable HTTP)" \
      org.opencontainers.image.licenses="GPL-3.0-only" \
      io.modelcontextprotocol.server.name="io.github.xiidoz/grimmory-mcp"

# tini runs as PID 1: it passes signals on to node and reaps zombies. Nothing runs a package manager at run
# time, so npm, npx, corepack and yarn go. That takes them out of the container and out of image scans,
# though the base image layer still holds their bytes.
RUN apk add --no-cache tini \
  && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-v*

ENV NODE_ENV=production
# Where the login command keeps sessions. A new named volume mounted there takes over the folder's owner, the
# node user, so that the server can write to it.
ENV GRIMMORY_MCP_SESSION_FILE=/config/session.json
# See GRIMMORY_MCP_SSO_LISTEN_ADDRESS and GRIMMORY_MCP_HTTP_HOST in the README: a container is reached from
# outside it, through the ports that docker run publishes.
ENV GRIMMORY_MCP_SSO_LISTEN_ADDRESS=0.0.0.0
ENV GRIMMORY_MCP_HTTP_HOST=0.0.0.0
RUN mkdir -m 700 /config && chown 1000:1000 /config
WORKDIR /app

# Owned by root, so the server cannot change its own code. package.json marks dist/ as ES modules.
COPY package.json LICENSE ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY skills/ ./skills/

# The port of `http`. The image has no health check: it serves stdio as well, where there is nothing to check;
# a Compose file can check GET /health over HTTP (see the README).
EXPOSE 6061

# The base image's node user, by number, so that Kubernetes' runAsNonRoot can check it.
USER 1000:1000
ENTRYPOINT ["/sbin/tini", "--", "node", "/app/dist/index.js"]
