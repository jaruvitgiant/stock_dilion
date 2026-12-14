"""Stock movements: borrow / return, receive / issue, projects, transfers, condition,
stock take, adjustments and reversals. Ported from Code.gs section 7."""
from __future__ import annotations

import math
import uuid

from ..constants import ACTIVE, AVAILABLE, BORROWED, BUCKET_LABELS, RETURNED, ROLES, TRACKING, TX, TX_STATE
from ..errors import AppError
from ..utils import (bool_, fmt_num, from_scaled, key_, next_id, num, nz, parse_date, parse_qty, safe_text,
                     to_scaled)
from .core import (actor_of, append_audit, bucket_summary, commit_transaction, compute_ledger_state,
                   find_committed_by_request_id, get_unit_decimals, reconcile_ledger, require_role)
from .equipment import find_active_asset, find_equipment_row, validate_location_exists

DUPLICATE = {'duplicate': True}
CONDITION_SOURCES = ('AVAILABLE', 'DAMAGED', 'REPAIR', 'LOST', 'RETIRED')


def _legacy_status(available_scaled: int) -> str:
    return AVAILABLE if available_scaled > 0 else BORROWED


def _qty(db, value, unit, **kw):
    return parse_qty(value, unit, decimals=get_unit_decimals(db, unit), **kw)


def _has(v) -> bool:
    return v is not None and v != ''


# ----------------------------------------------------------------------------
# Borrow / return
# ----------------------------------------------------------------------------
def borrow_equipment(db, user, eq_id, borrower_name, quantity, options: dict | None = None) -> dict:
    opts = options or {}
    eq_id = key_(eq_id)
    req_id = key_(opts.get('requestId'))
    if req_id and find_committed_by_request_id(db, req_id):
        return DUPLICATE

    name = key_(borrower_name) or (user.get('displayName', '') if user else '')
    if not name or len(name) > 120:
        raise AppError('กรุณากรอกชื่อผู้ยืมให้ถูกต้อง')

    r, row_num = find_equipment_row(db, eq_id)
    if not bool_(r[19], True):
        raise AppError('อุปกรณ์นี้ถูกยกเลิกการใช้งานแล้ว')
    tracking = key_(r[7]) or TRACKING.BORROWABLE
    allow_borrow = (tracking != TRACKING.CONSUMABLE) if r[8] == '' else bool_(r[8], False)
    if tracking == TRACKING.CONSUMABLE or not allow_borrow:
        raise AppError('รายการนี้ไม่อนุญาตให้ยืม-คืน (หากเป็นวัสดุสิ้นเปลืองกรุณาใช้เมนูเบิกวัสดุ)')

    unit = key_(r[13]) or 'ชิ้น'
    qty = _qty(db, quantity, unit)
    now = db.now()
    due_date = None
    if opts.get('dueDate'):
        due_date = parse_date(opts['dueDate'], db.tz)
        if not due_date:
            raise AppError('รูปแบบวันกำหนดคืนไม่ถูกต้อง')
        if due_date.timestamp() < now.timestamp() - 60:
            raise AppError('วันกำหนดคืนต้องไม่ก่อนเวลาที่ยืม')

    location_id = validate_location_exists(db, opts['locationId'], False) if opts.get('locationId') else key_(r[16])
    before_condition = key_(opts.get('beforeCondition')) or 'พร้อมใช้งาน'
    asset_id = key_(opts.get('assetId'))
    find_active_asset(db, asset_id, eq_id)

    s = bucket_summary(compute_ledger_state(db), eq_id)
    if to_scaled(qty) > to_scaled(s['AVAILABLE']):
        raise AppError(f'จำนวนคงเหลือไม่เพียงพอ (พร้อมใช้ {fmt_num(s["AVAILABLE"])} {unit})')

    loan_id = str(uuid.uuid4())
    hist_row = db.h.last_row() + 1
    prev_status = r[3]
    new_available = to_scaled(s['AVAILABLE']) - to_scaled(qty)

    def side_effect(_tx_id, _now):
        if opts.get('_simulateFailure'):
            raise AppError('จำลองข้อผิดพลาดระหว่างบันทึกธุรกรรม')
        db.h.write(hist_row, 1, [[
            loan_id, safe_text(eq_id), safe_text(name), now, '', ACTIVE, qty,
            safe_text(user.get('userId') or user.get('email')), due_date or '',
            safe_text(opts.get('purpose') or ''), location_id, before_condition,
        ]])
        db.e.write_cell(row_num, 4, _legacy_status(new_available))

    def rollback(_tx_id, _res):
        db.h.clear(hist_row, 1, 12)
        db.e.write_cell(row_num, 4, prev_status)

    commit_transaction(db, {
        'requestId': req_id, 'type': TX.BORROW, 'equipmentId': eq_id, 'assetId': asset_id, 'quantity': qty,
        'unit': unit, 'loanId': loan_id, 'fromLocationId': key_(r[16]), 'toLocationId': location_id,
        'fromBucket': 'AVAILABLE', 'toBucket': 'BORROWED', 'actorId': actor_of(user), 'personName': name,
        'purpose': key_(opts.get('purpose')), 'condition': before_condition, 'note': key_(opts.get('note')),
        'timestamp': now,
    }, side_effect, rollback)
    return {'loanId': loan_id}


