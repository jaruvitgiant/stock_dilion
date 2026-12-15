"""RBAC, audit log, two-phase ledger engine, migration and reconciliation.

Ported 1:1 from Code.gs sections 4-6. `db` is the in-memory cache (store.database.Database);
every function must be called inside `with db.session():`.
"""
from __future__ import annotations

import json
import logging
import uuid

from ..constants import (ACTIVE, AUTH_MODES, AVAILABLE, BORROWED, BUCKETS, DEFAULT_CATEGORIES,
                         DEFAULT_LOCATIONS, DEFAULT_UNITS, ROLES, SCHEMA_VERSION, SHEETS, TRACKING, TX,
                         TX_STATE)
from ..auth import UID_PREFIX, password_fingerprint
from ..errors import AppError, AuthRequired, PermissionDenied
from ..utils import (bool_, from_scaled, key_, next_id, nz, num, parse_date, parse_price, safe_text,
                     to_scaled)

log = logging.getLogger('equipment_hub')


# ----------------------------------------------------------------------------
# Units config (was Script Property UNITS_CONFIG, now a row in the Config sheet)
# ----------------------------------------------------------------------------
def get_units_config(db) -> list[dict]:
    def load():
        raw = db.prop('UNITS_CONFIG')
        if raw:
            try:
                parsed = json.loads(raw)
                if isinstance(parsed, list) and parsed:
                    return parsed
            except ValueError:
                pass
        return [dict(u) for u in DEFAULT_UNITS]
    return db.memo('units', load)


def get_unit_decimals(db, unit_name: str, units: list[dict] | None = None) -> int:
    for u in (units or get_units_config(db)):
        if u.get('name') == unit_name:
            return int(nz(u.get('decimals')))
    return 0


# ----------------------------------------------------------------------------
# Authentication & authorization (PR-01, PR-02)
# ----------------------------------------------------------------------------
def get_auth_mode(db, default: str = 'PUBLIC_ADMIN') -> str:
    raw = key_(db.prop('AUTH_MODE'))
    if raw in AUTH_MODES:
        return raw
    return default if default in AUTH_MODES else 'PUBLIC_ADMIN'


def get_current_user(db, active_email: str = '', owner_email: str = '',
                     default_auth_mode: str = 'PUBLIC_ADMIN') -> dict:
    """`active_email` is the verified identity of the caller (Google sign-in session, a
    trusted SSO header, or "uid:<UserID>:<password fingerprint>" from a password login);
    `owner_email` plays the role of Session.getEffectiveUser()."""
    auth_mode = get_auth_mode(db, default_auth_mode)
    active_email = key_(active_email).lower()
    effective_email = key_(owner_email).lower()

    user_rows = [r for r in db.users.rows if key_(r[0])]
    active_users = [r for r in user_rows if bool_(r[4], True)]

    def from_row(r, fallback_email, fallback_role):
        return {
            'userId': key_(r[0]),
            'email': key_(r[1]).lower(),
            'username': key_(r[5]),
            'displayName': key_(r[2]) or key_(r[5]) or fallback_email,
            'role': key_(r[3]) or fallback_role,
            'isActive': True,
            'isLinkUser': False,
        }

    # 0. Password login: the session names a user id + the fingerprint of the password it was
    #    created with. A deactivated account or a changed password makes the session anonymous.
    if active_email.startswith(UID_PREFIX):
        uid, _, fingerprint = active_email[len(UID_PREFIX):].partition(':')
        match = next((r for r in active_users if key_(r[0]).lower() == uid and key_(r[6])
                      and password_fingerprint(key_(r[6])) == fingerprint), None)
        if match:
            return from_row(match, key_(match[1]).lower(), ROLES.USER)
        active_email = ''

    # 1. Verified e-mail that matches an active Users row -> their configured role
    if active_email:
        match = next((r for r in active_users if key_(r[1]).lower() == active_email), None)
        if match:
            return from_row(match, active_email, ROLES.USER)
        # Bootstrap: no users registered yet and the caller is the owner
        if not active_users and effective_email and active_email == effective_email:
            return {'userId': 'USR001', 'email': active_email, 'username': '',
                    'displayName': active_email.split('@')[0],
                    'role': ROLES.SUPERADMIN, 'isActive': True, 'isLinkUser': False}

    # 2. Anyone-with-the-link modes
    if auth_mode in ('PUBLIC_ADMIN', 'PUBLIC_STOREKEEPER', 'OPEN_USER'):
        link_role = (ROLES.ADMIN if auth_mode == 'PUBLIC_ADMIN'
                     else ROLES.STOREKEEPER if auth_mode == 'PUBLIC_STOREKEEPER' else ROLES.USER)
        return {
            'userId': active_email or 'LINK_USER',
            'email': active_email or '',
            'username': '',
            'displayName': active_email.split('@')[0] if active_email else 'ผู้ใช้งานผ่านลิงก์',
            'role': link_role,
            'isActive': True,
            'isLinkUser': not active_email,
        }

    # 3. Single-owner fallback mode
    if auth_mode == 'EFFECTIVE_OWNER' and effective_email:
        owner = next((r for r in active_users if key_(r[1]).lower() == effective_email), None)
        if owner:
            return from_row(owner, effective_email, ROLES.SUPERADMIN)
        return {'userId': 'OWNER', 'email': effective_email, 'username': '',
                'displayName': effective_email.split('@')[0],
                'role': ROLES.SUPERADMIN, 'isActive': True, 'isLinkUser': False}

    # 4. STRICT: reject unauthenticated / unregistered users
    raise AuthRequired('ไม่สามารถยืนยันตัวตนหรือไม่มีสิทธิ์เข้าใช้งานระบบ กรุณาติดต่อผู้ดูแลระบบ')


