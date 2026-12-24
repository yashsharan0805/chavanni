# syntax=docker/dockerfile:1

FROM node:22-slim AS frontend-builder
WORKDIR /build/frontend
RUN corepack enable && corepack prepare pnpm@12.29.0 --activate
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --allow-build=esbuild
COPY frontend/ ./
COPY THIRD_PARTY_NOTICES.md /build/
RUN pnpm build

FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim AS python-builder
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git \
    && rm -rf /var/lib/apt/lists/*

COPY pyproject.toml uv.lock README.md ./
RUN uv sync --frozen --no-dev --no-install-project

COPY src/ ./src/
COPY --from=frontend-builder /build/src/chavanni/web/static ./src/chavanni/web/static
RUN uv sync --frozen --no-dev --no-editable

FROM python:3.12-slim-bookworm AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 1000 chavanni \
    && useradd --uid 1000 --gid 1000 --create-home --shell /usr/sbin/nologin chavanni \
    && mkdir -p /data /config \
    && chown 1000:1000 /data /config

WORKDIR /app
COPY --from=python-builder /app/.venv /app/.venv

ENV PATH="/app/.venv/bin:$PATH" \
    HOME="/tmp" \
    PYTHONUNBUFFERED=1 \
    TZ="Asia/Kolkata" \
    CHAVANNI_DATA_DIR="/data" \
    CHAVANNI_CONFIG_DIR="/config" \
    CHAVANNI_FORWARDED_ALLOW_IPS="*"

USER 1000:1000
EXPOSE 8765

CMD ["chavanni", "web", "--host", "0.0.0.0", "--port", "8765"]
