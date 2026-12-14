// Function-level tests: Data Validation regression (C59) + every public Apps Script function.
// Run: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGasSandbox, GAS_CODE } from './gas-sandbox.mjs';

const STATUS_DROPDOWN = ['พร้อมให้ยืม', 'ถูกยืม'];
const LOAN_DROPDOWN = ['ยืมอยู่', 'คืนแล้ว'];

/** Builds a v1 spreadsheet whose sheets still carry strict dropdown rules. */
function seedLegacyWithValidation(ss, itemCount) {
  const eqSh = ss.insertSheet('รายการอุปกรณ์');
  const rows = [['ID', 'Name', 'Type', 'Status', 'ImageURL', 'Quantity']];
  for (let i = 1; i <= itemCount; i++) {
    rows.push(['EQ' + String(i).padStart(3, '0'), 'อุปกรณ์เดิม ' + i, 'Microcomputer', 'พร้อมให้ยืม', '', 2]);
  }
  eqSh.getRange(1, 1, rows.length, 6).setValues(rows);
  const histSh = ss.insertSheet('ประวัติการยืมคืน');
  histSh.getRange(1, 1, 1, 7).setValues([
    ['TransactionID', 'EquipmentID', 'BorrowerName', 'BorrowDate', 'ReturnDate', 'Status', 'Quantity']
  ]);
  // The exact situation from production: status dropdown sitting on column C (and D)
  eqSh._addColumnValidation(3, STATUS_DROPDOWN);
  eqSh._addColumnValidation(4, STATUS_DROPDOWN);
  histSh._addColumnValidation(6, LOAN_DROPDOWN);
  return { eqSh, histSh };
}

// ============================================================================
// Regression: "ข้อมูลที่ป้อนลงในเซลล์ C59 ละเมิดกฎการตรวจสอบข้อมูล"
// ============================================================================

test('Mock reproduces the Sheets error: writing a category into validated column C is rejected', () => {
  const { ss } = createGasSandbox();
  const { eqSh } = seedLegacyWithValidation(ss, 58);
  assert.throws(
    () => eqSh.getRange(59, 1, 1, 4).setValues([['EQ059', 'ของใหม่', 'เครื่องมือช่าง', 'พร้อมให้ยืม']]),
    /เซลล์ C59 ละเมิดกฎการตรวจสอบข้อมูล/
  );
});

test('C59 regression: setup() clears stale v1 validation, addEquipment writes row 59', () => {
  const { ctx, ss, propsMap } = createGasSandbox();
  const { eqSh, histSh } = seedLegacyWithValidation(ss, 58);

  ctx.setup();
  assert.equal(eqSh.validations.size, 0);
  assert.equal(histSh.validations.size, 0);
  assert.equal(propsMap.get('LEGACY_VALIDATION_CLEARED'), '2.0.0');

  const list = ctx.addEquipment({ name: 'สว่านไร้สาย', categoryId: 'CAT002', unit: 'เครื่อง', quantity: 3 });
  assert.equal(list.length, 59);
  const added = list.find(x => x.name === 'สว่านไร้สาย');
  assert.equal(added.id, 'EQ059');
  assert.equal(added.available, 3);
  assert.equal(eqSh.getRange(59, 1).getValue(), 'EQ059');
  assert.equal(eqSh.getRange(59, 3).getValue(), 'เครื่องมือช่าง'); // category name in column C
  assert.equal(eqSh.getRange(59, 4).getValue(), 'พร้อมให้ยืม');
});

