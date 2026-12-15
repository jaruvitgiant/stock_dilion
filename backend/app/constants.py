"""EQUIPMENT HUB 2.0 — constants and Google Sheets schema (ported from Code.gs)."""

APP_VERSION = '2.1.0'
SCHEMA_VERSION = '2.0.0'
DEFAULT_TZ = 'Asia/Bangkok'
SCALE = 1000  # scaled integer arithmetic (up to 3 decimal places)

# Legacy status strings preserved for v1 compatibility
AVAILABLE = 'พร้อมให้ยืม'
BORROWED = 'ถูกยืม'
ACTIVE = 'ยืมอยู่'
RETURNED = 'คืนแล้ว'


class TRACKING:
    CONSUMABLE = 'Consumable'
    BORROWABLE = 'Borrowable'
    ASSET = 'Asset'
    ALL = ('Consumable', 'Borrowable', 'Asset')


BUCKETS = ('AVAILABLE', 'BORROWED', 'IN_USE', 'DAMAGED', 'REPAIR', 'LOST', 'RETIRED')

BUCKET_LABELS = {
    'AVAILABLE': 'พร้อมใช้งาน',
    'BORROWED': 'กำลังถูกยืม',
    'IN_USE': 'กำลังใช้งาน',
    'DAMAGED': 'ชำรุด',
    'REPAIR': 'ส่งซ่อม',
    'LOST': 'สูญหาย',
    'RETIRED': 'ยกเลิกการใช้งาน',
}


class TX:
    OPENING = 'OPENING'
    RECEIVE = 'RECEIVE'
    ISSUE = 'ISSUE'
    BORROW = 'BORROW'
    RETURN = 'RETURN'
    ASSIGN_PROJECT = 'ASSIGN_PROJECT'
    RETURN_PROJECT = 'RETURN_PROJECT'
    TRANSFER = 'TRANSFER'
    CONDITION_CHANGE = 'CONDITION_CHANGE'
    ADJUST = 'ADJUST'
    DISPOSE = 'DISPOSE'
    REVERSAL = 'REVERSAL'


class TX_STATE:
    PENDING = 'PENDING'
    COMMITTED = 'COMMITTED'
    FAILED = 'FAILED'


class ROLES:
    SUPERADMIN = 'SuperAdmin'      # everything an Admin can do + user accounts and the access mode
    ADMIN = 'Admin'
    STOREKEEPER = 'Storekeeper'
    USER = 'User'
    ALL = ('SuperAdmin', 'Admin', 'Storekeeper', 'User')
    STAFF = ('SuperAdmin', 'Admin', 'Storekeeper')


CONDITIONS = ['พร้อมใช้งาน', 'ชำรุด', 'ส่งซ่อม', 'สูญหาย', 'ยกเลิกการใช้งาน']

DEFAULT_CATEGORIES = [
    {'id': 'CAT001', 'name': 'ครุภัณฑ์', 'aliases': ''},
    {'id': 'CAT002', 'name': 'เครื่องมือช่าง', 'aliases': ''},
    {'id': 'CAT003', 'name': 'อุปกรณ์อิเล็กทรอนิกส์', 'aliases': 'Microcomputer,Electronics'},
    {'id': 'CAT004', 'name': 'ของใช้', 'aliases': ''},
    {'id': 'CAT005', 'name': 'วัสดุสิ้นเปลือง', 'aliases': ''},
    {'id': 'CAT006', 'name': 'อุปกรณ์ระบบไฟฟ้า', 'aliases': ''},
    {'id': 'CAT007', 'name': 'อุปกรณ์ระบบน้ำ', 'aliases': ''},
    {'id': 'CAT008', 'name': 'อุปกรณ์วิทยาศาสตร์', 'aliases': ''},
    {'id': 'CAT009', 'name': 'อื่น ๆ', 'aliases': 'อื่นๆ,Other'},
]

DEFAULT_UNITS = [
    {'name': 'ชิ้น', 'decimals': 0},
    {'name': 'ตัว', 'decimals': 0},
    {'name': 'เครื่อง', 'decimals': 0},
    {'name': 'ชุด', 'decimals': 0},
    {'name': 'เมตร', 'decimals': 3},
    {'name': 'ม้วน', 'decimals': 3},
    {'name': 'กรัม', 'decimals': 3},
]

