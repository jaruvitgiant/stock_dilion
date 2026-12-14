#!/usr/bin/env bash
# Start EQUIPMENT HUB 2.0 (API + frontend) on http://localhost:8000
# Requires uv (https://docs.astral.sh/uv/). `uv run` creates/updates .venv from uv.lock automatically.
set -euo pipefail
cd "$(dirname "$0")"
# ONE worker on purpose: the in-memory cache and the write-behind queue live in this process.
exec uv run --no-dev uvicorn app.main:app --host "${HOST:-0.0.0.0}" --port "${PORT:-8000}" --workers 1
