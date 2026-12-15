# Dilion IT (EQUIPMENT HUB 2.0) — FastAPI + Next.js/MUI edition

Stock, loan, consumable and project-asset management. This is the Apps Script app
(`Code.gs` + `index.html`, kept in this folder for reference) rebuilt as:

| Layer | Tech | Where |
|---|---|---|
| Backend | FastAPI (Python 3.11+, environment managed by uv) | `backend/app` |
| Frontend | Next.js + MUI (Vuexy template components), built to static files that FastAPI serves; fonts and icons bundled for offline LAN use. Dark mode, charts, paged lists | `web/` |
| Legacy frontend | The previous Alpine.js UI, served only when `web/out` has not been built | `frontend/` |
| Database | SQL — SQLite file `backend/data/equipment-hub.db` by default (`DATABASE_URL` for another SQL server); Google Sheets still available with `STORAGE_BACKEND=google` | `backend/app/store` |
| Deployment | Docker Compose: app + Caddy (LAN name, HTTP + HTTPS) + optional mDNS (`dilion-it.local`) / LAN DNS | `Dockerfile`, `docker-compose.yml`, `Caddyfile` |

**Full deployment guide (Thai): [`DEPLOY_FASTAPI.md`](DEPLOY_FASTAPI.md).**
**User manual (Thai): [`docs/USER_MANUAL.md`](docs/USER_MANUAL.md).**

## Run on a mini PC with Docker

```bash
cp .env.example .env                           # set LAN_IP, MDNS_NAME / HUB_DOMAIN, APP_UID, APP_GID
docker compose --profile mdns up -d --build    # http://dilion-it.local/  (and http://<mini PC IP>/)
```

Reaching the app by name instead of IP — mDNS, or an A record on the Windows Server DNS —
is described in `DEPLOY_FASTAPI.md`, section 4.

## Run without Docker

```bash
cd backend
uv sync                         # creates .venv from pyproject.toml + uv.lock
(cd ../web && npm ci && npm run build)   # builds the web app into web/out (needs Node.js 20+)
./run.sh                        # http://localhost:8000
```

Working on the web app: `cd web && npm run dev` (http://localhost:3000, `/api` is proxied to the
backend on port 8000). After adding a new `tabler-*` icon run `npm run build:icons`.

## How data flows

* The server keeps every table in memory, so reads never wait on the database.
* With the SQL backend each request is written to the database immediately, as one transaction.
* With the Google Sheets backend writes hit memory first and are synced in the background
  (batched, retried, journaled to `backend/data/pending-writes.jsonl` for crash recovery).
* The browser keeps the last state in `localStorage`, so pages paint instantly on the next visit.
* **Run exactly one server process** (`--workers 1`): the in-memory copy lives in that process.
  After editing the database by hand, use *ตั้งค่า → โหลดข้อมูลใหม่จากฐานข้อมูล*.

## Importing existing data into SQL

```bash
cd backend
uv run python -m app.cli import-equipment data/local-db.json   # JSON array of equipment rows
uv run python -m app.cli import-store google                   # everything from Google Sheets
```

## Google Sheets as the database (optional)

1. Google Cloud console → create a project → enable **Google Sheets API** and **Google Drive API**.
2. Create a **service account**, add a JSON key, save it as `backend/service-account.json`.
3. Share the spreadsheet with the service account e-mail as **Editor**.
   (Legacy equipment photos stored in Drive: also share the *Equipment Hub Images* folder with it.)
4. `cp backend/.env.example backend/.env`, set `SPREADSHEET_ID`, then `./run.sh`.

On start-up the server (same rules as the old `setup()`): creates missing sheets, appends
missing columns without touching existing ones, seeds default categories / location / units,
and — if it finds v1 rows without a ledger — runs the idempotent v1 → v2 migration.
**Point it at a copy of the production spreadsheet first.**

### Moving over from the Apps Script deployment

