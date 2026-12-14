/**
 * EQUIPMENT HUB 2.0 — Google Apps Script Backend
 * ระบบบริหารจัดการคลังอุปกรณ์ วัสดุสิ้นเปลือง เครื่องมือ และครุภัณฑ์ประจำโครงการ
 * Schema Version: 2.0.0
 *
 * Architecture:
 *  1. Config & Constants
 *  2. Utilities (Scale Math, Validation, Sanitization, Dates, Locking)
 *  3. Schema & Database Access Layer
 *  4. Authentication & Authorization (RBAC)
 *  5. Audit Log & Two-Phase Ledger Engine
 *  6. Migration (v1 -> v2, Idempotent) & Reconciliation
 *  7. Business Services (Equipment, Assets, Stock, Borrow/Return, Projects, Condition, StockTake, Dashboard, MasterData)
 *  8. Image Storage Service (Private Drive)
 *  9. Public Apps Script RPC Endpoints & Web App Entry
 */

// ============================================================================
// 1. CONFIG & CONSTANTS
// ============================================================================

const APP_VERSION = '2.0.0';
const SCHEMA_VERSION = '2.0.0';
const DEFAULT_TZ = 'Asia/Bangkok';
const SCALE = 1000; // Scaled integer arithmetic (up to 3 decimal places)

// Legacy status strings preserved for v1 compatibility
const AVAILABLE = 'พร้อมให้ยืม';
const BORROWED = 'ถูกยืม';
const ACTIVE = 'ยืมอยู่';
const RETURNED = 'คืนแล้ว';

const TRACKING_TYPES = {
  CONSUMABLE: 'Consumable',
  BORROWABLE: 'Borrowable',
  ASSET: 'Asset'
};

const BUCKETS = {
  AVAILABLE: 'AVAILABLE',
  BORROWED: 'BORROWED',
  IN_USE: 'IN_USE',
  DAMAGED: 'DAMAGED',
  REPAIR: 'REPAIR',
  LOST: 'LOST',
  RETIRED: 'RETIRED'
};

const BUCKET_LABELS = {
  AVAILABLE: 'พร้อมใช้งาน',
  BORROWED: 'กำลังถูกยืม',
  IN_USE: 'กำลังใช้งาน',
  DAMAGED: 'ชำรุด',
  REPAIR: 'ส่งซ่อม',
  LOST: 'สูญหาย',
  RETIRED: 'ยกเลิกการใช้งาน'
};

const TX_TYPES = {
  OPENING: 'OPENING',
  RECEIVE: 'RECEIVE',
  ISSUE: 'ISSUE',
  BORROW: 'BORROW',
  RETURN: 'RETURN',
  ASSIGN_PROJECT: 'ASSIGN_PROJECT',
  RETURN_PROJECT: 'RETURN_PROJECT',
  TRANSFER: 'TRANSFER',
  CONDITION_CHANGE: 'CONDITION_CHANGE',
  ADJUST: 'ADJUST',
  DISPOSE: 'DISPOSE',
  REVERSAL: 'REVERSAL'
};

const TX_STATES = {
  PENDING: 'PENDING',
  COMMITTED: 'COMMITTED',
  FAILED: 'FAILED'
};

const ROLES = {
  ADMIN: 'Admin',
  STOREKEEPER: 'Storekeeper',
  USER: 'User'
};

const CONDITIONS = ['พร้อมใช้งาน', 'ชำรุด', 'ส่งซ่อม', 'สูญหาย', 'ยกเลิกการใช้งาน'];

const DEFAULT_CATEGORIES = [
  { id: 'CAT001', name: 'ครุภัณฑ์', aliases: '' },
  { id: 'CAT002', name: 'เครื่องมือช่าง', aliases: '' },
  { id: 'CAT003', name: 'อุปกรณ์อิเล็กทรอนิกส์', aliases: 'Microcomputer,Electronics' },
  { id: 'CAT004', name: 'ของใช้', aliases: '' },
  { id: 'CAT005', name: 'วัสดุสิ้นเปลือง', aliases: '' },
  { id: 'CAT006', name: 'อุปกรณ์ระบบไฟฟ้า', aliases: '' },
  { id: 'CAT007', name: 'อุปกรณ์ระบบน้ำ', aliases: '' },
  { id: 'CAT008', name: 'อุปกรณ์วิทยาศาสตร์', aliases: '' },
  { id: 'CAT009', name: 'อื่น ๆ', aliases: 'อื่นๆ,Other' }
];

const DEFAULT_UNITS = [
  { name: 'ชิ้น', decimals: 0 },
  { name: 'ตัว', decimals: 0 },
  { name: 'เครื่อง', decimals: 0 },
  { name: 'ชุด', decimals: 0 },
  { name: 'เมตร', decimals: 3 },
  { name: 'ม้วน', decimals: 3 },
  { name: 'กรัม', decimals: 3 }
];

const DEFAULT_LOCATIONS = [
  { id: 'LOC001', name: 'คลังกลาง', description: 'คลังจัดเก็บอุปกรณ์หลัก' }
];

// Logical Sheet definitions — Legacy sheets preserve exact v1 prefix columns!
const SHEETS = {
  equipment: [
    'รายการอุปกรณ์',
    [
      'ID', 'Name', 'Type', 'Status', 'ImageURL', 'Quantity', // v1 columns (1..6)
      'CategoryID', 'TrackingType', 'AllowBorrow', 'Description', 'Specification',
      'Brand', 'Model', 'Unit', 'UnitPrice', 'MinimumStock',
      'LocationID', 'Condition', 'Note', 'IsActive', 'Version',
      'CreatedAt', 'UpdatedAt'
    ]
  ],
  history: [
    'ประวัติการยืมคืน',
    [
      'TransactionID', 'EquipmentID', 'BorrowerName', 'BorrowDate', 'ReturnDate', 'Status', 'Quantity', // v1 columns (1..7)
      'BorrowerID', 'DueDate', 'Purpose', 'LocationID', 'BeforeCondition'
    ]
  ],
  transactions: [
    'StockTransactions',
    [
      'TransactionID', 'RequestID', 'Type', 'EquipmentID', 'AssetID',
      'Quantity', 'Unit', 'LoanID', 'AssignmentID', 'ProjectID',
      'FromLocationID', 'ToLocationID', 'FromBucket', 'ToBucket',
      'ActorID', 'PersonName', 'Purpose', 'Condition', 'Note',
      'Timestamp', 'State'
    ]
  ],
  assets: [
    'AssetInstances',
    [
      'AssetID', 'EquipmentID', 'SerialNumber', 'Condition', 'LocationID',
      'IsActive', 'Note', 'CreatedAt', 'UpdatedAt'
    ]
  ],
  projects: [
    'Projects',
    [
      'ProjectID', 'Name', 'ResponsiblePerson', 'LocationID', 'Status',
      'Note', 'CreatedAt', 'UpdatedAt'
    ]
  ],
  assignments: [
    'ProjectAssignments',
    [
      'AssignmentID', 'ProjectID', 'EquipmentID', 'AssetID', 'Quantity',
      'ResponsiblePerson', 'LocationID', 'AssignedAt', 'ReturnedAt', 'Status', 'Note'
    ]
  ],
  categories: [
    'Categories',
    ['CategoryID', 'Name', 'IsActive', 'LegacyAliases']
  ],
  locations: [
    'Locations',
    ['LocationID', 'Name', 'Description', 'IsActive']
  ],
  users: [
    'Users',
    ['UserID', 'VerifiedEmail', 'DisplayName', 'Role', 'IsActive']
  ],
  audit: [
    'AuditLog',
    ['AuditID', 'ActorID', 'Action', 'EntityID', 'Before', 'After', 'Reason', 'Timestamp', 'RequestID']
  ],
  stockTakes: [
    'StockTakes',
    [
      'StockTakeID', 'EquipmentID', 'SystemQty', 'CountedQty', 'Variance',
      'Unit', 'Status', 'CountedBy', 'ApprovedBy', 'Reason',
      'Timestamp', 'ApprovedAt', 'AdjustmentTxID'
    ]
  ]
};

// ============================================================================
// 2. UTILITIES (VALIDATION, SCALED MATH, SANITIZATION, DATES, LOCKING)
// ============================================================================

function key_(v) {
  return v === null || v === undefined ? '' : String(v).trim();
}

function safeText_(s) {
  const str = key_(s);
  if (!str) return '';
  return /^[=+\-@\t\r']/.test(str) ? "'" + str : str;
}

function bool_(v, fallback) {
  if (v === true || v === false) return v;
  if (v === '' || v === null || v === undefined) return !!fallback;
  const s = String(v).trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'yes') return true;
  if (s === 'false' || s === '0' || s === 'no') return false;
  return !!fallback;
}

function toScaled_(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error('จำนวนไม่ถูกต้อง');
  return Math.round(n * SCALE);
}

function fromScaled_(scaled) {
  return Math.round(scaled) / SCALE;
}

function roundMoney_(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function getUnitsConfig_() {
  const props = PropertiesService.getScriptProperties();
  const raw = props.getProperty('UNITS_CONFIG');
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length) return parsed;
    } catch (e) { /* fallback */ }
  }
  return DEFAULT_UNITS.slice();
}

function getUnitDecimals_(unitName, unitsList) {
  const list = unitsList || getUnitsConfig_();
  const found = list.find(u => u.name === unitName);
  return found ? Number(found.decimals || 0) : 0;
}

function parseQty_(v, unitName, options) {
  const opts = options || {};
  const allowZero = !!opts.allowZero;
  const decimals = opts.decimals !== undefined ? opts.decimals : getUnitDecimals_(unitName || 'ชิ้น');
  if (v === '' || v === null || v === undefined) {
    if (opts.defaultValue !== undefined) v = opts.defaultValue;
    else throw new Error('กรุณาระบุจำนวนที่ถูกต้อง');
  }
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error('จำนวนไม่ถูกต้อง');
  if (allowZero ? n < 0 : n <= 0) throw new Error(allowZero ? 'จำนวนต้องไม่ติดลบ' : 'จำนวนต้องมากกว่า 0');
  if (n > 1000000000) throw new Error('จำนวนเกินขีดจำกัดที่รองรับ');

  if (decimals === 0) {
    if (!Number.isInteger(n)) throw new Error('หน่วย "' + (unitName || 'ชิ้น') + '" ต้องเป็นจำนวนเต็มเท่านั้น');
    return n;
  }
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(n * factor) / factor;
  if (Math.abs(n - rounded) > 1e-9) {
    throw new Error('หน่วย "' + unitName + '" รองรับทศนิยมไม่เกิน ' + decimals + ' ตำแหน่ง');
  }
  return rounded;
}

// Legacy helper kept for backward compatibility
function qty_(v) {
  return parseQty_(v === '' ? 1 : v, 'ชิ้น', { decimals: 0 });
}

function parsePrice_(v) {
  if (v === '' || v === null || v === undefined) return 0;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error('ราคาต่อหน่วยต้องไม่ติดลบ');
  return roundMoney_(n);
}

function parseDate_(v) {
  if (!v) return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
}

function formatDate_(d, tz, pattern) {
  const dt = parseDate_(d);
  if (!dt) return '';
  return Utilities.formatDate(dt, tz || DEFAULT_TZ, pattern || 'dd/MM/yyyy HH:mm');
}

function toIso_(d) {
  const dt = parseDate_(d);
  return dt ? dt.toISOString() : '';
}

function formatDurationTh_(fromDate, toDate) {
  const start = parseDate_(fromDate);
  if (!start) return '';
  const end = parseDate_(toDate) || new Date();
  const diffMs = Math.max(0, end.getTime() - start.getTime());
  const totalMins = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMins / 1440);
  const hours = Math.floor((totalMins % 1440) / 60);
  const mins = totalMins % 60;
  if (days > 0) return days + ' วัน ' + hours + ' ชม.';
  if (hours > 0) return hours + ' ชม. ' + mins + ' นาที';
  return mins + ' นาที';
}

function locked_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function rows_(sh) {
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getDataRange().getValues().slice(1);
}

function nextId_(existingSet, prefix, padLen) {
  let maxNum = 0;
  const re = new RegExp('^' + prefix + '(\\d+)$');
  existingSet.forEach(id => {
    const m = re.exec(key_(id));
    if (m) {
      const num = parseInt(m[1], 10);
      if (num > maxNum) maxNum = num;
    }
  });
  let n = maxNum + 1;
  let candidate;
  do {
    candidate = prefix + String(n++).padStart(padLen || 3, '0');
  } while (existingSet.has(candidate));
  return candidate;
}

function sanitizeError_(err) {
  if (!err) return 'เกิดข้อผิดพลาดที่ไม่ทราบสาเหตุ';
  const msg = err.message || String(err);
  // Hide raw stack traces / internal Apps Script details
  if (/Exception:|TypeError:|ReferenceError:|SyntaxError:|RangeError:/.test(msg) && !/[ก-๙]/.test(msg)) {
    console.error(err);
    return 'เกิดข้อผิดพลาดภายในระบบ กรุณาลองใหม่หรือติดต่อผู้ดูแลระบบ';
  }
  return msg;
}

function wrapRpc_(fn) {
  try {
    return fn();
  } catch (err) {
    throw new Error(sanitizeError_(err));
  }
}

// ============================================================================
// 3. SCHEMA & DATABASE ACCESS LAYER
// ============================================================================

function ensureSheetHeaders_(ss, spec, headerBg) {
  const [name, headers] = spec;
  const sh = ss.getSheetByName(name) || ss.insertSheet(name);
  const lastRow = sh.getLastRow();
  const lastCol = sh.getLastColumn();

  if (lastRow === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  } else {
    const current = sh.getRange(1, 1, 1, Math.max(lastCol, 1)).getDisplayValues()[0].map(key_);
    // Legacy v1 compatibility for equipment (5 or 6 cols) and history (6 or 7 cols)
    const isExactMatch = current.length >= headers.length &&
      headers.every((h, idx) => current[idx] === h);
    if (!isExactMatch) {
      // Check if existing non-empty headers match a strict prefix of target headers
      const nonEmptyLen = current.filter(Boolean).length;
      const prefixMatches = nonEmptyLen > 0 &&
        nonEmptyLen <= headers.length &&
        headers.slice(0, nonEmptyLen).every((h, idx) => current[idx] === h);

      if (!prefixMatches) {
        throw new Error('หัวคอลัมน์ไม่ถูกต้อง: ' + name + ' (พบ ' + current.slice(0, 8).join(', ') + ')');
      }
      // Non-destructively append missing columns
      if (nonEmptyLen < headers.length) {
        sh.getRange(1, nonEmptyLen + 1, 1, headers.length - nonEmptyLen)
          .setValues([headers.slice(nonEmptyLen)]);
      }
    }
  }

  sh.setFrozenRows(1);
  sh.getRange(1, 1, 1, headers.length)
    .setBackground(headerBg || '#5b2d90')
    .setFontColor('#ffffff')
    .setFontWeight('bold');
  sh.getRange('A:A').setNumberFormat('@');
  return sh;
}

/**
 * Legacy v1 sheets often carry strict Data Validation rules (e.g. a dropdown limited to
 * "พร้อมให้ยืม, ถูกยืม") on columns that v2 now uses for other values (Type, Status, ...).
 * Such rules make Sheets reject v2 writes ("ละเมิดกฎการตรวจสอบข้อมูล"). All values are
 * validated server-side in this script, so sheet-level rules are removed.
 */
function clearSheetValidations_(sh) {
  try {
    if (!sh || typeof sh.getMaxRows !== 'function') return false;
    sh.getRange(1, 1, sh.getMaxRows(), sh.getMaxColumns()).clearDataValidations();
    return true;
  } catch (e) {
    console.error('clearSheetValidations_ failed:', e);
    return false;
  }
}

function clearLegacyValidations_(sheets) {
  const okE = clearSheetValidations_(sheets.equipment);
  const okH = clearSheetValidations_(sheets.history);
  return okE && okH;
}

function validateHeaders_(sh, headers) {
  if (!sh) throw new Error('ไม่พบชีตฐานข้อมูล กรุณารัน setup ก่อนใช้งาน');
  const lastCol = sh.getLastColumn();
  if (lastCol < headers.length) {
    throw new Error('หัวคอลัมน์ไม่ครบถ้วนในชีต ' + sh.getName() + ' กรุณารัน setup() เพื่ออัปเกรดโครงสร้าง');
  }
  const actual = sh.getRange(1, 1, 1, headers.length).getDisplayValues()[0].map(key_);
  if (actual.join('|') !== headers.join('|')) {
    throw new Error('หัวคอลัมน์ไม่ถูกต้อง: ' + sh.getName());
  }
}

function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('กรุณาเปิด Apps Script จาก Google Sheets');

  try {
    ss.setSpreadsheetTimeZone(DEFAULT_TZ);
  } catch (e) { /* ignore if timezone not supported in mock */ }

  const created = {};
  Object.keys(SHEETS).forEach(k => {
    const sh = ensureSheetHeaders_(ss, SHEETS[k], k === 'equipment' || k === 'history' ? '#833ab4' : '#3d2c5e');
    created[k] = sh;
  });

  // Remove stale v1 Data Validation rules that would reject v2 writes
  const validationsCleared = clearLegacyValidations_(created);

  // Format legacy columns safely
  created.history.getRange('B:C').setNumberFormat('@');
  created.history.getRange('D:E').setNumberFormat('dd/MM/yyyy HH:mm');
  created.history.getRange('I:I').setNumberFormat('dd/MM/yyyy HH:mm');

  // Seed default 9 standard Categories if empty
  if (created.categories.getLastRow() < 2) {
    const catRows = DEFAULT_CATEGORIES.map(c => [c.id, c.name, true, c.aliases]);
    created.categories.getRange(2, 1, catRows.length, 4).setValues(catRows);
  }

  // Seed default Location if empty
  if (created.locations.getLastRow() < 2) {
    const locRows = DEFAULT_LOCATIONS.map(l => [l.id, l.name, l.description, true]);
    created.locations.getRange(2, 1, locRows.length, 4).setValues(locRows);
  }

  // Seed initial Admin user if Users sheet is empty and email is available
  if (created.users.getLastRow() < 2) {
    let ownerEmail = '';
    try { ownerEmail = key_(Session.getActiveUser().getEmail()) || key_(Session.getEffectiveUser().getEmail()); } catch (e) {}
    if (ownerEmail) {
      created.users.getRange(2, 1, 1, 5).setValues([['USR001', ownerEmail.toLowerCase(), ownerEmail.split('@')[0], ROLES.ADMIN, true]]);
    }
  }

  const props = PropertiesService.getScriptProperties();
  props.setProperty('SPREADSHEET_ID', ss.getId());
  props.setProperty('SCHEMA_VERSION', SCHEMA_VERSION);
  if (validationsCleared) props.setProperty('LEGACY_VALIDATION_CLEARED', SCHEMA_VERSION);
  if (!props.getProperty('UNITS_CONFIG')) {
    props.setProperty('UNITS_CONFIG', JSON.stringify(DEFAULT_UNITS));
  }

  // Auto-link existing 'Equipment Hub Images' folder in Drive if IMAGE_FOLDER_ID is missing (e.g. copied Sheet)
  // Also ensures DriveApp scope is authorized when setup() is executed.
  try {
    if (!props.getProperty('IMAGE_FOLDER_ID') && typeof DriveApp.getFoldersByName === 'function') {
      const folders = DriveApp.getFoldersByName('Equipment Hub Images');
      if (folders.hasNext()) {
        props.setProperty('IMAGE_FOLDER_ID', folders.next().getId());
      }
    }
  } catch (e) { /* ignore if Drive not available in mock */ }

  // Auto-run safe idempotent migration if legacy items exist and migration has not yet completed
  if (created.equipment.getLastRow() > 1 && created.transactions.getLastRow() < 2) {
    migrateToV2Internal_(ss, { skipBackup: true });
  }

  SpreadsheetApp.flush();
  return { ok: true, schemaVersion: SCHEMA_VERSION, spreadsheetId: ss.getId() };
}

