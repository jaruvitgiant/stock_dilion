"""Acceptance tests for the FastAPI port (mirrors tests/acceptance.test.mjs of the GAS version)."""
from fastapi.testclient import TestClient

from app.services import core, operations
from app.errors import AppError
from app.store.local_backend import LocalBackend

from conftest import add, eq, make_app


def test_bootstrap_seeds_defaults(client):
    b = client.get('/api/bootstrap').json()
    assert b['user']['role'] == 'Admin' and b['user']['isLinkUser']
    assert len(b['masterData']['categories']) == 9
    assert b['masterData']['locations'][0]['id'] == 'LOC001'
    assert [u['name'] for u in b['masterData']['units']][:2] == ['ชิ้น', 'ตัว']
    assert b['permissions']['canAdjustStock'] is True
    assert b['equipment'] == [] and b['dashboard']['kpis']['totalItems'] == 0


def test_add_equipment_creates_opening_ledger(client, db):
    res = add(client, unitPrice=1500, serialNumber='SN-1\nSN-2', brand='Bosch')
    e = eq(res, 'EQ001')
    assert res['result'] == {'id': 'EQ001'}
    assert (e['available'], e['totalBook'], e['opening']) == (5, 5, 5)
    assert e['stockValue'] == 7500 and e['categoryName'] == 'เครื่องมือช่าง'
    assert [a['serialNumber'] for a in e['assets']] == ['SN-1', 'SN-2']
    tx = db.tx.rows[0]
    assert tx[2] == 'OPENING' and tx[20] == 'COMMITTED' and tx[13] == 'AVAILABLE'
    assert add(client, name='ไขควง')['result']['id'] == 'EQ002'
    # duplicate serial numbers are rejected and nothing is written
    bad = client.post('/api/equipment', json={'name': 'x', 'categoryId': 'CAT002', 'serialNumber': 'sn-1'})
    assert bad.status_code == 400 and 'Serial Number ซ้ำ' in bad.json()['detail']
    assert len(db.e.rows) == 2


def test_validation_errors(client):
    assert client.post('/api/equipment', json={'name': '', 'categoryId': 'CAT001'}).status_code == 400
    assert client.post('/api/equipment', json={'name': 'a', 'categoryId': 'NOPE'}).status_code == 400
    r = client.post('/api/equipment', json={'name': 'a', 'categoryId': 'CAT001', 'quantity': 1.5})
    assert 'ต้องเป็นจำนวนเต็มเท่านั้น' in r.json()['detail']
    r = client.post('/api/equipment', json={'name': 'a', 'categoryId': 'CAT001', 'unit': 'เมตร', 'quantity': 1.2345})
    assert 'ทศนิยมไม่เกิน 3' in r.json()['detail']


def test_borrow_partial_and_damaged_return(client):
    add(client)
    r = client.post('/api/loans', json={'equipmentId': 'EQ001', 'borrowerName': 'สมชาย', 'quantity': 3,
                                        'dueDate': '2099-01-01T10:00'}).json()
    e = eq(r, 'EQ001')
    loan = e['loans'][0]
    assert (e['available'], e['borrowed']) == (2, 3) and loan['outstandingQuantity'] == 3
    assert 'กำลังถูกยืม' in e['statusBadges'] and not e['isOverdue']

    r = client.post(f"/api/loans/{loan['id']}/return", json={'equipmentId': 'EQ001', 'quantity': 1}).json()
    e = eq(r, 'EQ001')
    assert (e['available'], e['borrowed'], e['loans'][0]['outstandingQuantity']) == (3, 2, 2)

    r = client.post(f"/api/loans/{loan['id']}/return",
                    json={'equipmentId': 'EQ001', 'quantity': 1, 'condition': 'ชำรุด'}).json()
    e = eq(r, 'EQ001')
    assert (e['available'], e['borrowed'], e['damaged']) == (3, 1, 1)

    over = client.post(f"/api/loans/{loan['id']}/return", json={'equipmentId': 'EQ001', 'quantity': 5})
    assert over.status_code == 400 and 'เกินยอดค้างคืน' in over.json()['detail']

    r = client.post(f"/api/loans/{loan['id']}/return", json={'equipmentId': 'EQ001'}).json()
    e = eq(r, 'EQ001')
    assert e['loans'] == [] and (e['available'], e['borrowed'], e['totalBook']) == (4, 0, 5)
    again = client.post(f"/api/loans/{loan['id']}/return", json={'equipmentId': 'EQ001'})
    assert again.status_code == 400


