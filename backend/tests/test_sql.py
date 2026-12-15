"""SQL backend: real tables, typed columns, one transaction per request, restart safety, imports."""
import json
import sqlite3
from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.store.sql_backend import SqlBackend, column_name

from conftest import add, eq

FRONTEND = Path(__file__).resolve().parents[2] / 'frontend'


def sql_app(tmp_path):
    settings = Settings(storage_backend='sql', data_dir=tmp_path, start_flusher=False, frontend_dir=FRONTEND)
    return create_app(settings)


def rows(tmp_path, query):
    con = sqlite3.connect(tmp_path / 'equipment-hub.db')
    try:
        return con.execute(query).fetchall()
    finally:
        con.close()


def test_column_names():
    assert [column_name(h) for h in ('ID', 'ImageURL', 'CategoryID', 'AdjustmentTxID', 'IsActive', 'SystemQty')] == \
        ['id', 'image_url', 'category_id', 'adjustment_tx_id', 'is_active', 'system_qty']


def test_requests_are_committed_to_sql_immediately(tmp_path):
    with TestClient(sql_app(tmp_path)) as c:
        res = add(c, unitPrice=1500, serialNumber='SN-1')
        assert res['sync']['synced'] is True and res['sync']['backend'] == 'sql'
        assert rows(tmp_path, 'select id, name, quantity, unit_price, is_active, allow_borrow from equipment') == \
            [('EQ001', 'สว่านไฟฟ้า', 5.0, 1500.0, 1, 1)]
        assert rows(tmp_path, 'select type, to_bucket, state, quantity from stock_transactions') == \
            [('OPENING', 'AVAILABLE', 'COMMITTED', 5.0)]
        assert rows(tmp_path, 'select serial_number from asset_instances') == [('SN-1',)]
        assert rows(tmp_path, "select created_at from equipment")[0][0].endswith('+07:00')
        assert len(rows(tmp_path, 'select * from categories')) == 9
        assert not (tmp_path / 'pending-writes.jsonl').exists()


def test_full_flow_survives_restart(tmp_path):
    with TestClient(sql_app(tmp_path)) as c:
        add(c, quantity=10)
        loan = eq(c.post('/api/loans', json={'equipmentId': 'EQ001', 'borrowerName': 'สมชาย', 'quantity': 4,
                                             'dueDate': '2099-01-01T10:00'}).json(), 'EQ001')['loans'][0]
        c.post(f"/api/loans/{loan['id']}/return", json={'equipmentId': 'EQ001', 'quantity': 1, 'condition': 'ชำรุด'})
        c.post('/api/master-data', json={'kind': 'unit', 'name': 'ลิตร', 'decimals': 2})
        c.post('/api/equipment', json={'name': 'น้ำยา', 'categoryId': 'CAT005', 'trackingType': 'Consumable',
                                       'unit': 'ลิตร', 'quantity': 2.25})
    with TestClient(sql_app(tmp_path)) as c:
        b = c.get('/api/bootstrap').json()
        e1, e2 = b['equipment']
        assert (e1['available'], e1['borrowed'], e1['damaged'], e1['version']) == (6, 3, 1, 1)
        assert e1['loans'][0]['name'] == 'สมชาย' and e1['loans'][0]['dueDate'] == '01/01/2099 10:00'
        assert (e2['available'], e2['unit'], e2['unitDecimals'], e2['allowBorrow']) == (2.25, 'ลิตร', 2, False)
        assert len(c.get('/api/transactions').json()) == 4 and c.get('/api/audit-logs').json()
        r = c.post(f"/api/loans/{e1['loans'][0]['id']}/return", json={'equipmentId': 'EQ001'}).json()
        assert eq(r, 'EQ001')['loans'] == []
    assert rows(tmp_path, 'select status, return_date is not null from loan_history') == [('คืนแล้ว', 1)]


