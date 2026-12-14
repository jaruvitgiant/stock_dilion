"""Read models (dashboard, history, audit) and settings (master data, users, auth mode)."""
from __future__ import annotations

import json
import re

from ..constants import (AUTH_MODES, BUCKET_LABELS, BUCKETS, CONDITIONS, ROLES, TRACKING, TX, TX_STATE)
from ..errors import AppError
from ..utils import (bool_, epoch_ms, format_date, from_scaled, key_, next_id, nz, parse_date, round_money,
                     safe_text, to_scaled)
from .core import append_audit, get_auth_mode, get_units_config, require_role
from .equipment import build_equipment_list, validate_location_exists

_EMAIL_RE = re.compile(r'^[^\s@]+@[^\s@]+\.[^\s@]+$')
_DAY_MS = 86399999


# ----------------------------------------------------------------------------
# Master data
# ----------------------------------------------------------------------------
def get_master_data(db) -> dict:
    tz = db.tz
    return {
        'categories': [{'id': key_(r[0]), 'name': key_(r[1]), 'isActive': bool_(r[2], True),
                        'legacyAliases': key_(r[3])} for r in db.categories.rows if key_(r[0])],
        'locations': [{'id': key_(r[0]), 'name': key_(r[1]), 'description': key_(r[2]),
                       'isActive': bool_(r[3], True)} for r in db.locations.rows if key_(r[0])],
        'projects': [{'id': key_(r[0]), 'name': key_(r[1]), 'responsiblePerson': key_(r[2]),
                      'locationId': key_(r[3]), 'status': key_(r[4]) or 'กำลังดำเนินการ', 'note': key_(r[5]),
                      'createdAt': format_date(r[6], tz), 'updatedAt': format_date(r[7], tz)}
                     for r in db.projects.rows if key_(r[0])],
        'units': get_units_config(db),
        'trackingTypes': [
            {'value': TRACKING.BORROWABLE, 'label': 'อุปกรณ์ยืม-คืน (Borrowable)'},
            {'value': TRACKING.CONSUMABLE, 'label': 'วัสดุสิ้นเปลือง (Consumable)'},
            {'value': TRACKING.ASSET, 'label': 'ครุภัณฑ์ประจำโครงการ (Asset)'},
        ],
        'conditions': list(CONDITIONS),
        'buckets': [{'value': k, 'label': BUCKET_LABELS[k]} for k in BUCKETS],
    }


