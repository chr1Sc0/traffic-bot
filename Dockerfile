# syntax=docker/dockerfile:1
# Node 24.24.0 on Debian Bookworm; the multi-platform digest fixes the exact base.
FROM node:26-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS base
ARG TARGETARCH
ENV NODE_ENV=production \
    LANG=C.UTF-8 \
    PUPPETEER_CACHE_DIR=/opt/puppeteer \
    PUPPETEER_TMP_DIR=/tmp \
    XDG_CONFIG_HOME=/tmp/traffic-bot-config \
    XDG_CACHE_HOME=/tmp/traffic-bot-cache
WORKDIR /app
COPY --chmod=644 package.json package-lock.json ./
# Browser installation is explicit: npm lifecycle scripts do not download another build.
# --install-deps uses the matching Chrome archive's Debian dependency manifest.
RUN case "$TARGETARCH" in amd64|arm64) ;; *) echo "Supported platforms: linux/amd64, linux/arm64" >&2; exit 1 ;; esac \
    && apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates fonts-liberation tini unzip \
    && npm ci --omit=dev --ignore-scripts \
    && npx --no-install puppeteer browsers install chrome --install-deps \
    && npm cache clean --force \
    && apt-get clean \
    && find /var/lib/apt/lists -mindepth 1 -delete \
    && mkdir /reports \
    && chown node:node /reports
# Whole source directories, so a new module cannot be left out of the image. Files get
# 644; X keeps the directories traversable (755), which octal --chmod=644 would not.
COPY --chmod=u=rwX,go=rX config/ ./config/
COPY --chmod=u=rwX,go=rX core/ ./core/
COPY --chmod=u=rwX,go=rX adapters/ ./adapters/
COPY --chmod=u=rwX,go=rX report/ ./report/
COPY --chmod=644 index.js ./
# Fixed placeholders keep customer-edited config/data files out of the image.
COPY --chmod=644 container/config.json container/data.json ./
COPY --chmod=644 LICENSE ./
USER 1000:1000
STOPSIGNAL SIGTERM
# Tini forwards termination to Node and reaps orphaned browser subprocesses.
ENTRYPOINT ["/usr/bin/tini", "--", "node", "/app/index.js"]
# Starting an image without arguments validates its bundled examples without traffic.
CMD ["--validate"]

# CI adds only fixtures/tests; application files, dependencies, and user are identical.
FROM base AS checks
COPY --chown=1000:1000 test/ ./test/
COPY --chown=1000:1000 integration/ ./integration/
# The container test reads these to check that every module the CLI loads is copied.
COPY --chown=1000:1000 Dockerfile .dockerignore ./

# The default release image excludes test fixtures and source-control metadata.
FROM base AS runtime
