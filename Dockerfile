# ChimpPOS server with the web app: one image for a hosted shop.
# Built from the repository root (backend/docker-compose.yml does this):
#   docker build -t chimppos .
# The server answers the API under /api and serves the web app at every other path.

# ---- web app (the desktop app's screens built for the browser) -------------
FROM node:22-bookworm-slim AS web
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY desktop/package.json desktop/
COPY web/package.json web/
RUN npm ci --no-audit --no-fund
COPY packages/core packages/core
COPY desktop desktop
COPY web web
RUN npm run build -w @chimppos/web

# ---- server ------------------------------------------------------------------
FROM rust:1-bookworm AS server
WORKDIR /app
# Cache dependencies first.
COPY backend/Cargo.toml backend/Cargo.lock backend/build.rs ./
RUN mkdir -p src migrations && echo "fn main() {}" > src/main.rs && echo "" > src/lib.rs \
    && cargo build --release && rm -rf src
COPY backend/src ./src
COPY backend/migrations ./migrations
RUN touch src/main.rs src/lib.rs && cargo build --release

# ---- runtime -------------------------------------------------------------------
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --no-create-home chimppos
COPY --from=server /app/target/release/chimpPOS_backend /usr/local/bin/chimpPOS_backend
COPY --from=web /src/web/dist /usr/share/chimppos/web
USER chimppos
ENV HOST=0.0.0.0 PORT=3000 APP_ENV=production LOG_FORMAT=json WEB_DIR=/usr/share/chimppos/web
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD curl -fsS http://127.0.0.1:3000/health || exit 1
# Migrations are embedded in the binary: `chimpPOS_backend migrate` applies them.
ENTRYPOINT ["chimpPOS_backend"]
CMD ["serve"]
