"""Write-behind cache: cache-first writes, batching, retry, crash recovery, Sheets encoding."""
from datetime import datetime
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient

from app.constants import DATE_COLS, SHEETS
from app.store.base import CellWrite, coalesce, col_letter, to_blocks
from app.store.database import Database
from app.store.google_backend import GoogleSheetsBackend
from app.store.local_backend import LocalBackend
from app.utils import datetime_to_serial, serial_to_datetime

from conftest import add, make_app

TZ = ZoneInfo('Asia/Bangkok')


def test_writes_hit_cache_first_then_sync_in_one_batch(client, db):
    backend = db.backend
    assert db.flush_once() and backend.sheets['StockTransactions'][1:] == []
    calls = backend.apply_calls
    res = add(client)
    client.post('/api/loans', json={'equipmentId': 'EQ001', 'borrowerName': 'a', 'quantity': 1})
    # the API already answers with the new state while Google Sheets has not been touched yet
    assert res['sync']['synced'] is False and res['sync']['pending'] == 1
    assert client.get('/api/bootstrap').json()['equipment'][0]['borrowed'] == 1
    assert backend.sheets['รายการอุปกรณ์'][1:] == [] and backend.apply_calls == calls
    assert client.get('/api/sync/status').json()['pending'] == 2

    assert db.flush_once()
    assert backend.apply_calls == calls + 1          # two requests -> ONE backend call
    assert backend.sheets['รายการอุปกรณ์'][1][0] == 'EQ001'
    assert [r[20] for r in backend.sheets['StockTransactions'][1:]] == ['COMMITTED', 'COMMITTED']
    assert backend.sheets['ประวัติการยืมคืน'][1][5] == 'ยืมอยู่'
    assert client.get('/api/sync/status').json() == {**client.get('/api/sync/status').json(),
                                                     'pending': 0, 'synced': True, 'lastError': ''}


def test_failed_sync_keeps_queue_and_retries(client, db):
    db.flush_once()
    add(client)
    db.backend.fail_next_apply = RuntimeError('quota exceeded')
    assert db.flush_once() is False
    status = client.get('/api/sync/status').json()
    assert status['pending'] == 1 and 'quota exceeded' in status['lastError']
    assert client.get('/api/bootstrap').json()['equipment'][0]['id'] == 'EQ001'   # users are unaffected
    assert db.flush_once() is True
    assert db.backend.sheets['รายการอุปกรณ์'][1][0] == 'EQ001'
    assert client.get('/api/sync/status').json()['lastError'] == ''


def test_journal_survives_crash_and_is_replayed(tmp_path):
    backend = LocalBackend(tmp_path / 'db.json')
    app = make_app(tmp_path, backend=backend)
    with TestClient(app) as c:
        app.state.db.flush_once()
        add(c)
        journal = app.state.settings.journal_path
        assert journal.is_file() and 'EQ001' in journal.read_text(encoding='utf-8')
        # simulate a crash: never flush, drop the queue so shutdown cannot sync either
        app.state.db._queue.clear()
    assert LocalBackend(tmp_path / 'db.json').sheets['รายการอุปกรณ์'][1:] == []

    app2 = make_app(tmp_path, backend=LocalBackend(tmp_path / 'db.json'))
    with TestClient(app2) as c:
        e = c.get('/api/bootstrap').json()['equipment'][0]
        assert (e['id'], e['available']) == ('EQ001', 5)
        assert not app2.state.settings.journal_path.exists()
    assert LocalBackend(tmp_path / 'db.json').sheets['รายการอุปกรณ์'][1][0] == 'EQ001'


def test_shutdown_flushes_and_data_reloads(tmp_path):
    path = tmp_path / 'db.json'
    with TestClient(make_app(tmp_path, backend=LocalBackend(path))) as c:
        add(c, quantity=7)
    with TestClient(make_app(tmp_path, backend=LocalBackend(path))) as c:
        e = c.get('/api/bootstrap').json()['equipment'][0]
        assert e['available'] == 7 and e['createdAt']


def test_background_flusher_thread(tmp_path):
    backend = LocalBackend()
    db = Database(backend, flush_debounce=0.01, flush_min_interval=0.01)
    db.start()
    try:
        with db.session():
            db.categories.append(['CAT001', 'x', True, ''])
        for _ in range(200):
            if db.sync_status()['synced']:
                break
            import time
            time.sleep(0.01)
        assert backend.sheets['Categories'][1] == ['CAT001', 'x', True, '']
    finally:
        db.stop(timeout=2)


def test_reload_picks_up_manual_sheet_edits(client, db):
    add(client)
    assert db.flush_once()
    db.backend.sheets['รายการอุปกรณ์'][1][1] = 'แก้ในชีตโดยตรง'
    res = client.post('/api/admin/reload').json()
    assert res['state']['equipment'][0]['name'] == 'แก้ในชีตโดยตรง'