def save_master_data(db, user, payload: dict | None) -> dict:
    require_role(user, ROLES.STAFF, 'จัดการข้อมูลมาตรฐาน')
    p = payload or {}
    kind = key_(p.get('kind'))
    is_active = bool_(p['isActive'], True) if p.get('isActive') is not None else True
    name = key_(p.get('name'))

    def find(table, label):
        idx = next((i for i, r in enumerate(table.rows) if key_(r[0]) == key_(p['id'])), -1)
        if idx < 0:
            raise AppError('ไม่พบ' + label, 404)
        return idx

    if kind == 'category':
        if not name or len(name) > 100:
            raise AppError('กรุณากรอกชื่อหมวดหมู่ให้ถูกต้อง')
        aliases = key_(p.get('legacyAliases'))
        rows = db.categories.rows
        if p.get('id'):
            idx = find(db.categories, 'หมวดหมู่')
            old = key_(rows[idx][1])
            db.categories.write(idx + 2, 2, [[safe_text(name), is_active, safe_text(aliases)]])
            append_audit(db, user, 'UPDATE_CATEGORY', key_(p['id']), {'name': old},
                         {'name': name, 'isActive': is_active}, 'แก้ไขหมวดหมู่')
        else:
            if any(key_(r[1]).lower() == name.lower() for r in rows):
                raise AppError('มีหมวดหมู่นี้อยู่แล้ว')
            new_id = next_id({key_(r[0]) for r in rows}, 'CAT', 3)
            db.categories.append([new_id, safe_text(name), True, safe_text(aliases)])
            append_audit(db, user, 'ADD_CATEGORY', new_id, None, {'name': name}, 'เพิ่มหมวดหมู่')
    elif kind == 'location':
        if not name or len(name) > 120:
            raise AppError('กรุณากรอกชื่อสถานที่ให้ถูกต้อง')
        desc = key_(p.get('description'))
        rows = db.locations.rows
        if p.get('id'):
            idx = find(db.locations, 'สถานที่')
            old = key_(rows[idx][1])
            db.locations.write(idx + 2, 2, [[safe_text(name), safe_text(desc), is_active]])
            append_audit(db, user, 'UPDATE_LOCATION', key_(p['id']), {'name': old}, {'name': name}, 'แก้ไขสถานที่')
        else:
            new_id = next_id({key_(r[0]) for r in rows}, 'LOC', 3)
            db.locations.append([new_id, safe_text(name), safe_text(desc), True])
            append_audit(db, user, 'ADD_LOCATION', new_id, None, {'name': name}, 'เพิ่มสถานที่')
    elif kind == 'project':
        if not name or len(name) > 150:
            raise AppError('กรุณากรอกชื่อโครงการ')
        resp = key_(p.get('responsiblePerson'))
        loc_id = validate_location_exists(db, p['locationId'], False) if p.get('locationId') else ''
        status = key_(p.get('status')) or 'กำลังดำเนินการ'
        note = key_(p.get('note'))
        rows = db.projects.rows
        now = db.now()
        if p.get('id'):
            idx = find(db.projects, 'โครงการ')
            old, created = key_(rows[idx][1]), rows[idx][6] or now
            db.projects.write(idx + 2, 2, [[safe_text(name), safe_text(resp), loc_id, safe_text(status),
                                            safe_text(note), created, now]])
            append_audit(db, user, 'UPDATE_PROJECT', key_(p['id']), {'name': old},
                         {'name': name, 'status': status}, 'แก้ไขโครงการ')
        else:
            new_id = next_id({key_(r[0]) for r in rows}, 'PRJ', 3)
            db.projects.append([new_id, safe_text(name), safe_text(resp), loc_id, safe_text(status),
                                safe_text(note), now, now])
            append_audit(db, user, 'ADD_PROJECT', new_id, None, {'name': name}, 'เพิ่มโครงการ')
    elif kind == 'unit':
        decimals = min(3, max(0, int(nz(p.get('decimals')))))
        if not name or len(name) > 30:
            raise AppError('กรุณากรอกชื่อหน่วยนับ')
        units = [dict(u) for u in get_units_config(db)]
        existing = next((u for u in units if u.get('name') == name), None)
        if existing:
            existing['decimals'] = decimals
        else:
            units.append({'name': name, 'decimals': decimals})
        db.set_prop('UNITS_CONFIG', json.dumps(units, ensure_ascii=False))
        append_audit(db, user, 'SAVE_UNIT', name, None, {'name': name, 'decimals': decimals}, 'จัดการหน่วยนับ')
    else:
        raise AppError('ชนิดข้อมูลมาตรฐานไม่ถูกต้อง')
    return get_master_data(db)


# ----------------------------------------------------------------------------
# Users & access mode
# ----------------------------------------------------------------------------
def list_users(db, user) -> list[dict]:
    require_role(user, (ROLES.ADMIN,), 'ดูรายชื่อผู้ใช้งาน')
    return _users(db)


def _users(db) -> list[dict]:
    return [{'userId': key_(r[0]), 'email': key_(r[1]), 'displayName': key_(r[2]), 'role': key_(r[3]),
             'isActive': bool_(r[4], True)} for r in db.users.rows if key_(r[0])]


def save_user(db, user, payload: dict | None) -> list[dict]:
    require_role(user, (ROLES.ADMIN,), 'จัดการสิทธิ์ผู้ใช้งาน')
    p = payload or {}
    email = key_(p.get('email')).lower()
    if not email or not _EMAIL_RE.match(email):
        raise AppError('รูปแบบอีเมลไม่ถูกต้อง')
    display = key_(p.get('displayName')) or email.split('@')[0]
    role = key_(p.get('role'))
    if role not in ROLES.ALL:
        raise AppError('บทบาทผู้ใช้ไม่ถูกต้อง')
    is_active = bool_(p['isActive'], True) if p.get('isActive') is not None else True

    rows = db.users.rows
    if p.get('userId'):
        idx = next((i for i, r in enumerate(rows) if key_(r[0]) == key_(p['userId'])), -1)
        if idx < 0:
            raise AppError('ไม่พบผู้ใช้งาน', 404)
        before = {'email': key_(rows[idx][1]), 'role': key_(rows[idx][3])}
        db.users.write(idx + 2, 2, [[safe_text(email), safe_text(display), role, is_active]])
        append_audit(db, user, 'UPDATE_USER', key_(p['userId']), before,
                     {'email': email, 'role': role, 'isActive': is_active}, 'แก้ไขสิทธิ์ผู้ใช้')
    else:
        if any(key_(r[1]).lower() == email for r in rows):
            raise AppError('อีเมลนี้มีในระบบแล้ว')
        new_id = next_id({key_(r[0]) for r in rows}, 'USR', 3)
        db.users.append([new_id, safe_text(email), safe_text(display), role, is_active])
        append_audit(db, user, 'ADD_USER', new_id, None, {'email': email, 'role': role}, 'เพิ่มผู้ใช้')
    return _users(db)