def get_permissions(role: str) -> dict:
    is_super = role == ROLES.SUPERADMIN
    is_admin = is_super or role == ROLES.ADMIN
    is_staff = is_admin or role == ROLES.STOREKEEPER
    return {
        'role': role,
        'canView': True,
        'canBorrowReturn': True,
        'canIssue': True,
        'canManageEquipment': is_staff,
        'canReceiveStock': is_staff,
        'canManageProjects': is_staff,
        'canChangeCondition': is_staff,
        'canStockTake': is_staff,
        'canApproveAdjust': is_admin,
        'canAdjustStock': is_admin,
        'canDisposeOrDelete': is_admin,
        'canReverseTx': is_admin,
        'canViewAllHistory': is_staff,
        'canViewAuditLog': is_staff,
        'canManageMasterData': is_staff,
        'canManageUsers': is_super,
        'canBackupRestore': is_admin,
    }


def require_role(user: dict | None, allowed: tuple | list, action_label: str = '') -> None:
    role = user.get('role') if user else None
    if role == ROLES.SUPERADMIN:        # the SuperAdmin may do everything
        return
    if role not in allowed:
        raise PermissionDenied('ไม่มีสิทธิ์ดำเนินการ' + (f' ({action_label})' if action_label else '')
                               + ' ต้องใช้สิทธิ์: ' + ' หรือ '.join(allowed))


def actor_of(user: dict | None) -> str:
    return (user.get('email') or user.get('username') or user.get('userId') or '') if user else 'SYSTEM'


# ----------------------------------------------------------------------------
# Audit log & two-phase ledger engine
# ----------------------------------------------------------------------------
def _short_uuid(n: int) -> str:
    return str(uuid.uuid4())[:n].upper()


def append_audit(db, user, action, entity_id, before=None, after=None, reason='', request_id='') -> None:
    def dump(obj):
        return '' if obj is None else json.dumps(obj, ensure_ascii=False, default=str)[:40000]
    db.audit.append([
        'AUD-' + _short_uuid(8),
        safe_text(actor_of(user) or 'SYSTEM'),
        safe_text(action),
        safe_text(entity_id),
        dump(before),
        dump(after),
        safe_text(reason or ''),
        db.now(),
        safe_text(request_id or ''),
    ])


def find_committed_by_request_id(db, request_id) -> dict | None:
    req = key_(request_id)
    if not req:
        return None

    def index():
        out = {}
        for r in db.tx.rows:
            if key_(r[20]) == TX_STATE.COMMITTED and key_(r[1]):
                out[key_(r[1])] = r
        return out
    r = db.memo('committed_requests', index).get(req)
    if not r:
        return None
    return {'transactionId': key_(r[0]), 'requestId': req, 'type': key_(r[2]),
            'equipmentId': key_(r[3]), 'quantity': nz(r[5])}


