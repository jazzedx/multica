# Download sources, replaceable at build time. The defaults are the official ones.
ARG ALPINE_MIRROR=https://dl-cdn.alpinelinux.org
ARG GOPROXY=https://proxy.golang.org,direct

# --- Build stage ---
FROM golang:1.27.5-alpine AS builder

ARG ALPINE_MIRROR
ARG GOPROXY
RUN --mount=type=bind,source=docker/alpine-mirror.sh,target=/tmp/alpine-mirror.sh sh /tmp/alpine-mirror.sh
RUN apk add --no-cache git

WORKDIR /src

# Cache dependencies
COPY server/go.mod server/go.sum ./server/
RUN cd server && go mod download

# Copy server source
COPY server/ ./server/

# Build binaries. The daemon reports CLI_VERSION. VERSION still stamps the
# server binary; leaving it at dev must not make the CLI report dev.
ARG VERSION=dev
ARG CLI_VERSION=0.18.0
ARG COMMIT=unknown
ARG DATE=unknown
RUN --mount=type=cache,target=/root/.cache/go-build \
    cd server && CGO_ENABLED=0 go build \
      -ldflags "-s -w -X main.version=${VERSION} -X main.commit=${COMMIT} -X main.date=${DATE}" \
      -o bin/ \
      ./cmd/server ./cmd/password-enroll ./cmd/migrate ./cmd/maintenance \
      ./cmd/backfill_task_usage_hourly ./cmd/backfill_codex_usage_cache \
      ./cmd/backfill_linear_pipeline \
      ./cmd/agent_secrets ./cmd/rekey_secrets ./cmd/reset_two_factor
RUN --mount=type=cache,target=/root/.cache/go-build cd server && CGO_ENABLED=0 go build -ldflags "-s -w -X main.version=${CLI_VERSION} -X main.commit=${COMMIT} -X main.date=${DATE}" -o bin/multica ./cmd/multica
# The CLI for each platform, which the server hands to the machines that
# connect to it, from the same build as the server. Left empty, only the
# image's own platform is served (bin/multica above).
ARG CLI_PLATFORMS="linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64 windows/arm64"
RUN --mount=type=cache,target=/root/.cache/go-build cd server && mkdir -p bin/cli && for platform in ${CLI_PLATFORMS}; do \
      goos="${platform%/*}"; goarch="${platform#*/}"; ext=""; \
      if [ "$goos" = "windows" ]; then ext=".exe"; fi; \
      CGO_ENABLED=0 GOOS="$goos" GOARCH="$goarch" go build \
        -ldflags "-s -w -X main.version=${CLI_VERSION} -X main.commit=${COMMIT} -X main.date=${DATE}" \
        -o "bin/cli/${goos}-${goarch}/multica${ext}" ./cmd/multica || exit 1; \
    done

# Stamp the freshly built downloads with trusted predecessor digests. Keep Python
# in the builder and update the checked-in baseline after each CLI publication.
RUN apk add --no-cache python3
COPY scripts/prepare-relay-release-history.py docker/relay-release-history.json ./
RUN if [ -n "${CLI_PLATFORMS}" ]; then python3 prepare-relay-release-history.py \
      --current server/bin/cli --baseline relay-release-history.json; fi

# --- Runtime stage ---
FROM alpine:3.24

ARG ALPINE_MIRROR
RUN --mount=type=bind,source=docker/alpine-mirror.sh,target=/tmp/alpine-mirror.sh sh /tmp/alpine-mirror.sh
RUN apk add --no-cache ca-certificates tzdata python3

WORKDIR /app

COPY --from=builder /src/server/bin/server .
COPY --from=builder /src/server/bin/multica .
COPY --from=builder /src/server/bin/cli ./cli
COPY --from=builder /src/server/bin/migrate .
COPY --from=builder /src/server/bin/password-enroll .
COPY --from=builder /src/server/bin/maintenance .
COPY --from=builder /src/server/bin/backfill_task_usage_hourly .
COPY --from=builder /src/server/bin/backfill_codex_usage_cache .
COPY --from=builder /src/server/bin/backfill_linear_pipeline .
COPY --from=builder /src/server/bin/agent_secrets .
COPY --from=builder /src/server/bin/rekey_secrets .
COPY --from=builder /src/server/bin/reset_two_factor .
COPY server/migrations/ ./migrations/
COPY LICENSE NOTICE ./
COPY docker/entrypoint.sh .
RUN sed -i 's/\r$//' entrypoint.sh && chmod +x entrypoint.sh

EXPOSE 8080

ENTRYPOINT ["./entrypoint.sh"]