def save_auth_mode(db, user, mode, default_mode: str = 'PUBLIC_ADMIN') -> dict:
    require_role(user, (ROLES.ADMIN,), 'ตั้งค่าโหมดการเข้าถึงระบบ')
    next_mode = key_(mode)
    if next_mode not in AUTH_MODES:
        raise AppError('โหมดการเข้าถึงไม่ถูกต้อง')
    if next_mode == 'STRICT':
        # Guard against locking everybody out: the caller must be a verified, registered Admin
        registered = any(key_(r[1]).lower() == user.get('email') and bool_(r[4], True)
                         and key_(r[3]) == ROLES.ADMIN for r in db.users.rows if key_(r[0]))
        if user.get('isLinkUser') or not user.get('email') or not registered:
            raise AppError('เปลี่ยนเป็นโหมด STRICT ไม่ได้: ต้องเข้าสู่ระบบด้วยอีเมลที่ยืนยันแล้ว '
                           'และอีเมลนั้นต้องเป็น Admin ในตาราง Users ก่อน มิฉะนั้นจะไม่มีใครเข้าใช้งานได้')
    prev = get_auth_mode(db, default_mode)
    db.set_prop('AUTH_MODE', next_mode)
    append_audit(db, user, 'SAVE_AUTH_MODE', 'AUTH_MODE', {'authMode': prev}, {'authMode': next_mode},
                 'เปลี่ยนโหมดการเข้าถึงผ่านลิงก์')
    return {'ok': True, 'authMode': next_mode}


# ----------------------------------------------------------------------------
# Dashboard (FR-09, BR-11, BR-12)
# ----------------------------------------------------------------------------
def get_dashboard(db, user, filters: dict | None = None, items: list | None = None) -> dict:
    f = filters or {}
    period = key_(f.get('period')) or 'monthly'  # daily | monthly | yearly
    if items is None:
        items = build_equipment_list(db, user, {'includeInactive': False})
    else:
        items = [i for i in items if i['isActive']]

    stock_value = total_value = 0
    overdue = low = out = active_loans = 0
    by_unit: dict[str, dict] = {}
    active_borrowers, overdue_loans, low_items, consumables = [], [], [], []

    for item in items:
        stock_value += item['stockValue']
        total_value += item['totalValue']
        u = by_unit.setdefault(item['unit'], {'unit': item['unit'], 'available': 0, 'borrowed': 0, 'inUse': 0,
                                              'damaged': 0, 'repair': 0, 'totalBook': 0, 'itemCount': 0})
        for k in ('available', 'borrowed', 'inUse', 'damaged', 'repair', 'totalBook'):
            u[k] = from_scaled(to_scaled(u[k]) + to_scaled(item[k]))
        u['itemCount'] += 1

        if item['isLowStock']:
            low += 1
            low_items.append({'id': item['id'], 'name': item['name'], 'available': item['available'],
                              'minimumStock': item['minimumStock'], 'unit': item['unit'], 'status': 'ใกล้หมด'})
        if item['isOutOfStock']:
            out += 1
            low_items.append({'id': item['id'], 'name': item['name'], 'available': 0,
                              'minimumStock': item['minimumStock'], 'unit': item['unit'], 'status': 'หมดคลัง'})
        if item['trackingType'] == TRACKING.CONSUMABLE:
            consumables.append({k: item[k] for k in ('id', 'name', 'unit', 'opening', 'received', 'consumed',
                                                     'available', 'minimumStock', 'isLowStock', 'isOutOfStock')})
        for loan in item['loans']:
            active_loans += 1
            entry = {'loanId': loan['id'], 'equipmentId': item['id'], 'equipmentName': item['name'],
                     'borrowerName': loan['name'], 'outstandingQuantity': loan['outstandingQuantity'],
                     'borrowedQuantity': loan['borrowedQuantity'], 'unit': item['unit'],
                     'borrowDate': loan['date'], 'dueDate': loan['dueDate'], 'duration': loan['duration'],
                     'isOverdue': loan['isOverdue'], 'purpose': loan['purpose']}
            active_borrowers.append(entry)
            if loan['isOverdue']:
                overdue += 1
                overdue_loans.append(entry)

    # Time-series statistics (FR-09-08)
    start, end = parse_date(f.get('startDate'), db.tz), parse_date(f.get('endDate'), db.tz)
    start_ms, end_ms = epoch_ms(start), epoch_ms(end) + _DAY_MS
    pattern = '%Y-%m-%d' if period == 'daily' else '%Y' if period == 'yearly' else '%Y-%m'
    series: dict[str, dict] = {}
    tracked = (TX.RECEIVE, TX.ISSUE, TX.BORROW, TX.RETURN)
    for r in db.tx.rows:
        if key_(r[20]) != TX_STATE.COMMITTED:
            continue
        typ = key_(r[2])
        if typ not in tracked:
            continue
        ts = parse_date(r[19], db.tz)
        if not ts:
            continue
        ms = epoch_ms(ts)
        if (start and ms < start_ms) or (end and ms > end_ms):
            continue
        label = ts.astimezone(db.tz).strftime(pattern)
        bucket = series.setdefault(label, {'period': label, 'RECEIVE': 0, 'ISSUE': 0, 'BORROW': 0,
                                           'RETURN': 0, 'totalTx': 0})
        bucket[typ] += 1
        bucket['totalTx'] += 1

    return {
        'generatedAt': format_date(db.now(), db.tz),
        'kpis': {
            'totalItems': len(items),                      # unique IDs (BR-12)
            'stockValue': round_money(stock_value),        # available * unit price (BR-11)
            'totalAssetValue': round_money(total_value),   # total book * unit price
            'activeLoanCount': active_loans,
            'overdueCount': overdue,
            'lowStockCount': low,
            'outOfStockCount': out,
            'damagedItemCount': len([i for i in items if i['damaged'] > 0]),
            'repairItemCount': len([i for i in items if i['repair'] > 0]),
        },
        'unitSummaries': list(by_unit.values()),
        'activeBorrowers': active_borrowers,
        'overdueLoans': overdue_loans,
        'lowStockItems': low_items,
        'consumableSummary': consumables,
        'statsSeries': [series[k] for k in sorted(series)][-12:],
        'period': period,
    }