def test_borrow_rules(client):
    add(client, quantity=1)
    add(client, name='สายไฟ', trackingType='Consumable', unit='เมตร', quantity=10)
    r = client.post('/api/loans', json={'equipmentId': 'EQ001', 'borrowerName': 'a', 'quantity': 2})
    assert r.status_code == 400 and 'ไม่เพียงพอ (พร้อมใช้ 1 ชิ้น)' in r.json()['detail']
    r = client.post('/api/loans', json={'equipmentId': 'EQ002', 'borrowerName': 'a', 'quantity': 1})
    assert 'ไม่อนุญาตให้ยืม-คืน' in r.json()['detail']
    r = client.post('/api/loans', json={'equipmentId': 'EQ001', 'borrowerName': 'a', 'quantity': 1,
                                        'dueDate': '2001-01-01T00:00'})
    assert 'วันกำหนดคืนต้องไม่ก่อนเวลาที่ยืม' in r.json()['detail']
    assert client.post('/api/loans', json={'equipmentId': 'EQ999', 'quantity': 1}).status_code == 404


def test_overdue_loan_shows_on_dashboard(client, db):
    add(client)
    r = client.post('/api/loans', json={'equipmentId': 'EQ001', 'borrowerName': 'a', 'quantity': 1}).json()
    with db.session():  # force the due date into the past
        db.h.write_cell(2, 9, db.now().replace(year=2020))
    b = client.get('/api/bootstrap').json()
    assert b['equipment'][0]['isOverdue'] and 'เกินกำหนดคืน' in b['equipment'][0]['statusBadges']
    assert b['dashboard']['kpis']['overdueCount'] == 1
    assert r['state']['dashboard']['kpis']['activeLoanCount'] == 1


def test_idempotent_request_id(client, db):
    add(client)
    body = {'equipmentId': 'EQ001', 'borrowerName': 'a', 'quantity': 2, 'requestId': 'req-1'}
    first = client.post('/api/loans', json=body).json()
    second = client.post('/api/loans', json=body).json()
    assert second['result'] == {'duplicate': True}
    assert eq(second, 'EQ001')['borrowed'] == 2 and len(db.h.rows) == 1
    assert first['result']['loanId']


def test_consumable_receive_issue_decimals(client):
    add(client, name='สายไฟ', categoryId='CAT005', trackingType='Consumable', unit='เมตร', quantity=10,
        minimumStock=8, unitPrice=20)
    r = client.post('/api/stock/issue', json={'equipmentId': 'EQ001', 'quantity': 2.5, 'personName': 'ช่าง'}).json()
    e = eq(r, 'EQ001')
    assert e['available'] == 7.5 and e['consumed'] == 2.5 and e['isLowStock']
    assert r['state']['dashboard']['kpis']['lowStockCount'] == 1
    r = client.post('/api/stock/receive', json={'equipmentId': 'EQ001', 'quantity': 0.125}).json()
    assert eq(r, 'EQ001')['available'] == 7.625 and eq(r, 'EQ001')['received'] == 0.125
    r = client.post('/api/stock/issue', json={'equipmentId': 'EQ001', 'quantity': 100, 'personName': 'x'})
    assert r.status_code == 400 and 'คงเหลือ 7.625 เมตร' in r.json()['detail']
    r = client.post('/api/stock/issue', json={'equipmentId': 'EQ001', 'quantity': 7.625, 'personName': 'x'}).json()
    assert eq(r, 'EQ001')['isOutOfStock'] and r['state']['dashboard']['kpis']['outOfStockCount'] == 1
    add(client, name='ค้อน')
    r = client.post('/api/stock/issue', json={'equipmentId': 'EQ002', 'quantity': 1, 'personName': 'x'})
    assert 'เฉพาะรายการประเภทวัสดุสิ้นเปลือง' in r.json()['detail']


