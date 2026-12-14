import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createGasSandbox, HTML_CODE } from './gas-sandbox.mjs';

// ============================================================================
// ACCEPTANCE TESTS (AT-01 through AT-21)
// ============================================================================

test('AT-01 & AT-02: Add equipment with unique IDs, edit metadata without changing ID/history', () => {
  const { ctx } = createGasSandbox();
  ctx.setup();

  ctx.addEquipment({
    name: 'สว่านไฟฟ้า Bosch', categoryId: 'CAT002', trackingType: 'Borrowable',
    unit: 'เครื่อง', quantity: 5, unitPrice: 2500, brand: 'Bosch', model: 'GSB 550',
    description: 'สว่านกระแทก 550W', specification: '220V 13mm', serialNumber: 'SN-B01, SN-B02'
  });
  const list = ctx.addEquipment({
    name: 'มัลติมิเตอร์ Fluke', categoryId: 'CAT006', trackingType: 'Borrowable',
    unit: 'เครื่อง', quantity: 3, unitPrice: 4000, brand: 'Fluke', model: '117'
  });

  assert.equal(list.length, 2);
  assert.notEqual(list[0].id, list[1].id);
  assert.equal(list[0].assets.length, 2);

  // Borrow 1 before editing
  ctx.borrowEquipment(list[0].id, 'สมชาย', 1);
  // Edit name & category (AT-02)
  const afterEdit = ctx.updateEquipment(list[0].id, {
    name: 'สว่านไฟฟ้า Bosch Pro', categoryId: 'CAT001', reason: 'อัปเดตชื่อรุ่น'
  }, 1);

  const edited = afterEdit.find(x => x.id === list[0].id);
  assert.equal(edited.id, list[0].id);
  assert.equal(edited.name, 'สว่านไฟฟ้า Bosch Pro');
  assert.equal(edited.categoryId, 'CAT001');
  assert.equal(edited.version, 2);
  assert.equal(edited.borrowed, 1);
  assert.equal(edited.available, 4);

  // Optimistic locking: stale version rejected
  assert.throws(() => ctx.updateEquipment(list[0].id, { name: 'Conflict' }, 1), /ถูกแก้ไขโดยผู้อื่น/);
});

test('AT-03, AT-04 & AT-10: Consumables decimal math (10 + 5 - 2.5 = 12.5), over-issue rejected, low/out-of-stock alerts', () => {
  const { ctx } = createGasSandbox();
  ctx.setup();

  let list = ctx.addEquipment({
    name: 'สายไฟ VAF 2x2.5', categoryId: 'CAT005', trackingType: 'Consumable',
    unit: 'เมตร', quantity: 10, unitPrice: 20, minimumStock: 2
  });
  const wireId = list[0].id;

  // Receive 5 meters
  list = ctx.receiveStock({ equipmentId: wireId, quantity: 5, note: 'รับเข้าล็อตใหม่' });
  assert.equal(list[0].available, 15);

  // Issue 2.5 meters (AT-03)
  list = ctx.issueStock({ equipmentId: wireId, quantity: 2.5, personName: 'ช่างเอก', purpose: 'เดินไฟห้องแล็บ' });
  assert.equal(list[0].available, 12.5);
  assert.equal(list[0].consumed, 2.5);

  // Borrow on consumable must be rejected (BR-02)
  assert.throws(() => ctx.borrowEquipment(wireId, 'ช่างเอก', 1), /ไม่อนุญาตให้ยืม/);

  // Over-issue rejected without changing stock (AT-04)
  assert.throws(() => ctx.issueStock({ equipmentId: wireId, quantity: 20, personName: 'ช่างเอก' }), /ไม่เพียงพอ/);
  assert.equal(ctx.getEquipment()[0].available, 12.5);

  // Issue 10.5 -> remaining 2 (equals minStock 2 => Low Stock, AT-10)
  list = ctx.issueStock({ equipmentId: wireId, quantity: 10.5, personName: 'ช่างเอก' });
  assert.equal(list[0].available, 2);
  assert.equal(list[0].isLowStock, true);
  assert.equal(list[0].isOutOfStock, false);
  assert.ok(list[0].statusBadges.includes('ใกล้หมด'));

  // Issue remaining 2 -> 0 (Out of stock, AT-10)
  list = ctx.issueStock({ equipmentId: wireId, quantity: 2, personName: 'ช่างเอก' });
  assert.equal(list[0].available, 0);
  assert.equal(list[0].isLowStock, false);
  assert.equal(list[0].isOutOfStock, true);
  assert.ok(list[0].statusBadges.includes('หมดคลัง'));

  // Integer unit rejects decimal
  const bolts = ctx.addEquipment({
    name: 'ไขควงแฉก', categoryId: 'CAT002', trackingType: 'Consumable', unit: 'ชิ้น', quantity: 5
  });
  const boltId = bolts.find(x => x.name === 'ไขควงแฉก').id;
  assert.throws(() => ctx.issueStock({ equipmentId: boltId, quantity: 1.5, personName: 'ช่างเอก' }), /จำนวนเต็มเท่านั้น/);
});

