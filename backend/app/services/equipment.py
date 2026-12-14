"""Equipment catalogue: list building, add / update / soft delete, serial numbers, CSV import."""
from __future__ import annotations

import re
from pathlib import Path

from ..constants import ACTIVE, AVAILABLE, BORROWED, CONDITIONS, ROLES, TRACKING, TX
from ..errors import AppError
from ..utils import (bool_, format_date, format_duration_th, from_scaled, key_, next_id, num, nz,
                     parse_date, parse_price, parse_qty, round_money, safe_text, to_iso, to_scaled)
from . import images
from .core import (actor_of, append_audit, bucket_summary, commit_transaction, compute_ledger_state,
                   find_committed_by_request_id, get_unit_decimals, get_units_config, require_role,
                   resolve_category_by_legacy_name)

CONDITION_BUCKET = {'ชำรุด': 'DAMAGED', 'ส่งซ่อม': 'REPAIR', 'สูญหาย': 'LOST', 'ยกเลิกการใช้งาน': 'RETIRED'}


def find_equipment_row(db, eq_id) -> tuple[list, int]:
    """Returns (copy of the row, sheet row number)."""
    target = key_(eq_id)
    matches = [(r, i + 2) for i, r in enumerate(db.e.rows) if key_(r[0]) == target]
    if len(matches) != 1:
        raise AppError('ไม่พบอุปกรณ์หรือพบรหัสซ้ำ: ' + target, 404 if not matches else 400)
    return list(matches[0][0]), matches[0][1]