def return_equipment(db, user, eq_id, loan_id, options: dict | None = None) -> dict:
    opts = options or {}
    eq_id, loan_id = key_(eq_id), key_(loan_id)
    req_id = key_(opts.get('requestId'))
    if req_id and find_committed_by_request_id(db, req_id):
        return DUPLICATE

    r, row_num = find_equipment_row(db, eq_id)
    unit = key_(r[13]) or 'ชิ้น'
    idx = next((i for i, h in enumerate(db.h.rows)
                if key_(h[1]) == eq_id and key_(h[0]) == loan_id and key_(h[5]) == ACTIVE), -1)
    if idx < 0:
        raise AppError('ไม่พบรายการยืมที่ยังไม่คืน หรือรายการนี้คืนครบแล้ว')

    loan_row = list(db.h.rows[idx])
    borrowed_qty = 1 if loan_row[6] == '' else nz(loan_row[6])
    ledger = compute_ledger_state(db)
    outstanding = to_scaled(borrowed_qty) - ledger['loanReturned'].get(loan_id, 0)
    if outstanding <= 0:
        raise AppError('รายการยืมนี้คืนครบแล้ว')

    return_qty = _qty(db, opts['quantity'], unit) if _has(opts.get('quantity')) else from_scaled(outstanding)
    return_scaled = to_scaled(return_qty)
    if return_scaled > outstanding:
        raise AppError(f'จำนวนคืนเกินยอดค้างคืน (ค้างคืน {fmt_num(from_scaled(outstanding))} {unit})')

    # BR-08: damaged returns go to DAMAGED, lost to LOST, good to AVAILABLE
    after_condition = key_(opts.get('condition')) or 'พร้อมใช้งาน'
    to_bucket = 'DAMAGED' if after_condition == 'ชำรุด' else 'LOST' if after_condition == 'สูญหาย' else 'AVAILABLE'
    fully_returned = outstanding - return_scaled == 0
    now = db.now()
    s = bucket_summary(ledger, eq_id)
    new_available = to_scaled(s['AVAILABLE']) + (return_scaled if to_bucket == 'AVAILABLE' else 0)
    prev_return_date, prev_status, prev_legacy = loan_row[4], loan_row[5], r[3]

    def side_effect(_tx_id, _now):
        if fully_returned:
            db.h.write(idx + 2, 5, [[now, RETURNED]])
        db.e.write_cell(row_num, 4, _legacy_status(new_available))

    def rollback(_tx_id, _res):
        db.h.write(idx + 2, 5, [[prev_return_date, prev_status]])
        db.e.write_cell(row_num, 4, prev_legacy)

    commit_transaction(db, {
        'requestId': req_id, 'type': TX.RETURN, 'equipmentId': eq_id, 'quantity': return_qty, 'unit': unit,
        'loanId': loan_id, 'fromBucket': 'BORROWED', 'toBucket': to_bucket, 'actorId': actor_of(user),
        'personName': key_(loan_row[2]), 'condition': after_condition,
        'note': key_(opts.get('note')) or ('คืนครบตามรายการ' if fully_returned else 'คืนบางส่วน'),
        'timestamp': now,
    }, side_effect, rollback)
    return {'loanId': loan_id, 'fullyReturned': fully_returned}