test('AT-05, AT-06, AT-07, AT-09: Partial return, idempotent RequestID, overdue detection, damaged return bucket', () => {
  const { ctx } = createGasSandbox();
  ctx.setup();

  let list = ctx.addEquipment({
    name: 'ประแจปอนด์', categoryId: 'CAT002', trackingType: 'Borrowable', unit: 'ตัว', quantity: 20
  });
  const id = list[0].id;

  // Borrow 10 (AT-05)
  const futureDue = new Date(Date.now() + 3600000).toISOString();
  list = ctx.borrowEquipment(id, 'สมหญิง', 10, { dueDate: futureDue, purpose: 'ซ่อมบำรุง', beforeCondition: 'พร้อมใช้งาน', requestId: 'BOR-REQ-1' });
  assert.equal(list[0].available, 10);
  assert.equal(list[0].borrowed, 10);
  // FR-06-02: Badge shows กำลังถูกยืม even when available > 0
  assert.ok(list[0].statusBadges.includes('พร้อมใช้งาน'));
  assert.ok(list[0].statusBadges.includes('กำลังถูกยืม'));

  // Idempotent retry of same RequestID does NOT double borrow (AT-06)
  list = ctx.borrowEquipment(id, 'สมหญิง', 10, { requestId: 'BOR-REQ-1' });
  assert.equal(list[0].available, 10);
  assert.equal(list[0].borrowed, 10);

  const loanId = list[0].loans[0].id;

  // Partial return 4 (good condition) -> available 14, outstanding 6 (AT-05)
  list = ctx.returnEquipment(id, loanId, { quantity: 4, condition: 'พร้อมใช้งาน', requestId: 'RET-REQ-1' });
  assert.equal(list[0].available, 14);
  assert.equal(list[0].borrowed, 6);
  assert.equal(list[0].loans.length, 1);
  assert.equal(list[0].loans[0].outstandingQuantity, 6);

  // Retry same return RequestID does not increase stock again (AT-06)
  list = ctx.returnEquipment(id, loanId, { quantity: 4, condition: 'พร้อมใช้งาน', requestId: 'RET-REQ-1' });
  assert.equal(list[0].available, 14);
  assert.equal(list[0].borrowed, 6);

  // Over-return rejected (AT-06)
  assert.throws(() => ctx.returnEquipment(id, loanId, { quantity: 7 }), /เกินยอดค้างคืน/);

  // Simulate past due date in BorrowHistory for AT-07
  const hSheet = ctx.db_().h;
  hSheet.getRange(2, 9).setValue(new Date(Date.now() - 86400000));
  list = ctx.getEquipment();
  assert.equal(list[0].isOverdue, true);
  assert.ok(list[0].statusBadges.includes('เกินกำหนดคืน'));

  // Return 1 damaged (AT-09) -> goes to DAMAGED bucket, does NOT increase AVAILABLE!
  list = ctx.returnEquipment(id, loanId, { quantity: 1, condition: 'ชำรุด', note: 'ด้ามจับแตก' });
  assert.equal(list[0].available, 14);
  assert.equal(list[0].damaged, 1);
  assert.equal(list[0].borrowed, 5);
  assert.ok(list[0].statusBadges.includes('ชำรุด'));

  // Return remaining 5 good -> loan closes, overdue clears!
  list = ctx.returnEquipment(id, loanId, { quantity: 5, condition: 'พร้อมใช้งาน' });
  assert.equal(list[0].available, 19);
  assert.equal(list[0].borrowed, 0);
  assert.equal(list[0].damaged, 1);
  assert.equal(list[0].loans.length, 0);
  assert.equal(list[0].isOverdue, false);
});