function db_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('SPREADSHEET_ID');
  if (!id) throw new Error('กรุณารัน setup ก่อนใช้งาน');
  const ss = SpreadsheetApp.openById(id);

  const sheets = {};
  Object.keys(SHEETS).forEach(k => {
    const sh = ss.getSheetByName(SHEETS[k][0]);
    validateHeaders_(sh, SHEETS[k][1]);
    sheets[k] = sh;
  });

  // One-time self-heal (no need to re-run setup): drop stale v1 Data Validation rules
  if (props.getProperty('LEGACY_VALIDATION_CLEARED') !== SCHEMA_VERSION) {
    if (clearLegacyValidations_(sheets)) {
      props.setProperty('LEGACY_VALIDATION_CLEARED', SCHEMA_VERSION);
    }
  }

  return {
    ss: ss,
    e: sheets.equipment,
    h: sheets.history,
    tx: sheets.transactions,
    assets: sheets.assets,
    projects: sheets.projects,
    assignments: sheets.assignments,
    categories: sheets.categories,
    locations: sheets.locations,
    users: sheets.users,
    audit: sheets.audit,
    stockTakes: sheets.stockTakes,
    tz: ss.getSpreadsheetTimeZone() || DEFAULT_TZ
  };
}

// ============================================================================
// 4. AUTHENTICATION & AUTHORIZATION (RBAC - PR-01, PR-02)
// ============================================================================

const DEFAULT_AUTH_MODE = 'PUBLIC_ADMIN';
const AUTH_MODES = ['PUBLIC_ADMIN', 'PUBLIC_STOREKEEPER', 'OPEN_USER', 'EFFECTIVE_OWNER', 'STRICT'];

function getAuthMode_() {
  const raw = key_(PropertiesService.getScriptProperties().getProperty('AUTH_MODE'));
  return AUTH_MODES.includes(raw) ? raw : DEFAULT_AUTH_MODE;
}

function getCurrentUser_(db) {
  const authMode = getAuthMode_();

  let activeEmail = '';
  let effectiveEmail = '';
  try { activeEmail = key_(Session.getActiveUser().getEmail()).toLowerCase(); } catch (e) {}
  try { effectiveEmail = key_(Session.getEffectiveUser().getEmail()).toLowerCase(); } catch (e) {}

  const userRows = rows_(db.users).filter(r => key_(r[0]));
  const activeUsers = userRows.filter(r => bool_(r[4], true));

  // 1. If Google provides a verified active email and it matches an active row in Users, use their configured role
  if (activeEmail) {
    const match = activeUsers.find(r => key_(r[1]).toLowerCase() === activeEmail);
    if (match) {
      return {
        userId: key_(match[0]),
        email: key_(match[1]).toLowerCase(),
        displayName: key_(match[2]) || activeEmail,
        role: key_(match[3]) || ROLES.USER,
        isActive: true,
        isLinkUser: false
      };
    }
    // Bootstrap: if no users registered yet and caller is the script owner
    if (activeUsers.length === 0 && effectiveEmail && activeEmail === effectiveEmail) {
      return {
        userId: 'USR001',
        email: activeEmail,
        displayName: activeEmail.split('@')[0],
        role: ROLES.ADMIN,
        isActive: true,
        isLinkUser: false
      };
    }
  }

  // 2. Anyone-with-the-link modes (default: PUBLIC_ADMIN so everyone with the link can use the app immediately)
  if (authMode === 'PUBLIC_ADMIN' || authMode === 'PUBLIC_STOREKEEPER' || authMode === 'OPEN_USER') {
    const linkRole = authMode === 'PUBLIC_ADMIN'
      ? ROLES.ADMIN
      : (authMode === 'PUBLIC_STOREKEEPER' ? ROLES.STOREKEEPER : ROLES.USER);
    return {
      userId: activeEmail || 'LINK_USER',
      email: activeEmail || '',
      displayName: activeEmail ? activeEmail.split('@')[0] : 'ผู้ใช้งานผ่านลิงก์',
      role: linkRole,
      isActive: true,
      isLinkUser: !activeEmail
    };
  }

  // 3. Single-owner fallback mode
  if (authMode === 'EFFECTIVE_OWNER' && effectiveEmail) {
    const ownerMatch = activeUsers.find(r => key_(r[1]).toLowerCase() === effectiveEmail);
    if (ownerMatch) {
      return {
        userId: key_(ownerMatch[0]),
        email: key_(ownerMatch[1]).toLowerCase(),
        displayName: key_(ownerMatch[2]) || effectiveEmail,
        role: key_(ownerMatch[3]) || ROLES.ADMIN,
        isActive: true,
        isLinkUser: false
      };
    }
    return {
      userId: 'OWNER',
      email: effectiveEmail,
      displayName: effectiveEmail.split('@')[0],
      role: ROLES.ADMIN,
      isActive: true,
      isLinkUser: false
    };
  }

  // 4. STRICT mode: reject unauthenticated or unregistered users
  throw new Error('ไม่สามารถยืนยันตัวตนหรือไม่มีสิทธิ์เข้าใช้งานระบบ กรุณาติดต่อผู้ดูแลระบบ');
}

function getPermissions_(role) {
  const isAdmin = role === ROLES.ADMIN;
  const isStore = role === ROLES.STOREKEEPER;
  const isStaff = isAdmin || isStore;
  return {
    role: role,
    canView: true,
    canBorrowReturn: true,
    canIssue: true,
    canManageEquipment: isStaff,
    canReceiveStock: isStaff,
    canManageProjects: isStaff,
    canChangeCondition: isStaff,
    canStockTake: isStaff,
    canApproveAdjust: isAdmin,
    canAdjustStock: isAdmin,
    canDisposeOrDelete: isAdmin,
    canReverseTx: isAdmin,
    canViewAllHistory: isStaff,
    canViewAuditLog: isStaff,
    canManageMasterData: isStaff,
    canManageUsers: isAdmin,
    canBackupRestore: isAdmin
  };
}

function requireRole_(user, allowedRoles, actionLabel) {
  if (!user || !allowedRoles.includes(user.role)) {
    throw new Error('ไม่มีสิทธิ์ดำเนินการ' + (actionLabel ? ' (' + actionLabel + ')' : '') + ' ต้องใช้สิทธิ์: ' + allowedRoles.join(' หรือ '));
  }
}

// ============================================================================
// 5. AUDIT LOG & TWO-PHASE LEDGER ENGINE
// ============================================================================

function appendAudit_(db, user, action, entityId, beforeObj, afterObj, reason, requestId) {
  const row = db.audit.getLastRow() + 1;
  const beforeStr = beforeObj !== undefined && beforeObj !== null ? JSON.stringify(beforeObj).slice(0, 40000) : '';
  const afterStr = afterObj !== undefined && afterObj !== null ? JSON.stringify(afterObj).slice(0, 40000) : '';
  db.audit.getRange(row, 1, 1, 9).setValues([[
    'AUD-' + Utilities.getUuid().slice(0, 8).toUpperCase(),
    safeText_(user ? (user.email || user.userId) : 'SYSTEM'),
    safeText_(action),
    safeText_(entityId),
    beforeStr,
    afterStr,
    safeText_(reason || ''),
    new Date(),
    safeText_(requestId || '')
  ]]);
}

function findCommittedByRequestId_(db, requestId) {
  const req = key_(requestId);
  if (!req) return null;
  const txRows = rows_(db.tx);
  for (let i = txRows.length - 1; i >= 0; i--) {
    if (key_(txRows[i][1]) === req && key_(txRows[i][20]) === TX_STATES.COMMITTED) {
      return {
        transactionId: key_(txRows[i][0]),
        requestId: req,
        type: key_(txRows[i][2]),
        equipmentId: key_(txRows[i][3]),
        quantity: Number(txRows[i][5] || 0)
      };
    }
  }
  return null;
}

/**
 * Two-phase transaction writer for Google Sheets (BR-04, BR-15, AT-21).
 * 1. Writes PENDING row to StockTransactions.
 * 2. Executes sideEffectFn(txId, txRow).
 * 3. Marks transaction COMMITTED and flushes.
 * If step 2 or 3 fails, rolls back sideEffect (via rollbackFn) and marks transaction FAILED.
 */
function commitTransaction_(db, txData, sideEffectFn, rollbackFn) {
  const txId = txData.transactionId || ('TX-' + Utilities.getUuid().slice(0, 12).toUpperCase());
  const reqId = key_(txData.requestId) || ('REQ-' + Utilities.getUuid());
  const now = txData.timestamp instanceof Date ? txData.timestamp : new Date();

  const rowIdx = db.tx.getLastRow() + 1;
  const rowValues = [
    txId,
    safeText_(reqId),
    safeText_(txData.type),
    safeText_(txData.equipmentId),
    safeText_(txData.assetId || ''),
    Number(txData.quantity || 0),
    safeText_(txData.unit || 'ชิ้น'),
    safeText_(txData.loanId || ''),
    safeText_(txData.assignmentId || ''),
    safeText_(txData.projectId || ''),
    safeText_(txData.fromLocationId || ''),
    safeText_(txData.toLocationId || ''),
    safeText_(txData.fromBucket || ''),
    safeText_(txData.toBucket || ''),
    safeText_(txData.actorId || 'SYSTEM'),
    safeText_(txData.personName || ''),
    safeText_(txData.purpose || ''),
    safeText_(txData.condition || ''),
    safeText_(txData.note || ''),
    now,
    TX_STATES.PENDING
  ];

  db.tx.getRange(rowIdx, 1, 1, 21).setValues([rowValues]);

  let sideResult;
  try {
    if (sideEffectFn) {
      sideResult = sideEffectFn(txId, now);
    }
    db.tx.getRange(rowIdx, 21).setValue(TX_STATES.COMMITTED);
    SpreadsheetApp.flush();
    return { txId: txId, requestId: reqId, timestamp: now, sideResult: sideResult };
  } catch (err) {
    try {
      if (rollbackFn) rollbackFn(txId, sideResult);
    } catch (rbErr) {
      console.error('Rollback error:', rbErr);
    }
    try {
      db.tx.getRange(rowIdx, 21).setValue(TX_STATES.FAILED);
      SpreadsheetApp.flush();
    } catch (markErr) {
      console.error('Failed to mark tx FAILED:', markErr);
    }
    throw err;
  }
}

/**
 * Computes exact per-equipment buckets, loan returned quantities, and assignment returned quantities
 * exclusively from COMMITTED StockTransactions (Single Source of Truth per Section 7).
 */
function computeLedgerState_(db) {
  const txRows = rows_(db.tx);
  const byEq = {}; // eqId -> { buckets (scaled), received, issued, opening, adjusted, disposed }
  const loanReturned = {}; // loanId -> scaled qty returned
  const assignReturned = {}; // assignmentId -> scaled qty returned

  function ensureEq(eqId) {
    if (!byEq[eqId]) {
      byEq[eqId] = {
        buckets: {
          AVAILABLE: 0,
          BORROWED: 0,
          IN_USE: 0,
          DAMAGED: 0,
          REPAIR: 0,
          LOST: 0,
          RETIRED: 0
        },
        opening: 0,
        received: 0,
        issued: 0,
        adjusted: 0,
        disposed: 0,
        txCount: 0
      };
    }
    return byEq[eqId];
  }

  for (let i = 0; i < txRows.length; i++) {
    const r = txRows[i];
    if (key_(r[20]) !== TX_STATES.COMMITTED) continue;

    const type = key_(r[2]);
    const eqId = key_(r[3]);
    if (!eqId) continue;

    const scaledQty = toScaled_(Number(r[5] || 0));
    const loanId = key_(r[7]);
    const assignId = key_(r[8]);
    const fromBucket = key_(r[12]);
    const toBucket = key_(r[13]);

    const state = ensureEq(eqId);
    state.txCount++;

    if (fromBucket && state.buckets[fromBucket] !== undefined) {
      state.buckets[fromBucket] -= scaledQty;
    }
    if (toBucket && state.buckets[toBucket] !== undefined) {
      state.buckets[toBucket] += scaledQty;
    }

    if (type === TX_TYPES.OPENING) state.opening += scaledQty;
    else if (type === TX_TYPES.RECEIVE) state.received += scaledQty;
    else if (type === TX_TYPES.ISSUE) state.issued += scaledQty;
    else if (type === TX_TYPES.ADJUST) {
      if (toBucket && !fromBucket) state.adjusted += scaledQty;
      else if (fromBucket && !toBucket) state.adjusted -= scaledQty;
    } else if (type === TX_TYPES.DISPOSE) state.disposed += scaledQty;

    if (type === TX_TYPES.RETURN && loanId) {
      loanReturned[loanId] = (loanReturned[loanId] || 0) + scaledQty;
    }
    if (type === TX_TYPES.RETURN_PROJECT && assignId) {
      assignReturned[assignId] = (assignReturned[assignId] || 0) + scaledQty;
    }
  }

  return { byEq: byEq, loanReturned: loanReturned, assignReturned: assignReturned };
}

function getBucketSummary_(ledgerState, eqId) {
  const st = ledgerState.byEq[eqId];
  if (!st) {
    return {
      AVAILABLE: 0, BORROWED: 0, IN_USE: 0, DAMAGED: 0, REPAIR: 0, LOST: 0, RETIRED: 0,
      totalBook: 0, opening: 0, received: 0, issued: 0, adjusted: 0, disposed: 0, hasLedger: false
    };
  }
  const b = st.buckets;
  const totalScaled = b.AVAILABLE + b.BORROWED + b.IN_USE + b.DAMAGED + b.REPAIR + b.LOST + b.RETIRED;
  return {
    AVAILABLE: fromScaled_(b.AVAILABLE),
    BORROWED: fromScaled_(b.BORROWED),
    IN_USE: fromScaled_(b.IN_USE),
    DAMAGED: fromScaled_(b.DAMAGED),
    REPAIR: fromScaled_(b.REPAIR),
    LOST: fromScaled_(b.LOST),
    RETIRED: fromScaled_(b.RETIRED),
    totalBook: fromScaled_(totalScaled),
    opening: fromScaled_(st.opening),
    received: fromScaled_(st.received),
    issued: fromScaled_(st.issued),
    adjusted: fromScaled_(st.adjusted),
    disposed: fromScaled_(st.disposed),
    hasLedger: st.txCount > 0
  };
}

// ============================================================================
// 6. MIGRATION (v1 -> v2, IDEMPOTENT) & RECONCILIATION
// ============================================================================

function validateLegacyDataInternal_(db) {
  const issues = [];
  const eqRows = rows_(db.e);
  const histRows = rows_(db.h);
  const seenIds = new Set();
  const eqQtyMap = {};

  eqRows.forEach((r, idx) => {
    const rowNum = idx + 2;
    const id = key_(r[0]);
    if (!id) return;
    if (seenIds.has(id)) {
      issues.push({ severity: 'ERROR', sheet: SHEETS.equipment[0], row: rowNum, message: 'รหัสอุปกรณ์ซ้ำ: ' + id });
    }
    seenIds.add(id);
    const q = Number(r[5] === '' ? NaN : r[5]);
    if (!Number.isFinite(q) || q < 0) {
      issues.push({ severity: 'ERROR', sheet: SHEETS.equipment[0], row: rowNum, message: 'จำนวนอุปกรณ์ไม่ถูกต้อง (' + id + '): ' + r[5] });
    } else {
      eqQtyMap[id] = q;
    }
  });

  const activeBorrowByEq = {};
  histRows.forEach((r, idx) => {
    const rowNum = idx + 2;
    const txId = key_(r[0]);
    const eqId = key_(r[1]);
    if (!txId && !eqId) return;
    if (!seenIds.has(eqId)) {
      issues.push({ severity: 'ERROR', sheet: SHEETS.history[0], row: rowNum, message: 'รายการยืม ' + txId + ' อ้างถึงอุปกรณ์ที่ไม่มีอยู่: ' + eqId });
    }
    if (key_(r[5]) === ACTIVE) {
      const q = Number(r[6] === '' ? 1 : r[6]);
      if (!Number.isFinite(q) || q <= 0) {
        issues.push({ severity: 'ERROR', sheet: SHEETS.history[0], row: rowNum, message: 'จำนวนยืมไม่ถูกต้อง: ' + txId });
      } else {
        activeBorrowByEq[eqId] = (activeBorrowByEq[eqId] || 0) + q;
      }
    }
  });

  Object.keys(activeBorrowByEq).forEach(eqId => {
    if (eqQtyMap[eqId] !== undefined && activeBorrowByEq[eqId] > eqQtyMap[eqId]) {
      issues.push({
        severity: 'ERROR',
        sheet: SHEETS.history[0],
        row: 0,
        message: 'ยอดยืมค้างเกินจำนวนทั้งหมดสำหรับ ' + eqId + ' (ยืม ' + activeBorrowByEq[eqId] + ' / มี ' + eqQtyMap[eqId] + ')'
      });
    }
  });

  return {
    valid: issues.filter(x => x.severity === 'ERROR').length === 0,
    equipmentCount: seenIds.size,
    activeLoanCount: histRows.filter(r => key_(r[5]) === ACTIVE).length,
    issues: issues
  };
}

