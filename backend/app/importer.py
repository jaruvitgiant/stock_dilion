"""One-off data imports into the SQL database.

    uv run python -m app.cli import-equipment data/local-db.json   # list of equipment objects (sheet export)
    uv run python -m app.cli sync-equipment data/local-db.json     # update an existing database (match by ID)
    uv run python -m app.cli import-store google                   # everything from Google Sheets
    uv run python -m app.cli import-store local                    # everything from data/local-store.json

Run these while the server is stopped. They refuse to touch a database that already has
data unless --force is given.
"""
from __future__ import annotations

import json
import re
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from .config import Settings
from .constants import DATE_COLS, SHEETS
from .store.base import CellWrite
from .store.sql_backend import SqlBackend
from .utils import key_


def _sql(settings: Settings, force: bool) -> SqlBackend:
    sql = SqlBackend(settings.sql_url, settings.timezone, settings.backups_dir)
    sql.ensure_schema(SHEETS, DATE_COLS)
    if not sql.is_empty() and not force:
        raise SystemExit('The SQL database already contains data. Re-run with --force to add on top of it, '
                         'or delete the database file first.')
    return sql


def _guess_day_first(values: list[str]) -> bool:
    """12/8/2026 is ambiguous; look for a value that settles it, default to month-first
    (the format Google Sheets exports with its default US locale)."""
    for v in values:
        m = re.match(r'^(\d{1,2})/(\d{1,2})/\d{4}', v)
        if m:
            if int(m.group(1)) > 12:
                return True
            if int(m.group(2)) > 12:
                return False
    return False


def _date(v: str, day_first: bool, tz):
    v = key_(v)
    if not v:
        return ''
    for fmt in (('%d/%m/%Y %H:%M:%S', '%d/%m/%Y %H:%M', '%d/%m/%Y') if day_first
                else ('%m/%d/%Y %H:%M:%S', '%m/%d/%Y %H:%M', '%m/%d/%Y')):
        try:
            return datetime.strptime(v, fmt).replace(tzinfo=tz)
        except ValueError:
            continue
    try:
        dt = datetime.fromisoformat(v)
        return dt if dt.tzinfo else dt.replace(tzinfo=tz)
    except ValueError:
        return v


def import_equipment_json(settings: Settings, path: Path, force: bool = False) -> int:
    """Import a JSON array of equipment rows keyed by the sheet's column names.
    Stock ledger entries (OPENING) are created by the server on its next start."""
    records = json.loads(Path(path).read_text(encoding='utf-8'))
    if not isinstance(records, list) or not all(isinstance(r, dict) for r in records):
        raise SystemExit('Expected a JSON array of objects (one per equipment row).')
    sql = _sql(settings, force)
    tz = ZoneInfo(settings.timezone)
    title, headers = SHEETS['equipment']
    date_idx = set(DATE_COLS['equipment'])
    day_first = _guess_day_first([key_(r.get(headers[i])) for r in records for i in date_idx])
    start = len(sql.load(SHEETS, DATE_COLS, tz)[title]) + 2
    rows = []
    for rec in records:
        if not key_(rec.get('ID')):
            continue
        rows.append([_date(rec.get(h, ''), day_first, tz) if i in date_idx else rec.get(h, '')
                     for i, h in enumerate(headers)])
    if rows:
        sql.apply([CellWrite(title, start, 1, rows)], tz)
    return len(rows)


def import_store(settings: Settings, source: str, force: bool = False) -> dict[str, int]:
    """Copy every table from another backend (Google Sheets or the local JSON store)."""
    if source == 'google':
        from .store.google_backend import GoogleSheetsBackend
        src = GoogleSheetsBackend(settings.spreadsheet_id, settings.credentials_file, settings.credentials_json)
        tz = ZoneInfo(src.timezone() or settings.timezone)
    elif source == 'local':
        from .store.local_backend import LocalBackend
        src = LocalBackend(settings.data_dir / 'local-store.json')
        tz = ZoneInfo(settings.timezone)
    else:
        raise SystemExit('source must be "google" or "local"')
    sql = _sql(settings, force)
    data = src.load(SHEETS, DATE_COLS, tz)
    writes, counts = [], {}
    for title, rows in data.items():
        counts[title] = len([r for r in rows if any(v != '' and v is not None for v in r)])
        if rows:
            writes.append(CellWrite(title, 2, 1, rows))
    sql.apply(writes, tz)
    return counts


# ---------------------------------------------------------------------------
# Update an existing database from an equipment JSON file (match by ID)
# ---------------------------------------------------------------------------
_TEXT_COLS = (1, 2, 4, 6, 7, 9, 10, 11, 12, 13, 16, 17, 18)   # master data (not Status / Quantity)
_BOOL_COLS = (8, 19)
_NUM_COLS = (14, 15)
_IMPORT_USER = {'userId': 'IMPORT', 'email': '', 'displayName': 'นำเข้าข้อมูลจากไฟล์', 'role': 'Admin',
                'isActive': True, 'isLinkUser': False}