test('C59 regression: self-heals on next request WITHOUT re-running setup()', () => {
  const { ctx, ss, propsMap } = createGasSandbox();
  ctx.setup();
  for (let i = 1; i <= 3; i++) ctx.addEquipment({ name: 'ของเดิม ' + i, categoryId: 'CAT001', quantity: 1 });

  // Simulate a deployment that was set up before the fix: rules present, flag missing
  const eqSh = ss.getSheetByName('รายการอุปกรณ์');
  const histSh = ss.getSheetByName('ประวัติการยืมคืน');
  eqSh._addColumnValidation(3, STATUS_DROPDOWN);
  eqSh._addColumnValidation(4, STATUS_DROPDOWN);
  histSh._addColumnValidation(6, LOAN_DROPDOWN);
  propsMap.delete('LEGACY_VALIDATION_CLEARED');

  const list = ctx.addEquipment({ name: 'วัสดุใหม่', categoryId: 'CAT005', trackingType: 'Consumable', unit: 'เมตร', quantity: 2.5 });
  assert.equal(list.length, 4);
  assert.equal(eqSh.validations.size, 0);
  assert.equal(propsMap.get('LEGACY_VALIDATION_CLEARED'), '2.0.0');

  // Statuses outside the old dropdown (soft delete) and history writes also work now
  const target = list.find(x => x.name === 'ของเดิม 1');
  ctx.borrowEquipment(target.id, 'สมชาย', 1);
  const loanId = ctx.getEquipment().find(x => x.id === target.id).loans[0].id;
  ctx.returnEquipment(target.id, loanId, { quantity: 1 });
  const other = list.find(x => x.name === 'ของเดิม 2');
  ctx.softDeleteEquipment(other.id, 'เลิกใช้', other.version);
});

test('C59 regression: rule re-added by hand after the fix still cannot block new rows', () => {
  const { ctx, ss } = createGasSandbox();
  ctx.setup();
  ctx.addEquipment({ name: 'รายการแรก', categoryId: 'CAT001', quantity: 1 });
  const eqSh = ss.getSheetByName('รายการอุปกรณ์');
  eqSh._addColumnValidation(3, STATUS_DROPDOWN); // flag already set -> no whole-sheet clear

  const list = ctx.addEquipment({ name: 'รายการที่สอง', categoryId: 'CAT002', quantity: 0 });
  assert.equal(list.length, 2);
  assert.equal(eqSh.getRange(3, 4).getValue(), 'ถูกยืม'); // quantity 0 -> legacy status
  const imp = ctx.importEquipmentBatch([{ name: 'นำเข้า A', quantity: 1 }, { name: 'นำเข้า B', quantity: 2 }]);
  assert.equal(imp.ok, true);
  assert.equal(imp.imported, 2);
});

test('addEquipment failure leaves no partial row or ledger balance behind', () => {
  const { ctx, ss } = createGasSandbox();
  ctx.setup();
  const eqSh = ss.getSheetByName('รายการอุปกรณ์');
  assert.throws(() => ctx.addEquipment({ name: '', quantity: 1 }), /กรุณากรอกชื่ออุปกรณ์/);
  assert.throws(() => ctx.addEquipment({ name: 'X', categoryId: 'CAT001', quantity: -1 }), /ต้องไม่ติดลบ/);
  assert.throws(() => ctx.addEquipment({ name: 'X', categoryId: 'CAT001', unit: 'ชิ้น', quantity: 1.5 }), /จำนวนเต็มเท่านั้น/);
  assert.throws(() => ctx.addEquipment({ name: 'X', categoryId: 'CAT001', trackingType: 'Nope' }), /ประเภทการติดตามไม่ถูกต้อง/);
  assert.throws(() => ctx.addEquipment({ name: 'X', categoryId: 'CAT001', condition: 'พัง' }), /สภาพอุปกรณ์ไม่ถูกต้อง/);
  assert.throws(() => ctx.addEquipment({ name: 'X', categoryId: 'CAT001', imageUrl: 'http://x.test/a.jpg' }), /HTTPS/);
  assert.throws(() => ctx.addEquipment({ name: 'X', categoryId: 'CAT001', unitPrice: -5 }), /ราคาต่อหน่วยต้องไม่ติดลบ/);
  assert.throws(() => ctx.addEquipment({ name: 'X', categoryId: 'CAT001', serialNumber: 'A1, a1' }), /Serial Number ซ้ำ/);
  assert.equal(eqSh.getLastRow(), 1);
  assert.equal(ctx.getEquipment().length, 0);
  assert.equal(ctx.getTransactions().length, 0);

  // Same requestId submitted twice (double click) creates one item only
  ctx.addEquipment({ requestId: 'ADD-1', name: 'ครั้งเดียว', categoryId: 'CAT001', quantity: 2 });
  const again = ctx.addEquipment({ requestId: 'ADD-1', name: 'ครั้งเดียว', categoryId: 'CAT001', quantity: 2 });
  assert.equal(again.length, 1);
  assert.equal(again[0].available, 2);
});

// ============================================================================
// Every public function (no trailing underscore) is exercised end-to-end
// ============================================================================