def test_failed_request_leaves_no_partial_rows(tmp_path):
    with TestClient(sql_app(tmp_path)) as c:
        add(c)
        bad = c.post('/api/equipment', json={'name': 'x', 'categoryId': 'CAT001', 'serialNumber': 'A, a'})
        assert bad.status_code == 400
        r = c.post('/api/loans', json={'equipmentId': 'EQ001', 'borrowerName': 'a', 'quantity': 99})
        assert r.status_code == 400
    assert rows(tmp_path, 'select count(*) from equipment') == [(1,)]
    assert rows(tmp_path, 'select count(*) from loan_history') == [(0,)]


def test_backup_creates_a_readable_copy(tmp_path):
    with TestClient(sql_app(tmp_path)) as c:
        add(c)
        info = c.post('/api/admin/backup').json()
    con = sqlite3.connect(info['path'])
    assert con.execute('select id from equipment').fetchall() == [('EQ001',)]
    con.close()


def test_import_equipment_json_then_ledger_is_built(tmp_path):
    from app import importer
    src = tmp_path / 'export.json'
    src.write_text(json.dumps([
        {'ID': 'EQ007', 'Name': 'เซรามิคลิง', 'Type': 'อุปกรณ์เกี่ยวกับระบบน้ำ', 'Status': 'พร้อมให้ยืม',
         'ImageURL': '', 'Quantity': '20', 'CategoryID': 'CAT007', 'TrackingType': 'Borrowable',
         'AllowBorrow': 'FALSE', 'Unit': 'ชิ้น', 'UnitPrice': '0', 'MinimumStock': '0', 'LocationID': 'LOC001',
         'Condition': 'พร้อมใช้งาน', 'IsActive': 'TRUE', 'Version': '1', 'CreatedAt': '12/8/2026',
         'UpdatedAt': '12/8/2026'},
        {'ID': 'EQ008', 'Name': 'เทปพันเกลียว', 'Type': 'วัสดุสิ้นเปลือง', 'Status': 'ถูกยืม', 'Quantity': '12',
         'CategoryID': 'CAT005', 'TrackingType': 'Consumable', 'AllowBorrow': 'FALSE', 'Unit': 'ชิ้น',
         'IsActive': 'TRUE', 'Version': '1', 'CreatedAt': '12/8/2026', 'UpdatedAt': '12/8/2026'},
    ], ensure_ascii=False), encoding='utf-8')
    settings = Settings(storage_backend='sql', data_dir=tmp_path, start_flusher=False, frontend_dir=FRONTEND)
    assert importer.import_equipment_json(settings, src) == 2
    try:
        importer.import_equipment_json(settings, src)
        raise AssertionError('second import must be refused')
    except SystemExit:
        pass
    with TestClient(create_app(settings)) as c:
        items = {e['id']: e for e in c.get('/api/bootstrap').json()['equipment']}
        assert (items['EQ007']['available'], items['EQ007']['allowBorrow'], items['EQ007']['categoryName']) == \
            (20, False, 'อุปกรณ์ระบบน้ำ')
        assert items['EQ007']['createdAt'] == '08/12/2026 00:00'
        assert (items['EQ008']['available'], items['EQ008']['trackingType']) == (12, 'Consumable')
        assert add(c)['result']['id'] == 'EQ009'
    assert rows(tmp_path, "select count(*) from stock_transactions where type='OPENING'") == [(3,)]


def test_import_store_from_local_json(tmp_path):
    from app import importer
    from app.store.local_backend import LocalBackend
    from conftest import make_app
    with TestClient(make_app(tmp_path, backend=LocalBackend(tmp_path / 'local-store.json'))) as c:
        add(c, quantity=3)
        c.post('/api/loans', json={'equipmentId': 'EQ001', 'borrowerName': 'a', 'quantity': 1})
    settings = Settings(storage_backend='sql', data_dir=tmp_path, start_flusher=False, frontend_dir=FRONTEND)
    counts = importer.import_store(settings, 'local')
    assert counts['รายการอุปกรณ์'] == 1 and counts['StockTransactions'] == 2
    with TestClient(create_app(settings)) as c:
        e = c.get('/api/bootstrap').json()['equipment'][0]
        assert (e['available'], e['borrowed'], e['loans'][0]['name']) == (2, 1, 'a')


