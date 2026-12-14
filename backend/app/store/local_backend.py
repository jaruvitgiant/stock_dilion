"""Local JSON-file / in-memory backend — for demos, development and automated tests.

It mimics a spreadsheet (sheet title -> rows including the header row) so the exact
same code paths run as with Google Sheets.
"""
from __future__ import annotations

import os
import shutil
import threading
from datetime import datetime
from pathlib import Path

from .base import Backend, CellWrite, coalesce, dumps, loads, plan_headers


class LocalBackend(Backend):
    name = 'local'

    def __init__(self, path: Path | None = None, backups_dir: Path | None = None):
        self.path = Path(path) if path else None
        self.backups_dir = backups_dir
        self._lock = threading.Lock()
        self.sheets: dict[str, list[list]] = {}
        self.apply_calls = 0
        self.fail_next_apply: Exception | None = None  # test hook
        if self.path and self.path.is_file():
            self.sheets = loads(self.path.read_text(encoding='utf-8'))
        if not self.path:
            self.name = 'memory'

    # -- helpers ---------------------------------------------------------
    def _save(self) -> None:
        if not self.path:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix('.tmp')
        tmp.write_text(dumps(self.sheets), encoding='utf-8')
        os.replace(tmp, self.path)

    def _set(self, sheet: str, row: int, col: int, value) -> None:
        grid = self.sheets.setdefault(sheet, [])
        while len(grid) < row:
            grid.append([])
        line = grid[row - 1]
        while len(line) < col:
            line.append('')
        line[col - 1] = value

    # -- Backend API -----------------------------------------------------
    def ensure_schema(self, specs: dict, date_cols: dict) -> None:
        with self._lock:
            for name, headers in specs.values():
                grid = self.sheets.setdefault(name, [])
                current = grid[0] if grid else []
                missing = plan_headers(name, headers, current)
                start = len(headers) - len(missing)
                for i, h in enumerate(missing):
                    self._set(name, 1, start + i + 1, h)
            self._save()

    def load(self, specs: dict, date_cols: dict, tz) -> dict[str, list[list]]:
        with self._lock:
            return {name: [list(r) for r in self.sheets.get(name, [])[1:]] for name, _ in specs.values()}

    def apply(self, writes: list[CellWrite], tz) -> None:
        with self._lock:
            self.apply_calls += 1
            if self.fail_next_apply is not None:
                err, self.fail_next_apply = self.fail_next_apply, None
                raise err
            for sheet, rows in coalesce(writes).items():
                for r, cols in rows.items():
                    for c, v in cols.items():
                        self._set(sheet, r, c, v)
            self._save()

    def backup(self, label: str) -> dict:
        stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
        name = f'{label or "Backup"}-{stamp}.json'
        if not self.backups_dir:
            return {'fileId': name, 'name': name, 'url': '', 'createdAt': stamp}
        self.backups_dir.mkdir(parents=True, exist_ok=True)
        target = self.backups_dir / name
        with self._lock:
            if self.path and self.path.is_file():
                shutil.copyfile(self.path, target)
            else:
                target.write_text(dumps(self.sheets), encoding='utf-8')
        return {'fileId': name, 'name': name, 'url': '', 'path': str(target), 'createdAt': stamp}

    def describe(self) -> dict:
        return {'backend': self.name, 'path': str(self.path) if self.path else ''}