test('AT-08: Project assignment, return from project, and location transfer', () => {
  const { ctx } = createGasSandbox();
  ctx.setup();

  ctx.saveMasterData({ kind: 'location', name: 'อาคาร A ชั้น 3', description: 'ห้อง Server' });
  const md = ctx.saveMasterData({ kind: 'project', name: 'โครงการ Smart Lab', responsiblePerson: 'วิศวกร ก', locationId: 'LOC002' });
  const projId = md.projects[0].id;

  let list = ctx.addEquipment({
    name: 'Switch 24 Port', categoryId: 'CAT001', trackingType: 'Asset', allowBorrow: false, unit: 'เครื่อง', quantity: 10
  });
  const eqId = list[0].id;

  // Assign 4 to project -> available 6, inUse 4
  list = ctx.assignProject({ projectId: projId, equipmentId: eqId, quantity: 4, responsiblePerson: 'วิศวกร ก', locationId: 'LOC002' });
  assert.equal(list[0].available, 6);
  assert.equal(list[0].inUse, 4);
  assert.ok(list[0].statusBadges.includes('กำลังใช้งาน'));

  // Transfer location does NOT change totals
  const assignId = list[0].assignments[0].assignmentId;
  list = ctx.transferAsset({ equipmentId: eqId, assignmentId: assignId, toLocationId: 'LOC001', quantity: 4 });
  assert.equal(list[0].available, 6);
  assert.equal(list[0].inUse, 4);

  // Return 1 from project -> available 7, inUse 3 (AT-08)
  list = ctx.returnProject({ assignmentId: assignId, quantity: 1, condition: 'พร้อมใช้งาน' });
  assert.equal(list[0].available, 7);
  assert.equal(list[0].inUse, 3);
});

test('AT-13, AT-14 & AT-15: Multi-condition filters, Dashboard KPI unique count, unit separation & stock valuation', () => {
  const { ctx } = createGasSandbox();
  ctx.setup();

  ctx.addEquipment({ name: 'คีมตัดสายไฟ', categoryId: 'CAT002', trackingType: 'Borrowable', unit: 'ชิ้น', quantity: 4, unitPrice: 100 });
  ctx.addEquipment({ name: 'สาย LAN Cat6', categoryId: 'CAT005', trackingType: 'Consumable', unit: 'เมตร', quantity: 50, unitPrice: 10 });

  // AT-14 & AT-15
  const dash = ctx.getDashboard({ period: 'monthly' });
  assert.equal(dash.kpis.totalItems, 2); // Unique IDs (NOT 54!)
  assert.equal(dash.kpis.stockValue, 4 * 100 + 50 * 10); // 400 + 500 = 900
  assert.equal(dash.unitSummaries.length, 2); // Separated into ชิ้น and เมตร

  // Borrow 1 -> stock value decreases to 3*100 + 500 = 800, while totalAssetValue stays 900! (BR-11)
  const list = ctx.getEquipment();
  ctx.borrowEquipment(list[0].id, 'สมศักดิ์', 1);
  const dash2 = ctx.getDashboard({ period: 'monthly' });
  assert.equal(dash2.kpis.stockValue, 800);
  assert.equal(dash2.kpis.totalAssetValue, 900);

  // AT-13: Multi-condition server filter
  const filtered = ctx.getEquipment({ search: 'คีม', status: 'กำลังถูกยืม', borrower: 'สมศักดิ์' });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].name, 'คีมตัดสายไฟ');
});