def test_project_assign_return_transfer(client):
    add(client, quantity=4)
    client.post('/api/master-data', json={'kind': 'project', 'name': 'โครงการ A', 'responsiblePerson': 'หัวหน้า'})
    client.post('/api/master-data', json={'kind': 'location', 'name': 'ไซต์งาน'})
    r = client.post('/api/projects/assign', json={'projectId': 'PRJ001', 'equipmentId': 'EQ001', 'quantity': 3}).json()
    e = eq(r, 'EQ001')
    a = e['assignments'][0]
    assert (e['available'], e['inUse']) == (1, 3) and a['responsiblePerson'] == 'หัวหน้า'
    r = client.post('/api/transfers', json={'equipmentId': 'EQ001', 'assignmentId': a['assignmentId'],
                                            'toLocationId': 'LOC002', 'quantity': 3}).json()
    e = eq(r, 'EQ001')
    assert e['assignments'][0]['locationName'] == 'ไซต์งาน' and e['totalBook'] == 4
    r = client.post('/api/projects/return', json={'assignmentId': a['assignmentId'], 'quantity': 1,
                                                  'condition': 'ชำรุด'}).json()
    e = eq(r, 'EQ001')
    assert (e['available'], e['inUse'], e['damaged']) == (1, 2, 1)
    r = client.post('/api/projects/return', json={'assignmentId': a['assignmentId']}).json()
    e = eq(r, 'EQ001')
    assert (e['available'], e['inUse'], e['assignments']) == (3, 0, [])
    r = client.post('/api/projects/assign', json={'projectId': 'NOPE', 'equipmentId': 'EQ001', 'quantity': 1})
    assert r.status_code == 400


def test_condition_change_and_dispose(client):
    add(client, quantity=5)
    r = client.post('/api/condition', json={'equipmentId': 'EQ001', 'fromBucket': 'AVAILABLE',
                                            'toBucket': 'REPAIR', 'quantity': 2, 'reason': 'ส่งซ่อม'}).json()
    e = eq(r, 'EQ001')
    assert (e['available'], e['repair']) == (3, 2) and 'ส่งซ่อม' in e['statusBadges']
    r = client.post('/api/condition', json={'equipmentId': 'EQ001', 'fromBucket': 'REPAIR', 'dispose': True,
                                            'quantity': 1, 'reason': 'ซ่อมไม่ได้'}).json()
    e = eq(r, 'EQ001')
    assert (e['repair'], e['totalBook'], e['disposed']) == (1, 4, 1)
    r = client.post('/api/condition', json={'equipmentId': 'EQ001', 'fromBucket': 'BORROWED',
                                            'toBucket': 'DAMAGED', 'quantity': 1, 'reason': 'x'})
    assert 'สถานะต้นทางไม่ถูกต้อง' in r.json()['detail']
    r = client.post('/api/condition', json={'equipmentId': 'EQ001', 'fromBucket': 'DAMAGED',
                                            'toBucket': 'AVAILABLE', 'quantity': 1, 'reason': 'x'})
    assert 'ไม่เพียงพอ' in r.json()['detail']