function resolveCategoryByLegacyName_(catRows, legacyType) {
  const target = key_(legacyType).toLowerCase();
  if (!target) return null;
  for (let i = 0; i < catRows.length; i++) {
    const name = key_(catRows[i][1]).toLowerCase();
    const aliases = key_(catRows[i][3]).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (name === target || aliases.includes(target)) {
      return { id: key_(catRows[i][0]), name: key_(catRows[i][1]) };
    }
  }
  return null;
}

function migrateToV2Internal_(ss, options) {
  const opts = options || {};
  // Ensure all sheets and columns exist first
  Object.keys(SHEETS).forEach(k => ensureSheetHeaders_(ss, SHEETS[k], k === 'equipment' || k === 'history' ? '#833ab4' : '#3d2c5e'));

  const props = PropertiesService.getScriptProperties();
  props.setProperty('SPREADSHEET_ID', ss.getId());

  const db = db_();
  const validation = validateLegacyDataInternal_(db);
  if (!validation.valid) {
    return { ok: false, migrated: false, validation: validation, message: 'พบข้อมูลผิดปกติ กรุณาแก้ไขก่อน migrate' };
  }

  let backupInfo = null;
  if (!opts.skipBackup) {
    try {
      backupInfo = createSpreadsheetBackup_(ss, 'Pre-Migration-v2');
    } catch (e) {
      backupInfo = { warning: 'ไม่สามารถสร้างสำเนาใน Drive: ' + e.message };
    }
  }

  // Ensure default categories & locations exist
  if (db.categories.getLastRow() < 2) {
    db.categories.getRange(2, 1, DEFAULT_CATEGORIES.length, 4)
      .setValues(DEFAULT_CATEGORIES.map(c => [c.id, c.name, true, c.aliases]));
  }
  if (db.locations.getLastRow() < 2) {
    db.locations.getRange(2, 1, DEFAULT_LOCATIONS.length, 4)
      .setValues(DEFAULT_LOCATIONS.map(l => [l.id, l.name, l.description, true]));
  }

  const catRows = rows_(db.categories);
  const existingCatIds = new Set(catRows.map(r => key_(r[0])));
  const defaultLocId = key_(rows_(db.locations)[0] && rows_(db.locations)[0][0]) || 'LOC001';

  // Existing committed RequestIDs for strict idempotency (AT-20)
  const existingReqIds = new Set(
    rows_(db.tx).filter(r => key_(r[20]) === TX_STATES.COMMITTED).map(r => key_(r[1]))
  );

  const now = new Date();
  const eqRows = rows_(db.e);
  let createdOpening = 0;
  let updatedEqMeta = 0;

  for (let i = 0; i < eqRows.length; i++) {
    const r = eqRows[i];
    const rowNum = i + 2;
    const eqId = key_(r[0]);
    if (!eqId) continue;

    const legacyType = key_(r[2]);
    let catId = key_(r[6]);
    if (!catId && legacyType) {
      const matched = resolveCategoryByLegacyName_(catRows, legacyType);
      if (matched) {
        catId = matched.id;
      } else {
        // Create category preserving legacy name so nothing is lost
        catId = nextId_(existingCatIds, 'CAT', 3);
        existingCatIds.add(catId);
        const newCatRow = [catId, safeText_(legacyType), true, safeText_(legacyType)];
        db.categories.getRange(db.categories.getLastRow() + 1, 1, 1, 4).setValues([newCatRow]);
        catRows.push(newCatRow);
      }
    }
    if (!catId) catId = 'CAT009';

    // Fill v2 metadata columns only if empty (non-destructive)
    const trackingType = key_(r[7]) || TRACKING_TYPES.BORROWABLE;
    const allowBorrow = r[8] === '' ? (trackingType !== TRACKING_TYPES.CONSUMABLE) : bool_(r[8], true);
    const unit = key_(r[13]) || 'ชิ้น';
    const unitPrice = r[14] === '' ? 0 : parsePrice_(r[14]);
    const minStock = r[15] === '' ? 0 : Number(r[15]);
    const locId = key_(r[16]) || defaultLocId;
    const condition = key_(r[17]) || 'พร้อมใช้งาน';
    const isActive = r[19] === '' ? true : bool_(r[19], true);
    const version = Number(r[20]) || 1;
    const createdAt = parseDate_(r[21]) || now;
    const updatedAt = parseDate_(r[22]) || now;

    if (!key_(r[6]) || !key_(r[7]) || !key_(r[13]) || !r[20]) {
      db.e.getRange(rowNum, 7, 1, 17).setValues([[
        catId, trackingType, allowBorrow, r[9] || '', r[10] || '',
        r[11] || '', r[12] || '', unit, unitPrice, minStock,
        locId, condition, r[18] || '', isActive, version,
        createdAt, updatedAt
      ]]);
      updatedEqMeta++;
    }

    // Create idempotent OPENING ledger entry (BR-05, BR-06, Section 10.6)
    const openReqId = 'MIG-OPEN-' + eqId;
    const openQty = Number(r[5] === '' ? 0 : r[5]);
    if (!existingReqIds.has(openReqId) && openQty > 0) {
      commitTransaction_(db, {
        requestId: openReqId,
        type: TX_TYPES.OPENING,
        equipmentId: eqId,
        quantity: openQty,
        unit: unit,
        toLocationId: locId,
        toBucket: BUCKETS.AVAILABLE,
        actorId: 'MIGRATION',
        condition: condition,
        note: 'ยอดเปิดคลังจากการ Migrate v1 -> v2',
        timestamp: createdAt
      });
      existingReqIds.add(openReqId);
      createdOpening++;
    }
  }

  // Create idempotent BORROW ledger entries ONLY for currently ACTIVE legacy loans
  // (Never replay already-returned legacy loans so opening balance isn't double-counted!)
  const histRows = rows_(db.h);
  let createdActiveLoans = 0;
  const eqUnitMap = {};
  rows_(db.e).forEach(r => { if (key_(r[0])) eqUnitMap[key_(r[0])] = key_(r[13]) || 'ชิ้น'; });

  for (let i = 0; i < histRows.length; i++) {
    const r = histRows[i];
    const txId = key_(r[0]);
    const eqId = key_(r[1]);
    if (!txId || !eqId || key_(r[5]) !== ACTIVE) continue;

    const loanReqId = 'MIG-LOAN-' + txId;
    if (existingReqIds.has(loanReqId)) continue;

    const qty = Number(r[6] === '' ? 1 : r[6]);
    commitTransaction_(db, {
      requestId: loanReqId,
      type: TX_TYPES.BORROW,
      equipmentId: eqId,
      quantity: qty,
      unit: eqUnitMap[eqId] || 'ชิ้น',
      loanId: txId,
      fromBucket: BUCKETS.AVAILABLE,
      toBucket: BUCKETS.BORROWED,
      actorId: 'MIGRATION',
      personName: key_(r[2]),
      condition: key_(r[11]) || 'พร้อมใช้งาน',
      note: 'ยอดยืมค้างจากการ Migrate v1 -> v2',
      timestamp: parseDate_(r[3]) || now
    });
    existingReqIds.add(loanReqId);
    createdActiveLoans++;
  }

  props.setProperty('SCHEMA_VERSION', SCHEMA_VERSION);
  props.setProperty('MIGRATION_V2_DONE', new Date().toISOString());

  // Post-migration verification
  const reconciliation = reconcileLedgerInternal_(db, { fix: true });

  return {
    ok: true,
    migrated: true,
    schemaVersion: SCHEMA_VERSION,
    updatedEqMeta: updatedEqMeta,
    createdOpening: createdOpening,
    createdActiveLoans: createdActiveLoans,
    backup: backupInfo,
    reconciliation: reconciliation
  };
}

function reconcileLedgerInternal_(db, options) {
  const opts = options || {};
  const txRows = rows_(db.tx);
  const pendingRows = [];
  const failedRows = [];

  txRows.forEach((r, idx) => {
    const state = key_(r[20]);
    if (state === TX_STATES.PENDING) pendingRows.push({ row: idx + 2, txId: key_(r[0]), type: key_(r[2]), eqId: key_(r[3]) });
    if (state === TX_STATES.FAILED) failedRows.push({ row: idx + 2, txId: key_(r[0]), type: key_(r[2]), eqId: key_(r[3]) });
  });

  if (opts.fix && pendingRows.length) {
    pendingRows.forEach(p => {
      db.tx.getRange(p.row, 21).setValue(TX_STATES.FAILED);
    });
  }

  const ledger = computeLedgerState_(db);
  const negativeBuckets = [];
  const eqRows = rows_(db.e);
  let statusSynced = 0;

  eqRows.forEach((r, idx) => {
    const eqId = key_(r[0]);
    if (!eqId) return;
    const summary = getBucketSummary_(ledger, eqId);
    Object.keys(BUCKETS).forEach(b => {
      if (summary[b] < 0) {
        negativeBuckets.push({ equipmentId: eqId, bucket: b, value: summary[b] });
      }
    });
    // Sync legacy Status column (col 4) with actual available quantity
    const expectedLegacyStatus = summary.AVAILABLE > 0 ? AVAILABLE : BORROWED;
    if (opts.fix && key_(r[3]) !== expectedLegacyStatus) {
      db.e.getRange(idx + 2, 4).setValue(expectedLegacyStatus);
      statusSynced++;
    }
  });

  if (opts.fix) SpreadsheetApp.flush();

  return {
    healthy: pendingRows.length === 0 && negativeBuckets.length === 0,
    pendingDetected: pendingRows.length,
    pendingResolved: opts.fix ? pendingRows.length : 0,
    failedCount: failedRows.length,
    negativeBuckets: negativeBuckets,
    statusSynced: statusSynced
  };
}

function createSpreadsheetBackup_(ss, label) {
  const props = PropertiesService.getScriptProperties();
  let folderId = props.getProperty('BACKUP_FOLDER_ID');
  let folder;
  if (folderId) {
    try { folder = DriveApp.getFolderById(folderId); } catch (e) { folder = null; }
  }
  if (!folder) {
    folder = DriveApp.createFolder('Equipment Hub Backups');
    props.setProperty('BACKUP_FOLDER_ID', folder.getId());
  }
  const stamp = Utilities.formatDate(new Date(), DEFAULT_TZ, 'yyyyMMdd-HHmmss');
  const file = DriveApp.getFileById(ss.getId());
  const copy = file.makeCopy((label || 'Backup') + '-' + stamp + '-' + ss.getName(), folder);
  return { fileId: copy.getId(), name: copy.getName(), url: copy.getUrl(), createdAt: stamp };
}

// ============================================================================
// 7. BUSINESS SERVICES
// ============================================================================

function getMasterDataInternal_(db) {
  const categories = rows_(db.categories)
    .filter(r => key_(r[0]))
    .map(r => ({
      id: key_(r[0]),
      name: key_(r[1]),
      isActive: bool_(r[2], true),
      legacyAliases: key_(r[3])
    }));

  const locations = rows_(db.locations)
    .filter(r => key_(r[0]))
    .map(r => ({
      id: key_(r[0]),
      name: key_(r[1]),
      description: key_(r[2]),
      isActive: bool_(r[3], true)
    }));

  const projects = rows_(db.projects)
    .filter(r => key_(r[0]))
    .map(r => ({
      id: key_(r[0]),
      name: key_(r[1]),
      responsiblePerson: key_(r[2]),
      locationId: key_(r[3]),
      status: key_(r[4]) || 'กำลังดำเนินการ',
      note: key_(r[5]),
      createdAt: formatDate_(r[6], db.tz),
      updatedAt: formatDate_(r[7], db.tz)
    }));

  const units = getUnitsConfig_();

  return {
    categories: categories,
    locations: locations,
    projects: projects,
    units: units,
    trackingTypes: [
      { value: TRACKING_TYPES.BORROWABLE, label: 'อุปกรณ์ยืม-คืน (Borrowable)' },
      { value: TRACKING_TYPES.CONSUMABLE, label: 'วัสดุสิ้นเปลือง (Consumable)' },
      { value: TRACKING_TYPES.ASSET, label: 'ครุภัณฑ์ประจำโครงการ (Asset)' }
    ],
    conditions: CONDITIONS.slice(),
    buckets: Object.keys(BUCKETS).map(k => ({ value: k, label: BUCKET_LABELS[k] }))
  };
}

function findEquipmentRow_(db, id) {
  const target = key_(id);
  const matches = rows_(db.e)
    .map((r, i) => ({ r: r, row: i + 2 }))
    .filter(x => key_(x.r[0]) === target);
  if (matches.length !== 1) throw new Error('ไม่พบอุปกรณ์หรือพบรหัสซ้ำ: ' + target);
  return matches[0];
}