# ----------------------------------------------------------------------------
# History, audit, stock takes
# ----------------------------------------------------------------------------
def get_transactions(db, user, filters: dict | None = None) -> list[dict]:
    f = filters or {}
    tz = db.tz
    is_staff = bool(user) and user.get('role') in ROLES.STAFF
    eq_name = {key_(r[0]): key_(r[1]) for r in db.e.rows if key_(r[0])}
    proj_name = {key_(r[0]): key_(r[1]) for r in db.projects.rows if key_(r[0])}
    loc_name = {key_(r[0]): key_(r[1]) for r in db.locations.rows if key_(r[0])}

    out = []
    for r in db.tx.rows:
        if not key_(r[0]) or key_(r[20]) != TX_STATE.COMMITTED:
            continue
        ts = parse_date(r[19], tz)
        out.append({
            'transactionId': key_(r[0]), 'requestId': key_(r[1]), 'type': key_(r[2]),
            'equipmentId': key_(r[3]), 'equipmentName': eq_name.get(key_(r[3])) or key_(r[3]),
            'assetId': key_(r[4]), 'quantity': nz(r[5]), 'unit': key_(r[6]), 'loanId': key_(r[7]),
            'assignmentId': key_(r[8]), 'projectId': key_(r[9]), 'projectName': proj_name.get(key_(r[9]), ''),
            'fromLocationId': key_(r[10]), 'fromLocationName': loc_name.get(key_(r[10]), ''),
            'toLocationId': key_(r[11]), 'toLocationName': loc_name.get(key_(r[11]), ''),
            'fromBucket': key_(r[12]), 'toBucket': key_(r[13]), 'actorId': key_(r[14]),
            'personName': key_(r[15]), 'purpose': key_(r[16]), 'condition': key_(r[17]), 'note': key_(r[18]),
            'timestamp': format_date(ts, tz), 'timestampMs': epoch_ms(ts),
        })

    if not is_staff and user:  # a regular User only sees their own transactions
        u_email = (user.get('email') or '').lower()
        u_id = (user.get('userId') or '').lower()
        u_name = (user.get('displayName') or '').lower()
        out = [t for t in out if t['actorId'].lower() in (u_email, u_id) or t['personName'].lower() == u_name]

    if f.get('type') and f['type'] != 'all':
        out = [t for t in out if t['type'] == f['type']]
    if f.get('equipmentId'):
        out = [t for t in out if t['equipmentId'] == key_(f['equipmentId'])]
    if f.get('projectId'):
        out = [t for t in out if t['projectId'] == key_(f['projectId'])]
    start, end = parse_date(f.get('startDate'), tz), parse_date(f.get('endDate'), tz)
    if start:
        out = [t for t in out if t['timestampMs'] >= epoch_ms(start)]
    if end:
        out = [t for t in out if t['timestampMs'] <= epoch_ms(end) + _DAY_MS]
    if f.get('search'):
        q = key_(f['search']).lower()
        out = [t for t in out if any(q in t[k].lower() for k in
                                     ('transactionId', 'equipmentId', 'equipmentName', 'personName', 'note', 'purpose'))]

    out.sort(key=lambda t: t['timestampMs'], reverse=True)
    limit = min(500, max(10, int(nz(f.get('limit'))) or 200))
    return out[:limit]