def test_stock_take_approval_and_adjust(client, db):
    add(client, quantity=10)
    r = client.post('/api/stock-takes', json={'equipmentId': 'EQ001', 'countedQty': 8, 'reason': 'นับจริง'}).json()
    assert r['result']['status'] == 'PENDING' and r['result']['variance'] == -2
    assert eq(r, 'EQ001')['available'] == 10  # unchanged until approved
    st = client.get('/api/stock-takes').json()[0]
    r = client.post(f"/api/stock-takes/{st['stockTakeId']}/decision", json={'approve': True, 'reason': 'ok'}).json()
    assert r['result']['status'] == 'APPROVED' and eq(r, 'EQ001')['available'] == 8
    assert eq(r, 'EQ001')['adjusted'] == -2
    assert client.get('/api/stock-takes').json()[0]['adjustmentTxId'] == r['result']['txId']
    again = client.post(f"/api/stock-takes/{st['stockTakeId']}/decision", json={'approve': True})
    assert again.status_code == 400
    r = client.post('/api/stock-takes', json={'equipmentId': 'EQ001', 'countedQty': 8}).json()
    assert r['result']['status'] == 'MATCHED'
    r = client.post('/api/stock/adjust', json={'equipmentId': 'EQ001', 'newAvailable': 12, 'reason': 'เจอเพิ่ม'}).json()
    assert eq(r, 'EQ001')['available'] == 12
    assert client.post('/api/stock/adjust', json={'equipmentId': 'EQ001', 'delta': -99, 'reason': 'x'}).status_code == 400


def test_reverse_transaction(client):
    add(client, name='สายไฟ', trackingType='Consumable', unit='เมตร', quantity=10)
    client.post('/api/stock/receive', json={'equipmentId': 'EQ001', 'quantity': 5})
    tx = next(t for t in client.get('/api/transactions').json() if t['type'] == 'RECEIVE')
    r = client.post(f"/api/transactions/{tx['transactionId']}/reverse", json={'reason': 'คีย์ผิด'}).json()
    assert eq(r, 'EQ001')['available'] == 10
    r2 = client.post(f"/api/transactions/{tx['transactionId']}/reverse", json={'reason': 'คีย์ผิด'}).json()
    assert r2['result'] == {'duplicate': True} and eq(r2, 'EQ001')['available'] == 10
    assert client.post('/api/transactions/NOPE/reverse', json={'reason': 'x'}).status_code == 404


def test_update_version_conflict_and_soft_delete(client, db):
    add(client)
    r = client.put('/api/equipment/EQ001', json={'name': 'สว่านใหม่', 'version': 1, 'unitPrice': 99}).json()
    e = eq(r, 'EQ001')
    assert (e['name'], e['version'], e['unitPrice'], e['available']) == ('สว่านใหม่', 2, 99, 5)
    stale = client.put('/api/equipment/EQ001', json={'name': 'x', 'version': 1})
    assert stale.status_code == 409
    client.post('/api/loans', json={'equipmentId': 'EQ001', 'borrowerName': 'a', 'quantity': 1})
    blocked = client.post('/api/equipment/EQ001/deactivate', json={'reason': 'เลิกใช้', 'version': 2})
    assert blocked.status_code == 400
    r = client.put('/api/equipment/EQ001', json={'trackingType': 'Consumable'})
    assert 'ไม่สามารถเปลี่ยนเป็นวัสดุสิ้นเปลืองได้' in r.json()['detail']
    add(client, name='ค้อน')
    r = client.post('/api/equipment/EQ002/deactivate', json={'reason': 'เลิกใช้', 'version': 1}).json()
    assert eq(r, 'EQ002')['isActive'] is False and r['state']['dashboard']['kpis']['totalItems'] == 1
    assert [e['id'] for e in client.get('/api/equipment').json()] == ['EQ001']


def test_rbac_modes(tmp_path):
    with TestClient(make_app(tmp_path, default_auth_mode='OPEN_USER')) as c:
        assert c.get('/api/bootstrap').json()['user']['role'] == 'User'
        r = c.post('/api/equipment', json={'name': 'a', 'categoryId': 'CAT001'})
        assert r.status_code == 403 and 'ไม่มีสิทธิ์ดำเนินการ' in r.json()['detail']
        assert c.get('/api/users').status_code == 403
        assert c.get('/api/audit-logs').status_code == 403
        assert c.put('/api/settings/auth-mode', json={'mode': 'PUBLIC_ADMIN'}).status_code == 403
    with TestClient(make_app(tmp_path / 's', default_auth_mode='STRICT')) as c:
        assert c.get('/api/bootstrap').status_code == 401
        assert c.get('/api/auth/config').json()['authMode'] == 'STRICT'


