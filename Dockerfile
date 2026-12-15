# Dilion IT (EQUIPMENT HUB 2.0) — FastAPI backend + static web app in one image

# ---- stage 1: build the web app (Next.js static export -> /web/out) ----
FROM node:22-alpine AS web
WORKDIR /web
ENV NEXT_TELEMETRY_DISABLED=1
# dependencies first: this layer is rebuilt only when the lock file changes
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# ---- stage 2: the app ----
FROM python:3.12-slim

COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1

WORKDIR /app/backend
# dependencies first: this layer is rebuilt only when the lock file changes
COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --frozen --no-dev

COPY backend/app ./app
# a named volume mounted here (DATA_VOLUME=hub_data, used on Windows) starts out owned by the app user
RUN mkdir -p data && chown 1000:1000 data
COPY --from=web /web/out /app/frontend

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD [".venv/bin/python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=4)"]

# ONE worker on purpose: the in-memory cache lives in this process.
CMD [".venv/bin/uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", \
     "--proxy-headers", "--forwarded-allow-ips", "*"]