# ----------------------------------------------------------------------------
# Receive / issue
# ----------------------------------------------------------------------------
def receive_stock(db, user, data: dict | None) -> dict:
    require_role(user, ROLES.STAFF, 'รับวัสดุ/อุปกรณ์เข้าคลัง')
    data = data or {}
    req_id = key_(data.get('requestId'))
    if req_id and find_committed_by_request_id(db, req_id):
        return DUPLICATE

    eq_id = key_(data.get('equipmentId'))
    r, row_num = find_equipment_row(db, eq_id)
    if not bool_(r[19], True):
        raise AppError('ไม่สามารถรับเข้าสำหรับรายการที่ยกเลิกการใช้งานแล้ว')
    unit = key_(r[13]) or 'ชิ้น'
    qty = _qty(db, data.get('quantity'), unit)
    location_id = validate_location_exists(db, data['locationId'], False) if data.get('locationId') else key_(r[16])

    commit_transaction(db, {
        'requestId': req_id, 'type': TX.RECEIVE, 'equipmentId': eq_id, 'quantity': qty, 'unit': unit,
        'toLocationId': location_id, 'toBucket': 'AVAILABLE', 'actorId': actor_of(user),
        'personName': key_(data.get('personName')) or user.get('displayName', ''),
        'purpose': key_(data.get('purpose')), 'condition': 'พร้อมใช้งาน',
        'note': key_(data.get('note')) or 'รับเข้าคลัง', 'timestamp': db.now(),
    }, lambda *_: db.e.write_cell(row_num, 4, AVAILABLE))

    append_audit(db, user, 'RECEIVE_STOCK', eq_id, None,
                 {'quantity': qty, 'unit': unit, 'note': key_(data.get('note'))},
                 key_(data.get('note')) or 'รับเข้าคลัง', req_id)
    return {'equipmentId': eq_id, 'quantity': qty}


def issue_stock(db, user, data: dict | None) -> dict:
    data = data or {}
    req_id = key_(data.get('requestId'))
    if req_id and find_committed_by_request_id(db, req_id):
        return DUPLICATE

    eq_id = key_(data.get('equipmentId'))
    r, row_num = find_equipment_row(db, eq_id)
    if not bool_(r[19], True):
        raise AppError('รายการนี้ถูกยกเลิกการใช้งานแล้ว')
    if (key_(r[7]) or TRACKING.BORROWABLE) != TRACKING.CONSUMABLE:
        raise AppError('การเบิกวัสดุใช้ได้เฉพาะรายการประเภทวัสดุสิ้นเปลือง (Consumable) เท่านั้น')

    unit = key_(r[13]) or 'ชิ้น'
    qty = _qty(db, data.get('quantity'), unit)
    person = key_(data.get('personName')) or (user.get('displayName', '') if user else '')
    if not person:
        raise AppError('กรุณาระบุชื่อผู้เบิก')
    project_id = key_(data.get('projectId'))
    if project_id and not any(key_(p[0]) == project_id for p in db.projects.rows):
        raise AppError('ไม่พบโครงการที่ระบุ: ' + project_id)

    s = bucket_summary(compute_ledger_state(db), eq_id)
    if to_scaled(qty) > to_scaled(s['AVAILABLE']):
        raise AppError(f'ยอดวัสดุคงเหลือไม่เพียงพอ (คงเหลือ {fmt_num(s["AVAILABLE"])} {unit})')
    new_available = to_scaled(s['AVAILABLE']) - to_scaled(qty)
    prev_legacy = r[3]

    commit_transaction(db, {
        'requestId': req_id, 'type': TX.ISSUE, 'equipmentId': eq_id, 'quantity': qty, 'unit': unit,
        'projectId': project_id, 'fromLocationId': key_(r[16]), 'fromBucket': 'AVAILABLE', 'toBucket': '',
        'actorId': actor_of(user), 'personName': person, 'purpose': key_(data.get('purpose')),
        'note': key_(data.get('note')) or 'เบิกวัสดุสิ้นเปลือง', 'timestamp': db.now(),
    }, lambda *_: db.e.write_cell(row_num, 4, _legacy_status(new_available)),
        lambda *_: db.e.write_cell(row_num, 4, prev_legacy))
    return {'equipmentId': eq_id, 'quantity': qty}


