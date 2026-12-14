"""Cache-first database.

* Every sheet is held in memory (`Table`). ALL reads are served from memory.
* A write updates memory first, so the HTTP response returns immediately; the write
  is then appended to an on-disk journal and pushed to Google Sheets by a background
  thread (write-behind), batched into a single API call per flush.
* If the process dies before a flush, the journal is replayed on the next start —
  writes are absolute cell positions, so replaying is idempotent.
"""
from __future__ import annotations

import logging
import os
import threading
import time
from collections import deque
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from ..constants import DATE_COLS, DEFAULT_TZ, SHEETS
from ..utils import key_
from .base import Backend, CellWrite, dumps, loads

log = logging.getLogger('equipment_hub.cache')


def _is_blank(row: list) -> bool:
    return all(v == '' or v is None for v in row)


class Table:
    """In-memory mirror of one sheet. Rows/columns use 1-based sheet coordinates
    (row 1 is the header) so the business code reads like the original Apps Script."""

    def __init__(self, db: 'Database', key: str, name: str, headers: list[str], rows: list[list]):
        self.db = db
        self.key = key
        self.name = name
        self.headers = headers
        self.width = len(headers)
        self.rows: list[list] = [self._pad(list(r)) for r in rows]
        self._trim()

    def _pad(self, row: list) -> list:
        if len(row) < self.width:
            row.extend([''] * (self.width - len(row)))
        for i, v in enumerate(row):
            if v is None:
                row[i] = ''
        return row

    def _trim(self) -> None:
        while self.rows and _is_blank(self.rows[-1]):
            self.rows.pop()

    def last_row(self) -> int:
        """Sheet row number of the last row with content (1 = header only)."""
        return len(self.rows) + 1

    def write(self, row: int, col: int, values: list[list]) -> None:
        """Equivalent of getRange(row, col, n, m).setValues(values)."""
        if row < 2:
            raise ValueError('data rows start at 2')
        clean = [['' if v is None else v for v in line] for line in values]
        for i, line in enumerate(clean):
            idx = row + i - 2
            while len(self.rows) <= idx:
                self.rows.append([''] * self.width)
            target = self.rows[idx]
            need = col - 1 + len(line)
            if len(target) < need:
                target.extend([''] * (need - len(target)))
            target[col - 1:col - 1 + len(line)] = line
        self._trim()
        self.db._record(CellWrite(self.name, row, col, clean))

    def write_cell(self, row: int, col: int, value) -> None:
        self.write(row, col, [[value]])

    def clear(self, row: int, col: int, ncols: int, nrows: int = 1) -> None:
        self.write(row, col, [[''] * ncols for _ in range(nrows)])

    def append(self, values: list) -> int:
        row = self.last_row() + 1
        self.write(row, 1, [values])
        return row

    def append_many(self, rows: list[list]) -> int:
        row = self.last_row() + 1
        if rows:
            self.write(row, 1, rows)
        return row