function buildEquipmentList_(db, user, filters) {
  const f = filters || {};
  const now = new Date();
  const unitsCfg = getUnitsConfig_();
  const ledger = computeLedgerState_(db);

  const catMap = {};
  rows_(db.categories).forEach(r => {
    if (key_(r[0])) catMap[key_(r[0])] = { id: key_(r[0]), name: key_(r[1]), aliases: key_(r[3]) };
  });

  const locMap = {};
  rows_(db.locations).forEach(r => {
    if (key_(r[0])) locMap[key_(r[0])] = { id: key_(r[0]), name: key_(r[1]), description: key_(r[2]) };
  });

  const projMap = {};
  rows_(db.projects).forEach(r => {
    if (key_(r[0])) projMap[key_(r[0])] = { id: key_(r[0]), name: key_(r[1]), status: key_(r[4]) };
  });

  // Group AssetInstances by EquipmentID
  const assetsByEq = {};
  rows_(db.assets).forEach(r => {
    const assetId = key_(r[0]);
    const eqId = key_(r[1]);
    if (!assetId || !eqId) return;
    if (!assetsByEq[eqId]) assetsByEq[eqId] = [];
    assetsByEq[eqId].push({
      assetId: assetId,
      equipmentId: eqId,
      serialNumber: key_(r[2]),
      condition: key_(r[3]) || 'พร้อมใช้งาน',
      locationId: key_(r[4]),
      locationName: (locMap[key_(r[4])] || {}).name || '',
      isActive: bool_(r[5], true),
      note: key_(r[6])
    });
  });

  // Check privacy masking for non-staff users
  const props = PropertiesService.getScriptProperties();
  const maskBorrowers = bool_(props.getProperty('PRIVACY_MASK_BORROWERS'), false) && user && user.role === ROLES.USER;

  // Group Active Loans by EquipmentID (with partial return awareness!)
  const loansByEq = {};
  rows_(db.h).forEach(r => {
    const txId = key_(r[0]);
    const eqId = key_(r[1]);
    if (!txId || !eqId) return;
    if (key_(r[5]) !== ACTIVE) return;

    const borrowedQty = Number(r[6] === '' ? 1 : r[6]);
    const returnedScaled = ledger.loanReturned[txId] || 0;
    const outstandingScaled = toScaled_(borrowedQty) - returnedScaled;
    if (outstandingScaled <= 0) return;

    const outstanding = fromScaled_(outstandingScaled);
    const returned = fromScaled_(returnedScaled);
    const borrowDate = parseDate_(r[3]);
    const dueDate = parseDate_(r[8]);
    const isOverdue = !!(dueDate && now.getTime() > dueDate.getTime() && outstanding > 0);
    const borrowerId = key_(r[7]);
    const isOwnLoan = !!(user && ((borrowerId && (borrowerId === user.userId || borrowerId.toLowerCase() === user.email)) || key_(r[2]) === user.displayName));
    const displayBorrower = (maskBorrowers && !isOwnLoan) ? 'ผู้ใช้งานในระบบ' : key_(r[2]);

    if (!loansByEq[eqId]) loansByEq[eqId] = [];
    loansByEq[eqId].push({
      id: txId,
      equipmentId: eqId,
      name: displayBorrower,
      borrowerId: isOwnLoan || !maskBorrowers ? borrowerId : '',
      date: formatDate_(borrowDate, db.tz),
      borrowIso: toIso_(borrowDate),
      dueDate: formatDate_(dueDate, db.tz),
      dueIso: toIso_(dueDate),
      duration: formatDurationTh_(borrowDate, now),
      quantity: outstanding, // Legacy field represents remaining quantity to return
      borrowedQuantity: borrowedQty,
      returnedQuantity: returned,
      outstandingQuantity: outstanding,
      purpose: key_(r[9]),
      locationId: key_(r[10]),
      locationName: (locMap[key_(r[10])] || {}).name || '',
      beforeCondition: key_(r[11]) || 'พร้อมใช้งาน',
      isOverdue: isOverdue,
      isOwnLoan: isOwnLoan
    });
  });

  // Group Active Project Assignments by EquipmentID
  const assignByEq = {};
  rows_(db.assignments).forEach(r => {
    const assignId = key_(r[0]);
    const projId = key_(r[1]);
    const eqId = key_(r[2]);
    if (!assignId || !eqId) return;
    if (key_(r[9]) !== 'กำลังใช้งาน') return;

    const assignedQty = Number(r[4] || 0);
    const returnedScaled = ledger.assignReturned[assignId] || 0;
    const remainingScaled = toScaled_(assignedQty) - returnedScaled;
    if (remainingScaled <= 0) return;

    if (!assignByEq[eqId]) assignByEq[eqId] = [];
    assignByEq[eqId].push({
      assignmentId: assignId,
      projectId: projId,
      projectName: (projMap[projId] || {}).name || projId,
      equipmentId: eqId,
      assetId: key_(r[3]),
      assignedQuantity: assignedQty,
      returnedQuantity: fromScaled_(returnedScaled),
      remainingQuantity: fromScaled_(remainingScaled),
      responsiblePerson: key_(r[5]),
      locationId: key_(r[6]),
      locationName: (locMap[key_(r[6])] || {}).name || '',
      assignedAt: formatDate_(r[7], db.tz),
      note: key_(r[10])
    });
  });

  // Build equipment records
  let items = rows_(db.e)
    .filter(r => key_(r[0]))
    .map(r => {
      const id = key_(r[0]);
      const catId = key_(r[6]);
      const catObj = catMap[catId];
      const legacyType = key_(r[2]);
      const categoryName = catObj ? catObj.name : (legacyType || 'อื่น ๆ');
      const trackingType = key_(r[7]) || TRACKING_TYPES.BORROWABLE;
      const allowBorrow = r[8] === '' ? (trackingType !== TRACKING_TYPES.CONSUMABLE) : bool_(r[8], false);
      const unit = key_(r[13]) || 'ชิ้น';
      const unitDecimals = getUnitDecimals_(unit, unitsCfg);
      const unitPrice = parsePrice_(r[14]);
      const minimumStock = r[15] === '' ? 0 : Math.max(0, Number(r[15]) || 0);
      const locationId = key_(r[16]);
      const locationName = (locMap[locationId] || {}).name || '';
      const condition = key_(r[17]) || 'พร้อมใช้งาน';
      const isActive = r[19] === '' ? true : bool_(r[19], true);
      const version = Number(r[20]) || 1;

      const loans = loansByEq[id] || [];
      const assignments = assignByEq[id] || [];
      const assets = assetsByEq[id] || [];
      const summary = getBucketSummary_(ledger, id);

      // Fallback if sheet still has unmigrated v1 row without ledger transactions
      let available = summary.AVAILABLE;
      let borrowed = summary.BORROWED;
      let inUse = summary.IN_USE;
      let damaged = summary.DAMAGED;
      let repair = summary.REPAIR;
      let lost = summary.LOST;
      let retired = summary.RETIRED;
      let totalBook = summary.totalBook;

      if (!summary.hasLedger) {
        const legacyQty = Number(r[5] === '' ? 0 : r[5]) || 0;
        borrowed = loans.reduce((acc, l) => acc + l.outstandingQuantity, 0);
        available = Math.max(0, legacyQty - borrowed);
        totalBook = legacyQty;
      }

      if (available < 0) {
        throw new Error('ข้อมูลยอดคงเหลือติดลบสำหรับ ' + id + ' กรุณาตรวจสอบและรัน Reconcile');
      }

      const isOverdue = loans.some(l => l.isOverdue);
      const isOutOfStock = available === 0 && isActive;
      const isLowStock = available > 0 && minimumStock > 0 && available <= minimumStock && isActive;

      // Build comprehensive status badges covering all 10 statuses in FR-06
      const statusBadges = [];
      if (!isActive) statusBadges.push('ยกเลิกการใช้งาน');
      else {
        if (available > 0) statusBadges.push('พร้อมใช้งาน');
        if (borrowed > 0) statusBadges.push('กำลังถูกยืม');
        if (inUse > 0) statusBadges.push('กำลังใช้งาน');
        if (isLowStock) statusBadges.push('ใกล้หมด');
        if (isOutOfStock) statusBadges.push('หมดคลัง');
        if (isOverdue) statusBadges.push('เกินกำหนดคืน');
        if (damaged > 0) statusBadges.push('ชำรุด');
        if (repair > 0) statusBadges.push('ส่งซ่อม');
        if (lost > 0) statusBadges.push('สูญหาย');
        if (retired > 0) statusBadges.push('ยกเลิกการใช้งาน');
      }

      const stockValue = roundMoney_(available * unitPrice);
      const totalValue = roundMoney_(totalBook * unitPrice);

      return {
        // Legacy v1 fields preserved
        id: id,
        name: key_(r[1]),
        type: categoryName,
        legacyType: legacyType,
        status: !isActive ? 'ยกเลิกการใช้งาน' : (available > 0 ? AVAILABLE : BORROWED),
        imageUrl: key_(r[4]),
        quantity: totalBook,
        borrowed: borrowed,
        available: available,
        loans: loans,

        // v2 extended fields
        categoryId: catId,
        categoryName: categoryName,
        categoryAliases: catObj ? catObj.aliases : '',
        trackingType: trackingType,
        allowBorrow: allowBorrow,
        description: key_(r[9]),
        specification: key_(r[10]),
        brand: key_(r[11]),
        model: key_(r[12]),
        unit: unit,
        unitDecimals: unitDecimals,
        unitPrice: unitPrice,
        stockValue: stockValue,
        totalValue: totalValue,
        minimumStock: minimumStock,
        locationId: locationId,
        locationName: locationName,
        condition: condition,
        note: key_(r[18]),
        isActive: isActive,
        version: version,
        createdAt: formatDate_(r[21], db.tz),
        updatedAt: formatDate_(r[22], db.tz),

        // Buckets & ledger totals
        inUse: inUse,
        damaged: damaged,
        repair: repair,
        lost: lost,
        retired: retired,
        totalBook: totalBook,
        opening: summary.opening,
        received: summary.received,
        consumed: summary.issued,
        adjusted: summary.adjusted,
        disposed: summary.disposed,
        buckets: {
          AVAILABLE: available,
          BORROWED: borrowed,
          IN_USE: inUse,
          DAMAGED: damaged,
          REPAIR: repair,
          LOST: lost,
          RETIRED: retired
        },

        // Computed alerts & relations
        isLowStock: isLowStock,
        isOutOfStock: isOutOfStock,
        isOverdue: isOverdue,
        statusBadges: statusBadges,
        assets: assets,
        assignments: assignments
      };
    });

  // Server-side filtering (FR-08, PR-12, PR-14)
  if (!f.includeInactive) {
    items = items.filter(e => e.isActive || f.status === 'ยกเลิกการใช้งาน');
  }
  if (f.search) {
    const q = key_(f.search).toLowerCase();
    items = items.filter(e =>
      e.id.toLowerCase().includes(q) ||
      e.name.toLowerCase().includes(q) ||
      e.description.toLowerCase().includes(q) ||
      e.specification.toLowerCase().includes(q) ||
      e.brand.toLowerCase().includes(q) ||
      e.model.toLowerCase().includes(q) ||
      e.assets.some(a => a.serialNumber.toLowerCase().includes(q) || a.assetId.toLowerCase().includes(q))
    );
  }
  if (f.categoryId) {
    items = items.filter(e => e.categoryId === f.categoryId);
  }
  if (f.category || f.type) {
    const cTarget = key_(f.category || f.type).toLowerCase();
    items = items.filter(e =>
      e.categoryName.toLowerCase() === cTarget ||
      e.legacyType.toLowerCase() === cTarget ||
      e.categoryAliases.split(',').map(s => s.trim().toLowerCase()).includes(cTarget)
    );
  }
  if (f.trackingType) {
    items = items.filter(e => e.trackingType === f.trackingType);
  }
  if (f.locationId) {
    items = items.filter(e =>
      e.locationId === f.locationId ||
      e.assets.some(a => a.locationId === f.locationId) ||
      e.assignments.some(a => a.locationId === f.locationId)
    );
  }
  if (f.borrower) {
    const bq = key_(f.borrower).toLowerCase();
    items = items.filter(e => e.loans.some(l => l.name.toLowerCase().includes(bq)));
  }
  if (f.projectId) {
    items = items.filter(e => e.assignments.some(a => a.projectId === f.projectId));
  }
  if (f.lowStockOnly) {
    items = items.filter(e => e.isLowStock || e.isOutOfStock);
  }
  if (f.status && f.status !== 'all') {
    const st = key_(f.status);
    if (st === AVAILABLE || st === 'พร้อมใช้งาน') items = items.filter(e => e.available > 0 && e.isActive);
    else if (st === BORROWED || st === 'กำลังถูกยืม') items = items.filter(e => e.borrowed > 0);
    else if (st === 'กำลังใช้งาน') items = items.filter(e => e.inUse > 0);
    else if (st === 'ใกล้หมด') items = items.filter(e => e.isLowStock);
    else if (st === 'หมดคลัง') items = items.filter(e => e.isOutOfStock);
    else if (st === 'เกินกำหนดคืน') items = items.filter(e => e.isOverdue);
    else if (st === 'ชำรุด') items = items.filter(e => e.damaged > 0);
    else if (st === 'ส่งซ่อม') items = items.filter(e => e.repair > 0);
    else if (st === 'สูญหาย') items = items.filter(e => e.lost > 0);
    else if (st === 'ยกเลิกการใช้งาน') items = items.filter(e => !e.isActive || e.retired > 0);
  }

  // Optional pagination (PR-12)
  if (f.page && f.pageSize) {
    const page = Math.max(1, parseInt(f.page, 10) || 1);
    const pageSize = Math.min(200, Math.max(1, parseInt(f.pageSize, 10) || 24));
    const total = items.length;
    const paged = items.slice((page - 1) * pageSize, page * pageSize);
    return { items: paged, total: total, page: page, pageSize: pageSize, totalPages: Math.ceil(total / pageSize) };
  }

  return items;
}

function validateCategoryExists_(db, categoryId, fallbackTypeName) {
  const catRows = rows_(db.categories).filter(r => key_(r[0]));
  if (categoryId) {
    const byId = catRows.find(r => key_(r[0]) === key_(categoryId));
    if (byId) return { id: key_(byId[0]), name: key_(byId[1]) };
    throw new Error('ไม่พบหมวดหมู่ที่เลือก: ' + categoryId);
  }
  if (fallbackTypeName) {
    const matched = resolveCategoryByLegacyName_(catRows, fallbackTypeName);
    if (matched) return matched;
    // Allow legacy addEquipment({ name, type }) by auto-mapping to 'อื่น ๆ' or creating if matching standard
    return { id: 'CAT009', name: key_(fallbackTypeName) };
  }
  throw new Error('กรุณาเลือกหมวดหมู่อุปกรณ์');
}

function validateLocationExists_(db, locationId, required) {
  const locId = key_(locationId);
  if (!locId) {
    if (required) throw new Error('กรุณาเลือกสถานที่');
    const firstLoc = rows_(db.locations).find(r => key_(r[0]) && bool_(r[3], true));
    return firstLoc ? key_(firstLoc[0]) : '';
  }
  const found = rows_(db.locations).find(r => key_(r[0]) === locId);
  if (!found) throw new Error('ไม่พบสถานที่ที่ระบุ: ' + locId);
  return locId;
}

function validateSerialUnique_(db, serialNumber, excludeAssetId) {
  const sn = key_(serialNumber);
  if (!sn) return;
  const dup = rows_(db.assets).find(r =>
    key_(r[0]) &&
    key_(r[0]) !== key_(excludeAssetId) &&
    bool_(r[5], true) &&
    key_(r[2]).toLowerCase() === sn.toLowerCase()
  );
  if (dup) throw new Error('Serial Number ซ้ำในระบบ: ' + sn + ' (รหัส ' + key_(dup[0]) + ')');
}