def commit_transaction(db, tx: dict, side_effect=None, rollback=None) -> dict:
    """Two-phase transaction writer (BR-04, BR-15, AT-21).

    1. Writes a PENDING row to StockTransactions.
    2. Runs side_effect(tx_id, now).
    3. Marks the row COMMITTED.
    If step 2/3 fails the side effect is rolled back and the row is marked FAILED.
    """
    tx_id = tx.get('transactionId') or ('TX-' + str(uuid.uuid4()).replace('-', '')[:12].upper())
    req_id = key_(tx.get('requestId')) or ('REQ-' + str(uuid.uuid4()))
    now = tx.get('timestamp') or db.now()

    row_idx = db.tx.last_row() + 1
    db.tx.write(row_idx, 1, [[
        tx_id,
        safe_text(req_id),
        safe_text(tx.get('type')),
        safe_text(tx.get('equipmentId')),
        safe_text(tx.get('assetId') or ''),
        nz(tx.get('quantity')),
        safe_text(tx.get('unit') or 'ชิ้น'),
        safe_text(tx.get('loanId') or ''),
        safe_text(tx.get('assignmentId') or ''),
        safe_text(tx.get('projectId') or ''),
        safe_text(tx.get('fromLocationId') or ''),
        safe_text(tx.get('toLocationId') or ''),
        safe_text(tx.get('fromBucket') or ''),
        safe_text(tx.get('toBucket') or ''),
        safe_text(tx.get('actorId') or 'SYSTEM'),
        safe_text(tx.get('personName') or ''),
        safe_text(tx.get('purpose') or ''),
        safe_text(tx.get('condition') or ''),
        safe_text(tx.get('note') or ''),
        now,
        TX_STATE.PENDING,
    ]])

    side_result = None
    try:
        if side_effect:
            side_result = side_effect(tx_id, now)
        db.tx.write_cell(row_idx, 21, TX_STATE.COMMITTED)
        return {'txId': tx_id, 'requestId': req_id, 'timestamp': now, 'sideResult': side_result}
    except Exception:
        try:
            if rollback:
                rollback(tx_id, side_result)
        except Exception:  # pragma: no cover
            log.exception('Rollback error')
        db.tx.write_cell(row_idx, 21, TX_STATE.FAILED)
        raise


def compute_ledger_state(db) -> dict:
    """Per-equipment buckets + returned quantities of loans/assignments, derived only
    from COMMITTED StockTransactions (single source of truth). Memoised per cache version."""
    def build():
        by_eq: dict[str, dict] = {}
        loan_returned: dict[str, int] = {}
        assign_returned: dict[str, int] = {}
        for r in db.tx.rows:
            if key_(r[20]) != TX_STATE.COMMITTED:
                continue
            eq_id = key_(r[3])
            if not eq_id:
                continue
            typ = key_(r[2])
            scaled = to_scaled(nz(r[5]))
            loan_id, assign_id = key_(r[7]), key_(r[8])
            from_b, to_b = key_(r[12]), key_(r[13])

            st = by_eq.get(eq_id)
            if st is None:
                st = by_eq[eq_id] = {'buckets': dict.fromkeys(BUCKETS, 0), 'opening': 0, 'received': 0,
                                     'issued': 0, 'adjusted': 0, 'disposed': 0, 'txCount': 0}
            st['txCount'] += 1
            if from_b in st['buckets']:
                st['buckets'][from_b] -= scaled
            if to_b in st['buckets']:
                st['buckets'][to_b] += scaled

            if typ == TX.OPENING:
                st['opening'] += scaled
            elif typ == TX.RECEIVE:
                st['received'] += scaled
            elif typ == TX.ISSUE:
                st['issued'] += scaled
            elif typ == TX.ADJUST:
                if to_b and not from_b:
                    st['adjusted'] += scaled
                elif from_b and not to_b:
                    st['adjusted'] -= scaled
            elif typ == TX.DISPOSE:
                st['disposed'] += scaled

            if typ == TX.RETURN and loan_id:
                loan_returned[loan_id] = loan_returned.get(loan_id, 0) + scaled
            if typ == TX.RETURN_PROJECT and assign_id:
                assign_returned[assign_id] = assign_returned.get(assign_id, 0) + scaled
        return {'byEq': by_eq, 'loanReturned': loan_returned, 'assignReturned': assign_returned}
    return db.memo('ledger', build)