# ----------------------------------------------------------------------------
# Projects & transfers
# ----------------------------------------------------------------------------
def assign_project(db, user, data: dict | None) -> dict:
    require_role(user, ROLES.STAFF, 'จัดสรรอุปกรณ์ประจำโครงการ')
    data = data or {}
    req_id = key_(data.get('requestId'))
    if req_id and find_committed_by_request_id(db, req_id):
        return DUPLICATE

    project_id = key_(data.get('projectId'))
    proj = next((p for p in db.projects.rows if key_(p[0]) == project_id), None) if project_id else None
    if not proj:
        raise AppError('กรุณาเลือกโครงการที่มีอยู่ในระบบ')

    eq_id = key_(data.get('equipmentId'))
    r, row_num = find_equipment_row(db, eq_id)
    if not bool_(r[19], True):
        raise AppError('อุปกรณ์นี้ถูกยกเลิกการใช้งานแล้ว')
    if key_(r[7]) == TRACKING.CONSUMABLE:
        raise AppError('วัสดุสิ้นเปลืองไม่สามารถจัดสรรแบบครุภัณฑ์โครงการได้ กรุณาใช้การเบิกวัสดุอ้างอิงโครงการ')

    unit = key_(r[13]) or 'ชิ้น'
    qty = _qty(db, data.get('quantity'), unit)
    responsible = key_(data.get('responsiblePerson')) or key_(proj[2]) or user.get('displayName', '')
    if not responsible:
        raise AppError('กรุณาระบุผู้รับผิดชอบ')
    location_id = validate_location_exists(db, data['locationId'], False) if data.get('locationId') else key_(proj[3])
    asset_id = key_(data.get('assetId'))
    find_active_asset(db, asset_id, eq_id)

    s = bucket_summary(compute_ledger_state(db), eq_id)
    if to_scaled(qty) > to_scaled(s['AVAILABLE']):
        raise AppError(f'จำนวนพร้อมใช้งานไม่เพียงพอ (พร้อมใช้ {fmt_num(s["AVAILABLE"])} {unit})')

    assign_id = next_id({key_(a[0]) for a in db.assignments.rows}, 'ASG', 4)
    assign_row = db.assignments.last_row() + 1
    now = db.now()
    new_available = to_scaled(s['AVAILABLE']) - to_scaled(qty)
    prev_legacy = r[3]

    def side_effect(_tx_id, _now):
        db.assignments.write(assign_row, 1, [[
            assign_id, project_id, eq_id, asset_id, qty, safe_text(responsible), location_id, now, '',
            'กำลังใช้งาน', safe_text(data.get('note') or ''),
        ]])
        db.e.write_cell(row_num, 4, _legacy_status(new_available))

    def rollback(_tx_id, _res):
        db.assignments.clear(assign_row, 1, 11)
        db.e.write_cell(row_num, 4, prev_legacy)

    commit_transaction(db, {
        'requestId': req_id, 'type': TX.ASSIGN_PROJECT, 'equipmentId': eq_id, 'assetId': asset_id,
        'quantity': qty, 'unit': unit, 'assignmentId': assign_id, 'projectId': project_id,
        'fromLocationId': key_(r[16]), 'toLocationId': location_id, 'fromBucket': 'AVAILABLE',
        'toBucket': 'IN_USE', 'actorId': actor_of(user), 'personName': responsible,
        'purpose': 'ประจำโครงการ ' + key_(proj[1]), 'condition': 'พร้อมใช้งาน', 'note': key_(data.get('note')),
        'timestamp': now,
    }, side_effect, rollback)
    return {'assignmentId': assign_id}