def sync_equipment_json(settings: Settings, path: Path, set_quantity: bool = False, dry_run: bool = False) -> dict:
    """Bring the SQL database in line with a JSON array of equipment rows.

    * ID not in the database  -> the item is added (with an OPENING ledger entry).
    * ID already there        -> changed master fields are updated (version + audit log).
    * Quantity differs        -> reported; with set_quantity=True an ADJUST transaction makes the
                                 book total match the file (loan / project quantities are kept).
    * Items missing from the file are left alone (nothing is ever deleted).
    """
    from .services import core, operations
    from .services.equipment import CONDITION_BUCKET
    from .store.database import Database
    from .utils import bool_, from_scaled, nz, to_scaled

    records = json.loads(Path(path).read_text(encoding='utf-8'))
    if not isinstance(records, list) or not all(isinstance(r, dict) for r in records):
        raise SystemExit('Expected a JSON array of objects (one per equipment row).')
    headers = SHEETS['equipment'][1]
    date_idx = DATE_COLS['equipment']
    day_first = _guess_day_first([key_(r.get(headers[i])) for r in records for i in date_idx])

    sql = SqlBackend(settings.sql_url, settings.timezone, settings.backups_dir)
    db = Database(sql, start_flusher=False, sync_writes=not dry_run)
    db.start()
    report = {'added': [], 'updated': [], 'quantityDiffers': [], 'quantityAdjusted': [], 'skipped': [],
              'unchanged': 0, 'dryRun': dry_run}

    with db.session():
        if not dry_run:
            core.setup(db, settings.owner_email)          # defaults + ledger for rows that have none yet
        row_of = {key_(r[0]): i + 2 for i, r in enumerate(db.e.rows) if key_(r[0])}
        now = db.now()
        for rec in records:
            eq_id = key_(rec.get('ID'))
            if not eq_id or not key_(rec.get('Name')):
                report['skipped'].append(eq_id or '(no ID)')
                continue
            file_qty = nz(rec.get('Quantity'))

            if eq_id not in row_of:                        # ---- new item
                report['added'].append(eq_id)
                if dry_run:
                    continue
                condition = key_(rec.get('Condition')) or 'พร้อมใช้งาน'
                unit = key_(rec.get('Unit')) or 'ชิ้น'
                row = [rec.get(h, '') for h in headers]
                row[3] = 'พร้อมให้ยืม' if file_qty > 0 else 'ถูกยืม'
                row[5], row[13], row[17] = file_qty, unit, condition
                row[7] = key_(row[7]) or 'Borrowable'
                row[14], row[15] = nz(row[14]), nz(row[15])
                row[8] = bool_(row[8], row[7] != 'Consumable')
                row[19] = bool_(row[19], True)
                row[20] = 1
                row[21] = _date(rec.get('CreatedAt', ''), day_first, db.tz) or now
                row[22] = now
                row_of[eq_id] = db.e.append(row)
                if file_qty > 0:
                    core.commit_transaction(db, {
                        'requestId': 'SYNC-OPEN-' + eq_id, 'type': 'OPENING', 'equipmentId': eq_id,
                        'quantity': file_qty, 'unit': unit, 'toLocationId': key_(row[16]),
                        'toBucket': CONDITION_BUCKET.get(condition, 'AVAILABLE'), 'actorId': 'IMPORT',
                        'condition': condition, 'note': 'ยอดเริ่มต้นจากไฟล์นำเข้า', 'timestamp': now})
                core.append_audit(db, _IMPORT_USER, 'IMPORT_ADD_EQUIPMENT', eq_id, None,
                                  {'name': key_(rec.get('Name')), 'quantity': file_qty}, 'เพิ่มจากไฟล์นำเข้า')
                continue

            row_num = row_of[eq_id]                         # ---- existing item
            cur = list(db.e.rows[row_num - 2])
            new = list(cur)
            for i in _TEXT_COLS:
                if headers[i] in rec:
                    new[i] = key_(rec[headers[i]])
            for i in _BOOL_COLS:
                if key_(rec.get(headers[i])) != '':
                    new[i] = bool_(rec[headers[i]], bool_(cur[i], True))
            for i in _NUM_COLS:
                if key_(rec.get(headers[i])) != '':
                    new[i] = nz(rec[headers[i]])
            changed = [headers[i] for i in (*_TEXT_COLS, *_BOOL_COLS, *_NUM_COLS)
                       if (bool_(new[i], False) != bool_(cur[i], False) if i in _BOOL_COLS
                           else nz(new[i]) != nz(cur[i]) if i in _NUM_COLS else key_(new[i]) != key_(cur[i]))]
            if changed:
                report['updated'].append({'id': eq_id, 'fields': changed})
                if not dry_run:
                    new[20] = (nz(cur[20]) or 1) + 1
                    new[22] = now
                    db.e.write(row_num, 1, [new])
                    core.append_audit(db, _IMPORT_USER, 'IMPORT_UPDATE_EQUIPMENT', eq_id,
                                      {h: key_(cur[headers.index(h)]) for h in changed},
                                      {h: key_(new[headers.index(h)]) for h in changed}, 'อัปเดตจากไฟล์นำเข้า')
            else:
                report['unchanged'] += 1

            if key_(rec.get('Quantity')) == '':
                continue
            summary = core.bucket_summary(core.compute_ledger_state(db), eq_id)
            book = summary['totalBook'] if summary['hasLedger'] else nz(cur[5])
            delta = to_scaled(file_qty) - to_scaled(book)
            if delta == 0:
                continue
            diff = {'id': eq_id, 'database': book, 'file': file_qty}
            if not set_quantity:
                report['quantityDiffers'].append(diff)
            elif dry_run:
                report['quantityAdjusted'].append(diff)
            elif to_scaled(summary['AVAILABLE']) + delta < 0:
                report['quantityDiffers'].append({**diff, 'reason': 'จะทำให้ยอดพร้อมใช้ติดลบ'})
            else:
                operations.adjust_stock(db, _IMPORT_USER, {
                    'equipmentId': eq_id, 'delta': from_scaled(delta),
                    'reason': f'ปรับยอดตามไฟล์นำเข้า (เดิม {key_(book)} -> {key_(file_qty)})'})
                report['quantityAdjusted'].append(diff)
    return report