function addEquipmentInternal_(db, user, data) {
  requireRole_(user, [ROLES.ADMIN, ROLES.STOREKEEPER], 'เพิ่มอุปกรณ์');
  data = data || {};

  const reqId = key_(data.requestId);
  if (reqId) {
    const existing = findCommittedByRequestId_(db, reqId);
    if (existing) return buildEquipmentList_(db, user);
  }

  const name = key_(data.name);
  if (!name || name.length > 150) throw new Error('กรุณากรอกชื่ออุปกรณ์ (ไม่เกิน 150 ตัวอักษร)');

  const cat = validateCategoryExists_(db, data.categoryId, data.type);
  const trackingType = key_(data.trackingType) || TRACKING_TYPES.BORROWABLE;
  if (!Object.values(TRACKING_TYPES).includes(trackingType)) {
    throw new Error('ประเภทการติดตามไม่ถูกต้อง');
  }
  const allowBorrow = trackingType === TRACKING_TYPES.CONSUMABLE
    ? false
    : (data.allowBorrow !== undefined ? bool_(data.allowBorrow, true) : true);

  const unit = key_(data.unit) || 'ชิ้น';
  const unitsCfg = getUnitsConfig_();
  const unitDecimals = getUnitDecimals_(unit, unitsCfg);
  const quantity = parseQty_(data.quantity, unit, { decimals: unitDecimals, allowZero: true, defaultValue: 1 });
  const unitPrice = parsePrice_(data.unitPrice);
  const minimumStock = data.minimumStock === '' || data.minimumStock === undefined
    ? 0
    : parseQty_(data.minimumStock, unit, { decimals: unitDecimals, allowZero: true });

  const locationId = validateLocationExists_(db, data.locationId, false);
  const condition = key_(data.condition) || 'พร้อมใช้งาน';
  if (!CONDITIONS.includes(condition)) throw new Error('สภาพอุปกรณ์ไม่ถูกต้อง');

  let imageUrl = key_(data.imageUrl);
  if (imageUrl && (imageUrl.length > 2000 || !/^https:\/\/[^\s/]+(?:[/?#][^\s]*)?$/i.test(imageUrl))) {
    throw new Error('ลิงก์รูปภาพต้องเป็น HTTPS ที่ถูกต้อง');
  }

  // Validate optional serial numbers before writing anything
  const serials = Array.isArray(data.serialNumbers)
    ? data.serialNumbers.map(key_).filter(Boolean)
    : (key_(data.serialNumber) ? key_(data.serialNumber).split(/[\n,]+/).map(key_).filter(Boolean) : []);
  const seenSn = new Set();
  serials.forEach(sn => {
    if (seenSn.has(sn.toLowerCase())) throw new Error('Serial Number ซ้ำกันในรายการที่กรอก: ' + sn);
    seenSn.add(sn.toLowerCase());
    validateSerialUnique_(db, sn, '');
  });

  const existingIds = new Set(rows_(db.e).map(r => key_(r[0])));
  const id = nextId_(existingIds, 'EQ', 3);
  const now = new Date();
  let file = null;
  const eqRowNum = db.e.getLastRow() + 1;

  try {
    if (data.imageData) {
      file = saveImage_(data.imageData, id);
      imageUrl = 'https://drive.google.com/file/d/' + file.getId() + '/view';
    }

    const eqRow = [
      id,
      safeText_(name),
      safeText_(cat.name),
      quantity > 0 ? AVAILABLE : BORROWED,
      safeText_(imageUrl),
      quantity,
      cat.id,
      trackingType,
      allowBorrow,
      safeText_(data.description || ''),
      safeText_(data.specification || ''),
      safeText_(data.brand || ''),
      safeText_(data.model || ''),
      safeText_(unit),
      unitPrice,
      minimumStock,
      locationId,
      condition,
      safeText_(data.note || ''),
      true,
      1,
      now,
      now
    ];

    const eqRange = db.e.getRange(eqRowNum, 1, 1, 23);
    // Guard against Data Validation rules re-added manually on the sheet
    try { eqRange.clearDataValidations(); } catch (dvErr) { console.error(dvErr); }
    eqRange.setValues([eqRow]);

    // Write OPENING ledger transaction if quantity > 0
    if (quantity > 0) {
      const targetBucket = condition === 'ชำรุด' ? BUCKETS.DAMAGED
        : condition === 'ส่งซ่อม' ? BUCKETS.REPAIR
        : condition === 'สูญหาย' ? BUCKETS.LOST
        : condition === 'ยกเลิกการใช้งาน' ? BUCKETS.RETIRED
        : BUCKETS.AVAILABLE;

      commitTransaction_(db, {
        requestId: reqId || ('OPEN-' + id),
        type: TX_TYPES.OPENING,
        equipmentId: id,
        quantity: quantity,
        unit: unit,
        toLocationId: locationId,
        toBucket: targetBucket,
        actorId: user.email || user.userId,
        condition: condition,
        note: 'ยอดเริ่มต้นเมื่อสร้างรายการ',
        timestamp: now
      });
    }

    // Create optional AssetInstances for Serial Numbers
    if (serials.length) {
      const existingAssetIds = new Set(rows_(db.assets).map(r => key_(r[0])));
      const assetRows = serials.map(sn => {
        const assetId = nextId_(existingAssetIds, 'AST', 4);
        existingAssetIds.add(assetId);
        return [assetId, id, safeText_(sn), condition, locationId, true, safeText_(data.note || ''), now, now];
      });
      db.assets.getRange(db.assets.getLastRow() + 1, 1, assetRows.length, 9).setValues(assetRows);
    }

    appendAudit_(db, user, 'ADD_EQUIPMENT', id, null, { id: id, name: name, categoryId: cat.id, trackingType: trackingType, quantity: quantity, unit: unit, unitPrice: unitPrice }, 'เพิ่มรายการอุปกรณ์ใหม่', reqId);
    SpreadsheetApp.flush();
  } catch (err) {
    try {
      db.e.getRange(eqRowNum, 1, 1, 23).clearContent();
      if (file) file.setTrashed(true);
    } catch (cleanErr) { console.error(cleanErr); }
    throw err;
  }

  return buildEquipmentList_(db, user);
}

function updateEquipmentInternal_(db, user, id, data, expectedVersion) {
  requireRole_(user, [ROLES.ADMIN, ROLES.STOREKEEPER], 'แก้ไขข้อมูลอุปกรณ์');
  data = data || {};
  const found = findEquipmentRow_(db, id);
  const r = found.r;
  const currentVersion = Number(r[20]) || 1;

  if (expectedVersion !== undefined && expectedVersion !== null && Number(expectedVersion) !== currentVersion) {
    throw new Error('ข้อมูลถูกแก้ไขโดยผู้อื่นแล้ว กรุณารีเฟรชและลองใหม่อีกครั้ง');
  }

  const name = data.name !== undefined ? key_(data.name) : key_(r[1]);
  if (!name || name.length > 150) throw new Error('กรุณากรอกชื่ออุปกรณ์ให้ถูกต้อง');

  const cat = (data.categoryId || data.type)
    ? validateCategoryExists_(db, data.categoryId, data.type)
    : { id: key_(r[6]) || 'CAT009', name: key_(r[2]) || 'อื่น ๆ' };

  const currentTracking = key_(r[7]) || TRACKING_TYPES.BORROWABLE;
  const trackingType = data.trackingType ? key_(data.trackingType) : currentTracking;
  if (!Object.values(TRACKING_TYPES).includes(trackingType)) {
    throw new Error('ประเภทการติดตามไม่ถูกต้อง');
  }

  // Prevent changing to Consumable if active loans or project assignments exist
  if (trackingType === TRACKING_TYPES.CONSUMABLE && currentTracking !== TRACKING_TYPES.CONSUMABLE) {
    const ledger = computeLedgerState_(db);
    const sum = getBucketSummary_(ledger, key_(id));
    if (sum.BORROWED > 0 || sum.IN_USE > 0) {
      throw new Error('ไม่สามารถเปลี่ยนเป็นวัสดุสิ้นเปลืองได้ เนื่องจากยังมีรายการยืมหรือใช้งานประจำโครงการค้างอยู่');
    }
  }

  const allowBorrow = trackingType === TRACKING_TYPES.CONSUMABLE
    ? false
    : (data.allowBorrow !== undefined ? bool_(data.allowBorrow, true) : bool_(r[8], true));

  const unit = data.unit !== undefined ? key_(data.unit) : (key_(r[13]) || 'ชิ้น');
  const unitDecimals = getUnitDecimals_(unit);
  const unitPrice = data.unitPrice !== undefined ? parsePrice_(data.unitPrice) : parsePrice_(r[14]);
  const minimumStock = data.minimumStock !== undefined
    ? parseQty_(data.minimumStock, unit, { decimals: unitDecimals, allowZero: true })
    : (Number(r[15]) || 0);
  const locationId = data.locationId !== undefined ? validateLocationExists_(db, data.locationId, false) : key_(r[16]);
  const condition = data.condition !== undefined ? key_(data.condition) : (key_(r[17]) || 'พร้อมใช้งาน');
  if (!CONDITIONS.includes(condition)) throw new Error('สภาพอุปกรณ์ไม่ถูกต้อง');

  let imageUrl = data.imageUrl !== undefined ? key_(data.imageUrl) : key_(r[4]);
  if (imageUrl && (imageUrl.length > 2000 || !/^https:\/\/[^\s/]+(?:[/?#][^\s]*)?$/i.test(imageUrl))) {
    throw new Error('ลิงก์รูปภาพต้องเป็น HTTPS ที่ถูกต้อง');
  }
  if (data.imageData) {
    const file = saveImage_(data.imageData, key_(id));
    imageUrl = 'https://drive.google.com/file/d/' + file.getId() + '/view';
  }

  const beforeSnap = {
    name: key_(r[1]), categoryId: key_(r[6]), type: key_(r[2]), trackingType: currentTracking,
    allowBorrow: bool_(r[8], true), description: key_(r[9]), specification: key_(r[10]),
    brand: key_(r[11]), model: key_(r[12]), unit: key_(r[13]), unitPrice: Number(r[14] || 0),
    minimumStock: Number(r[15] || 0), locationId: key_(r[16]), condition: key_(r[17]), note: key_(r[18]),
    version: currentVersion
  };

  const now = new Date();
  const nextVersion = currentVersion + 1;
  // BR-13: Editing master data NEVER modifies stock quantity (column 6 stays opening/reference, ledger untouched)
  const updatedRow = [
    key_(r[0]), // ID immutable (BR-01)
    safeText_(name),
    safeText_(cat.name),
    key_(r[3]),
    safeText_(imageUrl),
    r[5], // Preserve opening quantity column
    cat.id,
    trackingType,
    allowBorrow,
    safeText_(data.description !== undefined ? data.description : r[9]),
    safeText_(data.specification !== undefined ? data.specification : r[10]),
    safeText_(data.brand !== undefined ? data.brand : r[11]),
    safeText_(data.model !== undefined ? data.model : r[12]),
    safeText_(unit),
    unitPrice,
    minimumStock,
    locationId,
    condition,
    safeText_(data.note !== undefined ? data.note : r[18]),
    bool_(r[19], true),
    nextVersion,
    r[21] || now,
    now
  ];

  db.e.getRange(found.row, 1, 1, 23).setValues([updatedRow]);

  const afterSnap = {
    name: name, categoryId: cat.id, type: cat.name, trackingType: trackingType,
    allowBorrow: allowBorrow, description: key_(updatedRow[9]), specification: key_(updatedRow[10]),
    brand: key_(updatedRow[11]), model: key_(updatedRow[12]), unit: unit, unitPrice: unitPrice,
    minimumStock: minimumStock, locationId: locationId, condition: condition, note: key_(updatedRow[18]),
    version: nextVersion
  };

  appendAudit_(db, user, 'UPDATE_EQUIPMENT', key_(id), beforeSnap, afterSnap, data.reason || 'แก้ไขข้อมูลอุปกรณ์', data.requestId);
  SpreadsheetApp.flush();
  return buildEquipmentList_(db, user);
}

function softDeleteEquipmentInternal_(db, user, id, reason, expectedVersion) {
  requireRole_(user, [ROLES.ADMIN], 'ยกเลิกการใช้งานอุปกรณ์');
  const eqId = key_(id);
  const found = findEquipmentRow_(db, eqId);
  const r = found.r;
  const currentVersion = Number(r[20]) || 1;
  if (expectedVersion !== undefined && expectedVersion !== null && Number(expectedVersion) !== currentVersion) {
    throw new Error('ข้อมูลมีการเปลี่ยนแปลง กรุณารีเฟรชก่อนยกเลิก');
  }
  const ledger = computeLedgerState_(db);
  const sum = getBucketSummary_(ledger, eqId);
  if (sum.BORROWED > 0 || sum.IN_USE > 0) {
    throw new Error('ไม่สามารถยกเลิกรายการที่กำลังถูกยืมหรือใช้งานประจำโครงการได้ กรุณานำคืนก่อน');
  }

  db.e.getRange(found.row, 20, 1, 4).setValues([[false, currentVersion + 1, r[21] || new Date(), new Date()]]);
  db.e.getRange(found.row, 4).setValue('ยกเลิกการใช้งาน');
  db.e.getRange(found.row, 18).setValue('ยกเลิกการใช้งาน');
  appendAudit_(db, user, 'SOFT_DELETE_EQUIPMENT', eqId, { isActive: true }, { isActive: false }, reason || 'ยกเลิกการใช้งานรายการ', '');
  SpreadsheetApp.flush();
  return buildEquipmentList_(db, user);
}

function borrowEquipmentInternal_(db, user, id, borrowerName, quantity, options) {
  const opts = options || {};
  const eqId = key_(id);
  const reqId = key_(opts.requestId);
  if (reqId) {
    const dup = findCommittedByRequestId_(db, reqId);
    if (dup) return buildEquipmentList_(db, user);
  }

  const name = key_(borrowerName) || (user ? user.displayName : '');
  if (!name || name.length > 120) throw new Error('กรุณากรอกชื่อผู้ยืมให้ถูกต้อง');

  const found = findEquipmentRow_(db, eqId);
  const r = found.r;
  if (!bool_(r[19], true)) throw new Error('อุปกรณ์นี้ถูกยกเลิกการใช้งานแล้ว');

  const trackingType = key_(r[7]) || TRACKING_TYPES.BORROWABLE;
  const allowBorrow = r[8] === '' ? (trackingType !== TRACKING_TYPES.CONSUMABLE) : bool_(r[8], false);
  if (trackingType === TRACKING_TYPES.CONSUMABLE || !allowBorrow) {
    throw new Error('รายการนี้ไม่อนุญาตให้ยืม-คืน (หากเป็นวัสดุสิ้นเปลืองกรุณาใช้เมนูเบิกวัสดุ)');
  }

  const unit = key_(r[13]) || 'ชิ้น';
  const qty = parseQty_(quantity, unit, { decimals: getUnitDecimals_(unit) });

  const now = new Date();
  let dueDate = null;
  if (opts.dueDate) {
    dueDate = parseDate_(opts.dueDate);
    if (!dueDate) throw new Error('รูปแบบวันกำหนดคืนไม่ถูกต้อง');
    if (dueDate.getTime() < now.getTime() - 60000) {
      throw new Error('วันกำหนดคืนต้องไม่ก่อนเวลาที่ยืม');
    }
  }

  const locationId = opts.locationId ? validateLocationExists_(db, opts.locationId, false) : key_(r[16]);
  const beforeCondition = key_(opts.beforeCondition) || 'พร้อมใช้งาน';
  const assetId = key_(opts.assetId);
  if (assetId) {
    const assetMatch = rows_(db.assets).find(a => key_(a[0]) === assetId && key_(a[1]) === eqId && bool_(a[5], true));
    if (!assetMatch) throw new Error('ไม่พบรหัสครุภัณฑ์รายชิ้น: ' + assetId);
  }

  const ledger = computeLedgerState_(db);
  const sum = getBucketSummary_(ledger, eqId);
  if (toScaled_(qty) > toScaled_(sum.AVAILABLE)) {
    throw new Error('จำนวนคงเหลือไม่เพียงพอ (พร้อมใช้ ' + sum.AVAILABLE + ' ' + unit + ')');
  }

  const loanId = Utilities.getUuid();
  const histRow = db.h.getLastRow() + 1;
  const prevLegacyStatus = r[3];
  const newAvailableScaled = toScaled_(sum.AVAILABLE) - toScaled_(qty);

  commitTransaction_(
    db,
    {
      requestId: reqId,
      type: TX_TYPES.BORROW,
      equipmentId: eqId,
      assetId: assetId,
      quantity: qty,
      unit: unit,
      loanId: loanId,
      fromLocationId: key_(r[16]),
      toLocationId: locationId,
      fromBucket: BUCKETS.AVAILABLE,
      toBucket: BUCKETS.BORROWED,
      actorId: user.email || user.userId,
      personName: name,
      purpose: key_(opts.purpose),
      condition: beforeCondition,
      note: key_(opts.note),
      timestamp: now
    },
    function () {
      if (opts._simulateFailure) throw new Error('จำลองข้อผิดพลาดระหว่างบันทึกธุรกรรม');
      try { db.h.getRange(histRow, 1, 1, 12).clearDataValidations(); } catch (dvErr) { console.error(dvErr); }
      db.h.getRange(histRow, 1, 1, 12).setValues([[
        loanId,
        safeText_(eqId),
        safeText_(name),
        now,
        '',
        ACTIVE,
        qty,
        safeText_(user.userId || user.email),
        dueDate || '',
        safeText_(opts.purpose || ''),
        locationId,
        beforeCondition
      ]]);
      db.e.getRange(found.row, 4).setValue(newAvailableScaled === 0 ? BORROWED : AVAILABLE);
    },
    function () {
      db.h.getRange(histRow, 1, 1, 12).clearContent();
      db.e.getRange(found.row, 4).setValue(prevLegacyStatus);
    }
  );

  return buildEquipmentList_(db, user);
}

function returnEquipmentInternal_(db, user, id, transactionId, options) {
  const opts = options || {};
  const eqId = key_(id);
  const loanId = key_(transactionId);
  const reqId = key_(opts.requestId);
  if (reqId) {
    const dup = findCommittedByRequestId_(db, reqId);
    if (dup) return buildEquipmentList_(db, user);
  }

  const found = findEquipmentRow_(db, eqId);
  const r = found.r;
  const unit = key_(r[13]) || 'ชิ้น';
  const histRows = rows_(db.h);
  const idx = histRows.findIndex(h => key_(h[1]) === eqId && key_(h[0]) === loanId && key_(h[5]) === ACTIVE);
  if (idx < 0) throw new Error('ไม่พบรายการยืมที่ยังไม่คืน หรือรายการนี้คืนครบแล้ว');

  const loanRow = histRows[idx];
  const borrowedQty = Number(loanRow[6] === '' ? 1 : loanRow[6]);
  const ledger = computeLedgerState_(db);
  const alreadyReturnedScaled = ledger.loanReturned[loanId] || 0;
  const outstandingScaled = toScaled_(borrowedQty) - alreadyReturnedScaled;
  if (outstandingScaled <= 0) throw new Error('รายการยืมนี้คืนครบแล้ว');

  const returnQty = (opts.quantity !== undefined && opts.quantity !== null && opts.quantity !== '')
    ? parseQty_(opts.quantity, unit, { decimals: getUnitDecimals_(unit) })
    : fromScaled_(outstandingScaled);

  const returnScaled = toScaled_(returnQty);
  if (returnScaled > outstandingScaled) {
    throw new Error('จำนวนคืนเกินยอดค้างคืน (ค้างคืน ' + fromScaled_(outstandingScaled) + ' ' + unit + ')');
  }

  // BR-08: Damaged returns go to DAMAGED bucket, Lost to LOST, Good to AVAILABLE
  const afterCondition = key_(opts.condition) || 'พร้อมใช้งาน';
  const toBucket = afterCondition === 'ชำรุด' ? BUCKETS.DAMAGED
    : afterCondition === 'สูญหาย' ? BUCKETS.LOST
    : BUCKETS.AVAILABLE;

  const isFullyReturned = (outstandingScaled - returnScaled) === 0;
  const now = new Date();
  const sum = getBucketSummary_(ledger, eqId);
  const newAvailableScaled = toScaled_(sum.AVAILABLE) + (toBucket === BUCKETS.AVAILABLE ? returnScaled : 0);
  const prevReturnDate = loanRow[4];
  const prevStatus = loanRow[5];
  const prevLegacyStatus = r[3];

  commitTransaction_(
    db,
    {
      requestId: reqId,
      type: TX_TYPES.RETURN,
      equipmentId: eqId,
      quantity: returnQty,
      unit: unit,
      loanId: loanId,
      fromBucket: BUCKETS.BORROWED,
      toBucket: toBucket,
      actorId: user.email || user.userId,
      personName: key_(loanRow[2]),
      condition: afterCondition,
      note: key_(opts.note) || (isFullyReturned ? 'คืนครบตามรายการ' : 'คืนบางส่วน'),
      timestamp: now
    },
    function () {
      if (isFullyReturned) {
        db.h.getRange(idx + 2, 5, 1, 2).setValues([[now, RETURNED]]);
      }
      db.e.getRange(found.row, 4).setValue(newAvailableScaled > 0 ? AVAILABLE : BORROWED);
    },
    function () {
      db.h.getRange(idx + 2, 5, 1, 2).setValues([[prevReturnDate, prevStatus]]);
      db.e.getRange(found.row, 4).setValue(prevLegacyStatus);
    }
  );

  return buildEquipmentList_(db, user);
}

function receiveStockInternal_(db, user, data) {
  requireRole_(user, [ROLES.ADMIN, ROLES.STOREKEEPER], 'รับวัสดุ/อุปกรณ์เข้าคลัง');
  data = data || {};
  const reqId = key_(data.requestId);
  if (reqId && findCommittedByRequestId_(db, reqId)) return buildEquipmentList_(db, user);

  const eqId = key_(data.equipmentId);
  const found = findEquipmentRow_(db, eqId);
  const r = found.r;
  if (!bool_(r[19], true)) throw new Error('ไม่สามารถรับเข้าสำหรับรายการที่ยกเลิกการใช้งานแล้ว');

  const unit = key_(r[13]) || 'ชิ้น';
  const qty = parseQty_(data.quantity, unit, { decimals: getUnitDecimals_(unit) });
  const locationId = data.locationId ? validateLocationExists_(db, data.locationId, false) : key_(r[16]);

  const now = new Date();
  commitTransaction_(
    db,
    {
      requestId: reqId,
      type: TX_TYPES.RECEIVE,
      equipmentId: eqId,
      quantity: qty,
      unit: unit,
      toLocationId: locationId,
      toBucket: BUCKETS.AVAILABLE,
      actorId: user.email || user.userId,
      personName: key_(data.personName) || user.displayName,
      purpose: key_(data.purpose),
      condition: 'พร้อมใช้งาน',
      note: key_(data.note) || 'รับเข้าคลัง',
      timestamp: now
    },
    function () {
      db.e.getRange(found.row, 4).setValue(AVAILABLE);
    }
  );

  appendAudit_(db, user, 'RECEIVE_STOCK', eqId, null, { quantity: qty, unit: unit, note: key_(data.note) }, key_(data.note) || 'รับเข้าคลัง', reqId);
  SpreadsheetApp.flush();
  return buildEquipmentList_(db, user);
}

function issueStockInternal_(db, user, data) {
  data = data || {};
  const reqId = key_(data.requestId);
  if (reqId && findCommittedByRequestId_(db, reqId)) return buildEquipmentList_(db, user);

  const eqId = key_(data.equipmentId);
  const found = findEquipmentRow_(db, eqId);
  const r = found.r;
  if (!bool_(r[19], true)) throw new Error('รายการนี้ถูกยกเลิกการใช้งานแล้ว');

  const trackingType = key_(r[7]) || TRACKING_TYPES.BORROWABLE;
  if (trackingType !== TRACKING_TYPES.CONSUMABLE) {
    throw new Error('การเบิกวัสดุใช้ได้เฉพาะรายการประเภทวัสดุสิ้นเปลือง (Consumable) เท่านั้น');
  }

  const unit = key_(r[13]) || 'ชิ้น';
  const qty = parseQty_(data.quantity, unit, { decimals: getUnitDecimals_(unit) });
  const personName = key_(data.personName) || (user ? user.displayName : '');
  if (!personName) throw new Error('กรุณาระบุชื่อผู้เบิก');

  const projectId = key_(data.projectId);
  if (projectId) {
    const proj = rows_(db.projects).find(p => key_(p[0]) === projectId);
    if (!proj) throw new Error('ไม่พบโครงการที่ระบุ: ' + projectId);
  }

  const ledger = computeLedgerState_(db);
  const sum = getBucketSummary_(ledger, eqId);
  if (toScaled_(qty) > toScaled_(sum.AVAILABLE)) {
    throw new Error('ยอดวัสดุคงเหลือไม่เพียงพอ (คงเหลือ ' + sum.AVAILABLE + ' ' + unit + ')');
  }

  const newAvailableScaled = toScaled_(sum.AVAILABLE) - toScaled_(qty);
  const prevLegacyStatus = r[3];

  commitTransaction_(
    db,
    {
      requestId: reqId,
      type: TX_TYPES.ISSUE,
      equipmentId: eqId,
      quantity: qty,
      unit: unit,
      projectId: projectId,
      fromLocationId: key_(r[16]),
      fromBucket: BUCKETS.AVAILABLE,
      toBucket: '',
      actorId: user.email || user.userId,
      personName: personName,
      purpose: key_(data.purpose),
      note: key_(data.note) || 'เบิกวัสดุสิ้นเปลือง',
      timestamp: new Date()
    },
    function () {
      db.e.getRange(found.row, 4).setValue(newAvailableScaled > 0 ? AVAILABLE : BORROWED);
    },
    function () {
      db.e.getRange(found.row, 4).setValue(prevLegacyStatus);
    }
  );

  return buildEquipmentList_(db, user);
}

function assignProjectInternal_(db, user, data) {
  requireRole_(user, [ROLES.ADMIN, ROLES.STOREKEEPER], 'จัดสรรอุปกรณ์ประจำโครงการ');
  data = data || {};
  const reqId = key_(data.requestId);
  if (reqId && findCommittedByRequestId_(db, reqId)) return buildEquipmentList_(db, user);

  const projectId = key_(data.projectId);
  const proj = rows_(db.projects).find(p => key_(p[0]) === projectId);
  if (!proj) throw new Error('กรุณาเลือกโครงการที่มีอยู่ในระบบ');

  const eqId = key_(data.equipmentId);
  const found = findEquipmentRow_(db, eqId);
  const r = found.r;
  if (!bool_(r[19], true)) throw new Error('อุปกรณ์นี้ถูกยกเลิกการใช้งานแล้ว');
  if (key_(r[7]) === TRACKING_TYPES.CONSUMABLE) {
    throw new Error('วัสดุสิ้นเปลืองไม่สามารถจัดสรรแบบครุภัณฑ์โครงการได้ กรุณาใช้การเบิกวัสดุอ้างอิงโครงการ');
  }

  const unit = key_(r[13]) || 'ชิ้น';
  const qty = parseQty_(data.quantity, unit, { decimals: getUnitDecimals_(unit) });
  const responsiblePerson = key_(data.responsiblePerson) || key_(proj[2]) || user.displayName;
  if (!responsiblePerson) throw new Error('กรุณาระบุผู้รับผิดชอบ');

  const locationId = data.locationId ? validateLocationExists_(db, data.locationId, false) : key_(proj[3]);
  const assetId = key_(data.assetId);
  if (assetId) {
    const assetMatch = rows_(db.assets).find(a => key_(a[0]) === assetId && key_(a[1]) === eqId && bool_(a[5], true));
    if (!assetMatch) throw new Error('ไม่พบรหัสครุภัณฑ์รายชิ้น: ' + assetId);
  }

  const ledger = computeLedgerState_(db);
  const sum = getBucketSummary_(ledger, eqId);
  if (toScaled_(qty) > toScaled_(sum.AVAILABLE)) {
    throw new Error('จำนวนพร้อมใช้งานไม่เพียงพอ (พร้อมใช้ ' + sum.AVAILABLE + ' ' + unit + ')');
  }

  const existingAssignIds = new Set(rows_(db.assignments).map(a => key_(a[0])));
  const assignId = nextId_(existingAssignIds, 'ASG', 4);
  const assignRowNum = db.assignments.getLastRow() + 1;
  const now = new Date();
  const newAvailableScaled = toScaled_(sum.AVAILABLE) - toScaled_(qty);
  const prevLegacyStatus = r[3];

  commitTransaction_(
    db,
    {
      requestId: reqId,
      type: TX_TYPES.ASSIGN_PROJECT,
      equipmentId: eqId,
      assetId: assetId,
      quantity: qty,
      unit: unit,
      assignmentId: assignId,
      projectId: projectId,
      fromLocationId: key_(r[16]),
      toLocationId: locationId,
      fromBucket: BUCKETS.AVAILABLE,
      toBucket: BUCKETS.IN_USE,
      actorId: user.email || user.userId,
      personName: responsiblePerson,
      purpose: 'ประจำโครงการ ' + key_(proj[1]),
      condition: 'พร้อมใช้งาน',
      note: key_(data.note),
      timestamp: now
    },
    function () {
      db.assignments.getRange(assignRowNum, 1, 1, 11).setValues([[
        assignId,
        projectId,
        eqId,
        assetId,
        qty,
        safeText_(responsiblePerson),
        locationId,
        now,
        '',
        'กำลังใช้งาน',
        safeText_(data.note || '')
      ]]);
      db.e.getRange(found.row, 4).setValue(newAvailableScaled > 0 ? AVAILABLE : BORROWED);
    },
    function () {
      db.assignments.getRange(assignRowNum, 1, 1, 11).clearContent();
      db.e.getRange(found.row, 4).setValue(prevLegacyStatus);
    }
  );

  return buildEquipmentList_(db, user);
}

function returnProjectInternal_(db, user, data) {
  requireRole_(user, [ROLES.ADMIN, ROLES.STOREKEEPER], 'นำอุปกรณ์กลับเข้าคลังจากโครงการ');
  data = data || {};
  const reqId = key_(data.requestId);
  if (reqId && findCommittedByRequestId_(db, reqId)) return buildEquipmentList_(db, user);

  const assignId = key_(data.assignmentId);
  const assignRows = rows_(db.assignments);
  const idx = assignRows.findIndex(a => key_(a[0]) === assignId && key_(a[9]) === 'กำลังใช้งาน');
  if (idx < 0) throw new Error('ไม่พบรายการจัดสรรโครงการที่กำลังใช้งาน');

  const aRow = assignRows[idx];
  const eqId = key_(aRow[2]);
  const found = findEquipmentRow_(db, eqId);
  const r = found.r;
  const unit = key_(r[13]) || 'ชิ้น';

  const assignedQty = Number(aRow[4] || 0);
  const ledger = computeLedgerState_(db);
  const alreadyReturnedScaled = ledger.assignReturned[assignId] || 0;
  const remainingScaled = toScaled_(assignedQty) - alreadyReturnedScaled;
  if (remainingScaled <= 0) throw new Error('รายการจัดสรรนี้นำกลับครบแล้ว');

  const returnQty = (data.quantity !== undefined && data.quantity !== null && data.quantity !== '')
    ? parseQty_(data.quantity, unit, { decimals: getUnitDecimals_(unit) })
    : fromScaled_(remainingScaled);

  const returnScaled = toScaled_(returnQty);
  if (returnScaled > remainingScaled) {
    throw new Error('จำนวนนำกลับเกินจำนวนที่ประจำโครงการ (คงค้าง ' + fromScaled_(remainingScaled) + ' ' + unit + ')');
  }

  // BR-08: Damaged returns go to DAMAGED bucket
  const condition = key_(data.condition) || 'พร้อมใช้งาน';
  const toBucket = condition === 'ชำรุด' ? BUCKETS.DAMAGED
    : condition === 'สูญหาย' ? BUCKETS.LOST
    : BUCKETS.AVAILABLE;

  const isFullyReturned = (remainingScaled - returnScaled) === 0;
  const now = new Date();
  const sum = getBucketSummary_(ledger, eqId);
  const newAvailableScaled = toScaled_(sum.AVAILABLE) + (toBucket === BUCKETS.AVAILABLE ? returnScaled : 0);
  const toLocationId = data.toLocationId ? validateLocationExists_(db, data.toLocationId, false) : key_(r[16]);

  commitTransaction_(
    db,
    {
      requestId: reqId,
      type: TX_TYPES.RETURN_PROJECT,
      equipmentId: eqId,
      assetId: key_(aRow[3]),
      quantity: returnQty,
      unit: unit,
      assignmentId: assignId,
      projectId: key_(aRow[1]),
      fromLocationId: key_(aRow[6]),
      toLocationId: toLocationId,
      fromBucket: BUCKETS.IN_USE,
      toBucket: toBucket,
      actorId: user.email || user.userId,
      personName: key_(data.personName) || key_(aRow[5]),
      condition: condition,
      note: key_(data.note) || 'นำกลับเข้าคลังจากโครงการ',
      timestamp: now
    },
    function () {
      if (isFullyReturned) {
        db.assignments.getRange(idx + 2, 9, 1, 2).setValues([[now, 'นำกลับแล้ว']]);
      }
      db.e.getRange(found.row, 4).setValue(newAvailableScaled > 0 ? AVAILABLE : BORROWED);
    },
    function () {
      db.assignments.getRange(idx + 2, 9, 1, 2).setValues([[aRow[8], aRow[9]]]);
    }
  );

  return buildEquipmentList_(db, user);
}

function transferAssetInternal_(db, user, data) {
  requireRole_(user, [ROLES.ADMIN, ROLES.STOREKEEPER], 'เคลื่อนย้ายอุปกรณ์');
  data = data || {};
  const reqId = key_(data.requestId);
  if (reqId && findCommittedByRequestId_(db, reqId)) return buildEquipmentList_(db, user);

  const eqId = key_(data.equipmentId);
  const found = findEquipmentRow_(db, eqId);
  const r = found.r;
  const toLocationId = validateLocationExists_(db, data.toLocationId, true);
  const fromLocationId = key_(data.fromLocationId) || key_(r[16]);
  const unit = key_(r[13]) || 'ชิ้น';
  const qty = parseQty_(data.quantity || 1, unit, { decimals: getUnitDecimals_(unit) });
  const assetId = key_(data.assetId);
  const assignId = key_(data.assignmentId);

  commitTransaction_(
    db,
    {
      requestId: reqId,
      type: TX_TYPES.TRANSFER,
      equipmentId: eqId,
      assetId: assetId,
      assignmentId: assignId,
      projectId: key_(data.projectId),
      quantity: qty,
      unit: unit,
      fromLocationId: fromLocationId,
      toLocationId: toLocationId,
      fromBucket: '',
      toBucket: '', // TRANSFER never changes stock totals!
      actorId: user.email || user.userId,
      personName: key_(data.personName) || user.displayName,
      note: key_(data.note) || 'เคลื่อนย้ายสถานที่',
      timestamp: new Date()
    },
    function () {
      if (assetId) {
        const aRows = rows_(db.assets);
        const aIdx = aRows.findIndex(a => key_(a[0]) === assetId);
        if (aIdx >= 0) db.assets.getRange(aIdx + 2, 5).setValue(toLocationId);
      } else if (assignId) {
        const asRows = rows_(db.assignments);
        const asIdx = asRows.findIndex(a => key_(a[0]) === assignId);
        if (asIdx >= 0) db.assignments.getRange(asIdx + 2, 7).setValue(toLocationId);
      } else {
        db.e.getRange(found.row, 17).setValue(toLocationId);
      }
    }
  );

  return buildEquipmentList_(db, user);
}

function changeConditionInternal_(db, user, data) {
  data = data || {};
  const isDispose = bool_(data.dispose, false);
  if (isDispose) {
    requireRole_(user, [ROLES.ADMIN], 'ตัดจำหน่ายอุปกรณ์');
  } else {
    requireRole_(user, [ROLES.ADMIN, ROLES.STOREKEEPER], 'เปลี่ยนสภาพอุปกรณ์');
  }

  const reqId = key_(data.requestId);
  if (reqId && findCommittedByRequestId_(db, reqId)) return buildEquipmentList_(db, user);

  const eqId = key_(data.equipmentId);
  const found = findEquipmentRow_(db, eqId);
  const r = found.r;
  const unit = key_(r[13]) || 'ชิ้น';
  const qty = parseQty_(data.quantity, unit, { decimals: getUnitDecimals_(unit) });

  const fromBucket = key_(data.fromBucket);
  const toBucket = isDispose ? '' : key_(data.toBucket);
  const allowedSource = [BUCKETS.AVAILABLE, BUCKETS.DAMAGED, BUCKETS.REPAIR, BUCKETS.LOST, BUCKETS.RETIRED];
  const allowedDest = [BUCKETS.AVAILABLE, BUCKETS.DAMAGED, BUCKETS.REPAIR, BUCKETS.LOST, BUCKETS.RETIRED];

  if (!allowedSource.includes(fromBucket)) throw new Error('สถานะต้นทางไม่ถูกต้อง (ห้ามเปลี่ยนตรงจากยืมอยู่หรือประจำโครงการ)');
  if (!isDispose) {
    if (!allowedDest.includes(toBucket)) throw new Error('สถานะปลายทางไม่ถูกต้อง');
    if (fromBucket === toBucket) throw new Error('สถานะต้นทางและปลายทางต้องต่างกัน');
  }
  const reason = key_(data.reason || data.note);
  if (!reason) throw new Error('กรุณาระบุเหตุผลการเปลี่ยนสภาพ/ตัดจำหน่าย');

  const ledger = computeLedgerState_(db);
  const sum = getBucketSummary_(ledger, eqId);
  if (toScaled_(qty) > toScaled_(sum[fromBucket])) {
    throw new Error('จำนวนในสถานะ "' + BUCKET_LABELS[fromBucket] + '" ไม่เพียงพอ (มี ' + sum[fromBucket] + ' ' + unit + ')');
  }

  const newAvailableScaled = toScaled_(sum.AVAILABLE)
    - (fromBucket === BUCKETS.AVAILABLE ? toScaled_(qty) : 0)
    + (toBucket === BUCKETS.AVAILABLE ? toScaled_(qty) : 0);

  commitTransaction_(
    db,
    {
      requestId: reqId,
      type: isDispose ? TX_TYPES.DISPOSE : TX_TYPES.CONDITION_CHANGE,
      equipmentId: eqId,
      assetId: key_(data.assetId),
      quantity: qty,
      unit: unit,
      fromBucket: fromBucket,
      toBucket: toBucket,
      actorId: user.email || user.userId,
      personName: user.displayName,
      condition: toBucket ? BUCKET_LABELS[toBucket] : 'ตัดจำหน่าย',
      note: reason,
      timestamp: new Date()
    },
    function () {
      db.e.getRange(found.row, 4).setValue(newAvailableScaled > 0 ? AVAILABLE : BORROWED);
      if (data.assetId && toBucket) {
        const aRows = rows_(db.assets);
        const aIdx = aRows.findIndex(a => key_(a[0]) === key_(data.assetId));
        if (aIdx >= 0) db.assets.getRange(aIdx + 2, 4).setValue(BUCKET_LABELS[toBucket]);
      }
    }
  );

  appendAudit_(db, user, isDispose ? 'DISPOSE' : 'CONDITION_CHANGE', eqId, { bucket: fromBucket, qty: sum[fromBucket] }, { fromBucket: fromBucket, toBucket: toBucket, qty: qty }, reason, reqId);
  SpreadsheetApp.flush();
  return buildEquipmentList_(db, user);
}

// Stock Take & Adjustment (PR-04, PR-05, AT-19)
function submitStockTakeInternal_(db, user, data) {
  requireRole_(user, [ROLES.ADMIN, ROLES.STOREKEEPER], 'บันทึกการตรวจนับสต็อก');
  data = data || {};
  const eqId = key_(data.equipmentId);
  const found = findEquipmentRow_(db, eqId);
  const r = found.r;
  const unit = key_(r[13]) || 'ชิ้น';

  const countedQty = parseQty_(data.countedQty, unit, { decimals: getUnitDecimals_(unit), allowZero: true });
  const ledger = computeLedgerState_(db);
  const sum = getBucketSummary_(ledger, eqId);
  const systemQty = sum.AVAILABLE;
  const variance = fromScaled_(toScaled_(countedQty) - toScaled_(systemQty));

  const existingIds = new Set(rows_(db.stockTakes).map(s => key_(s[0])));
  const stockTakeId = nextId_(existingIds, 'ST', 4);
  const now = new Date();
  const status = variance === 0 ? 'MATCHED' : 'PENDING';

  db.stockTakes.getRange(db.stockTakes.getLastRow() + 1, 1, 1, 13).setValues([[
    stockTakeId,
    eqId,
    systemQty,
    countedQty,
    variance,
    unit,
    status,
    safeText_(user.email || user.userId),
    '',
    safeText_(data.reason || ''),
    now,
    '',
    ''
  ]]);

  appendAudit_(db, user, 'STOCK_TAKE', stockTakeId, { equipmentId: eqId, systemQty: systemQty }, { countedQty: countedQty, variance: variance, status: status }, data.reason || 'ตรวจนับสต็อก', data.requestId);
  SpreadsheetApp.flush();
  return {
    stockTakeId: stockTakeId,
    equipmentId: eqId,
    systemQty: systemQty,
    countedQty: countedQty,
    variance: variance,
    unit: unit,
    status: status
  };
}

function adjustStockInternal_(db, user, data) {
  requireRole_(user, [ROLES.ADMIN], 'ปรับยอดสต็อก');
  data = data || {};
  const reqId = key_(data.requestId);
  if (reqId && findCommittedByRequestId_(db, reqId)) return buildEquipmentList_(db, user);

  const eqId = key_(data.equipmentId);
  const found = findEquipmentRow_(db, eqId);
  const r = found.r;
  const unit = key_(r[13]) || 'ชิ้น';
  const reason = key_(data.reason);
  if (!reason) throw new Error('กรุณาระบุเหตุผลการปรับยอด');

  const ledger = computeLedgerState_(db);
  const sum = getBucketSummary_(ledger, eqId);

  let deltaScaled;
  if (data.newAvailable !== undefined && data.newAvailable !== '' && data.newAvailable !== null) {
    const target = parseQty_(data.newAvailable, unit, { decimals: getUnitDecimals_(unit), allowZero: true });
    deltaScaled = toScaled_(target) - toScaled_(sum.AVAILABLE);
  } else {
    const deltaNum = Number(data.delta);
    if (!Number.isFinite(deltaNum) || deltaNum === 0) throw new Error('กรุณาระบุจำนวนที่ต้องการปรับ (ต้องไม่ใช่ 0)');
    parseQty_(Math.abs(deltaNum), unit, { decimals: getUnitDecimals_(unit) });
    deltaScaled = toScaled_(deltaNum);
  }

  if (deltaScaled === 0) throw new Error('ยอดใหม่ตรงกับยอดในระบบแล้ว ไม่จำเป็นต้องปรับยอด');

  const newAvailableScaled = toScaled_(sum.AVAILABLE) + deltaScaled;
  if (newAvailableScaled < 0) throw new Error('ไม่สามารถปรับยอดให้คงเหลือติดลบได้');

  const absQty = fromScaled_(Math.abs(deltaScaled));
  const isIncrease = deltaScaled > 0;

  const result = commitTransaction_(
    db,
    {
      requestId: reqId,
      type: TX_TYPES.ADJUST,
      equipmentId: eqId,
      quantity: absQty,
      unit: unit,
      fromBucket: isIncrease ? '' : BUCKETS.AVAILABLE,
      toBucket: isIncrease ? BUCKETS.AVAILABLE : '',
      actorId: user.email || user.userId,
      personName: user.displayName,
      note: reason,
      timestamp: new Date()
    },
    function () {
      db.e.getRange(found.row, 4).setValue(newAvailableScaled > 0 ? AVAILABLE : BORROWED);
    }
  );

  appendAudit_(db, user, 'ADJUST_STOCK', eqId, { available: sum.AVAILABLE }, { available: fromScaled_(newAvailableScaled), delta: fromScaled_(deltaScaled), txId: result.txId }, reason, reqId);
  SpreadsheetApp.flush();
  return { equipment: buildEquipmentList_(db, user), txId: result.txId, newAvailable: fromScaled_(newAvailableScaled) };
}

function approveStockTakeInternal_(db, user, stockTakeId, approve, reason) {
  requireRole_(user, [ROLES.ADMIN], 'อนุมัติผลตรวจนับสต็อก');
  const stId = key_(stockTakeId);
  const stRows = rows_(db.stockTakes);
  const idx = stRows.findIndex(r => key_(r[0]) === stId);
  if (idx < 0) throw new Error('ไม่พบรายการตรวจนับ: ' + stId);

  const row = stRows[idx];
  if (key_(row[6]) !== 'PENDING') throw new Error('รายการตรวจนับนี้ดำเนินการไปแล้ว');

  const now = new Date();
  if (!approve) {
    db.stockTakes.getRange(idx + 2, 7, 1, 6).setValues([['REJECTED', row[7], safeText_(user.email || user.userId), safeText_(reason || row[9]), row[10], now]]);
    appendAudit_(db, user, 'REJECT_STOCK_TAKE', stId, { status: 'PENDING' }, { status: 'REJECTED' }, reason || 'ไม่อนุมัติการปรับยอด', '');
    SpreadsheetApp.flush();
    return { ok: true, status: 'REJECTED' };
  }

  const eqId = key_(row[1]);
  const countedQty = Number(row[3]);
  const adj = adjustStockInternal_(db, user, {
    equipmentId: eqId,
    newAvailable: countedQty,
    reason: (reason ? reason + ' | ' : '') + 'ปรับยอดตามผลการตรวจนับ ' + stId + (row[9] ? ' (' + row[9] + ')' : ''),
    requestId: 'ST-ADJ-' + stId
  });

  db.stockTakes.getRange(idx + 2, 7, 1, 7).setValues([['APPROVED', row[7], safeText_(user.email || user.userId), safeText_(reason || row[9]), row[10], now, adj.txId]]);
  SpreadsheetApp.flush();
  return { ok: true, status: 'APPROVED', txId: adj.txId, newAvailable: adj.newAvailable };
}

function reverseTransactionInternal_(db, user, txId, reason, requestId) {
  requireRole_(user, [ROLES.ADMIN], 'กลับรายการธุรกรรม');
  const targetId = key_(txId);
  const reqId = key_(requestId) || ('REV-' + targetId);
  if (findCommittedByRequestId_(db, reqId)) return buildEquipmentList_(db, user);
  if (!key_(reason)) throw new Error('กรุณาระบุเหตุผลการกลับรายการ');

  const txRows = rows_(db.tx);
  const orig = txRows.find(r => key_(r[0]) === targetId && key_(r[20]) === TX_STATES.COMMITTED);
  if (!orig) throw new Error('ไม่พบธุรกรรมที่ต้องการกลับรายการ');

  const origType = key_(orig[2]);
  if ([TX_TYPES.BORROW, TX_TYPES.RETURN, TX_TYPES.ASSIGN_PROJECT, TX_TYPES.RETURN_PROJECT, TX_TYPES.REVERSAL].includes(origType)) {
    throw new Error('ธุรกรรมประเภท ' + origType + ' ไม่สามารถกลับรายการตรงได้ กรุณาใช้ธุรกรรมคืนหรือปรับยอดแทน');
  }

  const eqId = key_(orig[3]);
  const qty = Number(orig[5] || 0);
  const origFrom = key_(orig[12]);
  const origTo = key_(orig[13]);

  // Reversing flips FromBucket and ToBucket; ensure source bucket has enough stock
  const ledger = computeLedgerState_(db);
  const sum = getBucketSummary_(ledger, eqId);
  if (origTo && toScaled_(qty) > toScaled_(sum[origTo])) {
    throw new Error('ไม่สามารถกลับรายการได้ เนื่องจากยอดในกลุ่ม ' + BUCKET_LABELS[origTo] + ' ไม่เพียงพอ');
  }

  commitTransaction_(db, {
    requestId: reqId,
    type: TX_TYPES.REVERSAL,
    equipmentId: eqId,
    quantity: qty,
    unit: key_(orig[6]) || 'ชิ้น',
    fromBucket: origTo,
    toBucket: origFrom,
    actorId: user.email || user.userId,
    personName: user.displayName,
    note: 'กลับรายการ ' + targetId + ': ' + key_(reason),
    timestamp: new Date()
  });

  appendAudit_(db, user, 'REVERSAL', targetId, { origType: origType, qty: qty }, { reversedBy: reqId }, reason, reqId);
  reconcileLedgerInternal_(db, { fix: true });
  return buildEquipmentList_(db, user);
}

// Dashboard & Reporting Service (FR-09, BR-11, BR-12)
function getDashboardInternal_(db, user, filters) {
  const f = filters || {};
  const period = key_(f.period) || 'monthly'; // 'daily' | 'monthly' | 'yearly'
  const items = buildEquipmentList_(db, user, { includeInactive: false });
  const now = new Date();

  let stockValue = 0;
  let totalAssetValue = 0;
  let overdueCount = 0;
  let lowStockCount = 0;
  let outOfStockCount = 0;
  let activeLoanCount = 0;
  const byUnit = {}; // unit -> { available, borrowed, inUse, damaged, repair, totalBook, itemCount }
  const activeBorrowers = [];
  const overdueLoans = [];
  const lowStockItems = [];
  const consumableSummary = [];

  items.forEach(item => {
    stockValue += item.stockValue;
    totalAssetValue += item.totalValue;

    if (!byUnit[item.unit]) {
      byUnit[item.unit] = { unit: item.unit, available: 0, borrowed: 0, inUse: 0, damaged: 0, repair: 0, totalBook: 0, itemCount: 0 };
    }
    const u = byUnit[item.unit];
    u.available = fromScaled_(toScaled_(u.available) + toScaled_(item.available));
    u.borrowed = fromScaled_(toScaled_(u.borrowed) + toScaled_(item.borrowed));
    u.inUse = fromScaled_(toScaled_(u.inUse) + toScaled_(item.inUse));
    u.damaged = fromScaled_(toScaled_(u.damaged) + toScaled_(item.damaged));
    u.repair = fromScaled_(toScaled_(u.repair) + toScaled_(item.repair));
    u.totalBook = fromScaled_(toScaled_(u.totalBook) + toScaled_(item.totalBook));
    u.itemCount++;

    if (item.isLowStock) {
      lowStockCount++;
      lowStockItems.push({ id: item.id, name: item.name, available: item.available, minimumStock: item.minimumStock, unit: item.unit, status: 'ใกล้หมด' });
    }
    if (item.isOutOfStock) {
      outOfStockCount++;
      lowStockItems.push({ id: item.id, name: item.name, available: 0, minimumStock: item.minimumStock, unit: item.unit, status: 'หมดคลัง' });
    }

    if (item.trackingType === TRACKING_TYPES.CONSUMABLE) {
      consumableSummary.push({
        id: item.id,
        name: item.name,
        unit: item.unit,
        opening: item.opening,
        received: item.received,
        consumed: item.consumed,
        available: item.available,
        minimumStock: item.minimumStock,
        isLowStock: item.isLowStock,
        isOutOfStock: item.isOutOfStock
      });
    }

    item.loans.forEach(loan => {
      activeLoanCount++;
      const entry = {
        loanId: loan.id,
        equipmentId: item.id,
        equipmentName: item.name,
        borrowerName: loan.name,
        outstandingQuantity: loan.outstandingQuantity,
        borrowedQuantity: loan.borrowedQuantity,
        unit: item.unit,
        borrowDate: loan.date,
        dueDate: loan.dueDate,
        duration: loan.duration,
        isOverdue: loan.isOverdue,
        purpose: loan.purpose
      };
      activeBorrowers.push(entry);
      if (loan.isOverdue) {
        overdueCount++;
        overdueLoans.push(entry);
      }
    });
  });

  // Time-series statistics (FR-09-08)
  const txRows = rows_(db.tx);
  const startDate = parseDate_(f.startDate);
  const endDate = parseDate_(f.endDate);
  const bucketsByPeriod = {};

  txRows.forEach(r => {
    if (key_(r[20]) !== TX_STATES.COMMITTED) return;
    const type = key_(r[2]);
    if (![TX_TYPES.RECEIVE, TX_TYPES.ISSUE, TX_TYPES.BORROW, TX_TYPES.RETURN].includes(type)) return;
    const ts = parseDate_(r[19]);
    if (!ts) return;
    if (startDate && ts.getTime() < startDate.getTime()) return;
    if (endDate && ts.getTime() > endDate.getTime() + 86399999) return;

    const pattern = period === 'daily' ? 'yyyy-MM-dd' : period === 'yearly' ? 'yyyy' : 'yyyy-MM';
    const label = Utilities.formatDate(ts, db.tz, pattern);
    if (!bucketsByPeriod[label]) {
      bucketsByPeriod[label] = { period: label, RECEIVE: 0, ISSUE: 0, BORROW: 0, RETURN: 0, totalTx: 0 };
    }
    bucketsByPeriod[label][type]++;
    bucketsByPeriod[label].totalTx++;
  });

  const statsSeries = Object.keys(bucketsByPeriod).sort().slice(-12).map(k => bucketsByPeriod[k]);

  return {
    generatedAt: formatDate_(now, db.tz),
    kpis: {
      totalItems: items.length, // Unique IDs (BR-12, FR-09-01)
      stockValue: roundMoney_(stockValue), // Available * UnitPrice (BR-11)
      totalAssetValue: roundMoney_(totalAssetValue), // TotalBook * UnitPrice (BR-11, separate!)
      activeLoanCount: activeLoanCount,
      overdueCount: overdueCount,
      lowStockCount: lowStockCount,
      outOfStockCount: outOfStockCount,
      damagedItemCount: items.filter(i => i.damaged > 0).length,
      repairItemCount: items.filter(i => i.repair > 0).length
    },
    unitSummaries: Object.values(byUnit),
    activeBorrowers: activeBorrowers,
    overdueLoans: overdueLoans,
    lowStockItems: lowStockItems,
    consumableSummary: consumableSummary,
    statsSeries: statsSeries,
    period: period
  };
}

function getTransactionsInternal_(db, user, filters) {
  const f = filters || {};
  const isStaff = user && (user.role === ROLES.ADMIN || user.role === ROLES.STOREKEEPER);
  const startDate = parseDate_(f.startDate);
  const endDate = parseDate_(f.endDate);
  const eqNameMap = {};
  rows_(db.e).forEach(r => { if (key_(r[0])) eqNameMap[key_(r[0])] = key_(r[1]); });
  const projNameMap = {};
  rows_(db.projects).forEach(r => { if (key_(r[0])) projNameMap[key_(r[0])] = key_(r[1]); });
  const locNameMap = {};
  rows_(db.locations).forEach(r => { if (key_(r[0])) locNameMap[key_(r[0])] = key_(r[1]); });

  let list = rows_(db.tx)
    .filter(r => key_(r[0]) && key_(r[20]) === TX_STATES.COMMITTED)
    .map(r => {
      const ts = parseDate_(r[19]);
      return {
        transactionId: key_(r[0]),
        requestId: key_(r[1]),
        type: key_(r[2]),
        equipmentId: key_(r[3]),
        equipmentName: eqNameMap[key_(r[3])] || key_(r[3]),
        assetId: key_(r[4]),
        quantity: Number(r[5] || 0),
        unit: key_(r[6]),
        loanId: key_(r[7]),
        assignmentId: key_(r[8]),
        projectId: key_(r[9]),
        projectName: projNameMap[key_(r[9])] || '',
        fromLocationId: key_(r[10]),
        fromLocationName: locNameMap[key_(r[10])] || '',
        toLocationId: key_(r[11]),
        toLocationName: locNameMap[key_(r[11])] || '',
        fromBucket: key_(r[12]),
        toBucket: key_(r[13]),
        actorId: key_(r[14]),
        personName: key_(r[15]),
        purpose: key_(r[16]),
        condition: key_(r[17]),
        note: key_(r[18]),
        timestamp: formatDate_(ts, db.tz),
        timestampMs: ts ? ts.getTime() : 0
      };
    });

  // RBAC: Regular User sees only their own transactions
  if (!isStaff && user) {
    const uEmail = (user.email || '').toLowerCase();
    const uId = (user.userId || '').toLowerCase();
    const uName = (user.displayName || '').toLowerCase();
    list = list.filter(t =>
      t.actorId.toLowerCase() === uEmail ||
      t.actorId.toLowerCase() === uId ||
      t.personName.toLowerCase() === uName
    );
  }

  if (f.type && f.type !== 'all') list = list.filter(t => t.type === f.type);
  if (f.equipmentId) list = list.filter(t => t.equipmentId === key_(f.equipmentId));
  if (f.projectId) list = list.filter(t => t.projectId === key_(f.projectId));
  if (startDate) list = list.filter(t => t.timestampMs >= startDate.getTime());
  if (endDate) list = list.filter(t => t.timestampMs <= endDate.getTime() + 86399999);
  if (f.search) {
    const q = key_(f.search).toLowerCase();
    list = list.filter(t =>
      t.transactionId.toLowerCase().includes(q) ||
      t.equipmentId.toLowerCase().includes(q) ||
      t.equipmentName.toLowerCase().includes(q) ||
      t.personName.toLowerCase().includes(q) ||
      t.note.toLowerCase().includes(q) ||
      t.purpose.toLowerCase().includes(q)
    );
  }

  list.sort((a, b) => b.timestampMs - a.timestampMs);
  const limit = Math.min(500, Math.max(10, parseInt(f.limit, 10) || 200));
  return list.slice(0, limit);
}

function saveMasterDataInternal_(db, user, payload) {
  requireRole_(user, [ROLES.ADMIN, ROLES.STOREKEEPER], 'จัดการข้อมูลมาตรฐาน');
  payload = payload || {};
  const kind = key_(payload.kind);

  if (kind === 'category') {
    const name = key_(payload.name);
    if (!name || name.length > 100) throw new Error('กรุณากรอกชื่อหมวดหมู่ให้ถูกต้อง');
    const aliases = key_(payload.legacyAliases);
    const isActive = payload.isActive !== undefined ? bool_(payload.isActive, true) : true;
    const catRows = rows_(db.categories);

    if (payload.id) {
      const idx = catRows.findIndex(r => key_(r[0]) === key_(payload.id));
      if (idx < 0) throw new Error('ไม่พบหมวดหมู่');
      db.categories.getRange(idx + 2, 2, 1, 3).setValues([[safeText_(name), isActive, safeText_(aliases)]]);
      appendAudit_(db, user, 'UPDATE_CATEGORY', key_(payload.id), { name: catRows[idx][1] }, { name: name, isActive: isActive }, 'แก้ไขหมวดหมู่', '');
    } else {
      if (catRows.some(r => key_(r[1]).toLowerCase() === name.toLowerCase())) throw new Error('มีหมวดหมู่นี้อยู่แล้ว');
      const id = nextId_(new Set(catRows.map(r => key_(r[0]))), 'CAT', 3);
      db.categories.getRange(db.categories.getLastRow() + 1, 1, 1, 4).setValues([[id, safeText_(name), true, safeText_(aliases)]]);
      appendAudit_(db, user, 'ADD_CATEGORY', id, null, { name: name }, 'เพิ่มหมวดหมู่', '');
    }
  } else if (kind === 'location') {
    const name = key_(payload.name);
    if (!name || name.length > 120) throw new Error('กรุณากรอกชื่อสถานที่ให้ถูกต้อง');
    const desc = key_(payload.description);
    const isActive = payload.isActive !== undefined ? bool_(payload.isActive, true) : true;
    const locRows = rows_(db.locations);

    if (payload.id) {
      const idx = locRows.findIndex(r => key_(r[0]) === key_(payload.id));
      if (idx < 0) throw new Error('ไม่พบสถานที่');
      db.locations.getRange(idx + 2, 2, 1, 3).setValues([[safeText_(name), safeText_(desc), isActive]]);
      appendAudit_(db, user, 'UPDATE_LOCATION', key_(payload.id), { name: locRows[idx][1] }, { name: name }, 'แก้ไขสถานที่', '');
    } else {
      const id = nextId_(new Set(locRows.map(r => key_(r[0]))), 'LOC', 3);
      db.locations.getRange(db.locations.getLastRow() + 1, 1, 1, 4).setValues([[id, safeText_(name), safeText_(desc), true]]);
      appendAudit_(db, user, 'ADD_LOCATION', id, null, { name: name }, 'เพิ่มสถานที่', '');
    }
  } else if (kind === 'project') {
    const name = key_(payload.name);
    if (!name || name.length > 150) throw new Error('กรุณากรอกชื่อโครงการ');
    const resp = key_(payload.responsiblePerson);
    const locId = payload.locationId ? validateLocationExists_(db, payload.locationId, false) : '';
    const status = key_(payload.status) || 'กำลังดำเนินการ';
    const note = key_(payload.note);
    const projRows = rows_(db.projects);
    const now = new Date();

    if (payload.id) {
      const idx = projRows.findIndex(r => key_(r[0]) === key_(payload.id));
      if (idx < 0) throw new Error('ไม่พบโครงการ');
      db.projects.getRange(idx + 2, 2, 1, 7).setValues([[safeText_(name), safeText_(resp), locId, safeText_(status), safeText_(note), projRows[idx][6] || now, now]]);
      appendAudit_(db, user, 'UPDATE_PROJECT', key_(payload.id), { name: projRows[idx][1] }, { name: name, status: status }, 'แก้ไขโครงการ', '');
    } else {
      const id = nextId_(new Set(projRows.map(r => key_(r[0]))), 'PRJ', 3);
      db.projects.getRange(db.projects.getLastRow() + 1, 1, 1, 8).setValues([[id, safeText_(name), safeText_(resp), locId, safeText_(status), safeText_(note), now, now]]);
      appendAudit_(db, user, 'ADD_PROJECT', id, null, { name: name }, 'เพิ่มโครงการ', '');
    }
  } else if (kind === 'unit') {
    const name = key_(payload.name);
    const decimals = Math.min(3, Math.max(0, parseInt(payload.decimals, 10) || 0));
    if (!name || name.length > 30) throw new Error('กรุณากรอกชื่อหน่วยนับ');
    const units = getUnitsConfig_();
    const existing = units.find(u => u.name === name);
    if (existing) existing.decimals = decimals;
    else units.push({ name: name, decimals: decimals });
    PropertiesService.getScriptProperties().setProperty('UNITS_CONFIG', JSON.stringify(units));
    appendAudit_(db, user, 'SAVE_UNIT', name, null, { name: name, decimals: decimals }, 'จัดการหน่วยนับ', '');
  } else {
    throw new Error('ชนิดข้อมูลมาตรฐานไม่ถูกต้อง');
  }

  SpreadsheetApp.flush();
  return getMasterDataInternal_(db);
}

function saveUserInternal_(db, user, payload) {
  requireRole_(user, [ROLES.ADMIN], 'จัดการสิทธิ์ผู้ใช้งาน');
  payload = payload || {};
  const email = key_(payload.email).toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('รูปแบบอีเมลไม่ถูกต้อง');
  const displayName = key_(payload.displayName) || email.split('@')[0];
  const role = key_(payload.role);
  if (!Object.values(ROLES).includes(role)) throw new Error('บทบาทผู้ใช้ไม่ถูกต้อง');
  const isActive = payload.isActive !== undefined ? bool_(payload.isActive, true) : true;

  const userRows = rows_(db.users);
  if (payload.userId) {
    const idx = userRows.findIndex(r => key_(r[0]) === key_(payload.userId));
    if (idx < 0) throw new Error('ไม่พบผู้ใช้งาน');
    db.users.getRange(idx + 2, 2, 1, 4).setValues([[safeText_(email), safeText_(displayName), role, isActive]]);
    appendAudit_(db, user, 'UPDATE_USER', key_(payload.userId), { email: userRows[idx][1], role: userRows[idx][3] }, { email: email, role: role, isActive: isActive }, 'แก้ไขสิทธิ์ผู้ใช้', '');
  } else {
    if (userRows.some(r => key_(r[1]).toLowerCase() === email)) throw new Error('อีเมลนี้มีในระบบแล้ว');
    const id = nextId_(new Set(userRows.map(r => key_(r[0]))), 'USR', 3);
    db.users.getRange(db.users.getLastRow() + 1, 1, 1, 5).setValues([[id, safeText_(email), safeText_(displayName), role, isActive]]);
    appendAudit_(db, user, 'ADD_USER', id, null, { email: email, role: role }, 'เพิ่มผู้ใช้', '');
  }
  SpreadsheetApp.flush();
  return rows_(db.users).filter(r => key_(r[0])).map(r => ({
    userId: key_(r[0]), email: key_(r[1]), displayName: key_(r[2]), role: key_(r[3]), isActive: bool_(r[4], true)
  }));
}

function addAssetInstanceInternal_(db, user, data) {
  requireRole_(user, [ROLES.ADMIN, ROLES.STOREKEEPER], 'เพิ่มทะเบียนครุภัณฑ์รายชิ้น');
  data = data || {};
  const eqId = key_(data.equipmentId);
  findEquipmentRow_(db, eqId);
  const sn = key_(data.serialNumber);
  if (sn) validateSerialUnique_(db, sn, '');
  const locId = data.locationId ? validateLocationExists_(db, data.locationId, false) : '';
  const condition = key_(data.condition) || 'พร้อมใช้งาน';
  const now = new Date();
  const assetId = nextId_(new Set(rows_(db.assets).map(r => key_(r[0]))), 'AST', 4);
  db.assets.getRange(db.assets.getLastRow() + 1, 1, 1, 9).setValues([[
    assetId, eqId, safeText_(sn), condition, locId, true, safeText_(data.note || ''), now, now
  ]]);
  appendAudit_(db, user, 'ADD_ASSET_INSTANCE', assetId, null, { equipmentId: eqId, serialNumber: sn }, 'เพิ่มครุภัณฑ์รายชิ้น', '');
  SpreadsheetApp.flush();
  return buildEquipmentList_(db, user);
}

// ============================================================================
// 8. IMAGE STORAGE SERVICE (PRIVATE DRIVE)
// ============================================================================

function extractDriveFileId_(rawUrl) {
  const s = key_(rawUrl).replace(/^'+/, '');
  if (!s) return '';
  let m = /drive\.google\.com\/file\/d\/([\w-]{10,})/i.exec(s);
  if (m) return m[1];
  m = /drive\.google\.com\/(?:open|uc|thumbnail)\?(?:[^#]*&)?id=([\w-]{10,})/i.exec(s);
  if (m) return m[1];
  m = /lh3\.googleusercontent\.com\/d\/([\w-]{10,})/i.exec(s);
  if (m) return m[1];
  return '';
}

function saveImage_(data, id) {
  if (typeof data !== 'string' || data.length > 2800000) {
    throw new Error('รูปภาพที่ประมวลผลแล้วมีขนาดเกินขีดจำกัด กรุณาลองใหม่');
  }
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(data);
  if (!m) throw new Error('รองรับ JPG, PNG และ WebP เท่านั้น');
  const bytes = Utilities.base64Decode(m[2]);
  if (!bytes.length || bytes.length > 2097152) throw new Error('ขนาดรูปภาพไม่ถูกต้อง');
  const b = bytes.map(x => x & 255);
  const valid = m[1] === 'jpeg'
    ? (b[0] === 255 && b[1] === 216 && b[2] === 255)
    : m[1] === 'png'
      ? (b.slice(0, 8).join(',') === '137,80,78,71,13,10,26,10')
      : (b.slice(0, 4).join(',') === '82,73,70,70' && b.slice(8, 12).join(',') === '87,69,66,80');
  if (!valid) throw new Error('ไฟล์ไม่ใช่รูปภาพที่รองรับ');

  const props = PropertiesService.getScriptProperties();
  let folderId = props.getProperty('IMAGE_FOLDER_ID');
  let folder = null;
  if (folderId) {
    try { folder = DriveApp.getFolderById(folderId); } catch (e) { folder = null; }
  }
  if (!folder && typeof DriveApp.getFoldersByName === 'function') {
    try {
      const existing = DriveApp.getFoldersByName('Equipment Hub Images');
      if (existing.hasNext()) folder = existing.next();
    } catch (e) { folder = null; }
  }
  if (!folder) {
    folder = DriveApp.createFolder('Equipment Hub Images');
  }
  props.setProperty('IMAGE_FOLDER_ID', folder.getId());
  const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
  return folder.createFile(Utilities.newBlob(bytes, 'image/' + m[1], id + '-' + Utilities.getUuid() + '.' + ext));
}

// ============================================================================
// 9. PUBLIC APPS SCRIPT RPC ENDPOINTS & WEB APP ENTRY
// ============================================================================

function doGet() {
  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle('EQUIPMENT HUB 2.0 — ระบบบริหารจัดการคลังอุปกรณ์และวัสดุ')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function getAppUrl() {
  return wrapRpc_(() => ScriptApp.getService().getUrl());
}

function getAppBootstrap() {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    const permissions = getPermissions_(user.role);
    const masterData = getMasterDataInternal_(db);
    const equipment = buildEquipmentList_(db, user);
    const dashboard = getDashboardInternal_(db, user, { period: 'monthly' });
    let appUrl = '';
    try { appUrl = ScriptApp.getService().getUrl() || ''; } catch (e) {}
    return {
      version: APP_VERSION,
      schemaVersion: SCHEMA_VERSION,
      appUrl: appUrl,
      authMode: getAuthMode_(),
      user: user,
      permissions: permissions,
      masterData: masterData,
      equipment: equipment,
      dashboard: dashboard
    };
  }));
}

function getEquipment(filters) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return buildEquipmentList_(db, user, filters);
  }));
}

function addEquipment(data) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return addEquipmentInternal_(db, user, data);
  }));
}