def return_project(db, user, data: dict | None) -> dict:
    require_role(user, ROLES.STAFF, 'นำอุปกรณ์กลับเข้าคลังจากโครงการ')
    data = data or {}
    req_id = key_(data.get('requestId'))
    if req_id and find_committed_by_request_id(db, req_id):
        return DUPLICATE

    assign_id = key_(data.get('assignmentId'))
    idx = next((i for i, a in enumerate(db.assignments.rows)
                if key_(a[0]) == assign_id and key_(a[9]) == 'กำลังใช้งาน'), -1)
    if idx < 0:
        raise AppError('ไม่พบรายการจัดสรรโครงการที่กำลังใช้งาน')
    a_row = list(db.assignments.rows[idx])
    eq_id = key_(a_row[2])
    r, row_num = find_equipment_row(db, eq_id)
    unit = key_(r[13]) or 'ชิ้น'

    ledger = compute_ledger_state(db)
    remaining = to_scaled(nz(a_row[4])) - ledger['assignReturned'].get(assign_id, 0)
    if remaining <= 0:
        raise AppError('รายการจัดสรรนี้นำกลับครบแล้ว')
    return_qty = _qty(db, data['quantity'], unit) if _has(data.get('quantity')) else from_scaled(remaining)
    return_scaled = to_scaled(return_qty)
    if return_scaled > remaining:
        raise AppError(f'จำนวนนำกลับเกินจำนวนที่ประจำโครงการ (คงค้าง {fmt_num(from_scaled(remaining))} {unit})')

    condition = key_(data.get('condition')) or 'พร้อมใช้งาน'
    to_bucket = 'DAMAGED' if condition == 'ชำรุด' else 'LOST' if condition == 'สูญหาย' else 'AVAILABLE'
    fully_returned = remaining - return_scaled == 0
    now = db.now()
    s = bucket_summary(ledger, eq_id)
    new_available = to_scaled(s['AVAILABLE']) + (return_scaled if to_bucket == 'AVAILABLE' else 0)
    to_location = (validate_location_exists(db, data['toLocationId'], False)
                   if data.get('toLocationId') else key_(r[16]))
    prev_legacy = r[3]

    def side_effect(_tx_id, _now):
        if fully_returned:
            db.assignments.write(idx + 2, 9, [[now, 'นำกลับแล้ว']])
        db.e.write_cell(row_num, 4, _legacy_status(new_available))

    def rollback(_tx_id, _res):
        db.assignments.write(idx + 2, 9, [[a_row[8], a_row[9]]])
        db.e.write_cell(row_num, 4, prev_legacy)

    commit_transaction(db, {
        'requestId': req_id, 'type': TX.RETURN_PROJECT, 'equipmentId': eq_id, 'assetId': key_(a_row[3]),
        'quantity': return_qty, 'unit': unit, 'assignmentId': assign_id, 'projectId': key_(a_row[1]),
        'fromLocationId': key_(a_row[6]), 'toLocationId': to_location, 'fromBucket': 'IN_USE',
        'toBucket': to_bucket, 'actorId': actor_of(user),
        'personName': key_(data.get('personName')) or key_(a_row[5]), 'condition': condition,
        'note': key_(data.get('note')) or 'นำกลับเข้าคลังจากโครงการ', 'timestamp': now,
    }, side_effect, rollback)
    return {'assignmentId': assign_id, 'fullyReturned': fully_returned}


def transfer_asset(db, user, data: dict | None) -> dict:
    require_role(user, ROLES.STAFF, 'เคลื่อนย้ายอุปกรณ์')
    data = data or {}
    req_id = key_(data.get('requestId'))
    if req_id and find_committed_by_request_id(db, req_id):
        return DUPLICATE

    eq_id = key_(data.get('equipmentId'))
    r, row_num = find_equipment_row(db, eq_id)
    to_location = validate_location_exists(db, data.get('toLocationId'), True)
    from_location = key_(data.get('fromLocationId')) or key_(r[16])
    unit = key_(r[13]) or 'ชิ้น'
    qty = _qty(db, data.get('quantity') or 1, unit)
    asset_id, assign_id = key_(data.get('assetId')), key_(data.get('assignmentId'))

    def side_effect(_tx_id, _now):
        if asset_id:
            i = next((i for i, a in enumerate(db.assets.rows) if key_(a[0]) == asset_id), -1)
            if i >= 0:
                db.assets.write_cell(i + 2, 5, to_location)
        elif assign_id:
            i = next((i for i, a in enumerate(db.assignments.rows) if key_(a[0]) == assign_id), -1)
            if i >= 0:
                db.assignments.write_cell(i + 2, 7, to_location)
        else:
            db.e.write_cell(row_num, 17, to_location)

    commit_transaction(db, {
        'requestId': req_id, 'type': TX.TRANSFER, 'equipmentId': eq_id, 'assetId': asset_id,
        'assignmentId': assign_id, 'projectId': key_(data.get('projectId')), 'quantity': qty, 'unit': unit,
        'fromLocationId': from_location, 'toLocationId': to_location,
        'fromBucket': '', 'toBucket': '',  # TRANSFER never changes stock totals
        'actorId': actor_of(user), 'personName': key_(data.get('personName')) or user.get('displayName', ''),
        'note': key_(data.get('note')) or 'เคลื่อนย้ายสถานที่', 'timestamp': db.now(),
    }, side_effect)
    return {'equipmentId': eq_id, 'toLocationId': to_location}