def test_trusted_header_identity_and_strict_guard(tmp_path):
    app = make_app(tmp_path, trusted_email_header='X-Forwarded-Email', owner_email='boss@org.test')
    with TestClient(app) as c:
        # a link user (PUBLIC_ADMIN) is not a SuperAdmin: the access mode is not theirs to change
        r = c.put('/api/settings/auth-mode', json={'mode': 'STRICT'})
        assert r.status_code == 403
        boss = {'X-Forwarded-Email': 'Boss@Org.test'}
        b = c.get('/api/bootstrap', headers=boss).json()
        assert b['user'] == {'userId': 'USR001', 'email': 'boss@org.test', 'username': '', 'displayName': 'boss',
                             'role': 'SuperAdmin', 'isActive': True, 'isLinkUser': False}
        c.post('/api/users', headers=boss, json={'email': 'store@org.test', 'role': 'Storekeeper'})
        assert c.put('/api/settings/auth-mode', headers=boss, json={'mode': 'STRICT'}).status_code == 200
        assert c.get('/api/bootstrap').status_code == 401
        s = c.get('/api/bootstrap', headers={'X-Forwarded-Email': 'store@org.test'}).json()
        assert s['user']['role'] == 'Storekeeper' and s['permissions']['canAdjustStock'] is False
        assert c.get('/api/bootstrap', headers={'X-Forwarded-Email': 'nobody@org.test'}).status_code == 401


def test_session_cookie_roundtrip():
    from app import auth
    token = auth.make_session_token('A@b.co', 'secret')
    assert auth.read_session_token(token, 'secret') == 'a@b.co'
    assert auth.read_session_token(token, 'other') == ''
    assert auth.read_session_token(auth.make_session_token('a@b.co', 'secret', ttl=-5), 'secret') == ''
    assert auth.read_session_token('garbage', 'secret') == ''


def test_two_phase_rollback_marks_failed(client, db):
    add(client)
    user = {'userId': 'U', 'email': 'u@x', 'displayName': 'U', 'role': 'Admin'}
    with db.session():
        try:
            operations.borrow_equipment(db, user, 'EQ001', 'a', 1, {'_simulateFailure': True})
            raise AssertionError('should fail')
        except AppError as exc:
            assert 'จำลองข้อผิดพลาด' in exc.message
    assert db.tx.rows[-1][2] == 'BORROW' and db.tx.rows[-1][20] == 'FAILED'
    assert db.h.rows == [] and db.e.rows[0][3] == 'พร้อมให้ยืม'
    e = client.get('/api/bootstrap').json()['equipment'][0]
    assert (e['available'], e['borrowed']) == (5, 0)
    with db.session():
        assert core.reconcile_ledger(db, fix=True)['healthy']


def test_import_batch_and_master_data(client):
    add(client, name='ค้อน')
    bad = client.post('/api/equipment/import', json={'rows': [{'name': 'ค้อน'}, {'name': ''}]}).json()
    assert bad['result']['ok'] is False and len(bad['result']['errors']) == 2
    ok = client.post('/api/equipment/import', json={'rows': [
        {'name': 'ประแจ', 'type': 'เครื่องมือช่าง', 'quantity': 3},
        {'name': 'เทปพันสายไฟ', 'type': 'ไม่รู้จัก', 'trackingType': 'Consumable', 'unit': 'ม้วน', 'quantity': 2.5},
    ]}).json()
    assert ok['result']['imported'] == 2 and len(ok['state']['equipment']) == 3
    assert eq(ok, 'EQ002')['categoryId'] == 'CAT002' and eq(ok, 'EQ003')['categoryId'] == 'CAT009'
    r = client.post('/api/master-data', json={'kind': 'unit', 'name': 'ลิตร', 'decimals': 2}).json()
    assert {'name': 'ลิตร', 'decimals': 2} in r['state']['masterData']['units']
    r = client.post('/api/master-data', json={'kind': 'category', 'name': 'ครุภัณฑ์'})
    assert r.status_code == 400
    r = client.post('/api/master-data', json={'kind': 'category', 'name': 'ยานพาหนะ'}).json()
    assert r['state']['masterData']['categories'][-1]['id'] == 'CAT010'