def bucket_summary(ledger: dict, eq_id: str) -> dict:
    st = ledger['byEq'].get(eq_id)
    if not st:
        out = dict.fromkeys(BUCKETS, 0)
        out.update(totalBook=0, opening=0, received=0, issued=0, adjusted=0, disposed=0, hasLedger=False)
        return out
    b = st['buckets']
    out = {k: from_scaled(b[k]) for k in BUCKETS}
    out.update(
        totalBook=from_scaled(sum(b.values())),
        opening=from_scaled(st['opening']),
        received=from_scaled(st['received']),
        issued=from_scaled(st['issued']),
        adjusted=from_scaled(st['adjusted']),
        disposed=from_scaled(st['disposed']),
        hasLedger=st['txCount'] > 0,
    )
    return out


# ----------------------------------------------------------------------------
# Migration (v1 -> v2, idempotent) & reconciliation
# ----------------------------------------------------------------------------
def validate_legacy_data(db) -> dict:
    issues = []
    seen: set[str] = set()
    eq_qty: dict[str, float] = {}
    eq_sheet, hist_sheet = SHEETS['equipment'][0], SHEETS['history'][0]

    for idx, r in enumerate(db.e.rows):
        row_num = idx + 2
        eq_id = key_(r[0])
        if not eq_id:
            continue
        if eq_id in seen:
            issues.append({'severity': 'ERROR', 'sheet': eq_sheet, 'row': row_num, 'message': 'รหัสอุปกรณ์ซ้ำ: ' + eq_id})
        seen.add(eq_id)
        q = float('nan') if r[5] == '' else num(r[5])
        if q != q or q in (float('inf'), float('-inf')) or q < 0:
            issues.append({'severity': 'ERROR', 'sheet': eq_sheet, 'row': row_num,
                           'message': 'จำนวนอุปกรณ์ไม่ถูกต้อง (' + eq_id + '): ' + key_(r[5])})
        else:
            eq_qty[eq_id] = q

    active_by_eq: dict[str, float] = {}
    active_count = 0
    for idx, r in enumerate(db.h.rows):
        row_num = idx + 2
        tx_id, eq_id = key_(r[0]), key_(r[1])
        if not tx_id and not eq_id:
            continue
        if eq_id not in seen:
            issues.append({'severity': 'ERROR', 'sheet': hist_sheet, 'row': row_num,
                           'message': 'รายการยืม ' + tx_id + ' อ้างถึงอุปกรณ์ที่ไม่มีอยู่: ' + eq_id})
        if key_(r[5]) == ACTIVE:
            active_count += 1
            q = 1.0 if r[6] == '' else num(r[6])
            if q != q or q <= 0:
                issues.append({'severity': 'ERROR', 'sheet': hist_sheet, 'row': row_num,
                               'message': 'จำนวนยืมไม่ถูกต้อง: ' + tx_id})
            else:
                active_by_eq[eq_id] = active_by_eq.get(eq_id, 0) + q

    for eq_id, borrowed in active_by_eq.items():
        if eq_id in eq_qty and borrowed > eq_qty[eq_id]:
            issues.append({'severity': 'ERROR', 'sheet': hist_sheet, 'row': 0,
                           'message': f'ยอดยืมค้างเกินจำนวนทั้งหมดสำหรับ {eq_id} '
                                      f'(ยืม {key_(borrowed)} / มี {key_(eq_qty[eq_id])})'})

    return {'valid': not any(i['severity'] == 'ERROR' for i in issues), 'equipmentCount': len(seen),
            'activeLoanCount': active_count, 'issues': issues}


def resolve_category_by_legacy_name(cat_rows, legacy_type) -> dict | None:
    target = key_(legacy_type).lower()
    if not target:
        return None
    for r in cat_rows:
        name = key_(r[1]).lower()
        aliases = [s.strip().lower() for s in key_(r[3]).split(',') if s.strip()]
        if name == target or target in aliases:
            return {'id': key_(r[0]), 'name': key_(r[1])}
    return None