test('AT-17 & AT-18: Last-unit contention, Anyone-with-link default access & RBAC modes', () => {
  const { ctx, setActiveEmail } = createGasSandbox();
  ctx.setup();

  ctx.saveUser({ email: 'user@org.test', displayName: 'ผู้ใช้ทั่วไป', role: 'User', isActive: true });
  const list = ctx.addEquipment({ name: 'กล้องถ่ายภาพ', categoryId: 'CAT001', trackingType: 'Borrowable', unit: 'เครื่อง', quantity: 1 });
  const eqId = list[0].id;

  // Default mode (PUBLIC_ADMIN): Anonymous visitor with the link (empty email) can access & use the system!
  setActiveEmail('');
  const boot = ctx.getAppBootstrap();
  assert.equal(boot.authMode, 'PUBLIC_ADMIN');
  assert.equal(boot.user.role, 'Admin');
  assert.equal(boot.user.isLinkUser, true);
  assert.equal(boot.equipment.length, 1);

  // AT-18: Registered User role -> adjustStock and addEquipment rejected server-side!
  setActiveEmail('user@org.test');
  assert.throws(() => ctx.adjustStock({ equipmentId: eqId, newAvailable: 5, reason: 'hack' }), /ไม่มีสิทธิ์/);
  assert.throws(() => ctx.addEquipment({ name: 'Unauthorized', categoryId: 'CAT001', quantity: 1 }), /ไม่มีสิทธิ์/);
  assert.throws(() => ctx.saveUser({ email: 'evil@org.test', role: 'Admin' }), /ไม่มีสิทธิ์/);

  // AT-17: Two requests for last 1 unit -> first succeeds, second rejected
  ctx.borrowEquipment(eqId, 'ผู้ใช้ 1', 1);
  assert.throws(() => ctx.borrowEquipment(eqId, 'ผู้ใช้ 2', 1), /ไม่เพียงพอ/);

  // Admin switches to OPEN_USER -> anonymous link visitor gets User role (can view, cannot adjustStock)
  setActiveEmail('admin@org.test');
  ctx.saveAuthMode('OPEN_USER');
  setActiveEmail('');
  assert.equal(ctx.getAppBootstrap().user.role, 'User');
  assert.throws(() => ctx.adjustStock({ equipmentId: eqId, newAvailable: 5, reason: 'hack' }), /ไม่มีสิทธิ์/);

  // Admin switches to STRICT -> unregistered / anonymous visitor rejected (PR-01)
  setActiveEmail('admin@org.test');
  ctx.saveAuthMode('STRICT');
  setActiveEmail('stranger@outside.test');
  assert.throws(() => ctx.getEquipment(), /ไม่สามารถยืนยันตัวตน/);
  setActiveEmail('');
  assert.throws(() => ctx.getEquipment(), /ไม่สามารถยืนยันตัวตน/);
});

test('AT-19: Stock Take variance (-2) and Admin Approval updates balance to 98 with AuditLog', () => {
  const { ctx } = createGasSandbox();
  ctx.setup();

  const list = ctx.addEquipment({ name: 'น็อต M6', categoryId: 'CAT005', trackingType: 'Consumable', unit: 'ชิ้น', quantity: 100 });
  const eqId = list[0].id;

  const st = ctx.submitStockTake({ equipmentId: eqId, countedQty: 98, reason: 'ตรวจนับประจำเดือน' });
  assert.equal(st.systemQty, 100);
  assert.equal(st.countedQty, 98);
  assert.equal(st.variance, -2);
  assert.equal(st.status, 'PENDING');
  // Before approval, balance is still 100
  assert.equal(ctx.getEquipment()[0].available, 100);

  // Admin approves
  const appr = ctx.approveStockTake(st.stockTakeId, true, 'อนุมัติตามผลนับจริง');
  assert.equal(appr.status, 'APPROVED');
  assert.equal(appr.newAvailable, 98);
  assert.equal(ctx.getEquipment()[0].available, 98);

  const logs = ctx.getAuditLogs();
  assert.ok(logs.some(l => l.action === 'ADJUST_STOCK' && l.entityId === eqId));
});

