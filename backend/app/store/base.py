"""Storage backend contract + helpers shared by the Google Sheets and local backends."""
from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime

from ..errors import AppError
from ..utils import key_


@dataclass
class CellWrite:
    """Positional write: `values` (2-D) placed with its top-left cell at (row, col), 1-based.

    Every mutation of the cache is expressed as CellWrites. They are absolute and
    therefore idempotent, which makes replaying the journal after a crash safe.
    """
    sheet: str
    row: int
    col: int
    values: list

    def to_json(self) -> list:
        return [self.sheet, self.row, self.col, self.values]


def json_default(o):
    if isinstance(o, datetime):
        return {'$dt': o.isoformat()}
    raise TypeError(f'not JSON serialisable: {type(o)!r}')


def json_hook(d: dict):
    if len(d) == 1 and '$dt' in d:
        return datetime.fromisoformat(d['$dt'])
    return d


def dumps(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, default=json_default, separators=(',', ':'))


def loads(text: str):
    return json.loads(text, object_hook=json_hook)


def col_letter(n: int) -> str:
    out = ''
    while n > 0:
        n, rem = divmod(n - 1, 26)
        out = chr(65 + rem) + out
    return out


def quote_sheet(name: str) -> str:
    return "'" + name.replace("'", "''") + "'"


def coalesce(writes: list[CellWrite]) -> dict[str, dict[int, dict[int, object]]]:
    """Collapse ordered writes into sheet -> row -> col -> final value (last write wins)."""
    cells: dict[str, dict[int, dict[int, object]]] = {}
    for w in writes:
        sheet = cells.setdefault(w.sheet, {})
        for i, line in enumerate(w.values):
            row = sheet.setdefault(w.row + i, {})
            for j, v in enumerate(line):
                row[w.col + j] = '' if v is None else v
    return cells


def to_blocks(rows: dict[int, dict[int, object]]) -> list[tuple[int, int, list[list]]]:
    """Turn row -> col -> value into rectangular (row, col, values2d) blocks.

    Each row is split into contiguous column runs; vertically adjacent runs that share
    the same column span are merged so bulk appends become a single range.
    """
    runs: list[tuple[int, int, list]] = []
    for r in sorted(rows):
        cols = sorted(rows[r])
        start = prev = cols[0]
        vals = [rows[r][start]]
        for c in cols[1:]:
            if c == prev + 1:
                vals.append(rows[r][c])
            else:
                runs.append((r, start, vals))
                start, vals = c, [rows[r][c]]
            prev = c
        runs.append((r, start, vals))
    runs.sort(key=lambda x: (x[1], len(x[2]), x[0]))
    blocks: list[tuple[int, int, list[list]]] = []
    for r, c, vals in runs:
        if blocks:
            br, bc, bvals = blocks[-1]
            if bc == c and len(bvals[0]) == len(vals) and br + len(bvals) == r:
                bvals.append(vals)
                continue
        blocks.append((r, c, [vals]))
    return blocks


def plan_headers(name: str, headers: list[str], current: list[str]) -> list[str]:
    """Non-destructive header upgrade (same rules as ensureSheetHeaders_ in Code.gs).

    Returns the header cells that must be appended (possibly empty); raises when the
    existing header row is not a prefix of the expected one.
    """
    current = [key_(c) for c in current]
    if not any(current):
        return list(headers)
    if len(current) >= len(headers) and all(current[i] == h for i, h in enumerate(headers)):
        return []
    non_empty = len([c for c in current if c])
    prefix_ok = 0 < non_empty <= len(headers) and all(current[i] == headers[i] for i in range(non_empty))
    if not prefix_ok:
        raise AppError('หัวคอลัมน์ไม่ถูกต้อง: ' + name + ' (พบ ' + ', '.join(current[:8]) + ')')
    return list(headers[non_empty:])


class Backend:
    """Persistence backend. The cache (store.database.Database) is the only caller."""
    name = 'base'

    def timezone(self) -> str | None:
        return None

    def ensure_schema(self, specs: dict, date_cols: dict) -> None:
        raise NotImplementedError

    def load(self, specs: dict, date_cols: dict, tz) -> dict[str, list[list]]:
        """Return sheet title -> data rows (header row excluded)."""
        raise NotImplementedError

    def apply(self, writes: list[CellWrite], tz) -> None:
        raise NotImplementedError

    def backup(self, label: str) -> dict:
        raise AppError('ระบบจัดเก็บข้อมูลนี้ไม่รองรับการสำรองข้อมูล')

    def fetch_drive_file(self, file_id: str) -> tuple[bytes, str]:
        raise AppError('ไม่พบรูปภาพใน Google Drive', 404)

    def describe(self) -> dict:
        return {'backend': self.name}
