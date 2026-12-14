"""SQL database backend (SQLAlchemy Core).

Default: a SQLite file (`data/equipment-hub.db`) — nothing to install, one file to back up.
Any SQLAlchemy URL works in principle (`DATABASE_URL=postgresql+psycopg://...`), but only
SQLite is exercised by the test-suite.

Each logical sheet becomes a real table with named, typed columns:

    equipment(row_num PK, id, name, type, status, image_url, quantity REAL, ..., is_active BOOL, ...)

`row_num` is the position the business layer addresses rows by (it mirrors the old
spreadsheet row). Empty cells are NULL; dates are ISO-8601 text with UTC offset.
"""
from __future__ import annotations

import logging
import math
import re
import sqlite3
from datetime import datetime
from pathlib import Path

from sqlalchemy import (Boolean, Column, Float, Index, Integer, MetaData, Table, Text, create_engine, delete,
                        event, insert, inspect, select, text, update)

from ..constants import DATE_COLS, SHEETS
from ..errors import AppError
from ..utils import bool_, clean_num, key_, num, parse_date
from .base import Backend, CellWrite, coalesce

log = logging.getLogger('equipment_hub.sql')

TABLE_NAMES = {
    'equipment': 'equipment', 'history': 'loan_history', 'transactions': 'stock_transactions',
    'assets': 'asset_instances', 'projects': 'projects', 'assignments': 'project_assignments',
    'categories': 'categories', 'locations': 'locations', 'users': 'users', 'audit': 'audit_log',
    'stockTakes': 'stock_takes', 'config': 'config',
}
# 0-based column indexes per logical sheet
NUM_COLS = {
    'equipment': (5, 14, 15, 20), 'history': (6,), 'transactions': (5,), 'assignments': (4,),
    'stockTakes': (2, 3, 4),
}
BOOL_COLS = {
    'equipment': (8, 19), 'assets': (5,), 'categories': (2,), 'locations': (3,), 'users': (4,),
}


def column_name(header: str) -> str:
    """ImageURL -> image_url, CategoryID -> category_id, AdjustmentTxID -> adjustment_tx_id."""
    return re.sub(r'(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])', '_', header).lower()