def build_equipment_list(db, user: dict | None, filters: dict | None = None):
    f = filters or {}
    now = db.now()
    tz = db.tz
    units_cfg = get_units_config(db)
    ledger = compute_ledger_state(db)

    cat_map = {key_(r[0]): {'id': key_(r[0]), 'name': key_(r[1]), 'aliases': key_(r[3])}
               for r in db.categories.rows if key_(r[0])}
    loc_name = {key_(r[0]): key_(r[1]) for r in db.locations.rows if key_(r[0])}
    proj_name = {key_(r[0]): key_(r[1]) for r in db.projects.rows if key_(r[0])}

    assets_by_eq: dict[str, list] = {}
    for r in db.assets.rows:
        asset_id, eq_id = key_(r[0]), key_(r[1])
        if not asset_id or not eq_id:
            continue
        assets_by_eq.setdefault(eq_id, []).append({
            'assetId': asset_id,
            'equipmentId': eq_id,
            'serialNumber': key_(r[2]),
            'condition': key_(r[3]) or 'พร้อมใช้งาน',
            'locationId': key_(r[4]),
            'locationName': loc_name.get(key_(r[4]), ''),
            'isActive': bool_(r[5], True),
            'note': key_(r[6]),
        })

    # Privacy masking for non-staff users
    mask = bool_(db.prop('PRIVACY_MASK_BORROWERS'), False) and bool(user) and user.get('role') == ROLES.USER
    u_id = (user or {}).get('userId', '')
    u_email = (user or {}).get('email', '')
    u_name = (user or {}).get('displayName', '')

    # Active loans per equipment (partial-return aware)
    loans_by_eq: dict[str, list] = {}
    for r in db.h.rows:
        tx_id, eq_id = key_(r[0]), key_(r[1])
        if not tx_id or not eq_id or key_(r[5]) != ACTIVE:
            continue
        borrowed_qty = 1 if r[6] == '' else nz(r[6])
        returned_scaled = ledger['loanReturned'].get(tx_id, 0)
        outstanding_scaled = to_scaled(borrowed_qty) - returned_scaled
        if outstanding_scaled <= 0:
            continue
        outstanding = from_scaled(outstanding_scaled)
        borrow_date = parse_date(r[3], tz)
        due_date = parse_date(r[8], tz)
        is_overdue = bool(due_date and now > due_date and outstanding > 0)
        borrower_id = key_(r[7])
        is_own = bool(user and ((borrower_id and (borrower_id == u_id or borrower_id.lower() == u_email))
                                or key_(r[2]) == u_name))
        loans_by_eq.setdefault(eq_id, []).append({
            'id': tx_id,
            'equipmentId': eq_id,
            'name': 'ผู้ใช้งานในระบบ' if (mask and not is_own) else key_(r[2]),
            'borrowerId': borrower_id if (is_own or not mask) else '',
            'date': format_date(borrow_date, tz),
            'borrowIso': to_iso(borrow_date, tz),
            'dueDate': format_date(due_date, tz),
            'dueIso': to_iso(due_date, tz),
            'duration': format_duration_th(borrow_date, now, tz),
            'quantity': outstanding,  # legacy field = remaining quantity to return
            'borrowedQuantity': borrowed_qty,
            'returnedQuantity': from_scaled(returned_scaled),
            'outstandingQuantity': outstanding,
            'purpose': key_(r[9]),
            'locationId': key_(r[10]),
            'locationName': loc_name.get(key_(r[10]), ''),
            'beforeCondition': key_(r[11]) or 'พร้อมใช้งาน',
            'isOverdue': is_overdue,
            'isOwnLoan': is_own,
        })

    # Active project assignments per equipment
    assign_by_eq: dict[str, list] = {}
    for r in db.assignments.rows:
        assign_id, proj_id, eq_id = key_(r[0]), key_(r[1]), key_(r[2])
        if not assign_id or not eq_id or key_(r[9]) != 'กำลังใช้งาน':
            continue
        assigned_qty = nz(r[4])
        returned_scaled = ledger['assignReturned'].get(assign_id, 0)
        remaining_scaled = to_scaled(assigned_qty) - returned_scaled
        if remaining_scaled <= 0:
            continue
        assign_by_eq.setdefault(eq_id, []).append({
            'assignmentId': assign_id,
            'projectId': proj_id,
            'projectName': proj_name.get(proj_id) or proj_id,
            'equipmentId': eq_id,
            'assetId': key_(r[3]),
            'assignedQuantity': assigned_qty,
            'returnedQuantity': from_scaled(returned_scaled),
            'remainingQuantity': from_scaled(remaining_scaled),
            'responsiblePerson': key_(r[5]),
            'locationId': key_(r[6]),
            'locationName': loc_name.get(key_(r[6]), ''),
            'assignedAt': format_date(r[7], tz),
            'note': key_(r[10]),
        })

    items = []
    for r in db.e.rows:
        eq_id = key_(r[0])
        if not eq_id:
            continue
        cat_id = key_(r[6])
        cat = cat_map.get(cat_id)
        legacy_type = key_(r[2])
        category_name = cat['name'] if cat else (legacy_type or 'อื่น ๆ')
        tracking = key_(r[7]) or TRACKING.BORROWABLE
        allow_borrow = (tracking != TRACKING.CONSUMABLE) if r[8] == '' else bool_(r[8], False)
        unit = key_(r[13]) or 'ชิ้น'
        unit_price = parse_price(r[14])
        minimum_stock = 0 if r[15] == '' else max(0, nz(r[15]))
        location_id = key_(r[16])
        is_active = True if r[19] == '' else bool_(r[19], True)

        loans = loans_by_eq.get(eq_id, [])
        assignments = assign_by_eq.get(eq_id, [])
        assets = assets_by_eq.get(eq_id, [])
        s = bucket_summary(ledger, eq_id)
        available, borrowed, total_book = s['AVAILABLE'], s['BORROWED'], s['totalBook']
        in_use, damaged, repair, lost, retired = s['IN_USE'], s['DAMAGED'], s['REPAIR'], s['LOST'], s['RETIRED']

        # Fallback for an un-migrated v1 row that has no ledger transactions yet
        if not s['hasLedger']:
            legacy_qty = 0 if r[5] == '' else nz(r[5])
            borrowed = from_scaled(sum(to_scaled(l['outstandingQuantity']) for l in loans))
            available = max(0, from_scaled(to_scaled(legacy_qty) - to_scaled(borrowed)))
            total_book = legacy_qty

        if available < 0:
            raise AppError('ข้อมูลยอดคงเหลือติดลบสำหรับ ' + eq_id + ' กรุณาตรวจสอบและรัน Reconcile')

        is_overdue = any(l['isOverdue'] for l in loans)
        is_out = available == 0 and is_active
        is_low = available > 0 and minimum_stock > 0 and available <= minimum_stock and is_active

        badges = []
        if not is_active:
            badges.append('ยกเลิกการใช้งาน')
        else:
            if available > 0: badges.append('พร้อมใช้งาน')
            if borrowed > 0: badges.append('กำลังถูกยืม')
            if in_use > 0: badges.append('กำลังใช้งาน')
            if is_low: badges.append('ใกล้หมด')
            if is_out: badges.append('หมดคลัง')
            if is_overdue: badges.append('เกินกำหนดคืน')
            if damaged > 0: badges.append('ชำรุด')
            if repair > 0: badges.append('ส่งซ่อม')
            if lost > 0: badges.append('สูญหาย')
            if retired > 0: badges.append('ยกเลิกการใช้งาน')

        items.append({
            # legacy v1 fields
            'id': eq_id,
            'name': key_(r[1]),
            'type': category_name,
            'legacyType': legacy_type,
            'status': 'ยกเลิกการใช้งาน' if not is_active else (AVAILABLE if available > 0 else BORROWED),
            'imageUrl': key_(r[4]),
            'imageSrc': images.image_src(eq_id, r[4]),
            'quantity': total_book,
            'borrowed': borrowed,
            'available': available,
            'loans': loans,
            # v2 fields
            'categoryId': cat_id,
            'categoryName': category_name,
            'categoryAliases': cat['aliases'] if cat else '',
            'trackingType': tracking,
            'allowBorrow': allow_borrow,
            'description': key_(r[9]),
            'specification': key_(r[10]),
            'brand': key_(r[11]),
            'model': key_(r[12]),
            'unit': unit,
            'unitDecimals': get_unit_decimals(db, unit, units_cfg),
            'unitPrice': unit_price,
            'stockValue': round_money(available * unit_price),
            'totalValue': round_money(total_book * unit_price),
            'minimumStock': minimum_stock,
            'locationId': location_id,
            'locationName': loc_name.get(location_id, ''),
            'condition': key_(r[17]) or 'พร้อมใช้งาน',
            'note': key_(r[18]),
            'isActive': is_active,
            'version': nz(r[20]) or 1,
            'createdAt': format_date(r[21], tz),
            'updatedAt': format_date(r[22], tz),
            # buckets & ledger totals
            'inUse': in_use,
            'damaged': damaged,
            'repair': repair,
            'lost': lost,
            'retired': retired,
            'totalBook': total_book,
            'opening': s['opening'],
            'received': s['received'],
            'consumed': s['issued'],
            'adjusted': s['adjusted'],
            'disposed': s['disposed'],
            'buckets': {'AVAILABLE': available, 'BORROWED': borrowed, 'IN_USE': in_use, 'DAMAGED': damaged,
                        'REPAIR': repair, 'LOST': lost, 'RETIRED': retired},
            # alerts & relations
            'isLowStock': is_low,
            'isOutOfStock': is_out,
            'isOverdue': is_overdue,
            'statusBadges': badges,
            'assets': assets,
            'assignments': assignments,
        })

    return _apply_filters(items, f)