* Stop using the Apps Script web app before the switch (two writers on one sheet will collide).
* Script Properties are replaced by a new `Config` sheet (Key / Value). Copy `UNITS_CONFIG`
  and `AUTH_MODE` there if you changed them; `PRIVACY_MASK_BORROWERS` and
  `ENABLE_EMAIL_ALERTS` are read from the same sheet.
* New photos are stored in `backend/data/images` (back this folder up). Old Drive links keep working.
* Printed QR labels point at the old `script.google.com` URL. They scan fine with the in-app
  scanner; for phone-camera scans, replace the old `doGet` with a redirect to the new address:

  ```js
  function doGet(e) {
    const qs = Object.keys(e.parameter).map(k => k + '=' + encodeURIComponent(e.parameter[k])).join('&');
    return HtmlService.createHtmlOutput('<script>top.location.replace("https://YOUR-HOST/?' + qs + '")</script>');
  }
  ```
* Live camera scanning needs HTTPS (or `localhost`) — a browser rule, not an app setting.

## Who is the user?

Apps Script got the Google account for free; a normal web server does not.

| Setup | Result |
|---|---|
| nothing configured | first visit asks to create the **SuperAdmin** account (username + password); from then on the access mode is `STRICT` and everyone signs in with an account the SuperAdmin created in Settings. Until that account exists, everyone is an anonymous "link user" whose role comes from the access mode (default `PUBLIC_ADMIN`) |
| `GOOGLE_CLIENT_ID` | "Sign in with Google"; the verified e-mail is matched against the `Users` sheet |
| `TRUSTED_EMAIL_HEADER` | trust the e-mail header set by an SSO proxy (only if the app is reachable *only* through that proxy) |

Roles: `User` < `Storekeeper` < `Admin` < `SuperAdmin`. Only a SuperAdmin manages accounts and the access mode. Passwords are stored as scrypt hashes; the session-signing key is kept in `data/secret.key` unless `SECRET_KEY` is set. Locked out? `uv run python -m app.cli create-superadmin <username>`, then restart the server.

`STRICT` mode can only be switched on by a signed-in SuperAdmin listed in `Users`, so it cannot lock everyone out.

## API

Interactive docs: `http://localhost:8000/docs`. Every write returns
`{ ok, result, state: { equipment, dashboard, masterData }, sync }`.

| | |
|---|---|
| `GET /api/bootstrap` | user, permissions, master data, equipment, dashboard |
| `POST /api/equipment` · `PUT /api/equipment/{id}` · `POST /api/equipment/{id}/deactivate` · `POST /api/equipment/import` | catalogue |
| `POST /api/loans` · `POST /api/loans/{loanId}/return` | borrow / (partial) return |
| `POST /api/stock/receive` · `/issue` · `/adjust` | stock movements |
| `POST /api/projects/assign` · `/return` · `POST /api/transfers` · `POST /api/assets` | projects & serial numbers |
| `POST /api/condition` · `POST /api/stock-takes` · `POST /api/stock-takes/{id}/decision` | condition, stock take |
| `GET /api/transactions` · `/audit-logs` · `/dashboard` · `/stock-takes` · `/users` | reads |
| `POST /api/master-data` · `POST /api/users` · `PUT /api/settings/auth-mode` | settings |
| `POST /api/admin/backup` · `/reconcile` · `/migrate` · `/reload` | admin tools |
| `GET /api/sync/status` · `GET /api/health` | write-behind queue state |

Daily overdue / low-stock e-mail (replaces the time-driven trigger): `uv run python -m app.cli digest --send` from cron.

## Tests

```bash
cd backend
uv run pytest -q
```

`tests/test_api.py` covers the business rules (ledger, partial returns, decimals, RBAC, stock take,
migration, rollback); `tests/test_cache.py` covers the cache (cache-first writes, batching, retry,
crash recovery, Sheets request encoding).