# ----------------------------------------------------------------------------
# Condition changes, stock take, adjustments, reversal
# ----------------------------------------------------------------------------
def change_condition(db, user, data: dict | None) -> dict:
    data = data or {}
    is_dispose = bool_(data.get('dispose'), False)
    if is_dispose:
        require_role(user, (ROLES.ADMIN,), 'ตัดจำหน่ายอุปกรณ์')
    else:
        require_role(user, ROLES.STAFF, 'เปลี่ยนสภาพอุปกรณ์')

    req_id = key_(data.get('requestId'))
    if req_id and find_committed_by_request_id(db, req_id):
        return DUPLICATE

    eq_id = key_(data.get('equipmentId'))
    r, row_num = find_equipment_row(db, eq_id)
    unit = key_(r[13]) or 'ชิ้น'
    qty = _qty(db, data.get('quantity'), unit)
    from_bucket = key_(data.get('fromBucket'))
    to_bucket = '' if is_dispose else key_(data.get('toBucket'))

    if from_bucket not in CONDITION_SOURCES:
        raise AppError('สถานะต้นทางไม่ถูกต้อง (ห้ามเปลี่ยนตรงจากยืมอยู่หรือประจำโครงการ)')
    if not is_dispose:
        if to_bucket not in CONDITION_SOURCES:
            raise AppError('สถานะปลายทางไม่ถูกต้อง')
        if from_bucket == to_bucket:
            raise AppError('สถานะต้นทางและปลายทางต้องต่างกัน')
    reason = key_(data.get('reason') or data.get('note'))
    if not reason:
        raise AppError('กรุณาระบุเหตุผลการเปลี่ยนสภาพ/ตัดจำหน่าย')

    s = bucket_summary(compute_ledger_state(db), eq_id)
    if to_scaled(qty) > to_scaled(s[from_bucket]):
        raise AppError(f'จำนวนในสถานะ "{BUCKET_LABELS[from_bucket]}" ไม่เพียงพอ '
                       f'(มี {fmt_num(s[from_bucket])} {unit})')
    new_available = (to_scaled(s['AVAILABLE'])
                     - (to_scaled(qty) if from_bucket == 'AVAILABLE' else 0)
                     + (to_scaled(qty) if to_bucket == 'AVAILABLE' else 0))
    asset_id = key_(data.get('assetId'))

    def side_effect(_tx_id, _now):
        db.e.write_cell(row_num, 4, _legacy_status(new_available))
        if asset_id and to_bucket:
            i = next((i for i, a in enumerate(db.assets.rows) if key_(a[0]) == asset_id), -1)
            if i >= 0:
                db.assets.write_cell(i + 2, 4, BUCKET_LABELS[to_bucket])

    commit_transaction(db, {
        'requestId': req_id, 'type': TX.DISPOSE if is_dispose else TX.CONDITION_CHANGE, 'equipmentId': eq_id,
        'assetId': asset_id, 'quantity': qty, 'unit': unit, 'fromBucket': from_bucket, 'toBucket': to_bucket,
        'actorId': actor_of(user), 'personName': user.get('displayName', ''),
        'condition': BUCKET_LABELS[to_bucket] if to_bucket else 'ตัดจำหน่าย', 'note': reason,
        'timestamp': db.now(),
    }, side_effect)

    append_audit(db, user, 'DISPOSE' if is_dispose else 'CONDITION_CHANGE', eq_id,
                 {'bucket': from_bucket, 'qty': s[from_bucket]},
                 {'fromBucket': from_bucket, 'toBucket': to_bucket, 'qty': qty}, reason, req_id)
    return {'equipmentId': eq_id}