def test_coalesce_and_blocks():
    writes = [CellWrite('S', 2, 1, [['a', 'b', 'PENDING']]), CellWrite('S', 2, 3, [['COMMITTED']]),
              CellWrite('S', 3, 1, [['c', 'd', 'COMMITTED']]), CellWrite('S', 9, 4, [['x']]),
              CellWrite('S', 5, 1, [['', '', '']])]
    cells = coalesce(writes)
    assert cells['S'][2] == {1: 'a', 2: 'b', 3: 'COMMITTED'}
    assert to_blocks(cells['S']) == [
        (2, 1, [['a', 'b', 'COMMITTED'], ['c', 'd', 'COMMITTED']]),
        (5, 1, [['', '', '']]),
        (9, 4, [['x']]),
    ]
    assert to_blocks({4: {1: 'a', 3: 'c'}}) == [(4, 1, [['a']]), (4, 3, [['c']])]
    assert [col_letter(n) for n in (1, 26, 27, 52, 703)] == ['A', 'Z', 'AA', 'AZ', 'AAA']


def test_serial_date_roundtrip():
    dt = datetime(2026, 12, 12, 9, 30, 15, tzinfo=TZ)
    serial = datetime_to_serial(dt, TZ)
    assert abs(serial - 46368.396006944444) < 1e-6
    assert serial_to_datetime(serial, TZ) == dt


class FakeSpreadsheet:
    def __init__(self, values=None):
        self.calls = []
        self.values = values or {}

    def fetch_sheet_metadata(self, params=None):
        return {'properties': {'timeZone': 'Asia/Bangkok', 'title': 'Hub'},
                'sheets': [{'properties': {'title': name, 'sheetId': i, 'gridProperties': {'rowCount': 3, 'columnCount': 30}}}
                           for i, (name, _) in enumerate(SHEETS.values())]}

    def batch_update(self, body):
        self.calls.append(('batch_update', body))

    def values_batch_update(self, body):
        self.calls.append(('values_batch_update', body))

    def values_batch_get(self, ranges, params=None):
        self.calls.append(('values_batch_get', ranges, params))
        return {'valueRanges': [{'values': self.values.get(r.strip("'"), [])} for r in ranges]}


def fake_google(values=None):
    import threading
    g = object.__new__(GoogleSheetsBackend)
    g._ss, g._io = FakeSpreadsheet(values), threading.Lock()
    g._grid_rows, g._sheet_ids, g._tz = {}, {}, None
    g.spreadsheet_id = 'sheet-id'
    return g


def test_google_backend_builds_one_raw_batch_and_grows_grid():
    g = fake_google()
    when = datetime(2026, 12, 12, 9, 30, tzinfo=TZ)
    g.apply([CellWrite('StockTransactions', 2, 1, [['TX-1', 'r', 'OPENING', 'EQ001', '', 5, 'ชิ้น'] + [''] * 12 + [when, 'PENDING']]),
             CellWrite('StockTransactions', 2, 21, [['COMMITTED']]),
             CellWrite('รายการอุปกรณ์', 8, 4, [['ถูกยืม']])], TZ)
    kinds = [c[0] for c in g._ss.calls]
    assert kinds == ['batch_update', 'values_batch_update']
    grow = g._ss.calls[0][1]['requests']
    assert grow == [{'appendDimension': {'sheetId': 0, 'dimension': 'ROWS', 'length': 505}}]  # row 8 > 3 rows
    body = g._ss.calls[1][1]
    assert body['valueInputOption'] == 'RAW'
    by_range = {d['range']: d['values'] for d in body['data']}
    assert by_range["'รายการอุปกรณ์'!D8:D8"] == [['ถูกยืม']]
    row = by_range["'StockTransactions'!A2:U2"][0]
    assert row[0] == 'TX-1' and row[20] == 'COMMITTED' and abs(row[19] - 46368.3958333) < 1e-6
    g._ss.calls.clear()
    g.apply([CellWrite('รายการอุปกรณ์', 9, 1, [['EQ002']])], TZ)
    assert [c[0] for c in g._ss.calls] == ['values_batch_update']       # grid already big enough


def test_google_backend_load_converts_serial_dates():
    values = {'StockTransactions': [SHEETS['transactions'][1],
                                    ['TX-1', 'r', 'OPENING', 'EQ001', '', 5, 'ชิ้น'] + [''] * 12 + [46368.3958333333, 'COMMITTED']],
              'Categories': [SHEETS['categories'][1], ['CAT001', 'ครุภัณฑ์', True]]}
    g = fake_google(values)
    data = g.load(SHEETS, DATE_COLS, TZ)
    get = g._ss.calls[-1]
    assert get[2] == {'valueRenderOption': 'UNFORMATTED_VALUE', 'dateTimeRenderOption': 'SERIAL_NUMBER'}
    assert len(get[1]) == len(SHEETS)                                  # whole spreadsheet in ONE read
    assert data['StockTransactions'][0][19] == datetime(2026, 12, 12, 9, 30, tzinfo=TZ)
    assert data['Categories'] == [['CAT001', 'ครุภัณฑ์', True]] and data['Users'] == []


def test_google_backend_ensure_schema_is_non_destructive():
    v1 = ['ID', 'Name', 'Type', 'Status', 'ImageURL', 'Quantity']
    values = {f'{name}\'!1:1': [headers] for name, headers in SHEETS.values()}
    values["รายการอุปกรณ์'!1:1"] = [v1]
    values["Config'!1:1"] = []
    g = fake_google(values)
    g.ensure_schema(SHEETS, DATE_COLS)
    header_writes = next(c[1] for c in g._ss.calls if c[0] == 'values_batch_update')['data']
    assert {d['range'] for d in header_writes} == {"'รายการอุปกรณ์'!G1:W1", "'Config'!A1:B1"}
    assert header_writes[0]['values'][0][0] == 'CategoryID'
