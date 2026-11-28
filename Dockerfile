# OneDrive Sync Station
#
# Stage 1 builds the OneDrive Client for Linux from source at a pinned tag, so
# the exact client version shipped here is reproducible and under our control.
# Stage 2 runs the station on top of Node 24, whose built-in node:sqlite is what
# reads the client item cache for the folder listing. Both stages are Debian
# trixie based:
# the client is linked against that distribution's libphobos, libcurl and
# sqlite, so the runtime has to be the same release for the ABI to match.

ARG ONEDRIVE_VERSION=v2.5.12
# The commit the tag pointed at when it was pinned. A git tag can be moved, so
# the tag alone does not make the build reproducible; the checkout is verified
# against this commit and the build fails if upstream ever re-points it.
ARG ONEDRIVE_COMMIT=abbb800775e61508fb6283dfd87cf81d8c2b1f37

# Base images by digest: a tag can be re-pointed, a digest cannot. Dependabot
# (docker, target beta) proposes the new digest when the tag moves.
FROM debian:trixie@sha256:3cda3ca472ce45507a5109c6a3907093e24d9ae67d55954c9a07a45665dafba2 AS client-build
ARG ONEDRIVE_VERSION
ARG ONEDRIVE_COMMIT

# libdbus-1-dev is not optional: the client's configure script enables dbus
# support unconditionally on Linux and fails without it. The container never
# talks to a session bus, but the dependency has to be satisfied to build.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
       build-essential \
       ca-certificates \
       git \
       ldc \
       libcurl4-openssl-dev \
       libdbus-1-dev \
       libsqlite3-dev \
       pkg-config \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /build
RUN git clone --depth 1 --branch "${ONEDRIVE_VERSION}" \
      https://github.com/abraunegg/onedrive.git . \
  && actual="$(git rev-parse HEAD)" \
  && if [ "${actual}" != "${ONEDRIVE_COMMIT}" ]; then \
       echo "Tag ${ONEDRIVE_VERSION} points at ${actual}, expected ${ONEDRIVE_COMMIT}." >&2; \
       echo "Upstream moved the tag. Review the change, then update ONEDRIVE_COMMIT." >&2; \
       exit 1; \
     fi \
  && ./configure \
  && make clean \
  && make \
  && make install

FROM node:26-trixie-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS runtime
ARG ONEDRIVE_VERSION

# Stamped into the image so a running container can say which build it is. The
# package version cannot answer that: it stays at 0.1.0 across every rebuild, so
# after an update there is no way to tell whether the new image actually took
# effect.
ARG BUILD_REF=unknown
ARG BUILD_DATE=unknown
ENV BUILD_REF=${BUILD_REF} \
    BUILD_DATE=${BUILD_DATE} \
    NODE_ENV=production
WORKDIR /app

# Runtime libraries of the client plus gosu, used by the entrypoint to drop from
# root to PUID:PGID once ownership has been fixed. The upgrade pulls in Debian
# security fixes published after the base image was built (libzstd1 HIGH in
# November 2026), which the base digest alone would freeze.
RUN apt-get update \
  && apt-get upgrade -y --no-install-recommends \
  && apt-get install -y --no-install-recommends \
       ca-certificates \
       gosu \
       libcurl4t64 \
       libdbus-1-3 \
       libphobos2-ldc-shared110 \
       libsqlite3-0 \
  && rm -rf /var/lib/apt/lists/*

COPY --from=client-build /usr/local/bin/onedrive /usr/local/bin/onedrive

# Fail the build rather than the first sync if a runtime library is missing.
RUN onedrive --version

# No glob on the lock file, and `npm ci` rather than `npm install`: both would
# otherwise let the image resolve versions that were never committed.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# The package managers of the base image are needed for the install above and
# never at runtime. They carry dependencies of their own that scanners flag
# (undici, brace-expansion and others inside npm), so they leave the image.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-v* \
       /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
       /usr/local/bin/yarn /usr/local/bin/yarnpkg \
       /root/.npm

COPY src ./src
COPY public ./public
# Installed as /entrypoint.sh on purpose, and this path is not cosmetic: the
# client treats a --syncdir that differs from its config file as a configuration
# change and demands a resync for it, unless it believes it is running in a
# container. It decides that solely by the existence of /entrypoint.sh
# (util.d, entrypointExists). Under any other name every container start costs
# both accounts a full resync.
COPY docker-entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

LABEL org.opencontainers.image.title="OneDrive Sync Station" \
      org.opencontainers.image.description="Web UI and Docker container to sync multiple OneDrive Personal, Business and SharePoint accounts." \
      org.opencontainers.image.source="https://github.com/benjaminmue/OneDrive-Sync-Station" \
      org.opencontainers.image.licenses="MIT" \
      com.onedrive-sync-station.client-version="${ONEDRIVE_VERSION}"

ENV CONFIG_DIR=/config \
    DATA_DIR=/data \
    WEBUI_PORT=8080 \
    TZ=Europe/Zurich \
    PUID=99 \
    PGID=100 \
    UMASK=0002 \
    FIX_PERMISSIONS=true

VOLUME ["/config", "/data"]
EXPOSE 8080

# A generous start period on purpose: the first start may have to take ownership
# of an existing data share, and a recursive chown across a large Unraid array
# can take a long while. A short window would mark the container unhealthy mid
# pass, and a restart would begin the same work again from the top.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15m --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.WEBUI_PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/entrypoint.sh"]
CMD ["node", "src/server.js"]
