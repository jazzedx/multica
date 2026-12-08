# Download sources, replaceable at build time. The defaults are the official ones.
ARG ALPINE_MIRROR=https://dl-cdn.alpinelinux.org
ARG GOPROXY=https://proxy.golang.org,direct

# --- Build stage ---
FROM golang:1.27.4-alpine AS builder

ARG ALPINE_MIRROR
ARG GOPROXY
RUN sed -i "s#https\?://dl-cdn.alpinelinux.org#${ALPINE_MIRROR}#g" /etc/apk/repositories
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
ARG CLI_VERSION=0.14.0
ARG COMMIT=unknown
ARG DATE=unknown
RUN cd server && CGO_ENABLED=0 go build -ldflags "-s -w -X main.version=${VERSION} -X main.commit=${COMMIT}" -o bin/server ./cmd/server
RUN cd server && CGO_ENABLED=0 go build -ldflags "-s -w -X main.version=${CLI_VERSION} -X main.commit=${COMMIT} -X main.date=${DATE}" -o bin/multica ./cmd/multica
# The CLI for each platform, which the server hands to the machines that
# connect to it, from the same build as the server. Left empty, only the
# image's own platform is served (bin/multica above).
ARG CLI_PLATFORMS="linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64 windows/arm64"
RUN cd server && mkdir -p bin/cli && for platform in ${CLI_PLATFORMS}; do \
      goos="${platform%/*}"; goarch="${platform#*/}"; ext=""; \
      if [ "$goos" = "windows" ]; then ext=".exe"; fi; \
      CGO_ENABLED=0 GOOS="$goos" GOARCH="$goarch" go build \
        -ldflags "-s -w -X main.version=${CLI_VERSION} -X main.commit=${COMMIT} -X main.date=${DATE}" \
        -o "bin/cli/${goos}-${goarch}/multica${ext}" ./cmd/multica || exit 1; \
    done
RUN cd server && CGO_ENABLED=0 go build -ldflags "-s -w" -o bin/password-enroll ./cmd/password-enroll
RUN cd server && CGO_ENABLED=0 go build -ldflags "-s -w" -o bin/migrate ./cmd/migrate
RUN cd server && CGO_ENABLED=0 go build -ldflags "-s -w" -o bin/maintenance ./cmd/maintenance
RUN cd server && CGO_ENABLED=0 go build -ldflags "-s -w" -o bin/backfill_task_usage_hourly ./cmd/backfill_task_usage_hourly
RUN cd server && CGO_ENABLED=0 go build -ldflags "-s -w" -o bin/backfill_codex_usage_cache ./cmd/backfill_codex_usage_cache
RUN cd server && CGO_ENABLED=0 go build -ldflags "-s -w" -o bin/agent_secrets ./cmd/agent_secrets
RUN cd server && CGO_ENABLED=0 go build -ldflags "-s -w" -o bin/rekey_secrets ./cmd/rekey_secrets

# Stamp the freshly built downloads with trusted predecessor digests. Keep Python
# in the builder and update the checked-in baseline after each CLI publication.
RUN apk add --no-cache python3
COPY scripts/prepare-relay-release-history.py docker/relay-release-history.json ./
RUN if [ -n "${CLI_PLATFORMS}" ]; then python3 prepare-relay-release-history.py \
      --current server/bin/cli --baseline relay-release-history.json; fi

# --- Runtime stage ---
FROM alpine:3.21

ARG ALPINE_MIRROR
RUN sed -i "s#https\?://dl-cdn.alpinelinux.org#${ALPINE_MIRROR}#g" /etc/apk/repositories
RUN apk add --no-cache ca-certificates tzdata

WORKDIR /app

COPY --from=builder /src/server/bin/server .
COPY --from=builder /src/server/bin/multica .
COPY --from=builder /src/server/bin/cli ./cli
COPY --from=builder /src/server/bin/migrate .
COPY --from=builder /src/server/bin/password-enroll .
COPY --from=builder /src/server/bin/maintenance .
COPY --from=builder /src/server/bin/backfill_task_usage_hourly .
COPY --from=builder /src/server/bin/backfill_codex_usage_cache .
COPY --from=builder /src/server/bin/agent_secrets .
COPY --from=builder /src/server/bin/rekey_secrets .
COPY server/migrations/ ./migrations/
COPY LICENSE NOTICE ./
COPY docker/entrypoint.sh .
RUN sed -i 's/\r$//' entrypoint.sh && chmod +x entrypoint.sh

EXPOSE 8080

ENTRYPOINT ["./entrypoint.sh"]
