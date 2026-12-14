"""Caller identity.

Apps Script got the user's e-mail from the Google session for free. Here the verified
e-mail comes from one of:
  1. a signed session cookie created by "Sign in with Google" (GOOGLE_CLIENT_ID), or
  2. a header injected by a trusted SSO reverse proxy (TRUSTED_EMAIL_HEADER).
Without either, callers are anonymous "link users" and the AUTH_MODE decides their role.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import time

from fastapi import Request

from .config import Settings
from .errors import AppError

COOKIE_NAME = 'eqhub_session'
SESSION_TTL = 30 * 24 * 3600


def _sign(payload: str, secret: str) -> str:
    return hmac.new(secret.encode(), payload.encode(), hashlib.sha256).hexdigest()


def make_session_token(email: str, secret: str, ttl: int = SESSION_TTL) -> str:
    payload = f'{email.lower()}|{int(time.time()) + ttl}'
    encoded = base64.urlsafe_b64encode(payload.encode()).decode().rstrip('=')
    return f'{encoded}.{_sign(payload, secret)}'


def read_session_token(token: str, secret: str) -> str:
    try:
        encoded, sig = token.split('.', 1)
        payload = base64.urlsafe_b64decode(encoded + '=' * (-len(encoded) % 4)).decode()
        email, exp = payload.rsplit('|', 1)
        if hmac.compare_digest(sig, _sign(payload, secret)) and int(exp) > time.time():
            return email
    except (ValueError, UnicodeDecodeError):
        pass
    return ''


def identity_email(request: Request, settings: Settings) -> str:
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