class SqlBackend(Backend):
    name = 'sql'

    def __init__(self, url: str, timezone: str = 'Asia/Bangkok', backups_dir: Path | None = None):
        self.url = url
        self._timezone = timezone
        self.backups_dir = backups_dir
        self.is_sqlite = url.startswith('sqlite')
        kwargs = {}
        if self.is_sqlite:
            kwargs['connect_args'] = {'check_same_thread': False}
            path = url.split('///', 1)[-1] if '///' in url else ''
            if path and path != ':memory:':
                Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.engine = create_engine(url, future=True, pool_pre_ping=not self.is_sqlite, **kwargs)
        if self.is_sqlite:
            @event.listens_for(self.engine, 'connect')
            def _pragmas(dbapi_conn, _record):  # WAL = crash-safe + readers never block the writer
                cur = dbapi_conn.cursor()
                cur.execute('PRAGMA journal_mode=WAL')
                cur.execute('PRAGMA synchronous=NORMAL')
                cur.close()

        self.metadata = MetaData()
        self.tables: dict[str, Table] = {}       # sheet title -> Table
        self.kinds: dict[str, list[str]] = {}    # sheet title -> per-column kind
        self.cols: dict[str, list[str]] = {}     # sheet title -> column names
        for key, (title, headers) in SHEETS.items():
            kinds = ['text'] * len(headers)
            for i in NUM_COLS.get(key, ()):
                kinds[i] = 'num'
            for i in BOOL_COLS.get(key, ()):
                kinds[i] = 'bool'
            for i in DATE_COLS.get(key, ()):
                kinds[i] = 'date'
            names = [column_name(h) for h in headers]
            types = {'text': Text, 'date': Text, 'num': Float, 'bool': Boolean}
            table = Table(TABLE_NAMES[key], self.metadata,
                          Column('row_num', Integer, primary_key=True, autoincrement=False),
                          *[Column(n, types[k], nullable=True) for n, k in zip(names, kinds)])
            Index(f'ix_{TABLE_NAMES[key]}_{names[0]}', table.c[names[0]])
            self.tables[title], self.kinds[title], self.cols[title] = table, kinds, names

    # -- Backend API -----------------------------------------------------
    def timezone(self) -> str | None:
        return self._timezone

    def ensure_schema(self, specs: dict, date_cols: dict) -> None:
        self.metadata.create_all(self.engine)
        # additive upgrade: add columns that a newer version introduced
        insp = inspect(self.engine)
        with self.engine.begin() as conn:
            for table in self.tables.values():
                have = {c['name'] for c in insp.get_columns(table.name)}
                for col in table.columns:
                    if col.name not in have:
                        ddl_type = col.type.compile(self.engine.dialect)
                        conn.execute(text(f'ALTER TABLE {table.name} ADD COLUMN "{col.name}" {ddl_type}'))

    def _decode(self, kind: str, v, tz):
        if v is None:
            return ''
        if kind == 'date':
            return parse_date(v, tz) or v
        if kind == 'num':
            return clean_num(float(v)) if isinstance(v, (int, float)) else v
        if kind == 'bool':
            return bool(v)
        return v

    def _encode(self, kind: str, v):
        if v is None or v == '':
            return None
        if kind == 'date':
            if isinstance(v, datetime):
                return v.isoformat(timespec='seconds')
            return key_(v)
        if kind == 'num':
            n = num(v)
            return n if math.isfinite(n) else None
        if kind == 'bool':
            return bool_(v, False)
        return key_(v)

    def load(self, specs: dict, date_cols: dict, tz) -> dict[str, list[list]]:
        out: dict[str, list[list]] = {}
        with self.engine.connect() as conn:
            for title, table in self.tables.items():
                kinds = self.kinds[title]
                rows: list[list] = []
                for rec in conn.execute(select(table).order_by(table.c.row_num)):
                    idx = rec[0] - 2
                    if idx < 0:
                        continue
                    while len(rows) < idx:
                        rows.append([''] * len(kinds))
                    rows.append([self._decode(k, v, tz) for k, v in zip(kinds, rec[1:])])
                out[title] = rows
        return out

    def apply(self, writes: list[CellWrite], tz) -> None:
        """All writes of one request are applied in ONE transaction (all or nothing)."""
        cells = coalesce(writes)
        if not cells:
            return
        with self.engine.begin() as conn:
            for title, rows in cells.items():
                table, kinds, names = self.tables[title], self.kinds[title], self.cols[title]
                for row_num, cols in rows.items():
                    if row_num < 2:
                        continue
                    values = {names[c - 1]: self._encode(kinds[c - 1], v)
                              for c, v in cols.items() if 1 <= c <= len(names)}
                    current = conn.execute(select(table).where(table.c.row_num == row_num)).mappings().first()
                    if current is None:
                        if any(v is not None for v in values.values()):
                            conn.execute(insert(table).values(row_num=row_num, **values))
                        continue
                    merged = {**{n: current[n] for n in names}, **values}
                    if all(v is None for v in merged.values()):
                        conn.execute(delete(table).where(table.c.row_num == row_num))   # row was cleared
                    else:
                        conn.execute(update(table).where(table.c.row_num == row_num).values(**values))

    def is_empty(self) -> bool:
        with self.engine.connect() as conn:
            return all(conn.execute(select(t.c.row_num).limit(1)).first() is None for t in self.tables.values())

    def backup(self, label: str) -> dict:
        if not self.is_sqlite or not self.backups_dir:
            raise AppError('การสำรองจากหน้าเว็บรองรับเฉพาะ SQLite — ฐานข้อมูลอื่นให้ใช้เครื่องมือของฐานข้อมูลนั้น (เช่น pg_dump)')
        stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
        name = f'{label or "Backup"}-{stamp}.db'
        self.backups_dir.mkdir(parents=True, exist_ok=True)
        target = self.backups_dir / name
        raw = self.engine.raw_connection()
        try:
            dest = sqlite3.connect(target)
            try:
                raw.driver_connection.backup(dest)      # consistent online copy
            finally:
                dest.close()
        finally:
            raw.close()
        return {'fileId': name, 'name': name, 'url': '', 'path': str(target), 'createdAt': stamp}

    def describe(self) -> dict:
        return {'backend': self.name, 'dialect': self.engine.dialect.name}
