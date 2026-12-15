"""Caller identity.

Apps Script got the user's e-mail from the Google session for free. Here the verified
e-mail comes from one of:
  1. a signed session cookie created by "Sign in with Google" (GOOGLE_CLIENT_ID), or
  2. a header injected by a trusted SSO reverse proxy (TRUSTED_EMAIL_HEADER).
  3. the same session cookie created by a username + password login (Users sheet). Its
     subject is "uid:<UserID>:<password fingerprint>", so changing the password ends old sessions.
Without any of them, callers are anonymous "link users" and the AUTH_MODE decides their role.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import re
import secrets
import threading
import time

from fastapi import Request

from .config import Settings
from .errors import AppError

COOKIE_NAME = 'eqhub_session'
SESSION_TTL = 30 * 24 * 3600
UID_PREFIX = 'uid:'

USERNAME_RE = re.compile(r'^[a-z0-9][a-z0-9._-]{2,31}$')
PASSWORD_MIN, PASSWORD_MAX = 8, 128
_SCRYPT_N, _SCRYPT_R, _SCRYPT_P = 2 ** 14, 8, 1


# ----------------------------------------------------------------------------
# Passwords (scrypt from the standard library; stored as "scrypt$n$r$p$salt$hash")
# ----------------------------------------------------------------------------
def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip('=')


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + '=' * (-len(text) % 4))


def check_password_rules(password) -> str:
    if not isinstance(password, str) or not (PASSWORD_MIN <= len(password) <= PASSWORD_MAX):
        raise AppError(f'รหัสผ่านต้องยาว {PASSWORD_MIN}-{PASSWORD_MAX} ตัวอักษร')
    return password


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=_SCRYPT_N, r=_SCRYPT_R, p=_SCRYPT_P, dklen=32)
    return f'scrypt${_SCRYPT_N}${_SCRYPT_R}${_SCRYPT_P}${_b64(salt)}${_b64(digest)}'


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, n, r, p, salt, digest = stored.split('$')
        if scheme != 'scrypt' or not isinstance(password, str) or len(password) > PASSWORD_MAX:
            return False
        expected = _unb64(digest)
        got = hashlib.scrypt(password.encode(), salt=_unb64(salt), n=int(n), r=int(r), p=int(p),
                             dklen=len(expected))
        return hmac.compare_digest(got, expected)
    except (ValueError, TypeError):
        return False


_DUMMY_HASH = hash_password(secrets.token_hex(8))


def burn_password_check(password: str) -> None:
    """Spend the same time as a real check, so unknown usernames are not faster to reject."""
    verify_password(password, _DUMMY_HASH)


def password_fingerprint(stored_hash: str) -> str:
    return hashlib.sha256(stored_hash.encode()).hexdigest()[:12]


def user_subject(user_id: str, stored_hash: str) -> str:
    return f'{UID_PREFIX}{user_id}:{password_fingerprint(stored_hash)}'


class LoginThrottle:
    """Slows down password guessing: after MAX_FAILS wrong tries a (client, username) pair
    must wait LOCK_SECONDS. In memory only — a restart clears it."""
    MAX_FAILS = 5
    LOCK_SECONDS = 300

    def __init__(self):
        self._lock = threading.Lock()
        self._fails: dict[tuple[str, str], tuple[int, float]] = {}

    def retry_after(self, key: tuple[str, str]) -> int:
        with self._lock:
            count, until = self._fails.get(key, (0, 0.0))
            wait = int(until - time.time())
            return wait if count >= self.MAX_FAILS and wait > 0 else 0

    def fail(self, key: tuple[str, str]) -> None:
        now = time.time()
        with self._lock:
            if len(self._fails) > 5000:        # forget expired entries
                self._fails = {k: v for k, v in self._fails.items() if v[1] > now}
            count, until = self._fails.get(key, (0, 0.0))
            if until <= now:
                count = 0
            self._fails[key] = (count + 1, now + self.LOCK_SECONDS)

    def reset(self, key: tuple[str, str]) -> None:
        with self._lock:
            self._fails.pop(key, None)


def _sign(payload: str, secret: str) -> str:
    return hmac.new(secret.encode(), payload.encode(), hashlib.sha256).hexdigest()


def make_session_token(subject: str, secret: str, ttl: int = SESSION_TTL) -> str:
    subject = subject if subject.startswith(UID_PREFIX) else subject.lower()
    payload = f'{subject}|{int(time.time()) + ttl}'
    encoded = base64.urlsafe_b64encode(payload.encode()).decode().rstrip('=')
    return f'{encoded}.{_sign(payload, secret)}'


def read_session_token(token: str, secret: str) -> str:
    try:
        encoded, sig = token.split('.', 1)
        payload = base64.urlsafe_b64decode(encoded + '=' * (-len(encoded) % 4)).decode()
        subject, exp = payload.rsplit('|', 1)
        if hmac.compare_digest(sig, _sign(payload, secret)) and int(exp) > time.time():
            return subject
    except (ValueError, UnicodeDecodeError):
        pass
    return ''


def set_session_cookie(response, request: Request, subject: str, secret: str) -> None:
    response.set_cookie(COOKIE_NAME, make_session_token(subject, secret), max_age=SESSION_TTL,
                        httponly=True, samesite='lax', secure=request.url.scheme == 'https')


def identity_email(request: Request, settings: Settings) -> str:
    """Verified identity of the caller: an e-mail, or "uid:<UserID>:<fingerprint>" for a
    password login (core.get_current_user checks it against the Users sheet)."""
    if settings.trusted_email_header:
        value = request.headers.get(settings.trusted_email_header, '').strip().lower()
        if value:
            # some proxies prefix the value, e.g. "accounts.google.com:user@example.com"
            return value.rsplit(':', 1)[-1]
    token = request.cookies.get(COOKIE_NAME, '')
    return read_session_token(token, settings.secret_key) if token else ''


def verify_google_credential(credential: str, client_id: str) -> str:
    """Validate a Google Identity Services ID token and return the verified e-mail."""
    if not client_id:
        raise AppError('ระบบยังไม่ได้เปิดใช้การเข้าสู่ระบบด้วย Google (GOOGLE_CLIENT_ID)', 400)
    try:
        from google.auth.transport import requests as google_requests
        from google.oauth2 import id_token
        info = id_token.verify_oauth2_token(credential, google_requests.Request(), client_id)
    except Exception as exc:
        raise AppError('ยืนยันตัวตนกับ Google ไม่สำเร็จ', 401) from exc
    if not info.get('email') or not info.get('email_verified'):
        raise AppError('บัญชี Google นี้ยังไม่ได้ยืนยันอีเมล', 401)
    return str(info['email']).lower()
