"""Equipment photos.

New uploads are stored on the server's disk (`data/images`) and referenced from the
ImageURL column as `hubimg:<file>`. Legacy rows that point at private Google Drive files
keep working: they are fetched once with the service account and cached on disk.
"""
from __future__ import annotations

import base64
import binascii
import re
import uuid
from pathlib import Path

from ..errors import AppError
from ..utils import key_

LOCAL_PREFIX = 'hubimg:'
_LOCAL_RE = re.compile(r'^hubimg:([A-Za-z0-9][A-Za-z0-9._-]{0,150})$')
_HTTPS_RE = re.compile(r'^https://[^\s/]+(?:[/?#][^\s]*)?$', re.I)
_DATA_URI_RE = re.compile(r'^data:image/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$')
_SAFE_ID_RE = re.compile(r'[^A-Za-z0-9_-]')
MIME_BY_EXT = {'jpg': 'image/jpeg', 'jpeg': 'image/jpeg', 'png': 'image/png', 'webp': 'image/webp',
               'gif': 'image/gif'}


def validate_image_url(url: str) -> str:
    url = key_(url)
    if url and not _LOCAL_RE.match(url) and (len(url) > 2000 or not _HTTPS_RE.match(url)):
        raise AppError('ลิงก์รูปภาพต้องเป็น HTTPS ที่ถูกต้อง')
    return url


def save_image(images_dir: Path, data, eq_id: str) -> str:
    """Validate a data-URI upload and store it. Returns the ImageURL cell value."""
    if not isinstance(data, str) or len(data) > 2800000:
        raise AppError('รูปภาพที่ประมวลผลแล้วมีขนาดเกินขีดจำกัด กรุณาลองใหม่')
    m = _DATA_URI_RE.match(data)
    if not m:
        raise AppError('รองรับ JPG, PNG และ WebP เท่านั้น')
    try:
        raw = base64.b64decode(m.group(2), validate=True)
    except (binascii.Error, ValueError):
        raise AppError('ไฟล์ไม่ใช่รูปภาพที่รองรับ') from None
    if not raw or len(raw) > 2097152:
        raise AppError('ขนาดรูปภาพไม่ถูกต้อง')
    kind = m.group(1)
    valid = (raw[:3] == b'\xff\xd8\xff' if kind == 'jpeg'
             else raw[:8] == b'\x89PNG\r\n\x1a\n' if kind == 'png'
             else raw[:4] == b'RIFF' and raw[8:12] == b'WEBP')
    if not valid:
        raise AppError('ไฟล์ไม่ใช่รูปภาพที่รองรับ')
    ext = 'jpg' if kind == 'jpeg' else kind
    name = f'{_SAFE_ID_RE.sub("", eq_id) or "EQ"}-{uuid.uuid4()}.{ext}'
    images_dir.mkdir(parents=True, exist_ok=True)
    (images_dir / name).write_bytes(raw)
    return LOCAL_PREFIX + name


def delete_image(images_dir: Path, ref: str) -> None:
    m = _LOCAL_RE.match(key_(ref))
    if m:
        try:
            (images_dir / m.group(1)).unlink(missing_ok=True)
        except OSError:
            pass


def local_file(images_dir: Path, name: str) -> tuple[Path, str]:
    if not _LOCAL_RE.match(LOCAL_PREFIX + name):
        raise AppError('ไม่พบรูปภาพ', 404)
    path = images_dir / name
    if not path.is_file():
        raise AppError('ไม่พบรูปภาพ', 404)
    return path, MIME_BY_EXT.get(path.suffix.lstrip('.').lower(), 'application/octet-stream')


def extract_drive_file_id(raw_url) -> str:
    s = key_(raw_url).lstrip("'")
    if not s:
        return ''
    for pattern in (r'drive\.google\.com/file/d/([\w-]{10,})',
                    r'drive\.google\.com/(?:open|uc|thumbnail)\?(?:[^#]*&)?id=([\w-]{10,})',
                    r'lh3\.googleusercontent\.com/d/([\w-]{10,})'):
        m = re.search(pattern, s, re.I)
        if m:
            return m.group(1)
    return ''