def test_image_upload_and_serving(client, app):
    png = ('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk'
           'YPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==')
    e = eq(add(client, imageData=png), 'EQ001')
    assert e['imageUrl'].startswith('hubimg:EQ001-') and e['imageSrc'].startswith('/api/images/EQ001-')
    res = client.get(e['imageSrc'])
    assert res.status_code == 200 and res.headers['content-type'] == 'image/png'
    assert client.get('/api/equipment/EQ001/image').status_code == 200
    assert client.get('/api/images/..%2Fsecret').status_code == 404
    bad = client.post('/api/equipment', json={'name': 'b', 'categoryId': 'CAT001',
                                              'imageData': 'data:image/png;base64,AAAA'})
    assert bad.status_code == 400 and len(list(app.state.settings.images_dir.iterdir())) == 1
    assert client.post('/api/equipment', json={'name': 'c', 'categoryId': 'CAT001',
                                               'imageUrl': 'javascript:alert(1)'}).status_code == 400


def test_history_filters_and_user_scope(client):
    add(client)
    client.post('/api/loans', json={'equipmentId': 'EQ001', 'borrowerName': 'สมชาย', 'quantity': 1})
    assert [t['type'] for t in client.get('/api/transactions').json()] == ['BORROW', 'OPENING']
    assert len(client.get('/api/transactions', params={'type': 'BORROW'}).json()) == 1
    assert len(client.get('/api/transactions', params={'search': 'สมชาย'}).json()) == 1
    assert client.get('/api/transactions', params={'startDate': '2099-01-01'}).json() == []
    assert client.get('/api/dashboard', params={'period': 'daily'}).json()['statsSeries'][0]['BORROW'] == 1


def test_migration_from_v1_is_idempotent(tmp_path):
    backend = LocalBackend()
    backend.sheets['รายการอุปกรณ์'] = [
        ['ID', 'Name', 'Type', 'Status', 'ImageURL', 'Quantity'],
        ['EQ001', 'Arduino', 'Microcomputer', 'พร้อมให้ยืม', '', 10],
        ['EQ002', 'โต๊ะ', 'เฟอร์นิเจอร์', 'ถูกยืม', 'https://drive.google.com/file/d/abcdefghij12345/view', 1],
    ]
    backend.sheets['ประวัติการยืมคืน'] = [
        ['TransactionID', 'EquipmentID', 'BorrowerName', 'BorrowDate', 'ReturnDate', 'Status', 'Quantity'],
        ['L1', 'EQ001', 'สมชาย', '01/12/2026 09:00', '', 'ยืมอยู่', 3],
        ['L2', 'EQ001', 'สมหญิง', '01/11/2026 09:00', '02/11/2026 09:00', 'คืนแล้ว', 2],
        ['L3', 'EQ002', 'สมศรี', '05/12/2026 09:00', '', 'ยืมอยู่', ''],
    ]
    app = make_app(tmp_path, backend=backend)
    with TestClient(app) as c:
        db = app.state.db
        items = {e['id']: e for e in c.get('/api/bootstrap').json()['equipment']}
        assert (items['EQ001']['available'], items['EQ001']['borrowed'], items['EQ001']['totalBook']) == (7, 3, 10)
        assert items['EQ001']['categoryId'] == 'CAT003'            # matched through legacy alias
        assert items['EQ002']['categoryName'] == 'เฟอร์นิเจอร์'      # legacy name kept as a new category
        assert (items['EQ002']['available'], items['EQ002']['borrowed']) == (0, 1)
        assert items['EQ002']['imageSrc'] == '/api/equipment/EQ002/image?v=abcdefghij12'
        assert items['EQ001']['loans'][0]['date'] == '01/12/2026 09:00'
        n = len(db.tx.rows)
        assert n == 4  # 2 OPENING + 2 active BORROW; the returned loan is not replayed
        res = c.post('/api/admin/migrate', json={'skipBackup': True}).json()
        assert res['result']['createdOpening'] == 0 and res['result']['createdActiveLoans'] == 0
        assert len(db.tx.rows) == n and res['result']['reconciliation']['healthy']
        # legacy loan can be returned through the new API
        r = c.post('/api/loans/L1/return', json={'equipmentId': 'EQ001'}).json()
        assert eq(r, 'EQ001')['available'] == 10
        # the upgrade only appended columns — v1 columns are untouched
        assert db.flush_once()
        assert backend.sheets['รายการอุปกรณ์'][0][:6] == ['ID', 'Name', 'Type', 'Status', 'ImageURL', 'Quantity']
        assert backend.sheets['รายการอุปกรณ์'][1][5] == 10