function updateEquipment(id, data, version) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return updateEquipmentInternal_(db, user, id, data, version);
  }));
}

function softDeleteEquipment(id, reason, version) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return softDeleteEquipmentInternal_(db, user, id, reason, version);
  }));
}

function addAssetInstance(data) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return addAssetInstanceInternal_(db, user, data);
  }));
}

function borrowEquipment(id, name, quantity, options) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return borrowEquipmentInternal_(db, user, id, name, quantity, options);
  }));
}

function returnEquipment(id, transactionId, options) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return returnEquipmentInternal_(db, user, id, transactionId, options);
  }));
}

function receiveStock(data) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return receiveStockInternal_(db, user, data);
  }));
}

function issueStock(data) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return issueStockInternal_(db, user, data);
  }));
}

function assignProject(data) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return assignProjectInternal_(db, user, data);
  }));
}

function returnProject(data) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return returnProjectInternal_(db, user, data);
  }));
}

function transferAsset(data) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return transferAssetInternal_(db, user, data);
  }));
}

function changeCondition(data) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return changeConditionInternal_(db, user, data);
  }));
}

function getTransactions(filters) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return getTransactionsInternal_(db, user, filters);
  }));
}

function getAuditLogs(filters) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    requireRole_(user, [ROLES.ADMIN, ROLES.STOREKEEPER], 'ดูบันทึกการตรวจสอบ');
    const f = filters || {};
    const limit = Math.min(300, Math.max(10, parseInt(f.limit, 10) || 100));
    return rows_(db.audit)
      .filter(r => key_(r[0]))
      .map(r => ({
        auditId: key_(r[0]),
        actorId: key_(r[1]),
        action: key_(r[2]),
        entityId: key_(r[3]),
        before: key_(r[4]),
        after: key_(r[5]),
        reason: key_(r[6]),
        timestamp: formatDate_(r[7], db.tz),
        timestampMs: parseDate_(r[7]) ? parseDate_(r[7]).getTime() : 0,
        requestId: key_(r[8])
      }))
      .sort((a, b) => b.timestampMs - a.timestampMs)
      .slice(0, limit);
  }));
}