def submit_stock_take(db, user, data: dict | None) -> dict:
    """Stock take (PR-04, PR-05, AT-19)."""
    require_role(user, ROLES.STAFF, 'บันทึกการตรวจนับสต็อก')
    data = data or {}
    eq_id = key_(data.get('equipmentId'))
    r, _ = find_equipment_row(db, eq_id)
    unit = key_(r[13]) or 'ชิ้น'
    counted = _qty(db, data.get('countedQty'), unit, allow_zero=True)
    system_qty = bucket_summary(compute_ledger_state(db), eq_id)['AVAILABLE']
    variance = from_scaled(to_scaled(counted) - to_scaled(system_qty))

    stock_take_id = next_id({key_(s[0]) for s in db.stockTakes.rows}, 'ST', 4)
    status = 'MATCHED' if variance == 0 else 'PENDING'
    db.stockTakes.append([stock_take_id, eq_id, system_qty, counted, variance, unit, status,
                          safe_text(actor_of(user)), '', safe_text(data.get('reason') or ''), db.now(), '', ''])
    append_audit(db, user, 'STOCK_TAKE', stock_take_id, {'equipmentId': eq_id, 'systemQty': system_qty},
                 {'countedQty': counted, 'variance': variance, 'status': status},
                 data.get('reason') or 'ตรวจนับสต็อก', data.get('requestId'))
    return {'stockTakeId': stock_take_id, 'equipmentId': eq_id, 'systemQty': system_qty,
            'countedQty': counted, 'variance': variance, 'unit': unit, 'status': status}


def adjust_stock(db, user, data: dict | None) -> dict:
    require_role(user, (ROLES.ADMIN,), 'ปรับยอดสต็อก')
    data = data or {}
    req_id = key_(data.get('requestId'))
    if req_id:
        dup = find_committed_by_request_id(db, req_id)
        if dup:
            return {'duplicate': True, 'txId': dup['transactionId']}

    eq_id = key_(data.get('equipmentId'))
    r, row_num = find_equipment_row(db, eq_id)
    unit = key_(r[13]) or 'ชิ้น'
    reason = key_(data.get('reason'))
    if not reason:
        raise AppError('กรุณาระบุเหตุผลการปรับยอด')

    s = bucket_summary(compute_ledger_state(db), eq_id)
    if _has(data.get('newAvailable')):
        target = _qty(db, data['newAvailable'], unit, allow_zero=True)
        delta = to_scaled(target) - to_scaled(s['AVAILABLE'])
    else:
        delta_num = num(data.get('delta'))
        if not math.isfinite(delta_num) or delta_num == 0:
            raise AppError('กรุณาระบุจำนวนที่ต้องการปรับ (ต้องไม่ใช่ 0)')
        _qty(db, abs(delta_num), unit)
        delta = to_scaled(delta_num)
    if delta == 0:
        raise AppError('ยอดใหม่ตรงกับยอดในระบบแล้ว ไม่จำเป็นต้องปรับยอด')
    new_available = to_scaled(s['AVAILABLE']) + delta
    if new_available < 0:
        raise AppError('ไม่สามารถปรับยอดให้คงเหลือติดลบได้')

    increase = delta > 0
    result = commit_transaction(db, {
        'requestId': req_id, 'type': TX.ADJUST, 'equipmentId': eq_id, 'quantity': from_scaled(abs(delta)),
        'unit': unit, 'fromBucket': '' if increase else 'AVAILABLE', 'toBucket': 'AVAILABLE' if increase else '',
        'actorId': actor_of(user), 'personName': user.get('displayName', ''), 'note': reason,
        'timestamp': db.now(),
    }, lambda *_: db.e.write_cell(row_num, 4, _legacy_status(new_available)))

    append_audit(db, user, 'ADJUST_STOCK', eq_id, {'available': s['AVAILABLE']},
                 {'available': from_scaled(new_available), 'delta': from_scaled(delta), 'txId': result['txId']},
                 reason, req_id)
    return {'txId': result['txId'], 'newAvailable': from_scaled(new_available)}