def get_audit_logs(db, user, filters: dict | None = None) -> list[dict]:
    require_role(user, ROLES.STAFF, 'ดูบันทึกการตรวจสอบ')
    limit = min(300, max(10, int(nz((filters or {}).get('limit'))) or 100))
    out = []
    for r in db.audit.rows:
        if not key_(r[0]):
            continue
        ts = parse_date(r[7], db.tz)
        out.append({'auditId': key_(r[0]), 'actorId': key_(r[1]), 'action': key_(r[2]), 'entityId': key_(r[3]),
                    'before': key_(r[4]), 'after': key_(r[5]), 'reason': key_(r[6]),
                    'timestamp': format_date(ts, db.tz), 'timestampMs': epoch_ms(ts), 'requestId': key_(r[8])})
    out.sort(key=lambda a: a['timestampMs'], reverse=True)
    return out[:limit]


def get_stock_takes(db, user) -> list[dict]:
    require_role(user, ROLES.STAFF, 'ดูรายการตรวจนับสต็อก')
    eq_name = {key_(r[0]): key_(r[1]) for r in db.e.rows if key_(r[0])}
    out = [{
        'stockTakeId': key_(r[0]), 'equipmentId': key_(r[1]),
        'equipmentName': eq_name.get(key_(r[1])) or key_(r[1]),
        'systemQty': nz(r[2]), 'countedQty': nz(r[3]), 'variance': nz(r[4]), 'unit': key_(r[5]),
        'status': key_(r[6]), 'countedBy': key_(r[7]), 'approvedBy': key_(r[8]), 'reason': key_(r[9]),
        'timestamp': format_date(r[10], db.tz), 'approvedAt': format_date(r[11], db.tz),
        'adjustmentTxId': key_(r[12]),
    } for r in db.stockTakes.rows if key_(r[0])]
    out.reverse()
    return out


# ----------------------------------------------------------------------------
# Overdue / low-stock digest (PR-11)
# ----------------------------------------------------------------------------
def build_alert_digest(db) -> dict:
    system = {'role': ROLES.ADMIN, 'displayName': 'System', 'email': '', 'userId': 'SYSTEM'}
    dash = get_dashboard(db, system, {'period': 'daily'})
    today = db.now().strftime('%Y-%m-%d')
    recipients = [key_(r[1]) for r in db.users.rows
                  if bool_(r[4], True) and key_(r[3]) in ROLES.STAFF and key_(r[1])]
    lines = ['สรุปแจ้งเตือน EQUIPMENT HUB 2.0 ประจำวันที่ ' + today, '']
    if dash['overdueLoans']:
        lines.append(f'รายการเกินกำหนดคืน ({len(dash["overdueLoans"])} รายการ):')
        for l in dash['overdueLoans']:
            lines.append(f'- {l["equipmentName"]} ({l["equipmentId"]}) | ผู้ยืม: {l["borrowerName"]} | '
                         f'ค้างคืน: {key_(l["outstandingQuantity"])} {l["unit"]} | กำหนดคืน: {l["dueDate"]}')
        lines.append('')
    if dash['lowStockItems']:
        lines.append(f'วัสดุใกล้หมด / หมดคลัง ({len(dash["lowStockItems"])} รายการ):')
        for i in dash['lowStockItems']:
            lines.append(f'- {i["name"]} ({i["id"]}) | คงเหลือ: {key_(i["available"])} {i["unit"]} '
                         f'(ขั้นต่ำ {key_(i["minimumStock"])}) [{i["status"]}]')
    return {
        'date': today,
        'recipients': recipients,
        'hasAlerts': bool(dash['overdueLoans'] or dash['lowStockItems']),
        'subject': f'[EQUIPMENT HUB 2.0] แจ้งเตือนค้างคืนและวัสดุใกล้หมด ({today})',
        'body': '\n'.join(lines),
    }