function getDashboard(filters) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return getDashboardInternal_(db, user, filters);
  }));
}

function getMasterData() {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    getCurrentUser_(db);
    return getMasterDataInternal_(db);
  }));
}

function saveMasterData(data) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return saveMasterDataInternal_(db, user, data);
  }));
}

function getUsers() {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    requireRole_(user, [ROLES.ADMIN], 'ดูรายชื่อผู้ใช้งาน');
    return rows_(db.users).filter(r => key_(r[0])).map(r => ({
      userId: key_(r[0]),
      email: key_(r[1]),
      displayName: key_(r[2]),
      role: key_(r[3]),
      isActive: bool_(r[4], true)
    }));
  }));
}

function saveUser(data) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return saveUserInternal_(db, user, data);
  }));
}

function saveAuthMode(mode) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    requireRole_(user, [ROLES.ADMIN], 'ตั้งค่าโหมดการเข้าถึงระบบ');
    const nextMode = key_(mode);
    if (!AUTH_MODES.includes(nextMode)) {
      throw new Error('โหมดการเข้าถึงไม่ถูกต้อง');
    }
    const prevMode = getAuthMode_();
    PropertiesService.getScriptProperties().setProperty('AUTH_MODE', nextMode);
    appendAudit_(db, user, 'SAVE_AUTH_MODE', 'AUTH_MODE', { authMode: prevMode }, { authMode: nextMode }, 'เปลี่ยนโหมดการเข้าถึงผ่านลิงก์', '');
    SpreadsheetApp.flush();
    return { ok: true, authMode: nextMode };
  }));
}