class Database:
    def __init__(self, backend: Backend, *, journal_path: Path | None = None,
                 flush_debounce: float = 0.4, flush_min_interval: float = 1.0,
                 refresh_seconds: int = 0, start_flusher: bool = True, sync_writes: bool = False):
        self.backend = backend
        self.journal_path = Path(journal_path) if journal_path else None
        self.flush_debounce = flush_debounce
        self.flush_min_interval = flush_min_interval
        self.refresh_seconds = refresh_seconds
        self.start_flusher = start_flusher
        self.sync_writes = sync_writes

        self.lock = threading.RLock()       # serialises business logic (like LockService)
        self.tz = ZoneInfo(DEFAULT_TZ)
        self.tables: dict[str, Table] = {}
        self.version = 0                     # bumped on every cell write
        self._memo: dict = {}
        self._memo_version = -1

        self._depth = 0
        self._session_ops: list[CellWrite] = []
        self._q_lock = threading.Lock()
        self._queue: deque[tuple[int, list[CellWrite]]] = deque()
        self._seq = 0
        self._flush_lock = threading.Lock()
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._last_flush_at: float | None = None
        self._last_load_at: float = 0
        self._last_error: str = ''
        self._fail_count = 0
        self._flushed_batches = 0

    # ------------------------------------------------------------ lifecycle
    def start(self) -> None:
        self.backend.ensure_schema(SHEETS, DATE_COLS)
        tz_name = self.backend.timezone() or DEFAULT_TZ
        try:
            self.tz = ZoneInfo(tz_name)
        except Exception:
            self.tz = ZoneInfo(DEFAULT_TZ)
        self._replay_journal()
        self.load_tables()
        if self.start_flusher:
            self._thread = threading.Thread(target=self._flush_loop, name='sheets-write-behind', daemon=True)
            self._thread.start()

    def stop(self, timeout: float = 30) -> None:
        self._stop.set()
        self._wake.set()
        if self._thread:
            self._thread.join(timeout)
        # last chance to persist whatever is still queued
        deadline = time.time() + timeout
        while self.pending_batches() and time.time() < deadline:
            if not self.flush_once():
                time.sleep(1)
        if self.pending_batches():
            log.error('Shutting down with %d unsynced batch(es); they stay in %s and are replayed on next start',
                      self.pending_batches(), self.journal_path)

    def load_tables(self) -> None:
        data = self.backend.load(SHEETS, DATE_COLS, self.tz)
        with self.lock:
            for key, (name, headers) in SHEETS.items():
                self.tables[key] = Table(self, key, name, headers, data.get(name, []))
            self.version += 1
            self._last_load_at = time.time()

    def reload(self) -> None:
        """Re-pull everything from the backend (after flushing pending writes)."""
        with self.lock:
            if not self.flush_once() or self.pending_batches():
                from ..errors import AppError
                raise AppError('ยังมีข้อมูลที่รอซิงก์ไปยัง Google Sheets ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง', 409)
            self.load_tables()

    # ------------------------------------------------------------ table access
    def __getattr__(self, item):
        alias = {'e': 'equipment', 'h': 'history', 'tx': 'transactions'}.get(item, item)
        tables = self.__dict__.get('tables') or {}
        if alias in tables:
            return tables[alias]
        raise AttributeError(item)

    def now(self) -> datetime:
        return datetime.now(self.tz)

    def memo(self, name: str, factory):
        """Cache a derived value (e.g. ledger state) until the next write."""
        if self._memo_version != self.version:
            self._memo = {}
            self._memo_version = self.version
        if name not in self._memo:
            self._memo[name] = factory()
        return self._memo[name]

    # ------------------------------------------------------------ key/value config (ex Script Properties)
    def prop(self, name: str, default=None):
        for r in self.config.rows:
            if key_(r[0]) == name:
                v = r[1]
                return default if v == '' or v is None else key_(v)
        return default

    def set_prop(self, name: str, value) -> None:
        value = key_(value)
        for i, r in enumerate(self.config.rows):
            if key_(r[0]) == name:
                if key_(r[1]) != value:
                    self.config.write_cell(i + 2, 2, value)
                return
        self.config.append([name, value])

    # ------------------------------------------------------------ unit of work
    @contextmanager
    def session(self):
        """Hold the global lock for one request; writes made inside are journaled and
        queued for Google Sheets as ONE batch when the outermost session ends."""
        with self.lock:
            self._depth += 1
            try:
                yield self
            finally:
                self._depth -= 1
                if self._depth == 0:
                    self._commit_ops()

    def _record(self, op: CellWrite) -> None:
        self.version += 1
        self._session_ops.append(op)
        if self._depth == 0:
            self._commit_ops()

    def _commit_ops(self) -> None:
        if not self._session_ops:
            return
        ops, self._session_ops = self._session_ops, []
        if self.sync_writes and not self._queue:
            # Fast local store (SQL): persist now, as one transaction. If it fails the
            # batch falls through to the journal + retry queue like a remote store.
            try:
                self.backend.apply(ops, self.tz)
                self._last_flush_at = time.time()
                self._last_error = ''
                return
            except Exception as exc:
                self._last_error = str(exc)[:300] or exc.__class__.__name__
                log.error('Direct write to %s failed, queued for retry: %s', self.backend.name, exc)
        with self._q_lock:
            self._seq += 1
            seq = self._seq
            self._journal_append(seq, ops)
            self._queue.append((seq, ops))
        self._wake.set()

    # ------------------------------------------------------------ journal
    def _journal_append(self, seq: int, ops: list[CellWrite]) -> None:
        if not self.journal_path:
            return
        self.journal_path.parent.mkdir(parents=True, exist_ok=True)
        with open(self.journal_path, 'a', encoding='utf-8') as fh:
            fh.write(dumps({'seq': seq, 'ops': [o.to_json() for o in ops]}) + '\n')
            fh.flush()
            os.fsync(fh.fileno())

    def _journal_rewrite(self) -> None:
        """Called with _q_lock held: keep only batches that are still queued."""
        if not self.journal_path:
            return
        if not self._queue:
            if self.journal_path.exists():
                self.journal_path.unlink()
            return
        tmp = self.journal_path.with_suffix('.tmp')
        with open(tmp, 'w', encoding='utf-8') as fh:
            for seq, ops in self._queue:
                fh.write(dumps({'seq': seq, 'ops': [o.to_json() for o in ops]}) + '\n')
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, self.journal_path)

    def _replay_journal(self) -> None:
        if not self.journal_path or not self.journal_path.is_file():
            return
        ops: list[CellWrite] = []
        for line in self.journal_path.read_text(encoding='utf-8').splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                entry = loads(line)
            except ValueError:
                log.warning('Skipping truncated journal line')
                continue
            ops.extend(CellWrite(*o) for o in entry['ops'])
        if ops:
            log.warning('Replaying %d unsynced write(s) from %s', len(ops), self.journal_path)
            self.backend.apply(ops, self.tz)  # raises -> refuse to start with stale data
        self.journal_path.unlink()

    # ------------------------------------------------------------ write-behind flusher
    def pending_batches(self) -> int:
        with self._q_lock:
            return len(self._queue)

    def flush_once(self) -> bool:
        """Push everything queued to the backend in one call. Returns True on success."""
        with self._flush_lock:
            with self._q_lock:
                batches = list(self._queue)
            if not batches:
                return True
            ops = [op for _, batch in batches for op in batch]
            try:
                self.backend.apply(ops, self.tz)
            except Exception as exc:  # network / quota / auth — keep the queue and retry
                self._fail_count += 1
                self._last_error = str(exc)[:300] or exc.__class__.__name__
                log.warning('Sync to %s failed (attempt %d): %s', self.backend.name, self._fail_count, exc)
                return False
            with self._q_lock:
                for _ in batches:
                    self._queue.popleft()
                self._journal_rewrite()
            self._flushed_batches += len(batches)
            self._last_flush_at = time.time()
            self._last_error = ''
            self._fail_count = 0
            return True

    def _flush_loop(self) -> None:
        while True:
            timeout = self.refresh_seconds if self.refresh_seconds > 0 else None
            self._wake.wait(timeout)
            if self._stop.is_set():
                return
            if self._wake.is_set():
                self._wake.clear()
                time.sleep(self.flush_debounce)           # let a burst of writes coalesce
                started = time.time()
                if not self.flush_once():
                    delay = min(60, 2 ** min(self._fail_count, 6))
                    if self._stop.wait(delay):
                        return
                    self._wake.set()                       # retry
                    continue
                spent = time.time() - started
                if spent < self.flush_min_interval and self._stop.wait(self.flush_min_interval - spent):
                    return
            elif self.refresh_seconds > 0 and time.time() - self._last_load_at >= self.refresh_seconds:
                try:
                    with self.lock:
                        if not self.pending_batches():
                            self.load_tables()
                except Exception as exc:
                    log.warning('Periodic refresh failed: %s', exc)

    def sync_status(self) -> dict:
        with self._q_lock:
            pending = len(self._queue)
            pending_ops = sum(len(b) for _, b in self._queue)
        return {
            'pending': pending,
            'pendingWrites': pending_ops,
            'synced': pending == 0,
            'lastSyncAt': datetime.fromtimestamp(self._last_flush_at, self.tz).isoformat(timespec='seconds')
            if self._last_flush_at else '',
            'lastError': self._last_error,
            'version': self.version,
            'backend': self.backend.name,
        }
