# marekvs-ui tasks

# Build the frontend (tokens, generated API, bundle).
web:
    npm --prefix web ci --no-audit --no-fund
    npm --prefix web run build

# The single binary, with the frontend inside.
build: web
    cargo build --release --locked

# Everything CI runs.
check:
    cargo fmt --check
    cargo clippy --all-targets --locked -- -D warnings
    cargo test --locked
    npm --prefix web run check
    npm --prefix web run test

# Frontend with hot reload, against a server on :8080.
dev:
    npm --prefix web run dev

docker:
    docker build -t marekvs-ui .
