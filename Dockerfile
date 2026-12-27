# marekvs-ui: one static binary, frontend inside, FROM scratch.
#
#   docker build -t marekvs-ui .
#   docker run -p 8080:8080 -e MAREKVS_UI_SEEDS=marekvs:6379 marekvs-ui

# ---- frontend -----------------------------------------------------------
FROM node:22-alpine AS web
WORKDIR /src
COPY proto/ proto/
COPY design/ design/
COPY buf.yaml buf.gen.yaml ./
COPY web/package.json web/package-lock.json web/
RUN cd web && npm ci --no-audit --no-fund
COPY web/ web/
RUN cd web && npm run build

# ---- server -------------------------------------------------------------
FROM rust:1-alpine AS build
RUN apk add --no-cache musl-dev
WORKDIR /src
COPY Cargo.toml Cargo.lock build.rs ./
COPY proto/ proto/
COPY src/ src/
COPY --from=web /src/web/dist web/dist
RUN cargo build --release --locked && cp target/release/marekvs-ui /marekvs-ui

# ---- runtime ------------------------------------------------------------
FROM scratch
COPY --from=build /marekvs-ui /marekvs-ui
ENV MAREKVS_UI_LISTEN=0.0.0.0:8080
EXPOSE 8080
USER 65534:65534
ENTRYPOINT ["/marekvs-ui"]