def image_src(eq_id: str, raw_url) -> str:
    """URL the browser should load for an equipment photo ('' when there is none)."""
    url = key_(raw_url).lstrip("'")
    if not url:
        return ''
    m = _LOCAL_RE.match(url)
    if m:
        return '/api/images/' + m.group(1)
    file_id = extract_drive_file_id(url)
    if file_id:
        return f'/api/equipment/{eq_id}/image?v={file_id[:12]}'
    return url if _HTTPS_RE.match(url) and len(url) <= 2000 else ''


def fetch_drive_authorized(creds, file_id: str) -> tuple[bytes, str]:
    """Download a private Drive image with service-account credentials."""
    from google.auth.transport.requests import AuthorizedSession
    session = AuthorizedSession(creds)
    base = f'https://www.googleapis.com/drive/v3/files/{file_id}'
    meta = session.get(base, params={'fields': 'mimeType,size', 'supportsAllDrives': 'true'}, timeout=20)
    if meta.status_code != 200:
        raise AppError('ไม่สามารถเข้าถึงไฟล์รูปภาพใน Google Drive (แชร์โฟลเดอร์รูปให้ Service Account ก่อน)', 404)
    info = meta.json()
    mime = str(info.get('mimeType', '')).lower()
    if not mime.startswith('image/'):
        raise AppError('ไฟล์ที่อ้างอิงไม่ใช่รูปภาพ', 404)
    if int(info.get('size') or 0) > 12 * 1024 * 1024:
        raise AppError('ขนาดรูปภาพใหญ่เกินขีดจำกัด', 413)
    media = session.get(base, params={'alt': 'media', 'supportsAllDrives': 'true'}, timeout=60)
    if media.status_code != 200:
        raise AppError('ไม่สามารถดาวน์โหลดรูปภาพจาก Google Drive', 404)
    return media.content, ('image/jpeg' if mime == 'image/jpg' else mime)


def drive_credentials(settings):
    """Optional service account used only to read legacy Drive photos (any storage backend)."""
    if not (settings.credentials_json or (settings.credentials_file and Path(settings.credentials_file).is_file())):
        return None
    import json
    from google.oauth2.service_account import Credentials
    scopes = ['https://www.googleapis.com/auth/drive.readonly']
    if settings.credentials_json:
        return Credentials.from_service_account_info(json.loads(settings.credentials_json), scopes=scopes)
    return Credentials.from_service_account_file(settings.credentials_file, scopes=scopes)


def fetch_drive_public(file_id: str) -> tuple[bytes, str]:
    """Download a Drive image that is shared as 'anyone with the link' (no credentials)."""
    import requests
    try:
        res = requests.get('https://drive.google.com/thumbnail', params={'id': file_id, 'sz': 'w1200'},
                           timeout=20)
    except requests.RequestException:
        raise AppError('ดาวน์โหลดรูปภาพจาก Google Drive ไม่ได้ (ตรวจสอบอินเทอร์เน็ตของเซิร์ฟเวอร์)', 404) from None
    mime = res.headers.get('content-type', '').split(';')[0].strip().lower()
    if res.status_code != 200 or not mime.startswith('image/') or len(res.content) > 12 * 1024 * 1024:
        raise AppError('เปิดรูปภาพจาก Google Drive ไม่ได้ (ไฟล์ต้องแชร์แบบ "ทุกคนที่มีลิงก์")', 404)
    return res.content, mime


def drive_image(cache_dir: Path, creds, file_id: str) -> tuple[Path, str]:
    """Fetch a Drive image once and cache it on disk. Uses the service account when the
    service account when one is configured, otherwise the public link."""
    if not re.fullmatch(r'[\w-]{10,}', file_id):
        raise AppError('ไม่พบรูปภาพใน Google Drive', 404)
    blob, meta = cache_dir / f'{file_id}.bin', cache_dir / f'{file_id}.mime'
    if blob.is_file() and meta.is_file():
        return blob, meta.read_text().strip() or 'image/jpeg'
    content, mime = fetch_drive_authorized(creds, file_id) if creds else fetch_drive_public(file_id)
    cache_dir.mkdir(parents=True, exist_ok=True)
    blob.write_bytes(content)
    meta.write_text(mime)
    return blob, mime