def seed_defaults(db, owner_email: str = '') -> None:
    """Idempotent equivalent of the seeding done by setup() in Code.gs."""
    if db.categories.last_row() < 2:
        db.categories.append_many([[c['id'], c['name'], True, c['aliases']] for c in DEFAULT_CATEGORIES])
    if db.locations.last_row() < 2:
        db.locations.append_many([[l['id'], l['name'], l['description'], True] for l in DEFAULT_LOCATIONS])
    if db.users.last_row() < 2 and owner_email:
        db.users.append(['USR001', owner_email.lower(), owner_email.split('@')[0], ROLES.SUPERADMIN, True])
    if db.prop('SCHEMA_VERSION') != SCHEMA_VERSION:
        db.set_prop('SCHEMA_VERSION', SCHEMA_VERSION)
    if not db.prop('UNITS_CONFIG'):
        db.set_prop('UNITS_CONFIG', json.dumps(DEFAULT_UNITS, ensure_ascii=False))


def setup(db, owner_email: str = '') -> dict:
    seed_defaults(db, owner_email)
    migrated = None
    # Auto-run the safe idempotent migration when legacy items exist without a ledger
    if db.e.last_row() > 1 and db.tx.last_row() < 2:
        migrated = migrate_to_v2(db, {'skipBackup': True})
    return {'ok': True, 'schemaVersion': SCHEMA_VERSION, 'migration': migrated}