def test_schema_upgrade_adds_missing_columns(tmp_path):
    url = f"sqlite:///{tmp_path / 'old.db'}"
    con = sqlite3.connect(tmp_path / 'old.db')
    con.execute('create table users (row_num integer primary key, user_id text, verified_email text)')
    con.execute("insert into users values (2, 'USR001', 'a@b.co')")
    con.commit(); con.close()
    from app.constants import DATE_COLS, SHEETS
    from zoneinfo import ZoneInfo
    sql = SqlBackend(url)
    sql.ensure_schema(SHEETS, DATE_COLS)
    assert sql.load(SHEETS, DATE_COLS, ZoneInfo('Asia/Bangkok'))['Users'] == [['USR001', 'a@b.co', '', '', '', '', '']]


def test_sync_equipment_updates_adds_and_adjusts(tmp_path):
    from app import importer
    settings = Settings(storage_backend='sql', data_dir=tmp_path, start_flusher=False, frontend_dir=FRONTEND)
    base = {'Type': 'x', 'CategoryID': 'CAT002', 'TrackingType': 'Borrowable', 'AllowBorrow': 'TRUE', 'Unit': 'ชิ้น',
            'UnitPrice': '10', 'MinimumStock': '0', 'LocationID': 'LOC001', 'Condition': 'พร้อมใช้งาน',
            'IsActive': 'TRUE', 'Version': '1', 'CreatedAt': '12/8/2026', 'UpdatedAt': '12/8/2026'}
    src = tmp_path / 'eq.json'
    def write(rows):
        src.write_text(json.dumps([{**base, **r} for r in rows], ensure_ascii=False), encoding='utf-8')

    write([{'ID': 'EQ001', 'Name': 'ค้อน', 'Quantity': '5'}, {'ID': 'EQ002', 'Name': 'ไขควง', 'Quantity': '3'}])
    assert importer.import_equipment_json(settings, src) == 2
    with TestClient(create_app(settings)) as c:                      # server builds the ledger, a loan happens
        c.post('/api/loans', json={'equipmentId': 'EQ001', 'borrowerName': 'a', 'quantity': 2})

    write([{'ID': 'EQ001', 'Name': 'ค้อนหงอน', 'Quantity': '8', 'UnitPrice': '25'},
           {'ID': 'EQ002', 'Name': 'ไขควง', 'Quantity': '3'},
           {'ID': 'EQ003', 'Name': 'ประแจ', 'Quantity': '4', 'AllowBorrow': 'FALSE'}])
    dry = importer.sync_equipment_json(settings, src, set_quantity=True, dry_run=True)
    assert dry['added'] == ['EQ003'] and dry['updated'][0]['fields'] == ['Name', 'UnitPrice']
    assert rows(tmp_path, 'select count(*) from equipment') == [(2,)]            # dry run wrote nothing

    r = importer.sync_equipment_json(settings, src)                              # without --set-quantity
    assert r['added'] == ['EQ003'] and r['unchanged'] == 1
    assert r['quantityDiffers'] == [{'id': 'EQ001', 'database': 5, 'file': 8}] and not r['quantityAdjusted']
    r = importer.sync_equipment_json(settings, src, set_quantity=True)
    assert r['quantityAdjusted'] == [{'id': 'EQ001', 'database': 5, 'file': 8}] and not r['added'] and not r['updated']
    again = importer.sync_equipment_json(settings, src, set_quantity=True)       # idempotent
    assert not (again['added'] or again['updated'] or again['quantityAdjusted'] or again['quantityDiffers'])

    with TestClient(create_app(settings)) as c:
        items = {e['id']: e for e in c.get('/api/bootstrap').json()['equipment']}
        e1 = items['EQ001']
        assert (e1['name'], e1['unitPrice'], e1['version']) == ('ค้อนหงอน', 25, 2)
        assert (e1['available'], e1['borrowed'], e1['totalBook']) == (6, 2, 8)   # loan kept, total matches file
        assert (items['EQ003']['available'], items['EQ003']['allowBorrow']) == (4, False)
        assert items['EQ002']['version'] == 1
        assert add(c)['result']['id'] == 'EQ004'