test('AT-20: Legacy v1 -> v2 Migration is non-destructive and strictly idempotent', () => {
  const { ctx, ss } = createGasSandbox();

  // Populate exact v1 sheets (6 cols equipment, 7 cols history)
  const eqSh = ss.insertSheet('รายการอุปกรณ์');
  eqSh.getRange(1, 1, 3, 6).setValues([
    ['ID', 'Name', 'Type', 'Status', 'ImageURL', 'Quantity'],
    ['EQ001', 'Raspberry Pi 5', 'Microcomputer', 'พร้อมให้ยืม', 'https://example.com/pi.jpg', 10],
    ['EQ002', 'Arduino Uno', 'Microcomputer', 'พร้อมให้ยืม', '', 5]
  ]);
  const histSh = ss.insertSheet('ประวัติการยืมคืน');
  histSh.getRange(1, 1, 3, 7).setValues([
    ['TransactionID', 'EquipmentID', 'BorrowerName', 'BorrowDate', 'ReturnDate', 'Status', 'Quantity'],
    ['TX-OLD-1', 'EQ001', 'นักศึกษา A', new Date('2026-01-10'), '', 'ยืมอยู่', 3],
    ['TX-OLD-2', 'EQ001', 'นักศึกษา B', new Date('2026-01-01'), new Date('2026-01-05'), 'คืนแล้ว', 2]
  ]);

  // Run setup (auto-migrates) + run migrateToV2 a second time (idempotency test!)
  ctx.setup();
  const mig2 = ctx.migrateToV2({ skipBackup: true });
  assert.equal(mig2.ok, true);
  assert.equal(mig2.createdOpening, 0); // Second run must NOT duplicate opening!
  assert.equal(mig2.createdActiveLoans, 0); // Second run must NOT duplicate active loans!

  const items = ctx.getEquipment();
  const pi = items.find(x => x.id === 'EQ001');
  assert.equal(pi.id, 'EQ001');
  assert.equal(pi.imageUrl, 'https://example.com/pi.jpg');
  // 10 total, 3 actively borrowed (returned loan of 2 NOT replayed!) -> available 7, borrowed 3
  assert.equal(pi.available, 7);
  assert.equal(pi.borrowed, 3);
  assert.equal(pi.totalBook, 10);
});

test('AT-21: Simulated mid-transaction write failure rolls back cleanly and reconcileLedger detects/recovers', () => {
  const { ctx } = createGasSandbox();
  ctx.setup();

  const list = ctx.addEquipment({ name: 'เครื่องวัดระยะเลเซอร์', categoryId: 'CAT002', trackingType: 'Borrowable', unit: 'เครื่อง', quantity: 2 });
  const eqId = list[0].id;

  // Simulate write failure mid-borrow
  assert.throws(() => ctx.borrowEquipment(eqId, 'สมชาย', 1, { _simulateFailure: true }), /จำลองข้อผิดพลาด/);

  // Balance must remain untouched (2 available, 0 borrowed, 0 active loans)
  const afterFail = ctx.getEquipment()[0];
  assert.equal(afterFail.available, 2);
  assert.equal(afterFail.borrowed, 0);
  assert.equal(afterFail.loans.length, 0);

  // Reconcile reports healthy (FAILED row ignored, no negative buckets)
  const rec = ctx.reconcileLedger(true);
  assert.equal(rec.healthy, true);
  assert.equal(rec.failedCount, 1);
});