def _apply_filters(items: list, f: dict):
    """Server-side filtering (FR-08, PR-12, PR-14)."""
    status = key_(f.get('status'))
    if not f.get('includeInactive'):
        items = [e for e in items if e['isActive'] or status == 'ยกเลิกการใช้งาน']
    if f.get('search'):
        q = key_(f['search']).lower()
        items = [e for e in items if q in e['id'].lower() or q in e['name'].lower()
                 or q in e['description'].lower() or q in e['specification'].lower()
                 or q in e['brand'].lower() or q in e['model'].lower()
                 or any(q in a['serialNumber'].lower() or q in a['assetId'].lower() for a in e['assets'])]
    if f.get('categoryId'):
        items = [e for e in items if e['categoryId'] == f['categoryId']]
    if f.get('category') or f.get('type'):
        target = key_(f.get('category') or f.get('type')).lower()
        items = [e for e in items if e['categoryName'].lower() == target or e['legacyType'].lower() == target
                 or target in [s.strip().lower() for s in e['categoryAliases'].split(',')]]
    if f.get('trackingType'):
        items = [e for e in items if e['trackingType'] == f['trackingType']]
    if f.get('locationId'):
        loc = f['locationId']
        items = [e for e in items if e['locationId'] == loc or any(a['locationId'] == loc for a in e['assets'])
                 or any(a['locationId'] == loc for a in e['assignments'])]
    if f.get('borrower'):
        bq = key_(f['borrower']).lower()
        items = [e for e in items if any(bq in l['name'].lower() for l in e['loans'])]
    if f.get('projectId'):
        items = [e for e in items if any(a['projectId'] == f['projectId'] for a in e['assignments'])]
    if f.get('lowStockOnly'):
        items = [e for e in items if e['isLowStock'] or e['isOutOfStock']]
    if status and status != 'all':
        tests = {
            AVAILABLE: lambda e: e['available'] > 0 and e['isActive'],
            'พร้อมใช้งาน': lambda e: e['available'] > 0 and e['isActive'],
            BORROWED: lambda e: e['borrowed'] > 0,
            'กำลังถูกยืม': lambda e: e['borrowed'] > 0,
            'กำลังใช้งาน': lambda e: e['inUse'] > 0,
            'ใกล้หมด': lambda e: e['isLowStock'],
            'หมดคลัง': lambda e: e['isOutOfStock'],
            'เกินกำหนดคืน': lambda e: e['isOverdue'],
            'ชำรุด': lambda e: e['damaged'] > 0,
            'ส่งซ่อม': lambda e: e['repair'] > 0,
            'สูญหาย': lambda e: e['lost'] > 0,
            'ยกเลิกการใช้งาน': lambda e: not e['isActive'] or e['retired'] > 0,
        }
        if status in tests:
            items = [e for e in items if tests[status](e)]

    # Optional pagination (PR-12)
    if f.get('page') and f.get('pageSize'):
        page = max(1, int(nz(f['page'])) or 1)
        page_size = min(200, max(1, int(nz(f['pageSize'])) or 24))
        total = len(items)
        return {'items': items[(page - 1) * page_size: page * page_size], 'total': total, 'page': page,
                'pageSize': page_size, 'totalPages': -(-total // page_size)}
    return items


# ----------------------------------------------------------------------------
# Validation helpers
# ----------------------------------------------------------------------------
def validate_category_exists(db, category_id, fallback_type_name) -> dict:
    cat_rows = [r for r in db.categories.rows if key_(r[0])]
    if category_id:
        hit = next((r for r in cat_rows if key_(r[0]) == key_(category_id)), None)
        if hit:
            return {'id': key_(hit[0]), 'name': key_(hit[1])}
        raise AppError('ไม่พบหมวดหมู่ที่เลือก: ' + key_(category_id))
    if fallback_type_name:
        matched = resolve_category_by_legacy_name(cat_rows, fallback_type_name)
        if matched:
            return matched
        # legacy addEquipment({ name, type }): unknown type names map to 'อื่น ๆ'
        return {'id': 'CAT009', 'name': key_(fallback_type_name)}
    raise AppError('กรุณาเลือกหมวดหมู่อุปกรณ์')


def validate_location_exists(db, location_id, required: bool = False) -> str:
    loc_id = key_(location_id)
    if not loc_id:
        if required:
            raise AppError('กรุณาเลือกสถานที่')
        first = next((r for r in db.locations.rows if key_(r[0]) and bool_(r[3], True)), None)
        return key_(first[0]) if first else ''
    if not any(key_(r[0]) == loc_id for r in db.locations.rows):
        raise AppError('ไม่พบสถานที่ที่ระบุ: ' + loc_id)
    return loc_id


def validate_serial_unique(db, serial_number, exclude_asset_id='') -> None:
    sn = key_(serial_number)
    if not sn:
        return
    for r in db.assets.rows:
        if (key_(r[0]) and key_(r[0]) != key_(exclude_asset_id) and bool_(r[5], True)
                and key_(r[2]).lower() == sn.lower()):
            raise AppError('Serial Number ซ้ำในระบบ: ' + sn + ' (รหัส ' + key_(r[0]) + ')')


def find_active_asset(db, asset_id: str, eq_id: str) -> None:
    if asset_id and not any(key_(a[0]) == asset_id and key_(a[1]) == eq_id and bool_(a[5], True)
                            for a in db.assets.rows):
        raise AppError('ไม่พบรหัสครุภัณฑ์รายชิ้น: ' + asset_id)


# ----------------------------------------------------------------------------
# CRUD
# ----------------------------------------------------------------------------
def add_equipment(db, user, data: dict | None, images_dir: Path) -> dict:
    require_role(user, ROLES.STAFF, 'เพิ่มอุปกรณ์')
    data = data or {}
    req_id = key_(data.get('requestId'))
    if req_id:
        existing = find_committed_by_request_id(db, req_id)
        if existing:
            return {'id': existing['equipmentId'], 'duplicate': True}

    name = key_(data.get('name'))
    if not name or len(name) > 150:
        raise AppError('กรุณากรอกชื่ออุปกรณ์ (ไม่เกิน 150 ตัวอักษร)')

    cat = validate_category_exists(db, data.get('categoryId'), data.get('type'))
    tracking = key_(data.get('trackingType')) or TRACKING.BORROWABLE
    if tracking not in TRACKING.ALL:
        raise AppError('ประเภทการติดตามไม่ถูกต้อง')
    allow_borrow = False if tracking == TRACKING.CONSUMABLE else (
        bool_(data['allowBorrow'], True) if data.get('allowBorrow') is not None else True)

    unit = key_(data.get('unit')) or 'ชิ้น'
    decimals = get_unit_decimals(db, unit)
    quantity = parse_qty(data.get('quantity'), unit, decimals=decimals, allow_zero=True, default=1)
    unit_price = parse_price(data.get('unitPrice'))
    min_raw = data.get('minimumStock')
    minimum_stock = 0 if min_raw in ('', None) else parse_qty(min_raw, unit, decimals=decimals, allow_zero=True)

    location_id = validate_location_exists(db, data.get('locationId'), False)
    condition = key_(data.get('condition')) or 'พร้อมใช้งาน'
    if condition not in CONDITIONS:
        raise AppError('สภาพอุปกรณ์ไม่ถูกต้อง')
    image_url = images.validate_image_url(data.get('imageUrl'))

    # Validate optional serial numbers before writing anything
    if isinstance(data.get('serialNumbers'), list):
        serials = [key_(s) for s in data['serialNumbers'] if key_(s)]
    else:
        serials = [s.strip() for s in re.split(r'[\n,]+', key_(data.get('serialNumber'))) if s.strip()]
    seen_sn: set[str] = set()
    for sn in serials:
        if sn.lower() in seen_sn:
            raise AppError('Serial Number ซ้ำกันในรายการที่กรอก: ' + sn)
        seen_sn.add(sn.lower())
        validate_serial_unique(db, sn, '')

    eq_id = next_id({key_(r[0]) for r in db.e.rows}, 'EQ', 3)
    now = db.now()
    saved_image = ''
    eq_row_num = db.e.last_row() + 1
    try:
        if data.get('imageData'):
            saved_image = images.save_image(images_dir, data['imageData'], eq_id)
            image_url = saved_image

        db.e.write(eq_row_num, 1, [[
            eq_id, safe_text(name), safe_text(cat['name']), AVAILABLE if quantity > 0 else BORROWED,
            safe_text(image_url), quantity, cat['id'], tracking, allow_borrow,
            safe_text(data.get('description') or ''), safe_text(data.get('specification') or ''),
            safe_text(data.get('brand') or ''), safe_text(data.get('model') or ''), safe_text(unit),
            unit_price, minimum_stock, location_id, condition, safe_text(data.get('note') or ''),
            True, 1, now, now,
        ]])

        if quantity > 0:  # OPENING ledger transaction
            commit_transaction(db, {
                'requestId': req_id or ('OPEN-' + eq_id), 'type': TX.OPENING, 'equipmentId': eq_id,
                'quantity': quantity, 'unit': unit, 'toLocationId': location_id,
                'toBucket': CONDITION_BUCKET.get(condition, 'AVAILABLE'), 'actorId': actor_of(user),
                'condition': condition, 'note': 'ยอดเริ่มต้นเมื่อสร้างรายการ', 'timestamp': now,
            })

        if serials:  # optional AssetInstances
            asset_ids = {key_(r[0]) for r in db.assets.rows}
            asset_rows = []
            for sn in serials:
                asset_id = next_id(asset_ids, 'AST', 4)
                asset_ids.add(asset_id)
                asset_rows.append([asset_id, eq_id, safe_text(sn), condition, location_id, True,
                                   safe_text(data.get('note') or ''), now, now])
            db.assets.append_many(asset_rows)

        append_audit(db, user, 'ADD_EQUIPMENT', eq_id, None,
                     {'id': eq_id, 'name': name, 'categoryId': cat['id'], 'trackingType': tracking,
                      'quantity': quantity, 'unit': unit, 'unitPrice': unit_price},
                     'เพิ่มรายการอุปกรณ์ใหม่', req_id)
    except Exception:
        db.e.clear(eq_row_num, 1, 23)
        if saved_image:
            images.delete_image(images_dir, saved_image)
        raise
    return {'id': eq_id}


def update_equipment(db, user, eq_id, data: dict | None, expected_version, images_dir: Path) -> dict:
    require_role(user, ROLES.STAFF, 'แก้ไขข้อมูลอุปกรณ์')
    data = data or {}
    eq_id = key_(eq_id)
    r, row_num = find_equipment_row(db, eq_id)
    current_version = nz(r[20]) or 1
    if expected_version is not None and num(expected_version) != current_version:
        raise AppError('ข้อมูลถูกแก้ไขโดยผู้อื่นแล้ว กรุณารีเฟรชและลองใหม่อีกครั้ง', 409)

    def given(field):
        return field in data and data[field] is not None

    name = key_(data['name']) if given('name') else key_(r[1])
    if not name or len(name) > 150:
        raise AppError('กรุณากรอกชื่ออุปกรณ์ให้ถูกต้อง')

    if data.get('categoryId') or data.get('type'):
        cat = validate_category_exists(db, data.get('categoryId'), data.get('type'))
    else:
        cat = {'id': key_(r[6]) or 'CAT009', 'name': key_(r[2]) or 'อื่น ๆ'}

    current_tracking = key_(r[7]) or TRACKING.BORROWABLE
    tracking = key_(data['trackingType']) if data.get('trackingType') else current_tracking
    if tracking not in TRACKING.ALL:
        raise AppError('ประเภทการติดตามไม่ถูกต้อง')
    # Cannot become Consumable while loans / project assignments are outstanding
    if tracking == TRACKING.CONSUMABLE and current_tracking != TRACKING.CONSUMABLE:
        s = bucket_summary(compute_ledger_state(db), eq_id)
        if s['BORROWED'] > 0 or s['IN_USE'] > 0:
            raise AppError('ไม่สามารถเปลี่ยนเป็นวัสดุสิ้นเปลืองได้ เนื่องจากยังมีรายการยืมหรือใช้งานประจำโครงการค้างอยู่')

    allow_borrow = False if tracking == TRACKING.CONSUMABLE else (
        bool_(data['allowBorrow'], True) if given('allowBorrow') else bool_(r[8], True))
    unit = key_(data['unit']) if given('unit') else (key_(r[13]) or 'ชิ้น')
    decimals = get_unit_decimals(db, unit)
    unit_price = parse_price(data['unitPrice']) if given('unitPrice') else parse_price(r[14])
    minimum_stock = (parse_qty(data['minimumStock'], unit, decimals=decimals, allow_zero=True)
                     if given('minimumStock') else nz(r[15]))
    location_id = validate_location_exists(db, data['locationId'], False) if given('locationId') else key_(r[16])
    condition = key_(data['condition']) if given('condition') else (key_(r[17]) or 'พร้อมใช้งาน')
    if condition not in CONDITIONS:
        raise AppError('สภาพอุปกรณ์ไม่ถูกต้อง')

    old_image = key_(r[4])
    image_url = images.validate_image_url(data['imageUrl'] if given('imageUrl') else r[4])
    if data.get('imageData'):
        image_url = images.save_image(images_dir, data['imageData'], eq_id)

    before = {
        'name': key_(r[1]), 'categoryId': key_(r[6]), 'type': key_(r[2]), 'trackingType': current_tracking,
        'allowBorrow': bool_(r[8], True), 'description': key_(r[9]), 'specification': key_(r[10]),
        'brand': key_(r[11]), 'model': key_(r[12]), 'unit': key_(r[13]), 'unitPrice': nz(r[14]),
        'minimumStock': nz(r[15]), 'locationId': key_(r[16]), 'condition': key_(r[17]), 'note': key_(r[18]),
        'version': current_version,
    }

    def text(field, idx):
        return safe_text(data[field] if given(field) else r[idx])

    now = db.now()
    next_version = current_version + 1
    # BR-13: editing master data NEVER modifies stock quantity (col 6 / ledger untouched)
    updated = [
        key_(r[0]),  # ID immutable (BR-01)
        safe_text(name), safe_text(cat['name']), key_(r[3]), safe_text(image_url), r[5],
        cat['id'], tracking, allow_borrow, text('description', 9), text('specification', 10),
        text('brand', 11), text('model', 12), safe_text(unit), unit_price, minimum_stock,
        location_id, condition, text('note', 18), bool_(r[19], True), next_version, r[21] or now, now,
    ]
    db.e.write(row_num, 1, [updated])
    if image_url != old_image:
        images.delete_image(images_dir, old_image)

    after = {
        'name': name, 'categoryId': cat['id'], 'type': cat['name'], 'trackingType': tracking,
        'allowBorrow': allow_borrow, 'description': updated[9], 'specification': updated[10],
        'brand': updated[11], 'model': updated[12], 'unit': unit, 'unitPrice': unit_price,
        'minimumStock': minimum_stock, 'locationId': location_id, 'condition': condition, 'note': updated[18],
        'version': next_version,
    }
    append_audit(db, user, 'UPDATE_EQUIPMENT', eq_id, before, after,
                 data.get('reason') or 'แก้ไขข้อมูลอุปกรณ์', data.get('requestId'))
    return {'id': eq_id, 'version': next_version}


def soft_delete_equipment(db, user, eq_id, reason, expected_version) -> dict:
    require_role(user, (ROLES.ADMIN,), 'ยกเลิกการใช้งานอุปกรณ์')
    eq_id = key_(eq_id)
    r, row_num = find_equipment_row(db, eq_id)
    current_version = nz(r[20]) or 1
    if expected_version is not None and num(expected_version) != current_version:
        raise AppError('ข้อมูลมีการเปลี่ยนแปลง กรุณารีเฟรชก่อนยกเลิก', 409)
    s = bucket_summary(compute_ledger_state(db), eq_id)
    if s['BORROWED'] > 0 or s['IN_USE'] > 0:
        raise AppError('ไม่สามารถยกเลิกรายการที่กำลังถูกยืมหรือใช้งานประจำโครงการได้ กรุณานำคืนก่อน')

    now = db.now()
    db.e.write(row_num, 20, [[False, current_version + 1, r[21] or now, now]])
    db.e.write_cell(row_num, 4, 'ยกเลิกการใช้งาน')
    db.e.write_cell(row_num, 18, 'ยกเลิกการใช้งาน')
    append_audit(db, user, 'SOFT_DELETE_EQUIPMENT', eq_id, {'isActive': True}, {'isActive': False},
                 reason or 'ยกเลิกการใช้งานรายการ', '')
    return {'id': eq_id}


def add_asset_instance(db, user, data: dict | None) -> dict:
    require_role(user, ROLES.STAFF, 'เพิ่มทะเบียนครุภัณฑ์รายชิ้น')
    data = data or {}
    eq_id = key_(data.get('equipmentId'))
    find_equipment_row(db, eq_id)
    sn = key_(data.get('serialNumber'))
    if sn:
        validate_serial_unique(db, sn, '')
    loc_id = validate_location_exists(db, data['locationId'], False) if data.get('locationId') else ''
    condition = key_(data.get('condition')) or 'พร้อมใช้งาน'
    now = db.now()
    asset_id = next_id({key_(r[0]) for r in db.assets.rows}, 'AST', 4)
    db.assets.append([asset_id, eq_id, safe_text(sn), condition, loc_id, True,
                      safe_text(data.get('note') or ''), now, now])
    append_audit(db, user, 'ADD_ASSET_INSTANCE', asset_id, None, {'equipmentId': eq_id, 'serialNumber': sn},
                 'เพิ่มครุภัณฑ์รายชิ้น', '')
    return {'assetId': asset_id}


def import_equipment_batch(db, user, rows_data, images_dir: Path) -> dict:
    require_role(user, ROLES.STAFF, 'นำเข้ารายการอุปกรณ์')
    if not isinstance(rows_data, list) or not rows_data:
        raise AppError('ไม่พบข้อมูลสำหรับนำเข้า')
    if len(rows_data) > 200:
        raise AppError('นำเข้าได้สูงสุด 200 รายการต่อรอบ')

    errors = []
    existing = {key_(r[1]).lower() for r in db.e.rows}
    seen: set[str] = set()
    for idx, item in enumerate(rows_data):
        row_no = idx + 1
        item = item if isinstance(item, dict) else {}
        nm = key_(item.get('name')).lower()
        if not nm:
            errors.append(f'แถว {row_no}: ไม่มีชื่ออุปกรณ์')
        elif nm in existing:
            errors.append(f'แถว {row_no}: ชื่ออุปกรณ์ซ้ำกับที่มีอยู่ ({item.get("name")})')
        elif nm in seen:
            errors.append(f'แถว {row_no}: ชื่ออุปกรณ์ซ้ำกันในไฟล์นำเข้า ({item.get("name")})')
        else:
            seen.add(nm)
        if item.get('unitPrice') is not None and num(item.get('unitPrice')) < 0:
            errors.append(f'แถว {row_no}: ราคาติดลบ')
    if errors:
        return {'ok': False, 'imported': 0, 'errors': errors}

    imported = 0
    for item in rows_data:
        normalized = {'type': 'อื่น ๆ', **item}
        if not normalized.get('categoryId') and not normalized.get('type'):
            normalized['type'] = 'อื่น ๆ'
        normalized.pop('imageData', None)
        add_equipment(db, user, normalized, images_dir)
        imported += 1
    return {'ok': True, 'imported': imported, 'errors': []}
