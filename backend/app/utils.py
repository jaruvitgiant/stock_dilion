"""Small helpers ported from the Apps Script utilities (key_, bool_, scaled math, dates)."""
from __future__ import annotations

import math
import re
from datetime import datetime, timedelta, timezone

from .constants import SCALE
from .errors import AppError

_MISSING = object()
NAN = float('nan')


def key_(v) -> str:
    """Normalise any cell / payload value to a trimmed string (JS String(v).trim())."""
    if v is None:
        return ''
    if isinstance(v, bool):
        return 'true' if v else 'false'
    if isinstance(v, float):
        if v != v:
            return 'NaN'
        return str(int(v)) if v.is_integer() else repr(v)
    if isinstance(v, datetime):
        return v.isoformat()
    return str(v).strip()


def safe_text(s) -> str:
    """Values are written with valueInputOption=RAW, so Sheets never evaluates them as
    formulas; trimming is all that is needed (no leading-apostrophe escaping)."""
    return key_(s)


def bool_(v, fallback=False) -> bool:
    if v is True or v is False:
        return v
    if v == '' or v is None:
        return bool(fallback)
    s = key_(v).lower()
    if s in ('true', '1', 'yes'):
        return True
    if s in ('false', '0', 'no'):
        return False
    return bool(fallback)


def num(v) -> float:
    """JS Number(v): '' -> 0, invalid -> NaN, None -> NaN."""
    if v is None:
        return NAN
    if isinstance(v, bool):
        return 1.0 if v else 0.0
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        s = v.strip()
        if s == '':
            return 0.0
        try:
            return float(s)
        except ValueError:
            return NAN
    return NAN


def nz(v) -> float:
    """JS `Number(v) || 0`."""
    n = num(v)
    return 0 if (n != n or n == 0) else clean_num(n)


def clean_num(n):
    """Return an int when the value is integral so sheets/JSON show 5 instead of 5.0."""
    if isinstance(n, float) and math.isfinite(n) and n.is_integer():
        return int(n)
    return n


def fmt_num(n) -> str:
    return key_(clean_num(n))


def js_round(x: float) -> int:
    return math.floor(x + 0.5)


def to_scaled(v) -> int:
    n = num(v)
    if not math.isfinite(n):
        raise AppError('จำนวนไม่ถูกต้อง')
    return js_round(n * SCALE)


def from_scaled(scaled):
    return clean_num(round(scaled) / SCALE)


def round_money(n):
    x = num(n)
    if x != x:
        x = 0.0
    return clean_num(js_round(x * 100) / 100)


def parse_qty(v, unit_name: str | None, *, decimals: int, allow_zero: bool = False, default=_MISSING):
    if v == '' or v is None:
        if default is not _MISSING:
            v = default
        else:
            raise AppError('กรุณาระบุจำนวนที่ถูกต้อง')
    n = num(v)
    if not math.isfinite(n):
        raise AppError('จำนวนไม่ถูกต้อง')
    if (n < 0) if allow_zero else (n <= 0):
        raise AppError('จำนวนต้องไม่ติดลบ' if allow_zero else 'จำนวนต้องมากกว่า 0')
    if n > 1000000000:
        raise AppError('จำนวนเกินขีดจำกัดที่รองรับ')
    if decimals == 0:
        if not n.is_integer():
            raise AppError('หน่วย "' + (unit_name or 'ชิ้น') + '" ต้องเป็นจำนวนเต็มเท่านั้น')
        return int(n)
    factor = 10 ** decimals
    rounded = js_round(n * factor) / factor
    if abs(n - rounded) > 1e-9:
        raise AppError('หน่วย "' + key_(unit_name) + '" รองรับทศนิยมไม่เกิน ' + str(decimals) + ' ตำแหน่ง')
    return clean_num(rounded)


def parse_price(v):
    if v == '' or v is None:
        return 0
    n = num(v)
    if not math.isfinite(n) or n < 0:
        raise AppError('ราคาต่อหน่วยต้องไม่ติดลบ')
    return round_money(n)


# ---------------------------------------------------------------- dates
_SHEETS_EPOCH = datetime(1899, 12, 30)
_LEGACY_FORMATS = ('%d/%m/%Y %H:%M:%S', '%d/%m/%Y %H:%M', '%d/%m/%Y', '%Y/%m/%d %H:%M:%S', '%Y/%m/%d')


def serial_to_datetime(serial: float, tz) -> datetime:
    """Google Sheets serial date (wall-clock in the spreadsheet time zone) -> aware datetime."""
    return (_SHEETS_EPOCH + timedelta(seconds=round(float(serial) * 86400, 3))).replace(tzinfo=tz)


def datetime_to_serial(dt: datetime, tz) -> float:
    local = (dt.astimezone(tz) if dt.tzinfo else dt).replace(tzinfo=None)
    delta = local - _SHEETS_EPOCH
    return delta.days + (delta.seconds + delta.microseconds / 1e6) / 86400


def parse_date(v, tz) -> datetime | None:
    if v is None or v == '' or v is False:
        return None
    if isinstance(v, datetime):
        return v if v.tzinfo else v.replace(tzinfo=tz)
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        if v != v or v <= 0:
            return None
        try:
            if v < 200000:  # Sheets serial number
                return serial_to_datetime(v, tz)
            return datetime.fromtimestamp(v / 1000, tz)  # epoch milliseconds
        except (OverflowError, OSError, ValueError):
            return None
    s = str(v).strip()
    if not s:
        return None
    try:
        dt = datetime.fromisoformat(s)
        return dt if dt.tzinfo else dt.replace(tzinfo=tz)
    except ValueError:
        pass
    for fmt in _LEGACY_FORMATS:
        try:
            return datetime.strptime(s, fmt).replace(tzinfo=tz)
        except ValueError:
            continue
    return None


def format_date(d, tz, pattern: str = '%d/%m/%Y %H:%M') -> str:
    dt = parse_date(d, tz)
    return dt.astimezone(tz).strftime(pattern) if dt else ''


def to_iso(d, tz) -> str:
    dt = parse_date(d, tz)
    if not dt:
        return ''
    return dt.astimezone(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def epoch_ms(dt: datetime | None) -> int:
    return int(dt.timestamp() * 1000) if dt else 0


def format_duration_th(from_date, to_date, tz) -> str:
    start = parse_date(from_date, tz)
    if not start:
        return ''
    end = parse_date(to_date, tz) or datetime.now(tz)
    total_mins = max(0, int((end - start).total_seconds() // 60))
    days, rem = divmod(total_mins, 1440)
    hours, mins = divmod(rem, 60)
    if days > 0:
        return f'{days} วัน {hours} ชม.'
    if hours > 0:
        return f'{hours} ชม. {mins} นาที'
    return f'{mins} นาที'


def next_id(existing: set, prefix: str, pad_len: int = 3) -> str:
    pattern = re.compile('^' + re.escape(prefix) + r'(\d+)$')
    max_num = 0
    for raw in existing:
        m = pattern.match(key_(raw))
        if m:
            max_num = max(max_num, int(m.group(1)))
    n = max_num + 1
    while True:
        candidate = prefix + str(n).zfill(pad_len)
        n += 1
        if candidate not in existing:
            return candidate