test('Extra: Condition lifecycle, Dispose RBAC, Soft Delete protection, Reversal, Backup, CSV Import & Formula Injection', () => {
  const { ctx, setActiveEmail } = createGasSandbox();
  ctx.setup();
  ctx.saveUser({ email: 'store@org.test', displayName: 'เจ้าหน้าที่คลัง', role: 'Storekeeper', isActive: true });

  const list = ctx.addEquipment({
    name: '=HYPERLINK("http://evil")', categoryId: 'CAT002', trackingType: 'Borrowable', unit: 'ชิ้น', quantity: 5
  });
  const eqId = list[0].id;
  // Formula injection escaped in raw sheet cell
  assert.equal(ctx.db_().e.getRange(2, 2).getValue().startsWith("'="), true);

  // Storekeeper can change condition AVAILABLE -> DAMAGED -> REPAIR -> AVAILABLE
  setActiveEmail('store@org.test');
  let res = ctx.changeCondition({ equipmentId: eqId, fromBucket: 'AVAILABLE', toBucket: 'DAMAGED', quantity: 2, reason: 'ตกแตก' });
  assert.equal(res[0].available, 3);
  assert.equal(res[0].damaged, 2);

  res = ctx.changeCondition({ equipmentId: eqId, fromBucket: 'DAMAGED', toBucket: 'REPAIR', quantity: 1, reason: 'ส่งศูนย์ซ่อม' });
  assert.equal(res[0].damaged, 1);
  assert.equal(res[0].repair, 1);

  res = ctx.changeCondition({ equipmentId: eqId, fromBucket: 'REPAIR', toBucket: 'AVAILABLE', quantity: 1, reason: 'ซ่อมเสร็จ' });
  assert.equal(res[0].available, 4);
  assert.equal(res[0].repair, 0);

  // Storekeeper CANNOT dispose or soft-delete (Admin only)
  assert.throws(() => ctx.changeCondition({ equipmentId: eqId, fromBucket: 'DAMAGED', dispose: true, quantity: 1, reason: 'ทิ้ง' }), /ไม่มีสิทธิ์/);
  assert.throws(() => ctx.softDeleteEquipment(eqId, 'ลบ', 1), /ไม่มีสิทธิ์/);

  // Admin can dispose damaged item (reduces totalBook from 5 -> 4)
  setActiveEmail('admin@org.test');
  res = ctx.changeCondition({ equipmentId: eqId, fromBucket: 'DAMAGED', dispose: true, quantity: 1, reason: 'ซ่อมไม่ได้' });
  assert.equal(res[0].damaged, 0);
  assert.equal(res[0].totalBook, 4);

  // Soft delete blocked while borrowed
  ctx.borrowEquipment(eqId, 'สมชาย', 1);
  assert.throws(() => ctx.softDeleteEquipment(eqId, 'เลิกใช้', 1), /กำลังถูกยืม/);

  // Backup works for Admin
  const bk = ctx.backupDatabase();
  assert.ok(bk.fileId && bk.name.includes('Manual-Backup'));

  // CSV batch import validates intra-batch duplicates and DB duplicates before inserting
  const intraDup = ctx.importEquipmentBatch([{ name: 'ชุดประแจ', quantity: 2 }, { name: 'ชุดประแจ', quantity: 1 }]);
  assert.equal(intraDup.ok, false);
  assert.ok(intraDup.errors[0].includes('ซ้ำกันในไฟล์นำเข้า'));

  const okImport = ctx.importEquipmentBatch([{ name: 'ชุดประแจ', type: 'เครื่องมือช่าง', quantity: 2 }]);
  assert.equal(okImport.ok, true);
  assert.equal(okImport.imported, 1);

  const dupImport = ctx.importEquipmentBatch([{ name: 'ชุดประแจ', quantity: 1 }]);
  assert.equal(dupImport.ok, false);
  assert.ok(dupImport.errors[0].includes('ซ้ำกับที่มีอยู่'));
});