DEFAULT_LOCATIONS = [
    {'id': 'LOC001', 'name': 'คลังกลาง', 'description': 'คลังจัดเก็บอุปกรณ์หลัก'},
]

AUTH_MODES = ('PUBLIC_ADMIN', 'PUBLIC_STOREKEEPER', 'OPEN_USER', 'EFFECTIVE_OWNER', 'STRICT')

# Logical sheet definitions: key -> (sheet title, headers).
# Legacy sheets keep the exact v1 prefix columns. "config" replaces Apps Script
# Script Properties (UNITS_CONFIG, AUTH_MODE, ...) so that everything lives in Sheets.
SHEETS = {
    'equipment': ('รายการอุปกรณ์', [
        'ID', 'Name', 'Type', 'Status', 'ImageURL', 'Quantity',  # v1 columns (1..6)
        'CategoryID', 'TrackingType', 'AllowBorrow', 'Description', 'Specification',
        'Brand', 'Model', 'Unit', 'UnitPrice', 'MinimumStock',
        'LocationID', 'Condition', 'Note', 'IsActive', 'Version',
        'CreatedAt', 'UpdatedAt',
    ]),
    'history': ('ประวัติการยืมคืน', [
        'TransactionID', 'EquipmentID', 'BorrowerName', 'BorrowDate', 'ReturnDate', 'Status', 'Quantity',  # v1 (1..7)
        'BorrowerID', 'DueDate', 'Purpose', 'LocationID', 'BeforeCondition',
    ]),
    'transactions': ('StockTransactions', [
        'TransactionID', 'RequestID', 'Type', 'EquipmentID', 'AssetID',
        'Quantity', 'Unit', 'LoanID', 'AssignmentID', 'ProjectID',
        'FromLocationID', 'ToLocationID', 'FromBucket', 'ToBucket',
        'ActorID', 'PersonName', 'Purpose', 'Condition', 'Note',
        'Timestamp', 'State',
    ]),
    'assets': ('AssetInstances', [
        'AssetID', 'EquipmentID', 'SerialNumber', 'Condition', 'LocationID',
        'IsActive', 'Note', 'CreatedAt', 'UpdatedAt',
    ]),
    'projects': ('Projects', [
        'ProjectID', 'Name', 'ResponsiblePerson', 'LocationID', 'Status',
        'Note', 'CreatedAt', 'UpdatedAt',
    ]),
    'assignments': ('ProjectAssignments', [
        'AssignmentID', 'ProjectID', 'EquipmentID', 'AssetID', 'Quantity',
        'ResponsiblePerson', 'LocationID', 'AssignedAt', 'ReturnedAt', 'Status', 'Note',
    ]),
    'categories': ('Categories', ['CategoryID', 'Name', 'IsActive', 'LegacyAliases']),
    'locations': ('Locations', ['LocationID', 'Name', 'Description', 'IsActive']),
    'users': ('Users', ['UserID', 'VerifiedEmail', 'DisplayName', 'Role', 'IsActive', 'Username', 'PasswordHash']),
    'audit': ('AuditLog', [
        'AuditID', 'ActorID', 'Action', 'EntityID', 'Before', 'After', 'Reason', 'Timestamp', 'RequestID',
    ]),
    'stockTakes': ('StockTakes', [
        'StockTakeID', 'EquipmentID', 'SystemQty', 'CountedQty', 'Variance',
        'Unit', 'Status', 'CountedBy', 'ApprovedBy', 'Reason',
        'Timestamp', 'ApprovedAt', 'AdjustmentTxID',
    ]),
    'config': ('Config', ['Key', 'Value']),
}

# 0-based column indexes holding date-time values (stored as real Sheets dates).
DATE_COLS = {
    'equipment': (21, 22),
    'history': (3, 4, 8),
    'transactions': (19,),
    'assets': (7, 8),
    'projects': (6, 7),
    'assignments': (7, 8),
    'audit': (7,),
    'stockTakes': (10, 11),
}

LEGACY_SHEETS = ('equipment', 'history')