def migrate_to_v2(db, options: dict | None = None) -> dict:
    opts = options or {}
    validation = validate_legacy_data(db)
    if not validation['valid']:
        return {'ok': False, 'migrated': False, 'validation': validation,
                'message': 'พบข้อมูลผิดปกติ กรุณาแก้ไขก่อน migrate'}

    backup_info = None
    if not opts.get('skipBackup'):
        try:
            backup_info = db.backend.backup('Pre-Migration-v2')
        except Exception as exc:
            backup_info = {'warning': 'ไม่สามารถสร้างสำเนาใน Drive: ' + str(exc)}

    seed_defaults(db)
    cat_rows = [list(r) for r in db.categories.rows]
    existing_cat_ids = {key_(r[0]) for r in cat_rows}
    first_loc = db.locations.rows[0] if db.locations.rows else None
    default_loc = (key_(first_loc[0]) if first_loc else '') or 'LOC001'

    # Existing committed RequestIDs for strict idempotency (AT-20)
    existing_req = {key_(r[1]) for r in db.tx.rows if key_(r[20]) == TX_STATE.COMMITTED}

    now = db.now()
    created_opening = updated_meta = 0
    for i, r in enumerate([list(x) for x in db.e.rows]):
        row_num = i + 2
        eq_id = key_(r[0])
        if not eq_id:
            continue
        legacy_type = key_(r[2])
        cat_id = key_(r[6])
        if not cat_id and legacy_type:
            matched = resolve_category_by_legacy_name(cat_rows, legacy_type)
            if matched:
                cat_id = matched['id']
            else:  # keep the legacy name as a new category so nothing is lost
                cat_id = next_id(existing_cat_ids, 'CAT', 3)
                existing_cat_ids.add(cat_id)
                new_cat = [cat_id, safe_text(legacy_type), True, safe_text(legacy_type)]
                db.categories.append(new_cat)
                cat_rows.append(new_cat)
        if not cat_id:
            cat_id = 'CAT009'

        # Fill v2 metadata columns only if empty (non-destructive)
        tracking = key_(r[7]) or TRACKING.BORROWABLE
        allow_borrow = (tracking != TRACKING.CONSUMABLE) if r[8] == '' else bool_(r[8], True)
        unit = key_(r[13]) or 'ชิ้น'
        unit_price = 0 if r[14] == '' else parse_price(r[14])
        min_stock = 0 if r[15] == '' else nz(r[15])
        loc_id = key_(r[16]) or default_loc
        condition = key_(r[17]) or 'พร้อมใช้งาน'
        is_active = True if r[19] == '' else bool_(r[19], True)
        version = nz(r[20]) or 1
        created_at = parse_date(r[21], db.tz) or now
        updated_at = parse_date(r[22], db.tz) or now

        if not key_(r[6]) or not key_(r[7]) or not key_(r[13]) or not r[20]:
            db.e.write(row_num, 7, [[
                cat_id, tracking, allow_borrow, r[9] or '', r[10] or '',
                r[11] or '', r[12] or '', unit, unit_price, min_stock,
                loc_id, condition, r[18] or '', is_active, version,
                created_at, updated_at,
            ]])
            updated_meta += 1

        # Idempotent OPENING ledger entry (BR-05, BR-06)
        open_req = 'MIG-OPEN-' + eq_id
        open_qty = 0 if r[5] == '' else nz(r[5])
        if open_req not in existing_req and open_qty > 0:
            commit_transaction(db, {
                'requestId': open_req, 'type': TX.OPENING, 'equipmentId': eq_id, 'quantity': open_qty,
                'unit': unit, 'toLocationId': loc_id, 'toBucket': 'AVAILABLE', 'actorId': 'MIGRATION',
                'condition': condition, 'note': 'ยอดเปิดคลังจากการ Migrate v1 -> v2', 'timestamp': created_at,
            })
            existing_req.add(open_req)
            created_opening += 1

    # BORROW ledger entries ONLY for currently ACTIVE legacy loans (returned loans are
    # never replayed, so the opening balance is not double counted)
    eq_units = {key_(r[0]): key_(r[13]) or 'ชิ้น' for r in db.e.rows if key_(r[0])}
    created_loans = 0
    for r in [list(x) for x in db.h.rows]:
        tx_id, eq_id = key_(r[0]), key_(r[1])
        if not tx_id or not eq_id or key_(r[5]) != ACTIVE:
            continue
        loan_req = 'MIG-LOAN-' + tx_id
        if loan_req in existing_req:
            continue
        commit_transaction(db, {
            'requestId': loan_req, 'type': TX.BORROW, 'equipmentId': eq_id,
            'quantity': 1 if r[6] == '' else nz(r[6]), 'unit': eq_units.get(eq_id, 'ชิ้น'), 'loanId': tx_id,
            'fromBucket': 'AVAILABLE', 'toBucket': 'BORROWED', 'actorId': 'MIGRATION',
            'personName': key_(r[2]), 'condition': key_(r[11]) or 'พร้อมใช้งาน',
            'note': 'ยอดยืมค้างจากการ Migrate v1 -> v2', 'timestamp': parse_date(r[3], db.tz) or now,
        })
        existing_req.add(loan_req)
        created_loans += 1

    db.set_prop('SCHEMA_VERSION', SCHEMA_VERSION)
    db.set_prop('MIGRATION_V2_DONE', db.now().isoformat(timespec='seconds'))
    reconciliation = reconcile_ledger(db, fix=True)

    return {'ok': True, 'migrated': True, 'schemaVersion': SCHEMA_VERSION, 'updatedEqMeta': updated_meta,
            'createdOpening': created_opening, 'createdActiveLoans': created_loans,
            'backup': backup_info, 'reconciliation': reconciliation}


def reconcile_ledger(db, fix: bool = False) -> dict:
    pending, failed = [], 0
    for idx, r in enumerate(db.tx.rows):
        state = key_(r[20])
        if state == TX_STATE.PENDING:
            pending.append(idx + 2)
        elif state == TX_STATE.FAILED:
            failed += 1
    if fix:
        for row in pending:
            db.tx.write_cell(row, 21, TX_STATE.FAILED)

    ledger = compute_ledger_state(db)
    negative = []
    status_synced = 0
    for idx, r in enumerate(db.e.rows):
        eq_id = key_(r[0])
        if not eq_id:
            continue
        summary = bucket_summary(ledger, eq_id)
        for b in BUCKETS:
            if summary[b] < 0:
                negative.append({'equipmentId': eq_id, 'bucket': b, 'value': summary[b]})
        # keep the legacy Status column (col 4) in sync with the real available quantity
        expected = AVAILABLE if summary['AVAILABLE'] > 0 else BORROWED
        if fix and key_(r[3]) != expected:
            db.e.write_cell(idx + 2, 4, expected)
            status_synced += 1

    return {'healthy': not pending and not negative, 'pendingDetected': len(pending),
            'pendingResolved': len(pending) if fix else 0, 'failedCount': failed,
            'negativeBuckets': negative, 'statusSynced': status_synced}