test('All public Apps Script functions work end-to-end (coverage guard)', () => {
  const sandbox = createGasSandbox();
  const { ctx, propsMap, mail, setActiveEmail } = sandbox;

  const publicFns = [...GAS_CODE.matchAll(/^function ([A-Za-z0-9]+)\(/gm)].map(m => m[1]);
  assert.ok(publicFns.length >= 37, 'expected the full public API, got ' + publicFns.length);
  const called = new Set();
  const api = {};
  publicFns.forEach(name => {
    assert.equal(typeof ctx[name], 'function', name);
    api[name] = (...args) => { called.add(name); return ctx[name](...args); };
  });

  // --- setup / entry points -------------------------------------------------
  const st = api.setup();
  assert.equal(st.ok, true);
  assert.equal(st.schemaVersion, '2.0.0');
  assert.ok(api.doGet());
  assert.match(api.getAppUrl(), /^https:\/\/script\.google\.com\//);

  // --- master data & users --------------------------------------------------
  let md = api.getMasterData();
  assert.equal(md.categories.length, 9);
  assert.equal(md.locations[0].id, 'LOC001');
  assert.equal(md.units.length, 7);
  md = api.saveMasterData({ kind: 'category', name: 'อุปกรณ์เครือข่ายพิเศษ' });
  const newCat = md.categories.find(c => c.name === 'อุปกรณ์เครือข่ายพิเศษ');
  assert.ok(newCat);
  assert.throws(() => api.saveMasterData({ kind: 'category', name: 'อุปกรณ์เครือข่ายพิเศษ' }), /มีหมวดหมู่นี้อยู่แล้ว/);
  md = api.saveMasterData({ kind: 'category', id: newCat.id, name: 'เครือข่ายพิเศษ', isActive: true });
  assert.ok(md.categories.some(c => c.id === newCat.id && c.name === 'เครือข่ายพิเศษ'));
  md = api.saveMasterData({ kind: 'location', name: 'ห้องแล็บ 2', description: 'ชั้น 2' });
  const loc2 = md.locations.find(l => l.name === 'ห้องแล็บ 2').id;
  md = api.saveMasterData({ kind: 'unit', name: 'ลิตร', decimals: 2 });
  assert.ok(md.units.some(u => u.name === 'ลิตร' && u.decimals === 2));
  md = api.saveMasterData({ kind: 'project', name: 'โครงการทดสอบ', responsiblePerson: 'หัวหน้า ก', locationId: loc2 });
  const projId = md.projects[0].id;
  md = api.saveMasterData({ kind: 'project', id: projId, name: 'โครงการทดสอบ 2', status: 'เสร็จสิ้น' });
  assert.equal(md.projects[0].status, 'เสร็จสิ้น');
  assert.throws(() => api.saveMasterData({ kind: 'bogus', name: 'x' }), /ชนิดข้อมูลมาตรฐานไม่ถูกต้อง/);

  let users = api.saveUser({ email: 'Store@Org.test', displayName: 'คลัง', role: 'Storekeeper' });
  assert.ok(users.some(u => u.email === 'store@org.test' && u.role === 'Storekeeper'));
  assert.throws(() => api.saveUser({ email: 'store@org.test', role: 'User' }), /มีในระบบแล้ว/);
  assert.throws(() => api.saveUser({ email: 'bad', role: 'User' }), /รูปแบบอีเมลไม่ถูกต้อง/);
  assert.throws(() => api.saveUser({ email: 'a@b.co', role: 'Root' }), /บทบาทผู้ใช้ไม่ถูกต้อง/);
  const storeUser = users.find(u => u.email === 'store@org.test');
  users = api.saveUser({ userId: storeUser.userId, email: 'store@org.test', displayName: 'คลังหลัก', role: 'Storekeeper', isActive: true });
  assert.equal(users.find(u => u.userId === storeUser.userId).displayName, 'คลังหลัก');
  assert.equal(api.getUsers().length, 2);

  // --- equipment CRUD -------------------------------------------------------
  let list = api.addEquipment({
    name: 'โน้ตบุ๊ก', categoryId: 'CAT001', trackingType: 'Borrowable', unit: 'เครื่อง',
    quantity: 5, unitPrice: 20000, minimumStock: 1, locationId: 'LOC001', serialNumber: 'NB-1\nNB-2'
  });
  const nb = list[0];
  assert.equal(nb.id, 'EQ001');
  assert.equal(nb.assets.length, 2);
  list = api.addEquipment({ name: 'น้ำยาล้างบอร์ด', categoryId: 'CAT005', trackingType: 'Consumable', unit: 'ลิตร', quantity: 10, unitPrice: 150, minimumStock: 3 });
  const liquid = list.find(x => x.name === 'น้ำยาล้างบอร์ด');
  assert.equal(liquid.allowBorrow, false);
  list = api.addEquipment({ name: 'ตู้ Rack', categoryId: newCat.id, trackingType: 'Asset', allowBorrow: false, unit: 'ตัว', quantity: 4 });
  const rack = list.find(x => x.name === 'ตู้ Rack');
  list = api.addEquipment({ name: 'ของเลิกใช้', categoryId: 'CAT001', quantity: 1 });
  const junk = list.find(x => x.name === 'ของเลิกใช้');

  assert.equal(api.getEquipment().length, 4);
  assert.equal(api.getEquipment({ search: 'โน้ตบุ๊ก' }).length, 1);

  list = api.updateEquipment(nb.id, { name: 'โน้ตบุ๊ก Pro', categoryId: 'CAT001', reason: 'เปลี่ยนชื่อ' }, nb.version);
  assert.equal(list.find(x => x.id === nb.id).name, 'โน้ตบุ๊ก Pro');
  assert.throws(() => api.updateEquipment('EQ999', { name: 'x' }, 1), /ไม่พบ/);

  list = api.addAssetInstance({ equipmentId: nb.id, serialNumber: 'NB-3', locationId: loc2 });
  assert.equal(list.find(x => x.id === nb.id).assets.length, 3);
  assert.throws(() => api.addAssetInstance({ equipmentId: nb.id, serialNumber: 'nb-3' }), /Serial/);

  list = api.softDeleteEquipment(junk.id, 'เลิกใช้งาน', junk.version);
  assert.ok(!list.some(x => x.id === junk.id && x.isActive !== false));

  // --- borrow / return ------------------------------------------------------
  list = api.borrowEquipment(nb.id, 'สมชาย', 2, { purpose: 'ออกหน้างาน', dueDate: new Date(Date.now() - 86400000).toISOString() });
  let nbNow = list.find(x => x.id === nb.id);
  assert.equal(nbNow.available, 3);
  assert.equal(nbNow.borrowed, 2);
  assert.equal(nbNow.isOverdue, true);
  assert.throws(() => api.borrowEquipment(nb.id, '', 1), /./);
  assert.throws(() => api.borrowEquipment(nb.id, 'ใครสักคน', 99), /ไม่เพียงพอ/);
  const loanId = nbNow.loans[0].id;

  // --- consumables ----------------------------------------------------------
  list = api.receiveStock({ equipmentId: liquid.id, quantity: 2.25, note: 'ล็อตใหม่' });
  assert.equal(list.find(x => x.id === liquid.id).available, 12.25);
  list = api.issueStock({ equipmentId: liquid.id, quantity: 0.75, personName: 'ช่างบี', purpose: 'ล้างบอร์ด' });
  assert.equal(list.find(x => x.id === liquid.id).available, 11.5);
  assert.throws(() => api.issueStock({ equipmentId: liquid.id, quantity: 1000, personName: 'ช่างบี' }), /ไม่เพียงพอ/);

  // --- projects / transfer --------------------------------------------------
  list = api.assignProject({ projectId: projId, equipmentId: rack.id, quantity: 3, responsiblePerson: 'หัวหน้า ก', locationId: loc2 });
  let rackNow = list.find(x => x.id === rack.id);
  assert.equal(rackNow.inUse, 3);
  assert.equal(rackNow.available, 1);
  const assignId = rackNow.assignments[0].assignmentId;
  list = api.transferAsset({ equipmentId: rack.id, assignmentId: assignId, toLocationId: 'LOC001', quantity: 3 });
  assert.equal(list.find(x => x.id === rack.id).inUse, 3);
  assert.throws(() => api.transferAsset({ equipmentId: rack.id, toLocationId: 'LOC999' }), /./);
  list = api.returnProject({ assignmentId: assignId, quantity: 2, condition: 'พร้อมใช้งาน' });
  rackNow = list.find(x => x.id === rack.id);
  assert.equal(rackNow.inUse, 1);
  assert.equal(rackNow.available, 3);

  // --- condition ------------------------------------------------------------
  list = api.changeCondition({ equipmentId: rack.id, fromBucket: 'AVAILABLE', toBucket: 'DAMAGED', quantity: 1, reason: 'บานพับหัก' });
  assert.equal(list.find(x => x.id === rack.id).damaged, 1);

  // --- dashboard & reports (overdue loan + low stock present) ---------------
  const dash = api.getDashboard({ period: 'monthly' });
  assert.equal(dash.kpis.totalItems, 3);
  assert.equal(dash.kpis.activeLoanCount, 1);
  assert.equal(dash.kpis.overdueCount, 1);
  assert.equal(dash.kpis.damagedItemCount, 1);
  for (const period of ['daily', 'monthly', 'yearly']) assert.equal(api.getDashboard({ period }).period, period);

  const boot = api.getAppBootstrap();
  assert.equal(boot.version, '2.0.0');
  assert.equal(boot.user.role, 'Admin');
  assert.equal(boot.equipment.length, 3);
  assert.ok(boot.permissions && boot.masterData && boot.dashboard);

  // --- e-mail digest --------------------------------------------------------
  assert.deepEqual({ ...api.sendOverdueAndLowStockDigest() }, { sent: false, reason: 'Email alerts disabled' });
  propsMap.set('ENABLE_EMAIL_ALERTS', 'true');
  const digest = api.sendOverdueAndLowStockDigest();
  assert.equal(digest.sent, true);
  assert.equal(digest.recipients, 2);
  assert.equal(mail.sent.length, 1);
  assert.match(mail.sent[0].body, /โน้ตบุ๊ก Pro/);
  assert.equal(api.sendOverdueAndLowStockDigest().reason, 'Already sent today');

  // --- return loan ----------------------------------------------------------
  list = api.returnEquipment(nb.id, loanId, { quantity: 2, condition: 'พร้อมใช้งาน' });
  nbNow = list.find(x => x.id === nb.id);
  assert.equal(nbNow.available, 5);
  assert.equal(nbNow.loans.length, 0);

  // --- stock take / adjust / reversal ---------------------------------------
  const take = api.submitStockTake({ equipmentId: liquid.id, countedQty: 11, reason: 'นับจริง' });
  assert.equal(take.variance, -0.5);
  assert.equal(api.getStockTakes()[0].status, 'PENDING');
  const appr = api.approveStockTake(take.stockTakeId, true, 'ยืนยัน');
  assert.equal(appr.newAvailable, 11);
  const take2 = api.submitStockTake({ equipmentId: liquid.id, countedQty: 5, reason: 'นับผิด' });
  const rej = api.approveStockTake(take2.stockTakeId, false, 'นับใหม่');
  assert.equal(rej.status, 'REJECTED');
  assert.equal(api.getEquipment().find(x => x.id === liquid.id).available, 11);

  list = api.adjustStock({ equipmentId: liquid.id, newAvailable: 12, reason: 'พบของเพิ่ม' });
  assert.equal(list.find(x => x.id === liquid.id).available, 12);
  list = api.adjustStock({ equipmentId: liquid.id, delta: -1, reason: 'หกเสียหาย' });
  assert.equal(list.find(x => x.id === liquid.id).available, 11);
  assert.throws(() => api.adjustStock({ equipmentId: liquid.id, newAvailable: 1 }), /เหตุผล/);

  list = api.receiveStock({ equipmentId: liquid.id, quantity: 4, note: 'คีย์ผิด' });
  assert.equal(list.find(x => x.id === liquid.id).available, 15);
  const rcv = api.getTransactions({ type: 'RECEIVE', equipmentId: liquid.id }).find(t => t.quantity === 4);
  list = api.reverseTransaction(rcv.transactionId, 'คีย์ผิดรายการ');
  assert.equal(list.find(x => x.id === liquid.id).available, 11);
  list = api.reverseTransaction(rcv.transactionId, 'คีย์ผิดรายการ'); // idempotent
  assert.equal(list.find(x => x.id === liquid.id).available, 11);
  const borrowTx = api.getTransactions({ type: 'BORROW' })[0];
  assert.throws(() => api.reverseTransaction(borrowTx.transactionId, 'ลอง'), /ไม่สามารถกลับรายการตรงได้/);

  // --- history / audit ------------------------------------------------------
  const txs = api.getTransactions();
  for (const type of ['OPENING', 'RECEIVE', 'ISSUE', 'BORROW', 'RETURN', 'ASSIGN_PROJECT', 'RETURN_PROJECT', 'TRANSFER', 'CONDITION_CHANGE', 'ADJUST', 'REVERSAL']) {
    assert.ok(txs.some(t => t.type === type), 'missing transaction type ' + type);
  }
  assert.ok(api.getTransactions({ search: 'ช่างบี' }).every(t => t.personName === 'ช่างบี'));
  const audit = api.getAuditLogs({ limit: 300 });
  for (const action of ['ADD_EQUIPMENT', 'ADD_USER', 'ADD_CATEGORY', 'ADD_LOCATION', 'ADD_PROJECT', 'SAVE_UNIT', 'REVERSAL']) {
    assert.ok(audit.some(a => a.action === action), 'missing audit action ' + action);
  }

  // --- maintenance ----------------------------------------------------------
  const legacy = api.validateLegacyData();
  assert.equal(legacy.valid, true);
  const mig = api.migrateToV2({ skipBackup: true });
  assert.equal(mig.ok, true);
  assert.equal(mig.createdOpening, 0);
  const rec = api.reconcileLedger(true);
  assert.equal(rec.healthy, true);
  assert.deepEqual([...rec.negativeBuckets], []);
  const bk = api.backupDatabase();
  assert.ok(bk.fileId);

  const imp = api.importEquipmentBatch([{ name: 'คีมย้ำหัว', type: 'เครื่องมือช่าง', quantity: 2, unitPrice: 300 }]);
  assert.equal(imp.ok, true);
  assert.throws(() => api.importEquipmentBatch([]), /ไม่พบข้อมูลสำหรับนำเข้า/);

  // --- images ---------------------------------------------------------------
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
  const pngUri = 'data:image/png;base64,' + png.toString('base64');
  list = api.addEquipment({ name: 'กล้อง', categoryId: 'CAT001', quantity: 1, imageData: pngUri });
  const cam = list.find(x => x.name === 'กล้อง');
  assert.equal(api.getEquipmentImage(cam.id), pngUri);
  assert.throws(() => api.getEquipmentImage(nb.id), /ไม่พบรูปภาพ/);
  assert.throws(() => api.addEquipment({ name: 'ไฟล์ปลอม', categoryId: 'CAT001', imageData: 'data:image/png;base64,AAAA' }), /ไม่ใช่รูปภาพที่รองรับ/);

  // --- access modes (last: changes who may call what) -----------------------
  assert.throws(() => api.saveAuthMode('WHATEVER'), /โหมดการเข้าถึงไม่ถูกต้อง/);
  assert.equal(api.saveAuthMode('OPEN_USER').authMode, 'OPEN_USER');
  setActiveEmail('');
  assert.equal(api.getAppBootstrap().user.role, 'User');
  for (const denied of [
    () => api.addEquipment({ name: 'x', categoryId: 'CAT001', quantity: 1 }),
    () => api.getUsers(),
    () => api.getAuditLogs(),
    () => api.getStockTakes(),
    () => api.backupDatabase(),
    () => api.reconcileLedger(true),
    () => api.validateLegacyData(),
    () => api.migrateToV2({ skipBackup: true }),
    () => api.saveAuthMode('PUBLIC_ADMIN'),
    () => api.receiveStock({ equipmentId: liquid.id, quantity: 1 })
  ]) assert.throws(denied, /ไม่มีสิทธิ์/);
  setActiveEmail('store@org.test');
  assert.equal(api.getAppBootstrap().user.role, 'Storekeeper');
  assert.ok(api.getStockTakes().length >= 2);
  assert.throws(() => api.adjustStock({ equipmentId: liquid.id, newAvailable: 1, reason: 'x' }), /ไม่มีสิทธิ์/);

  // --- guard: nothing in the public API was left untested --------------------
  const untested = publicFns.filter(name => !called.has(name));
  assert.deepEqual(untested, [], 'public functions never called by this test: ' + untested.join(', '));
});

test('Functions fail clearly before setup() has been run', () => {
  const { ctx } = createGasSandbox();
  assert.throws(() => ctx.getEquipment(), /กรุณารัน setup ก่อนใช้งาน/);
  assert.throws(() => ctx.addEquipment({ name: 'x' }), /กรุณารัน setup ก่อนใช้งาน/);
});