def approve_stock_take(db, user, stock_take_id, approve: bool, reason) -> dict:
    require_role(user, (ROLES.ADMIN,), 'อนุมัติผลตรวจนับสต็อก')
    st_id = key_(stock_take_id)
    idx = next((i for i, r in enumerate(db.stockTakes.rows) if key_(r[0]) == st_id), -1)
    if idx < 0:
        raise AppError('ไม่พบรายการตรวจนับ: ' + st_id, 404)
    row = list(db.stockTakes.rows[idx])
    if key_(row[6]) != 'PENDING':
        raise AppError('รายการตรวจนับนี้ดำเนินการไปแล้ว')

    now = db.now()
    reason = key_(reason)
    approver = safe_text(actor_of(user))
    if not approve:
        db.stockTakes.write(idx + 2, 7, [['REJECTED', row[7], approver, safe_text(reason or row[9]), row[10], now]])
        append_audit(db, user, 'REJECT_STOCK_TAKE', st_id, {'status': 'PENDING'}, {'status': 'REJECTED'},
                     reason or 'ไม่อนุมัติการปรับยอด', '')
        return {'ok': True, 'status': 'REJECTED'}

    adj = adjust_stock(db, user, {
        'equipmentId': key_(row[1]),
        'newAvailable': nz(row[3]),
        'reason': (reason + ' | ' if reason else '') + 'ปรับยอดตามผลการตรวจนับ ' + st_id
                  + (' (' + key_(row[9]) + ')' if row[9] else ''),
        'requestId': 'ST-ADJ-' + st_id,
    })
    db.stockTakes.write(idx + 2, 7, [['APPROVED', row[7], approver, safe_text(reason or row[9]), row[10], now,
                                      adj.get('txId', '')]])
    return {'ok': True, 'status': 'APPROVED', 'txId': adj.get('txId'), 'newAvailable': adj.get('newAvailable')}


def reverse_transaction(db, user, tx_id, reason, request_id='') -> dict:
    require_role(user, (ROLES.ADMIN,), 'กลับรายการธุรกรรม')
    target = key_(tx_id)
    req_id = key_(request_id) or ('REV-' + target)
    if find_committed_by_request_id(db, req_id):
        return DUPLICATE
    if not key_(reason):
        raise AppError('กรุณาระบุเหตุผลการกลับรายการ')

    orig = next((r for r in db.tx.rows if key_(r[0]) == target and key_(r[20]) == TX_STATE.COMMITTED), None)
    if not orig:
        raise AppError('ไม่พบธุรกรรมที่ต้องการกลับรายการ', 404)
    orig = list(orig)
    orig_type = key_(orig[2])
    if orig_type in (TX.BORROW, TX.RETURN, TX.ASSIGN_PROJECT, TX.RETURN_PROJECT, TX.REVERSAL):
        raise AppError('ธุรกรรมประเภท ' + orig_type + ' ไม่สามารถกลับรายการตรงได้ กรุณาใช้ธุรกรรมคืนหรือปรับยอดแทน')

    eq_id = key_(orig[3])
    qty = nz(orig[5])
    orig_from, orig_to = key_(orig[12]), key_(orig[13])
    # Reversing flips the buckets; the bucket we take from must hold enough stock
    s = bucket_summary(compute_ledger_state(db), eq_id)
    if orig_to and to_scaled(qty) > to_scaled(s.get(orig_to, 0)):
        raise AppError('ไม่สามารถกลับรายการได้ เนื่องจากยอดในกลุ่ม ' + BUCKET_LABELS.get(orig_to, orig_to) + ' ไม่เพียงพอ')

    commit_transaction(db, {
        'requestId': req_id, 'type': TX.REVERSAL, 'equipmentId': eq_id, 'quantity': qty,
        'unit': key_(orig[6]) or 'ชิ้น', 'fromBucket': orig_to, 'toBucket': orig_from,
        'actorId': actor_of(user), 'personName': user.get('displayName', ''),
        'note': 'กลับรายการ ' + target + ': ' + key_(reason), 'timestamp': db.now(),
    })
    append_audit(db, user, 'REVERSAL', target, {'origType': orig_type, 'qty': qty}, {'reversedBy': req_id},
                 reason, req_id)
    reconcile_ledger(db, fix=True)
    return {'reversed': target}