function submitStockTake(data) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return submitStockTakeInternal_(db, user, data);
  }));
}

function getStockTakes() {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    requireRole_(user, [ROLES.ADMIN, ROLES.STOREKEEPER], 'ดูรายการตรวจนับสต็อก');
    const eqNames = {};
    rows_(db.e).forEach(r => { if (key_(r[0])) eqNames[key_(r[0])] = key_(r[1]); });
    return rows_(db.stockTakes)
      .filter(r => key_(r[0]))
      .map(r => ({
        stockTakeId: key_(r[0]),
        equipmentId: key_(r[1]),
        equipmentName: eqNames[key_(r[1])] || key_(r[1]),
        systemQty: Number(r[2] || 0),
        countedQty: Number(r[3] || 0),
        variance: Number(r[4] || 0),
        unit: key_(r[5]),
        status: key_(r[6]),
        countedBy: key_(r[7]),
        approvedBy: key_(r[8]),
        reason: key_(r[9]),
        timestamp: formatDate_(r[10], db.tz),
        approvedAt: formatDate_(r[11], db.tz),
        adjustmentTxId: key_(r[12])
      }))
      .reverse();
  }));
}

function approveStockTake(stockTakeId, approve, reason) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return approveStockTakeInternal_(db, user, stockTakeId, approve, reason);
  }));
}

function adjustStock(data) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return adjustStockInternal_(db, user, data);
  }));
}

function reverseTransaction(transactionId, reason, requestId) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    return reverseTransactionInternal_(db, user, transactionId, reason, requestId);
  }));
}

function validateLegacyData() {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    requireRole_(user, [ROLES.ADMIN], 'ตรวจสอบข้อมูลก่อน Migrate');
    return validateLegacyDataInternal_(db);
  }));
}

function migrateToV2(options) {
  return wrapRpc_(() => locked_(() => {
    const props = PropertiesService.getScriptProperties();
    const id = props.getProperty('SPREADSHEET_ID');
    const ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) throw new Error('ไม่พบ Spreadsheet กรุณารัน setup() จาก Google Sheets');
    // If users sheet already populated, require Admin role
    const usersSh = ss.getSheetByName(SHEETS.users[0]);
    if (usersSh && usersSh.getLastRow() > 1) {
      const db = db_();
      const user = getCurrentUser_(db);
      requireRole_(user, [ROLES.ADMIN], 'รัน Migration v2');
    }
    return migrateToV2Internal_(ss, options);
  }));
}

function reconcileLedger(fix) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    requireRole_(user, [ROLES.ADMIN], 'ตรวจสอบและกู้คืนความสอดคล้องยอดคงเหลือ');
    return reconcileLedgerInternal_(db, { fix: !!fix });
  }));
}

function backupDatabase() {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    requireRole_(user, [ROLES.ADMIN], 'สำรองฐานข้อมูล');
    const info = createSpreadsheetBackup_(db.ss, 'Manual-Backup');
    appendAudit_(db, user, 'BACKUP_DATABASE', info.fileId, null, info, 'สำรองข้อมูลฐานข้อมูล', '');
    SpreadsheetApp.flush();
    return info;
  }));
}

function importEquipmentBatch(rowsData) {
  return wrapRpc_(() => locked_(() => {
    const db = db_();
    const user = getCurrentUser_(db);
    requireRole_(user, [ROLES.ADMIN, ROLES.STOREKEEPER], 'นำเข้ารายการอุปกรณ์');
    if (!Array.isArray(rowsData) || !rowsData.length) throw new Error('ไม่พบข้อมูลสำหรับนำเข้า');
    if (rowsData.length > 200) throw new Error('นำเข้าได้สูงสุด 200 รายการต่อรอบ');

    const errors = [];
    const existingNames = new Set(rows_(db.e).map(r => key_(r[1]).toLowerCase()));
    const seenInBatch = new Set();
    rowsData.forEach((item, idx) => {
      const rowNo = idx + 1;
      const nm = key_(item.name).toLowerCase();
      if (!nm) errors.push('แถว ' + rowNo + ': ไม่มีชื่ออุปกรณ์');
      else if (existingNames.has(nm)) errors.push('แถว ' + rowNo + ': ชื่ออุปกรณ์ซ้ำกับที่มีอยู่ (' + item.name + ')');
      else if (seenInBatch.has(nm)) errors.push('แถว ' + rowNo + ': ชื่ออุปกรณ์ซ้ำกันในไฟล์นำเข้า (' + item.name + ')');
      else seenInBatch.add(nm);
      if (item.unitPrice !== undefined && Number(item.unitPrice) < 0) errors.push('แถว ' + rowNo + ': ราคาติดลบ');
    });
    if (errors.length) {
      return { ok: false, imported: 0, errors: errors };
    }

    let imported = 0;
    rowsData.forEach(item => {
      const normalized = Object.assign({ type: 'อื่น ๆ' }, item);
      if (!normalized.categoryId && !normalized.type) normalized.type = 'อื่น ๆ';
      addEquipmentInternal_(db, user, normalized);
      imported++;
    });
    return { ok: true, imported: imported, errors: [], equipment: buildEquipmentList_(db, user) };
  }));
}

function getEquipmentImage(id) {
  return wrapRpc_(() => {
    const db = db_();
    getCurrentUser_(db); // Server-side auth check (Section 8.2)
    const item = findEquipmentRow_(db, key_(id));
    const rawUrl = key_(item.r[4]);
    const fileId = extractDriveFileId_(rawUrl);
    if (!fileId) throw new Error('ไม่พบรูปภาพใน Google Drive');

    let file;
    try {
      file = DriveApp.getFileById(fileId);
    } catch (e) {
      throw new Error('ไม่สามารถเข้าถึงไฟล์รูปภาพใน Google Drive (ตรวจสอบสิทธิ์ไฟล์หรือรัน setup ซ้ำ)');
    }

    const mime = String(file.getMimeType() || '').toLowerCase();
    if (!/^image\//.test(mime)) {
      throw new Error('ไฟล์ที่อ้างอิงไม่ใช่รูปภาพ');
    }

    // Serve direct image bytes up to 3.5 MB; for larger Drive photos, fall back to Drive thumbnail
    if (file.getSize() <= 3670016 && /^image\/(jpeg|jpg|png|webp|gif)$/.test(mime)) {
      const normalizedMime = mime === 'image/jpg' ? 'image/jpeg' : mime;
      return 'data:' + normalizedMime + ';base64,' + Utilities.base64Encode(file.getBlob().getBytes());
    }

    if (typeof file.getThumbnail === 'function') {
      const thumb = file.getThumbnail();
      if (thumb) {
        const tMime = thumb.getContentType() || 'image/png';
        return 'data:' + tMime + ';base64,' + Utilities.base64Encode(thumb.getBytes());
      }
    }
    throw new Error('ขนาดรูปภาพใหญ่เกินขีดจำกัด (เกิน 3.5 MB)');
  });
}

// Optional scheduled email notification trigger (PR-11) — configure Time-driven Trigger after Admin approval
function sendOverdueAndLowStockDigest() {
  return wrapRpc_(() => locked_(() => {
    const props = PropertiesService.getScriptProperties();
    if (!bool_(props.getProperty('ENABLE_EMAIL_ALERTS'), false)) {
      return { sent: false, reason: 'Email alerts disabled' };
    }
    const todayKey = Utilities.formatDate(new Date(), DEFAULT_TZ, 'yyyy-MM-dd');
    if (props.getProperty('LAST_ALERT_DIGEST_DATE') === todayKey) {
      return { sent: false, reason: 'Already sent today' };
    }
    const db = db_();
    const adminUsers = rows_(db.users).filter(r => bool_(r[4], true) && (key_(r[3]) === ROLES.ADMIN || key_(r[3]) === ROLES.STOREKEEPER));
    const recipients = adminUsers.map(r => key_(r[1])).filter(Boolean);
    if (!recipients.length) return { sent: false, reason: 'No recipients' };

    const dash = getDashboardInternal_(db, { role: ROLES.ADMIN, displayName: 'System', email: '' }, { period: 'daily' });
    if (!dash.overdueLoans.length && !dash.lowStockItems.length) {
      return { sent: false, reason: 'No alerts today' };
    }

    const lines = ['สรุปแจ้งเตือน EQUIPMENT HUB 2.0 ประจำวันที่ ' + todayKey, ''];
    if (dash.overdueLoans.length) {
      lines.push('รายการเกินกำหนดคืน (' + dash.overdueLoans.length + ' รายการ):');
      dash.overdueLoans.forEach(l => lines.push('- ' + l.equipmentName + ' (' + l.equipmentId + ') | ผู้ยืม: ' + l.borrowerName + ' | ค้างคืน: ' + l.outstandingQuantity + ' ' + l.unit + ' | กำหนดคืน: ' + l.dueDate));
      lines.push('');
    }
    if (dash.lowStockItems.length) {
      lines.push('วัสดุใกล้หมด / หมดคลัง (' + dash.lowStockItems.length + ' รายการ):');
      dash.lowStockItems.forEach(i => lines.push('- ' + i.name + ' (' + i.id + ') | คงเหลือ: ' + i.available + ' ' + i.unit + ' (ขั้นต่ำ ' + i.minimumStock + ') [' + i.status + ']'));
    }

    MailApp.sendEmail(recipients.join(','), '[EQUIPMENT HUB 2.0] แจ้งเตือนค้างคืนและวัสดุใกล้หมด (' + todayKey + ')', lines.join('\n'));
    props.setProperty('LAST_ALERT_DIGEST_DATE', todayKey);
    return { sent: true, recipients: recipients.length };
  }));
}
