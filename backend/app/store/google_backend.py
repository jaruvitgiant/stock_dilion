"""Google Sheets backend (service account).

The whole spreadsheet is read with ONE values.batchGet at start-up, and every flush of
the write-behind queue is ONE values.batchUpdate — so the Sheets API quota is never a
bottleneck and user requests never wait on Google.
"""
from __future__ import annotations

import json
import logging
import threading
from datetime import datetime

from ..constants import LEGACY_SHEETS
from ..errors import AppError
from ..utils import datetime_to_serial, serial_to_datetime
from .base import Backend, CellWrite, coalesce, col_letter, plan_headers, quote_sheet, to_blocks

log = logging.getLogger('equipment_hub.sheets')

SCOPES = [
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/drive',
]
ROW_SLACK = 500          # extra rows added whenever a sheet grid must grow
MAX_RANGES_PER_CALL = 400
DATE_PATTERN = 'dd/MM/yyyy HH:mm'


def _hex_color(h: str) -> dict:
    h = h.lstrip('#')
    return {'red': int(h[0:2], 16) / 255, 'green': int(h[2:4], 16) / 255, 'blue': int(h[4:6], 16) / 255}


class GoogleSheetsBackend(Backend):
    name = 'google-sheets'

    def __init__(self, spreadsheet_id: str, credentials_file: str = '', credentials_json: str = '',
                 backup_folder_id: str = ''):
        if not spreadsheet_id:
            raise RuntimeError('SPREADSHEET_ID is not set (see backend/.env.example)')
        try:
            import gspread
            from google.oauth2.service_account import Credentials
        except ImportError as exc:  # pragma: no cover
            raise RuntimeError('Install the dependencies first: run `uv sync` in backend/') from exc

        if credentials_json:
            creds = Credentials.from_service_account_info(json.loads(credentials_json), scopes=SCOPES)
        elif credentials_file:
            creds = Credentials.from_service_account_file(credentials_file, scopes=SCOPES)
        else:
            raise RuntimeError('Set GOOGLE_APPLICATION_CREDENTIALS (service-account JSON file) '
                               'or GOOGLE_SERVICE_ACCOUNT_JSON')
        self._creds = creds
        self.service_account_email = getattr(creds, 'service_account_email', '')
        self._gc = gspread.authorize(creds)
        self._ss = self._gc.open_by_key(spreadsheet_id)
        self.spreadsheet_id = spreadsheet_id
        self.backup_folder_id = backup_folder_id
        self._io = threading.Lock()          # gspread's HTTP session is not thread-safe
        self._grid_rows: dict[str, int] = {}
        self._sheet_ids: dict[str, int] = {}
        self._tz: str | None = None

    # -- metadata --------------------------------------------------------
    def _refresh_meta(self) -> dict:
        meta = self._ss.fetch_sheet_metadata({'fields': 'properties(title,timeZone),sheets.properties'})
        self._tz = meta.get('properties', {}).get('timeZone')
        self._title = meta.get('properties', {}).get('title', '')
        props = {}
        for s in meta.get('sheets', []):
            p = s['properties']
            props[p['title']] = p
            self._sheet_ids[p['title']] = p['sheetId']
            self._grid_rows[p['title']] = p.get('gridProperties', {}).get('rowCount', 1000)
        return props

    def timezone(self) -> str | None:
        with self._io:
            if self._tz is None:
                self._refresh_meta()
            return self._tz

    # -- schema ----------------------------------------------------------
    def ensure_schema(self, specs: dict, date_cols: dict) -> None:
        with self._io:
            props = self._refresh_meta()
            add = [{'addSheet': {'properties': {
                'title': name,
                'gridProperties': {'rowCount': 1000, 'columnCount': max(26, len(headers))},
            }}} for name, headers in specs.values() if name not in props]
            if add:
                self._ss.batch_update({'requests': add})
                props = self._refresh_meta()

            # widen sheets that have fewer columns than the schema needs
            widen = []
            for name, headers in specs.values():
                have = props[name].get('gridProperties', {}).get('columnCount', 26)
                if have < len(headers):
                    widen.append({'appendDimension': {'sheetId': props[name]['sheetId'],
                                                      'dimension': 'COLUMNS', 'length': len(headers) - have}})
            if widen:
                self._ss.batch_update({'requests': widen})

            names = [name for name, _ in specs.values()]
            res = self._ss.values_batch_get([f'{quote_sheet(n)}!1:1' for n in names])
            data = []
            for (name, headers), vr in zip(specs.values(), res.get('valueRanges', [])):
                current = (vr.get('values') or [[]])[0]
                missing = plan_headers(name, headers, current)
                if missing:
                    start = len(headers) - len(missing) + 1
                    data.append({'range': f'{quote_sheet(name)}!{col_letter(start)}1:{col_letter(len(headers))}1',
                                 'values': [missing]})
            if data:
                self._ss.values_batch_update({'valueInputOption': 'RAW', 'data': data})

            try:
                self._apply_formatting(specs, date_cols)
            except Exception as exc:  # formatting is cosmetic — never block start-up on it
                log.warning('Could not apply sheet formatting: %s', exc)

    def _apply_formatting(self, specs: dict, date_cols: dict) -> None:
        reqs = []
        for key, (name, headers) in specs.items():
            sid = self._sheet_ids[name]
            legacy = key in LEGACY_SHEETS
            reqs.append({'updateSheetProperties': {
                'properties': {'sheetId': sid, 'gridProperties': {'frozenRowCount': 1}},
                'fields': 'gridProperties.frozenRowCount'}})
            reqs.append({'repeatCell': {
                'range': {'sheetId': sid, 'startRowIndex': 0, 'endRowIndex': 1,
                          'startColumnIndex': 0, 'endColumnIndex': len(headers)},
                'cell': {'userEnteredFormat': {
                    'backgroundColor': _hex_color('#833ab4' if legacy else '#3d2c5e'),
                    'textFormat': {'bold': True, 'foregroundColor': _hex_color('#ffffff')}}},
                'fields': 'userEnteredFormat(backgroundColor,textFormat)'}})
            # ID column stays plain text
            reqs.append({'repeatCell': {
                'range': {'sheetId': sid, 'startRowIndex': 1, 'startColumnIndex': 0, 'endColumnIndex': 1},
                'cell': {'userEnteredFormat': {'numberFormat': {'type': 'TEXT'}}},
                'fields': 'userEnteredFormat.numberFormat'}})
            for c in date_cols.get(key, ()):
                reqs.append({'repeatCell': {
                    'range': {'sheetId': sid, 'startRowIndex': 1, 'startColumnIndex': c, 'endColumnIndex': c + 1},
                    'cell': {'userEnteredFormat': {'numberFormat': {'type': 'DATE_TIME', 'pattern': DATE_PATTERN}}},
                    'fields': 'userEnteredFormat.numberFormat'}})
            if legacy:
                # v1 sheets carried dropdown validations that reject v2 values — remove them
                reqs.append({'setDataValidation': {'range': {'sheetId': sid}}})
        if reqs:
            self._ss.batch_update({'requests': reqs})

    # -- read ------------------------------------------------------------
    def load(self, specs: dict, date_cols: dict, tz) -> dict[str, list[list]]:
        with self._io:
            self._refresh_meta()
            names = [name for name, _ in specs.values()]
            res = self._ss.values_batch_get(
                [quote_sheet(n) for n in names],
                params={'valueRenderOption': 'UNFORMATTED_VALUE', 'dateTimeRenderOption': 'SERIAL_NUMBER'},
            )
        out: dict[str, list[list]] = {}
        for (key, (name, _)), vr in zip(specs.items(), res.get('valueRanges', [])):
            rows = [list(r) for r in (vr.get('values') or [])[1:]]
            dcols = date_cols.get(key, ())
            if dcols:
                for r in rows:
                    for c in dcols:
                        if c < len(r) and isinstance(r[c], (int, float)) and not isinstance(r[c], bool):
                            try:
                                r[c] = serial_to_datetime(r[c], tz)
                            except (OverflowError, ValueError):
                                pass
            out[name] = rows
        return out

    # -- write -----------------------------------------------------------
    @staticmethod
    def _encode(v, tz):
        if v is None:
            return ''
        if isinstance(v, datetime):
            return datetime_to_serial(v, tz)
        if isinstance(v, float) and v != v:
            return ''
        return v

    def apply(self, writes: list[CellWrite], tz) -> None:
        cells = coalesce(writes)
        if not cells:
            return
        with self._io:
            if not self._sheet_ids:
                self._refresh_meta()
            grow = []
            for sheet, rows in cells.items():
                need = max(rows)
                have = self._grid_rows.get(sheet, 0)
                if need > have:
                    length = need - have + ROW_SLACK
                    grow.append((sheet, length, {'appendDimension': {
                        'sheetId': self._sheet_ids[sheet], 'dimension': 'ROWS', 'length': length}}))
            if grow:
                self._ss.batch_update({'requests': [g[2] for g in grow]})
                for sheet, length, _ in grow:
                    self._grid_rows[sheet] = self._grid_rows.get(sheet, 0) + length

            data = []
            for sheet, rows in cells.items():
                for row, col, values in to_blocks(rows):
                    last_col = col + len(values[0]) - 1
                    last_row = row + len(values) - 1
                    data.append({
                        'range': f'{quote_sheet(sheet)}!{col_letter(col)}{row}:{col_letter(last_col)}{last_row}',
                        'values': [[self._encode(v, tz) for v in line] for line in values],
                    })
            for i in range(0, len(data), MAX_RANGES_PER_CALL):
                self._ss.values_batch_update({'valueInputOption': 'RAW',
                                              'data': data[i:i + MAX_RANGES_PER_CALL]})

    # -- extras ----------------------------------------------------------
    def backup(self, label: str) -> dict:
        stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
        title = f'{label or "Backup"}-{stamp}-{getattr(self, "_title", "") or "Equipment Hub"}'
        with self._io:
            try:
                copy = self._gc.copy(self.spreadsheet_id, title=title, copy_permissions=False, copy_comments=False,
                                     folder_id=self.backup_folder_id or None)
            except Exception as exc:
                raise AppError('ไม่สามารถสร้างสำเนาใน Drive: ' + str(exc)[:300]) from exc
        return {'fileId': copy.id, 'name': title, 'url': copy.url, 'createdAt': stamp}

    def fetch_drive_file(self, file_id: str) -> tuple[bytes, str]:
        from ..services.images import fetch_drive_authorized
        return fetch_drive_authorized(self._creds, file_id)

    def describe(self) -> dict:
        return {'backend': self.name, 'spreadsheetId': self.spreadsheet_id,
                'serviceAccount': self.service_account_email}
