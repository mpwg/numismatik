# SPDX-License-Identifier: AGPL-3.0-or-later
FROM debian:trixie-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends \
    libavif-bin libheif-examples libheif-plugin-libde265 util-linux coreutils curl \
    && rm -r /var/lib/apt/lists/* \
    && install -d -o 10001 -g 10001 -m 700 /data

FROM oven/bun:latest AS frontend
WORKDIR /web
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts

FROM rust:latest AS build
WORKDIR /build
COPY --from=frontend /usr/local/bin/bun /usr/local/bin/bun
COPY --from=frontend /web/node_modules ./node_modules
COPY . .
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/build/target \
    cargo build --locked --release -j 4 && cp target/release/numismatik /numismatik

FROM runtime
WORKDIR /app
COPY --from=build /numismatik /usr/local/bin/numismatik
ENV LISTEN=0.0.0.0:8080 ARCHIVE_DIR=/data
USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["curl","-fsS","--max-time","3","http://127.0.0.1:8080/health"]
ENTRYPOINT ["numismatik"]
CMD ["serve"]
