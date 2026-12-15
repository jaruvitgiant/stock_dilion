"""Runtime settings (environment variables / backend/.env)."""
from __future__ import annotations

import os
import secrets
from dataclasses import dataclass, field
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
PROJECT_DIR = BACKEND_DIR.parent


def load_env_file(path: Path) -> None:
    """Minimal .env loader (KEY=VALUE per line); real environment variables win."""
    if not path.is_file():
        return
    for raw in path.read_text(encoding='utf-8').splitlines():
        line = raw.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        k, v = line.split('=', 1)
        k, v = k.strip(), v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in '"\'':
            v = v[1:-1]
        os.environ.setdefault(k, v)


def default_frontend_dir() -> Path:
    """Folder served at '/': FRONTEND_DIR if set, else the built web app (web/out, from `npm run build`
    in web/), else the bundled folder (in the Docker image the build is copied to /app/frontend)."""
    override = os.environ.get('FRONTEND_DIR', '').strip()
    if override:
        return Path(override).expanduser()
    built = PROJECT_DIR / 'web' / 'out'
    return built if (built / 'index.html').is_file() else PROJECT_DIR / 'frontend'


def stored_secret_key(data_dir: Path) -> str:
    """Session-signing key kept next to the database, so sign-ins survive a restart even when
    SECRET_KEY is not configured. Returns '' when the folder is not writable."""
    path = data_dir / 'secret.key'
    try:
        if path.is_file():
            return path.read_text(encoding='utf-8').strip()
        data_dir.mkdir(parents=True, exist_ok=True)
        key = secrets.token_hex(32)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as fh:
            fh.write(key)
        return key
    except OSError:
        return ''


def _flag(name: str, default: bool = False) -> bool:
    v = os.environ.get(name)
    return default if v is None else v.strip().lower() in ('1', 'true', 'yes', 'on')


@dataclass
class Settings:
    storage_backend: str = 'sql'             # 'sql' | 'google' | 'local' | 'memory'
    database_url: str = ''                   # SQLAlchemy URL; default = SQLite file in data_dir
    timezone: str = 'Asia/Bangkok'           # used by the sql / local backends
    spreadsheet_id: str = ''
    credentials_file: str = ''
    credentials_json: str = ''
    data_dir: Path = BACKEND_DIR / 'data'
    frontend_dir: Path = field(default_factory=default_frontend_dir)
    # write-behind cache
    flush_debounce: float = 0.4               # seconds to wait so writes are batched
    flush_min_interval: float = 1.0           # keeps us under the Sheets API write quota
    cache_refresh_seconds: int = 0            # >0: re-pull Sheets when idle (picks up manual edits)
    # identity
    default_auth_mode: str = 'PUBLIC_ADMIN'
    owner_email: str = ''                     # used by EFFECTIVE_OWNER mode + first Admin seed
    trusted_email_header: str = ''            # e.g. X-Forwarded-Email behind an SSO proxy
    google_client_id: str = ''                # enables "Sign in with Google"
    secret_key: str = field(default_factory=lambda: secrets.token_hex(32))
    public_base_url: str = ''                 # URL encoded into QR codes (defaults to browser URL)
    # optional e-mail digest
    smtp_host: str = ''
    smtp_port: int = 587
    smtp_user: str = ''
    smtp_password: str = ''
    smtp_from: str = ''
    start_flusher: bool = True

    @classmethod
    def from_env(cls) -> 'Settings':
        load_env_file(BACKEND_DIR / '.env')
        env = os.environ.get
        s = cls()
        s.storage_backend = env('STORAGE_BACKEND', s.storage_backend).strip().lower()
        s.database_url = env('DATABASE_URL', '').strip()
        s.timezone = env('APP_TIMEZONE', s.timezone).strip() or 'Asia/Bangkok'
        s.spreadsheet_id = env('SPREADSHEET_ID', '').strip()
        s.credentials_file = env('GOOGLE_APPLICATION_CREDENTIALS', '').strip()
        s.credentials_json = env('GOOGLE_SERVICE_ACCOUNT_JSON', '').strip()
        if env('DATA_DIR'):
            s.data_dir = Path(env('DATA_DIR')).expanduser()
        s.flush_debounce = float(env('FLUSH_DEBOUNCE_SECONDS', s.flush_debounce))
        s.flush_min_interval = float(env('FLUSH_MIN_INTERVAL_SECONDS', s.flush_min_interval))
        s.cache_refresh_seconds = int(env('CACHE_REFRESH_SECONDS', s.cache_refresh_seconds))
        s.default_auth_mode = env('DEFAULT_AUTH_MODE', s.default_auth_mode).strip().upper()
        s.owner_email = env('OWNER_EMAIL', '').strip().lower()
        s.trusted_email_header = env('TRUSTED_EMAIL_HEADER', '').strip()
        s.google_client_id = env('GOOGLE_CLIENT_ID', '').strip()
        s.secret_key = env('SECRET_KEY') or stored_secret_key(s.data_dir) or s.secret_key
        s.public_base_url = env('PUBLIC_BASE_URL', '').strip()
        s.smtp_host = env('SMTP_HOST', '').strip()
        s.smtp_port = int(env('SMTP_PORT', s.smtp_port))
        s.smtp_user = env('SMTP_USER', '').strip()
        s.smtp_password = env('SMTP_PASSWORD', '')
        s.smtp_from = env('SMTP_FROM', '').strip()
        return s

    @property
    def sql_url(self) -> str:
        return self.database_url or f"sqlite:///{(self.data_dir / 'equipment-hub.db').resolve()}"

    @property
    def images_dir(self) -> Path:
        return self.data_dir / 'images'

    @property
    def image_cache_dir(self) -> Path:
        return self.data_dir / 'image_cache'

    @property
    def backups_dir(self) -> Path:
        return self.data_dir / 'backups'

    @property
    def journal_path(self) -> Path:
        return self.data_dir / 'pending-writes.jsonl'