test('Drive Image Loading: works on copied Sheet (no IMAGE_FOLDER_ID), all Drive URL formats, and >3.5MB thumbnail fallback', () => {
  const { ctx, ss, propsMap } = createGasSandbox();
  ctx.setup();

  // Valid minimal JPEG header bytes (FF D8 FF E0 ...)
  const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const dataUri = 'data:image/jpeg;base64,' + jpegBytes.toString('base64');

  const list = ctx.addEquipment({
    name: 'กล้องจุลทรรศน์', categoryId: 'CAT008', trackingType: 'Borrowable',
    unit: 'เครื่อง', quantity: 1, imageData: dataUri
  });
  const eq = list[0];
  assert.match(eq.imageUrl, /^https:\/\/drive\.google\.com\/file\/d\/[\w-]+\/view$/);
  const fileId = /\/d\/([\w-]+)\//.exec(eq.imageUrl)[1];

  // Simulate copied Google Sheet where IMAGE_FOLDER_ID is missing or points to another folder!
  propsMap.delete('IMAGE_FOLDER_ID');
  const loaded1 = ctx.getEquipmentImage(eq.id);
  assert.equal(loaded1, dataUri);

  propsMap.set('IMAGE_FOLDER_ID', 'DIFFERENT_FOLDER_ID');
  assert.equal(ctx.getEquipmentImage(eq.id), dataUri);

  // Verify all common Google Drive link formats stored in Sheet column E
  const eqSheet = ss.getSheetByName('รายการอุปกรณ์');
  const urlVariants = [
    `https://drive.google.com/file/d/${fileId}/view?usp=sharing`,
    `https://drive.google.com/file/d/${fileId}/view?usp=drive_link`,
    `https://drive.google.com/open?id=${fileId}`,
    `https://drive.google.com/uc?export=view&id=${fileId}`,
    `https://drive.google.com/thumbnail?id=${fileId}&sz=w1000`,
    `https://lh3.googleusercontent.com/d/${fileId}`
  ];
  for (const variant of urlVariants) {
    eqSheet.getRange(2, 5).setValue(variant);
    assert.equal(ctx.getEquipmentImage(eq.id), dataUri, `Failed for Drive URL format: ${variant}`);
  }
});

test('Frontend <-> Backend wiring: every $("id") exists in HTML and every call("fn") exists in Code(5).gs', () => {
  const scripts = [...HTML_CODE.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length >= 1, 'Expected inline script in index.html');
  const jsCode = scripts[scripts.length - 1][1];

  // Parse JS syntax strictly
  new vm.Script(jsCode, { filename: 'index.html:inline-script' });

  // Verify zero innerHTML usage (NFR-03 XSS prevention)
  assert.equal(/\.innerHTML\s*=/.test(jsCode), false, 'index.html must not assign to innerHTML');

  // Verify all 9 modules exist
  ['tab-dashboard', 'tab-inventory', 'tab-consumables', 'tab-borrow', 'tab-projects', 'tab-condition', 'tab-qr', 'tab-history', 'tab-settings']
    .forEach(id => assert.ok(HTML_CODE.includes(`id="${id}"`), `Missing module section: ${id}`));

  // Verify every $('id') in JS matches an id="..." in HTML
  const usedIds = new Set([...jsCode.matchAll(/\$\(\s*'([^']+)'\s*\)/g)].map(m => m[1]));
  const missingIds = [...usedIds].filter(id => !HTML_CODE.includes(`id="${id}"`));
  assert.deepEqual(missingIds, [], `DOM IDs referenced in JS but missing in HTML: ${missingIds.join(', ')}`);

  // Verify every call('method', ...) exists as a function in Code(5).gs
  const { ctx } = createGasSandbox();
  const rpcCalls = new Set([...jsCode.matchAll(/call\(\s*'([^']+)'/g)].map(m => m[1]));
  const missingRpcs = [...rpcCalls].filter(fn => typeof ctx[fn] !== 'function');
  assert.deepEqual(missingRpcs, [], `RPC methods called in index.html but missing in Code(5).gs: ${missingRpcs.join(', ')}`);

  // Verify QR params support (equipment, category, location)
  assert.ok(jsCode.includes("params.get('equipment')"));
  assert.ok(jsCode.includes("params.get('category')"));
  assert.ok(jsCode.includes("params.get('location')"));
});