def test_header_mismatch_refuses_to_start(tmp_path):
    backend = LocalBackend()
    backend.sheets['Users'] = [['Email', 'Role']]
    try:
        with TestClient(make_app(tmp_path, backend=backend)):
            raise AssertionError('should not start')
    except AppError as exc:
        assert 'หัวคอลัมน์ไม่ถูกต้อง: Users' in exc.message


def test_frontend_is_served(client):
    res = client.get('/')
    assert res.status_code == 200 and 'x-data' in res.text
    assert client.get('/vendor/alpine.min.js').headers['cache-control'].startswith('public')
    assert client.get('/api/health').json()['ok'] is True


def test_alert_digest(client, db):
    add(client, name='สายไฟ', trackingType='Consumable', unit='เมตร', quantity=5, minimumStock=10)
    db.users.append(['USR001', 'store@org.test', 'store', 'Storekeeper', True, '', ''])
    d = client.get('/api/admin/alert-digest').json()
    assert d['hasAlerts'] and d['recipients'] == ['store@org.test']
    assert 'สายไฟ (EQ001) | คงเหลือ: 5 เมตร (ขั้นต่ำ 10) [ใกล้หมด]' in d['body']


def test_password_login_and_superadmin(tmp_path):
    app = make_app(tmp_path)
    with TestClient(app) as c:
        b = c.get('/api/bootstrap').json()
        assert b['needsSetup'] is True and b['permissions']['canManageUsers'] is False
        assert c.get('/api/users').status_code == 403            # a link-Admin no longer manages accounts
        assert c.post('/api/auth/setup', json={'username': 'Root', 'password': 'short'}).status_code == 400
        assert c.post('/api/auth/setup', json={'username': 'Root', 'password': 'correct-horse'}).status_code == 200
        # setup signs the SuperAdmin in and makes signing in mandatory
        b = c.get('/api/bootstrap').json()
        assert b['user']['role'] == 'SuperAdmin' and b['user']['username'] == 'root' and b['authMode'] == 'STRICT'
        assert b['needsSetup'] is False and b['permissions']['canManageUsers'] and b['permissions']['canAdjustStock']
        assert c.post('/api/auth/setup', json={'username': 'evil', 'password': 'correct-horse'}).status_code == 409
        assert add(c)['ok']                                       # Admin-only + staff actions all pass
        assert c.post('/api/admin/reconcile', json={'fix': False}).status_code == 200

        r = c.post('/api/users', json={'username': 'somchai', 'role': 'Storekeeper'})
        assert r.status_code == 400 and 'รหัสผ่าน' in r.json()['detail']
        users = c.post('/api/users', json={'username': 'somchai', 'password': 'password-1', 'role': 'Storekeeper',
                                           'displayName': 'สมชาย'}).json()
        assert users[-1] == {'userId': 'USR002', 'email': '', 'displayName': 'สมชาย', 'role': 'Storekeeper',
                             'isActive': True, 'username': 'somchai', 'hasPassword': True}
        assert 'scrypt' not in c.get('/api/users').text and 'scrypt' not in c.get('/api/audit-logs').text
        assert c.post('/api/users', json={'username': 'somchai', 'password': 'password-2',
                                          'role': 'User'}).status_code == 400          # duplicate username
        # the only SuperAdmin cannot be demoted or switched off
        r = c.post('/api/users', json={'userId': 'USR001', 'username': 'root', 'role': 'Admin'})
        assert r.status_code == 400 and 'SuperAdmin' in r.json()['detail']

        c.post('/api/auth/logout')
        assert c.get('/api/bootstrap').status_code == 401
        assert c.post('/api/auth/login', json={'username': 'somchai', 'password': 'nope'}).status_code == 401
        assert c.post('/api/auth/login', json={'username': 'ghost', 'password': 'password-1'}).status_code == 401
        assert c.post('/api/auth/login', json={'username': 'SomChai', 'password': 'password-1'}).status_code == 200
        b = c.get('/api/bootstrap').json()
        assert b['user']['displayName'] == 'สมชาย' and b['permissions']['canManageEquipment']
        assert not b['permissions']['canAdjustStock'] and not b['permissions']['canManageUsers']
        assert c.post('/api/users', json={'username': 'x99', 'password': 'password-1',
                                          'role': 'SuperAdmin'}).status_code == 403
        assert c.put('/api/settings/auth-mode', json={'mode': 'PUBLIC_ADMIN'}).status_code == 403

        # changing the password ends sessions made with the old one
        old_cookie = c.cookies.get('eqhub_session')
        assert c.post('/api/auth/password', json={'currentPassword': 'bad', 'newPassword': 'password-9'}).status_code == 400
        assert c.post('/api/auth/password', json={'currentPassword': 'password-1',
                                                  'newPassword': 'password-9'}).status_code == 200
        assert c.get('/api/bootstrap').status_code == 200
        with TestClient(app, cookies={'eqhub_session': old_cookie}) as stale:
            assert stale.get('/api/bootstrap').status_code == 401

        # SuperAdmin resets a password, changes a role, then deactivates the account
        c.post('/api/auth/logout')
        c.post('/api/auth/login', json={'username': 'root', 'password': 'correct-horse'})
        c.post('/api/users', json={'userId': 'USR002', 'username': 'somchai', 'role': 'User', 'password': 'reset-pass-1'})
        with TestClient(app) as u:
            assert u.post('/api/auth/login', json={'username': 'somchai', 'password': 'password-9'}).status_code == 401
            assert u.post('/api/auth/login', json={'username': 'somchai', 'password': 'reset-pass-1'}).status_code == 200
            assert u.get('/api/bootstrap').json()['user']['role'] == 'User'
            c.post('/api/users', json={'userId': 'USR002', 'username': 'somchai', 'role': 'User', 'isActive': False})
            assert u.get('/api/bootstrap').status_code == 401
            assert u.post('/api/auth/login', json={'username': 'somchai', 'password': 'reset-pass-1'}).status_code == 401
        assert c.put('/api/settings/auth-mode', json={'mode': 'OPEN_USER'}).status_code == 200


def test_login_throttle(tmp_path):
    with TestClient(make_app(tmp_path)) as c:
        c.post('/api/auth/setup', json={'username': 'root', 'password': 'correct-horse'})
        c.post('/api/auth/logout')
        for _ in range(5):
            assert c.post('/api/auth/login', json={'username': 'root', 'password': 'wrong'}).status_code == 401
        assert c.post('/api/auth/login', json={'username': 'root', 'password': 'correct-horse'}).status_code == 429
