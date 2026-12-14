// EQUIPMENT HUB 2.0 — Alpine.js application.
// All text is rendered with x-text / bound attributes, so user data can never inject HTML.
(() => {
  'use strict';

  const uuid = () => (window.crypto && crypto.randomUUID
    ? crypto.randomUUID()
    : 'req-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10));

  const BUCKET_TEXT = {
    AVAILABLE: 'พร้อมใช้งาน', DAMAGED: 'ชำรุด', REPAIR: 'ส่งซ่อม', LOST: 'สูญหาย',
    RETIRED: 'ยกเลิกการใช้งาน', DISPOSE: 'ตัดจำหน่ายออกจากบัญชี'
  };

  const blankForms = () => ({
    eq: { id: '', version: null, requestId: '', name: '', categoryId: '', trackingType: 'Borrowable', allowBorrow: true,
      unit: 'ชิ้น', quantity: 1, unitPrice: 0, minimumStock: 0, locationId: '', brand: '', model: '',
      condition: 'พร้อมใช้งาน', description: '', specification: '', serialNumber: '', note: '', reason: '' },
    borrow: { requestId: '', equipmentId: '', borrowerName: '', quantity: 1, dueDate: '', locationId: '',
      beforeCondition: 'พร้อมใช้งาน', assetId: '', purpose: '', note: '' },
    ret: { requestId: '', equipmentId: '', loanId: '', quantity: 1, condition: 'พร้อมใช้งาน', note: '' },
    stock: { requestId: '', mode: 'receive', equipmentId: '', quantity: '', personName: '', projectId: '', purpose: '', note: '' },
    project: { name: '', responsiblePerson: '', locationId: '', note: '' },
    assign: { requestId: '', projectId: '', equipmentId: '', quantity: 1, responsiblePerson: '', locationId: '', assetId: '', note: '' },
    projAction: { requestId: '', mode: 'return', summary: '', equipmentId: '', assignmentId: '', projectId: '',
      fromLocationId: '', remaining: 0, max: null, quantity: 1, condition: 'พร้อมใช้งาน', toLocationId: '', note: '' },
    asset: { equipmentId: '', serialNumber: '', locationId: '', note: '' },
    cond: { requestId: '', equipmentId: '', fromBucket: 'AVAILABLE', toBucket: 'DAMAGED', quantity: 1, reason: '' },
    st: { requestId: '', mode: 'stockTake', equipmentId: '', counted: '', reason: '' }
  });

  function hub() {
    return {
      // ---------------------------------------------------------------- state
      ready: false,
      refreshing: false,
      fromCache: false,
      needLogin: false,
      loadError: '',
      user: null,
      authMode: 'PUBLIC_ADMIN',
      authModeDraft: 'PUBLIC_ADMIN',
      googleClientId: '',
      permissions: {},
      appUrl: '',
      masterData: { categories: [], locations: [], projects: [], units: [], conditions: [] },
      equipment: [],
      dashboard: null,
      sync: { pending: 0, synced: true, lastError: '', backend: '' },
      syncTimer: null,
      snapshotTimer: null,

      tabs: [
        { id: 'dashboard', icon: '🏠', label: 'ภาพรวม' },
        { id: 'inventory', icon: '📦', label: 'คลังอุปกรณ์' },
        { id: 'borrow', icon: '🔁', label: 'ยืม-คืน' },
        { id: 'consumables', icon: '🧴', label: 'วัสดุสิ้นเปลือง' },
        { id: 'projects', icon: '🏗️', label: 'โครงการ' },
        { id: 'condition', icon: '🛠️', label: 'สภาพ/ตรวจนับ' },
        { id: 'qr', icon: '🔳', label: 'QR Code' },
        { id: 'history', icon: '📜', label: 'ประวัติ' },
        { id: 'settings', icon: '⚙️', label: 'ตั้งค่า' }
      ],
      tab: 'dashboard',
      viewMode: 'card',
      invLimit: 60,
      showFilters: window.matchMedia('(min-width: 721px)').matches,   // collapsed on phones
      dashPeriod: 'monthly',
      filters: { search: '', categoryId: '', trackingType: '', status: 'all', locationId: '', projectId: '', borrower: '', lowOnly: false },

      transactions: [],
      txFilters: { search: '', type: 'all', startDate: '', endDate: '' },
      txLoading: false,
      auditLogs: null,
      stockTakes: [],
      users: [],

      busy: false,
      toastMsg: '',
      toastTimer: null,
      detailId: null,
      forms: blankForms(),
      errors: { eq: '', borrow: '', ret: '', stock: '', project: '', assign: '', projAction: '', asset: '', cond: '', st: '' },
      photo: { file: null, preview: '', version: 0 },
      settingsForms: {
        category: { name: '', legacyAliases: '' },
        location: { name: '', description: '' },
        unit: { name: '', decimals: '0' },
        user: { email: '', displayName: '', role: 'User' }
      },
      confirm: { title: '', message: '', requireReason: false, reason: '', okText: 'ยืนยัน', resolve: null },
      qrGen: { kind: 'equipment', target: '' },
      qr: { title: '', link: '' },
      scan: { live: false, error: '', stream: null, raf: 0 },
      batch: { kind: 'equipment', categoryId: '', size: '3', copies: 1, items: [], preview: [], error: '', busy: false },
      printLabels: [],
      importCsv: { rows: [], preview: '', error: '' },
      adminOut: '',

      // ---------------------------------------------------------------- boot
      async init() {
        // Cache-first paint: show the last known state instantly, then revalidate.
        const snap = Api.loadSnapshot();
        if (snap) {
          this.applyBootstrap(snap);
          this.fromCache = true;
          this.ready = true;
        }
        this.$watch('filters', () => { this.invLimit = 60; });
        await this.bootstrap();
        this.applyUrlParams();
      },

      async bootstrap() {
        if (this.refreshing) return;
        this.refreshing = true;
        try {
          const res = await Api.get('api/bootstrap', { period: this.dashPeriod });
          this.applyBootstrap(res);
          this.setSync(res.sync);
          this.fromCache = false;
          this.needLogin = false;
          this.loadError = '';
          this.ready = true;
          this.saveSnapshotSoon();
          this.loadTabData();
        } catch (err) {
          if (err.status === 401) {
            Api.clearSnapshot();
            this.ready = false;
            this.fromCache = false;
            this.loadError = err.message;
            await this.showLogin();
          } else if (!this.ready) {
            this.loadError = 'ไม่สามารถโหลดระบบได้: ' + err.message;
          } else {
            this.toast('อัปเดตข้อมูลไม่สำเร็จ: ' + err.message);
          }
        } finally {
          this.refreshing = false;
        }
      },

      applyBootstrap(res) {
        this.user = res.user;
        this.authMode = this.authModeDraft = res.authMode || 'PUBLIC_ADMIN';
        this.googleClientId = res.googleClientId || '';
        this.permissions = res.permissions || {};
        this.appUrl = res.appUrl || '';
        this.applyState(res);
      },

      applyState(state) {
        if (!state) return;
        if (state.masterData) this.masterData = state.masterData;
        if (state.equipment) this.equipment = state.equipment;
        if (state.dashboard) this.dashboard = state.dashboard;
      },

      saveSnapshotSoon() {
        clearTimeout(this.snapshotTimer);
        this.snapshotTimer = setTimeout(() => Api.saveSnapshot({
          user: this.user, authMode: this.authMode, googleClientId: this.googleClientId,
          permissions: this.permissions, appUrl: this.appUrl, masterData: this.masterData,
          equipment: this.equipment, dashboard: this.dashboard
        }), 250);
      },

      // Every write: the server updates its cache and answers at once with the new state;
      // Google Sheets is written in the background and the chip in the header tracks it.
      async mutate(method, path, body) {
        const res = await Api[method](path, body, { period: this.dashPeriod });
        this.applyState(res.state);
        this.setSync(res.sync);
        this.saveSnapshotSoon();
        return res.result;
      },

      setSync(sync) {
        if (!sync) return;
        this.sync = sync;
        clearTimeout(this.syncTimer);
        if (!sync.synced) {
          this.syncTimer = setTimeout(async () => {
            try { this.setSync(await Api.get('api/sync/status')); } catch (err) { this.setSync({ ...this.sync }); }
          }, sync.lastError ? 5000 : 1200);
        }
      },

      get onSheets() { return this.sync.backend === 'google-sheets'; },
      get syncClass() {
        if (this.fromCache && !this.refreshing) return 'offline';
        if (!this.sync.synced) return this.sync.lastError ? 'error' : 'pending';
        return '';
      },
      get syncLabel() {
        if (this.fromCache) return this.refreshing ? 'กำลังอัปเดต...' : 'ออฟไลน์';
        if (!this.sync.synced) {
          if (this.sync.lastError) return 'ซิงก์ไม่สำเร็จ กำลังลองใหม่';
          return this.onSheets ? 'กำลังซิงก์ลง Google Sheets...' : 'กำลังบันทึก...';
        }
        return this.onSheets ? 'บันทึกลง Google Sheets แล้ว' : 'บันทึกข้อมูลแล้ว';
      },
      get syncTitle() {
        if (this.sync.lastError) return 'ข้อมูลถูกเก็บไว้ที่เซิร์ฟเวอร์อย่างปลอดภัยและจะซิงก์ใหม่อัตโนมัติ: ' + this.sync.lastError;
        if (!this.sync.synced) return `รอซิงก์ ${this.sync.pending} ชุดข้อมูล`;
        return this.sync.lastSyncAt ? 'ซิงก์ล่าสุด ' + new Date(this.sync.lastSyncAt).toLocaleString('th-TH') : 'ข้อมูลตรงกับฐานข้อมูลแล้ว';
      },
      get userLabel() {
        if (!this.user) return this.needLogin ? 'ยังไม่ได้เข้าสู่ระบบ' : 'กำลังตรวจสอบสิทธิ์...';
        return this.user.displayName || this.user.email || 'ผู้ใช้งาน';
      },

      // ---------------------------------------------------------------- sign-in
      async showLogin() {
        this.needLogin = true;
        try {
          if (!this.googleClientId) {
            const cfg = await Api.get('api/auth/config');
            this.googleClientId = cfg.googleClientId || '';
          }
          if (!this.googleClientId) return;
          await this.loadScript('https://accounts.google.com/gsi/client');
          google.accounts.id.initialize({
            client_id: this.googleClientId,
            callback: async response => {
              try {
                await Api.post('api/auth/google', { credential: response.credential });
                this.needLogin = false;
                await this.bootstrap();
              } catch (err) { this.loadError = err.message; }
            }
          });
          this.$refs.googleBtn.replaceChildren();
          google.accounts.id.renderButton(this.$refs.googleBtn, { theme: 'outline', size: 'large', locale: 'th' });
        } catch (err) {
          this.loadError = 'โหลดหน้าจอเข้าสู่ระบบไม่สำเร็จ: ' + err.message;
        }
      },

      loadScript(src) {
        return new Promise((resolve, reject) => {
          if (document.querySelector(`script[src="${src}"]`)) return resolve();
          const s = document.createElement('script');
          s.src = src; s.async = true;
          s.onload = resolve;
          s.onerror = () => reject(new Error('เครือข่ายไม่พร้อมใช้งาน'));
          document.head.append(s);
        });
      },

      async logout() {
        try { await Api.post('api/auth/logout'); } catch (err) { /* ignore */ }
        Api.clearSnapshot();
        await this.bootstrap();
      },

      // ---------------------------------------------------------------- helpers
      toast(msg) {
        clearTimeout(this.toastTimer);
        this.toastMsg = msg;
        // Shown as a popover (top layer) so it stays readable above an open dialog
        const el = this.$refs.toast;
        const pop = show => {
          try {
            if (!el || !el.showPopover) return;
            if (el.matches(':popover-open')) el.hidePopover();
            if (show) el.showPopover();
          } catch (err) { /* popover API unavailable: plain fixed toast */ }
        };
        this.$nextTick(() => pop(true));
        this.toastTimer = setTimeout(() => { this.toastMsg = ''; pop(false); }, 3800);
      },
      fmtNum(n) { return Number(n || 0).toLocaleString('th-TH', { maximumFractionDigits: 3 }); },
      fmtMoney(n) {
        return Number(n || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ฿';
      },
      badgeClass(label) {
        if (['พร้อมใช้งาน', 'พร้อมให้ยืม', 'APPROVED', 'MATCHED'].includes(label)) return 'b-ok';
        if (['กำลังถูกยืม', 'ใกล้หมด', 'ส่งซ่อม', 'PENDING'].includes(label)) return 'b-warn';
        if (['หมดคลัง', 'เกินกำหนดคืน', 'ชำรุด', 'สูญหาย', 'REJECTED'].includes(label)) return 'b-err';
        if (label === 'กำลังใช้งาน') return 'b-info';
        return 'b-neutral';
      },
      imgUrl(e) {
        const src = (e && e.imageSrc) || '';
        if (!src) return '';
        if (src.startsWith('/')) return src.slice(1);          // served by this app (relative to page)
        return /^https:\/\//i.test(src) ? src : '';
      },
      // Whole-number units: min 1 / step 1. (min 0.001 with step 1 would make the browser
      // reject every integer, because valid values are counted from `min`.)
      stepFor(eq) { return eq && eq.unitDecimals > 0 ? 'any' : '1'; },
      minFor(eq) { return eq && eq.unitDecimals > 0 ? '0.001' : '1'; },
      locName(id) { const l = this.masterData.locations.find(x => x.id === id); return l ? l.name : ''; },
      byId(id) { return this.equipment.find(e => e.id === id) || null; },
      defaultPerson() { return this.user && !this.user.isLinkUser ? this.user.displayName : ''; },
      cardSub(e) { return [e.brand, e.model, e.locationName].filter(Boolean).join(' • '); },
      stockParts(e) {
        const parts = [];
        if (e.borrowed > 0) parts.push('ยืม ' + this.fmtNum(e.borrowed));
        if (e.inUse > 0) parts.push('โครงการ ' + this.fmtNum(e.inUse));
        if (e.damaged > 0) parts.push('ชำรุด ' + this.fmtNum(e.damaged));
        if (e.repair > 0) parts.push('ซ่อม ' + this.fmtNum(e.repair));
        return parts.join(' | ');
      },
      open(ref) { this.$nextTick(() => { const d = this.$refs[ref]; if (d && !d.open) d.showModal(); }); },
      close(ref) { const d = this.$refs[ref]; if (d && d.open) d.close(); },

      async guard(key, fn) {
        if (this.busy) return;
        this.busy = true;
        if (key) this.errors[key] = '';
        try {
          await fn();
        } catch (err) {
          if (key) this.errors[key] = err.message; else this.toast(err.message);
        } finally {
          this.busy = false;
        }
      },

      ask(title, message, { requireReason = false, okText = 'ยืนยัน' } = {}) {
        return new Promise(resolve => {
          this.confirm = { title, message, requireReason, reason: '', okText, resolve };
          this.open('confirmModal');
          if (requireReason) this.$nextTick(() => this.$refs.cfmReason.focus());
        });
      },
      answerConfirm(ok) {
        const c = this.confirm;
        if (ok && c.requireReason && !c.reason) {
          this.toast('กรุณาระบุเหตุผล');
          this.$refs.cfmReason.focus();
          return;
        }
        this.close('confirmModal');
        if (c.resolve) c.resolve(ok ? { confirmed: true, reason: c.reason } : null);
        this.confirm.resolve = null;
      },

      // ---------------------------------------------------------------- navigation
      setTab(tab) {
        this.tab = tab;
        this.loadTabData();
      },
      loadTabData() {
        if (!this.ready) return;
        if (this.tab === 'history') this.loadTransactions();
        if (this.tab === 'condition') this.loadStockTakes();
        if (this.tab === 'settings' && this.permissions.canManageUsers) this.loadUsers();
      },

      // ---------------------------------------------------------------- derived lists
      get activeCategories() { return this.masterData.categories.filter(c => c.isActive); },
      get activeLocations() { return this.masterData.locations.filter(l => l.isActive); },
      get activeEquipment() { return this.equipment.filter(e => e.isActive); },
      get overdueCount() { return this.dashboard ? this.dashboard.kpis.overdueCount : 0; },
      get consumables() { return this.equipment.filter(e => e.isActive && e.trackingType === 'Consumable'); },
      get borrowables() {
        return this.equipment.filter(e => e.isActive && e.allowBorrow && e.trackingType !== 'Consumable' && e.available > 0);
      },
      get assignables() {
        return this.equipment.filter(e => e.isActive && e.trackingType !== 'Consumable' && e.available > 0);
      },
      get activeLoans() {
        const rows = [];
        this.equipment.forEach(eq => (eq.loans || []).forEach(loan => rows.push({ eq, loan })));
        return rows;
      },
      get assignmentRows() {
        const rows = [];
        this.equipment.forEach(eq => (eq.assignments || []).forEach(a => rows.push({ eq, a })));
        return rows;
      },
      get assetRows() {
        const rows = [];
        this.equipment.forEach(eq => (eq.assets || []).forEach(ast => rows.push({ eq, ast })));
        return rows;
      },
      get conditionItems() {
        return this.equipment.filter(e => e.damaged > 0 || e.repair > 0 || e.lost > 0 || e.retired > 0 || !e.isActive);
      },

      get filteredInventory() {
        const f = this.filters;
        const q = f.search.trim().toLowerCase();
        const borrower = f.borrower.trim().toLowerCase();
        const status = f.status;
        const has = (v, needle) => (v || '').toLowerCase().includes(needle);
        return this.equipment.filter(e => {
          if (!e.isActive && status !== 'ยกเลิกการใช้งาน') return false;
          if (q && !(has(e.id, q) || has(e.name, q) || has(e.description, q) || has(e.specification, q) ||
            has(e.brand, q) || has(e.model, q) ||
            (e.assets || []).some(a => has(a.serialNumber, q) || has(a.assetId, q)))) return false;
          if (f.categoryId && e.categoryId !== f.categoryId) return false;
          if (f.trackingType && e.trackingType !== f.trackingType) return false;
          if (f.locationId && e.locationId !== f.locationId &&
            !(e.assets || []).some(a => a.locationId === f.locationId) &&
            !(e.assignments || []).some(a => a.locationId === f.locationId)) return false;
          if (f.projectId && !(e.assignments || []).some(a => a.projectId === f.projectId)) return false;
          if (borrower && !(e.loans || []).some(l => has(l.name, borrower))) return false;
          if (f.lowOnly && !e.isLowStock && !e.isOutOfStock) return false;
          switch (status) {
            case 'พร้อมใช้งาน': return e.available > 0 && e.isActive;
            case 'กำลังถูกยืม': return e.borrowed > 0;
            case 'กำลังใช้งาน': return e.inUse > 0;
            case 'ใกล้หมด': return e.isLowStock;
            case 'หมดคลัง': return e.isOutOfStock;
            case 'เกินกำหนดคืน': return e.isOverdue;
            case 'ชำรุด': return e.damaged > 0;
            case 'ส่งซ่อม': return e.repair > 0;
            case 'สูญหาย': return e.lost > 0;
            case 'ยกเลิกการใช้งาน': return !e.isActive || e.retired > 0;
            default: return true;
          }
        });
      },
      get activeFilterCount() {
        const f = this.filters;
        return [f.categoryId, f.trackingType, f.status !== 'all' ? f.status : '', f.locationId, f.projectId, f.borrower.trim(), f.lowOnly]
          .filter(Boolean).length;
      },
      clearFilters() {
        this.filters = { search: '', categoryId: '', trackingType: '', status: 'all', locationId: '', projectId: '', borrower: '', lowOnly: false };
      },
      get visibleInventory() { return this.filteredInventory.slice(0, this.invLimit); },

      // ---------------------------------------------------------------- dashboard
      get kpiCards() {
        if (!this.dashboard) return [];
        const k = this.dashboard.kpis;
        return [
          { label: 'จำนวนรายการทั้งหมด', val: this.fmtNum(k.totalItems) + ' รายการ', sub: 'นับตามรหัสอุปกรณ์ไม่ซ้ำ (Unique ID)', cls: '' },
          { label: 'มูลค่าคลังคงเหลือ', val: this.fmtMoney(k.stockValue), sub: 'คำนวณจาก พร้อมใช้ × ราคาต่อหน่วย', cls: 'ok' },
          { label: 'มูลค่าทรัพย์สินทั้งหมด', val: this.fmtMoney(k.totalAssetValue), sub: 'แยกจากมูลค่าคลัง (ไม่รวมค่าเสื่อม)', cls: 'info' },
          { label: 'รายการกำลังถูกยืม', val: this.fmtNum(k.activeLoanCount) + ' รายการ', sub: 'เกินกำหนดคืน ' + k.overdueCount + ' รายการ', cls: k.overdueCount > 0 ? 'err' : 'warn' },
          { label: 'วัสดุใกล้หมด / หมดคลัง', val: this.fmtNum(k.lowStockCount) + ' / ' + this.fmtNum(k.outOfStockCount), sub: 'ชำรุด ' + k.damagedItemCount + ' • ส่งซ่อม ' + k.repairItemCount, cls: (k.lowStockCount + k.outOfStockCount) > 0 ? 'warn' : 'ok' }
        ];
      },
      statSegments(s) {
        const series = this.dashboard.statsSeries;
        const max = Math.max(1, ...series.map(x => Math.max(x.RECEIVE, x.ISSUE, x.BORROW, x.RETURN)));
        return [['RECEIVE', 'bar-rec', 'รับ'], ['ISSUE', 'bar-iss', 'เบิก'], ['BORROW', 'bar-bor', 'ยืม'], ['RETURN', 'bar-ret', 'คืน']]
          .filter(([key]) => s[key] > 0)
          .map(([key, cls, lbl]) => ({ key, cls, label: lbl + ' ' + s[key], width: Math.max(44, Math.round((s[key] / max) * 180)) }));
      },
      async reloadDashboard() {
        try {
          this.dashboard = await Api.get('api/dashboard', { period: this.dashPeriod });
        } catch (err) { this.toast(err.message); }
      },

      // ---------------------------------------------------------------- detail & equipment CRUD
      get detail() { return this.detailId ? this.byId(this.detailId) : null; },
      get detailFields() {
        const e = this.detail;
        if (!e) return [];
        const n = v => this.fmtNum(v);
        return [
          ['พร้อมใช้งาน', `${n(e.available)} ${e.unit}`],
          ['กำลังถูกยืม', `${n(e.borrowed)} ${e.unit}`],
          ['ประจำโครงการ', `${n(e.inUse)} ${e.unit}`],
          ['รวมตามบัญชี', `${n(e.totalBook)} ${e.unit}`],
          ['ชำรุด / ซ่อม / สูญหาย', `${n(e.damaged)} / ${n(e.repair)} / ${n(e.lost)}`],
          ['เกณฑ์ใกล้หมด', `${n(e.minimumStock)} ${e.unit}`],
          ['ราคาต่อหน่วย', this.fmtMoney(e.unitPrice)],
          ['มูลค่าคลัง / ทรัพย์สิน', this.fmtMoney(e.stockValue) + ' / ' + this.fmtMoney(e.totalValue)],
          ['ยี่ห้อ / รุ่น', [e.brand, e.model].filter(Boolean).join(' / ') || '–'],
          ['สถานที่จัดเก็บ', e.locationName || '–'],
          ['รายละเอียด', e.description || '–'],
          ['ข้อมูลจำเพาะ', e.specification || '–'],
          ['หมายเหตุ', e.note || '–']
        ];
      },
      openDetail(e) {
        this.detailId = e.id;
        this.open('detailModal');
      },
      fromDetail(fn) {
        const e = this.detail;
        this.close('detailModal');
        if (e) fn(e);
      },
      async deactivate(e) {
        const cfm = await this.ask('ยืนยันยกเลิกการใช้งานอุปกรณ์',
          `รายการ ${e.name} (${e.id}) จะถูกซ่อนจากการจ่าย แต่ยังเก็บประวัติและรหัสเดิมไว้`,
          { requireReason: true, okText: 'ยืนยันยกเลิกใช้งาน' });
        if (!cfm) return;
        await this.guard(null, async () => {
          await this.mutate('post', `api/equipment/${encodeURIComponent(e.id)}/deactivate`, { reason: cfm.reason, version: e.version });
          this.close('detailModal');
          this.toast('ยกเลิกการใช้งานเรียบร้อย');
        });
      },

      openEq(item) {
        const md = this.masterData;
        this.errors.eq = '';
        this.photo = { file: null, preview: '', version: this.photo.version + 1 };
        this.$refs.eqCamera.value = '';
        this.$refs.eqFile.value = '';
        const base = blankForms().eq;
        this.forms.eq = item ? {
          ...base, id: item.id, version: item.version, requestId: uuid(), name: item.name,
          categoryId: item.categoryId, trackingType: item.trackingType, allowBorrow: !!item.allowBorrow,
          unit: item.unit, unitPrice: item.unitPrice, minimumStock: item.minimumStock,
          locationId: item.locationId, brand: item.brand, model: item.model, condition: item.condition,
          description: item.description, specification: item.specification, note: item.note
        } : {
          ...base, requestId: uuid(),
          categoryId: this.activeCategories.length ? this.activeCategories[0].id : '',
          unit: md.units.some(u => u.name === 'ชิ้น') ? 'ชิ้น' : (md.units[0] ? md.units[0].name : 'ชิ้น'),
          locationId: this.activeLocations.length ? this.activeLocations[0].id : ''
        };
        this.open('eqModal');
        this.$nextTick(() => this.$refs.eqName.focus());
      },

      async compressImage(file) {
        const url = URL.createObjectURL(file);
        try {
          const img = new Image();
          img.src = url;
          await img.decode();
          const canvas = document.createElement('canvas');
          let scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
          for (let i = 0; i < 12; i++) {
            canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
            canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            const src = canvas.toDataURL('image/jpeg', 0.82);
            if (src.length < 2600000 && src.startsWith('data:image/jpeg;')) return src;
            scale *= 0.7;
          }
          throw new Error('too large');
        } catch (err) {
          throw new Error('เปิดรูปภาพไม่ได้ กรุณาเลือกไฟล์ JPG/PNG/WebP');
        } finally {
          URL.revokeObjectURL(url);
        }
      },
      async pickPhoto(ev) {
        const file = ev.target.files[0];
        if (!file) return;
        const version = ++this.photo.version;
        this.photo.file = file;
        this.photo.preview = '';
        this.errors.eq = '';
        try {
          const src = await this.compressImage(file);
          if (version === this.photo.version) this.photo.preview = src;
        } catch (err) {
          if (version === this.photo.version) { this.photo.file = null; this.errors.eq = err.message; }
        }
      },

      async submitEq() {
        const f = this.forms.eq;
        if (f.id) {
          const cfm = await this.ask('ยืนยันการแก้ไขข้อมูลอุปกรณ์', `บันทึกการแก้ไขรายการ ${f.name} (${f.id}) ใช่หรือไม่?`, { okText: 'ยืนยันแก้ไข' });
          if (!cfm) return;
        }
        await this.guard('eq', async () => {
          const payload = {
            requestId: f.requestId, name: f.name, categoryId: f.categoryId, trackingType: f.trackingType,
            allowBorrow: f.trackingType === 'Consumable' ? false : !!f.allowBorrow, unit: f.unit,
            unitPrice: Number(f.unitPrice || 0), minimumStock: Number(f.minimumStock || 0),
            locationId: f.locationId, brand: f.brand, model: f.model, condition: f.condition,
            description: f.description, specification: f.specification, note: f.note
          };
          if (this.photo.file) payload.imageData = this.photo.preview || await this.compressImage(this.photo.file);
          if (f.id) {
            payload.reason = f.reason;
            payload.version = f.version;
            await this.mutate('put', `api/equipment/${encodeURIComponent(f.id)}`, payload);
            this.toast('แก้ไขข้อมูลอุปกรณ์สำเร็จ');
          } else {
            payload.quantity = f.quantity;
            payload.serialNumber = f.serialNumber;
            await this.mutate('post', 'api/equipment', payload);
            this.toast('เพิ่มอุปกรณ์ใหม่สำเร็จ');
          }
          this.close('eqModal');
        });
      },

      // ---------------------------------------------------------------- borrow & return
      get borrowEq() { return this.byId(this.forms.borrow.equipmentId); },
      openBorrow(pre) {
        const list = this.borrowables;
        if (!list.length) { this.toast('ไม่มีอุปกรณ์พร้อมให้ยืมในขณะนี้'); return; }
        this.errors.borrow = '';
        this.forms.borrow = {
          ...blankForms().borrow, requestId: uuid(),
          equipmentId: pre && list.some(e => e.id === pre.id) ? pre.id : list[0].id,
          borrowerName: this.defaultPerson()
        };
        this.open('borrowModal');
      },
      async submitBorrow() {
        await this.guard('borrow', async () => {
          const f = this.forms.borrow;
          await this.mutate('post', 'api/loans', {
            ...f, dueDate: f.dueDate ? new Date(f.dueDate).toISOString() : ''
          });
          this.close('borrowModal');
          this.toast('บันทึกการยืมอุปกรณ์สำเร็จ');
        });
      },

      get returnEq() { return this.byId(this.forms.ret.equipmentId); },
      get returnLoan() {
        const eq = this.returnEq;
        return eq ? eq.loans.find(l => l.id === this.forms.ret.loanId) || null : null;
      },
      openReturn(eq, loanId) {
        if (!eq || !eq.loans || !eq.loans.length) { this.toast('ไม่พบรายการค้างคืน'); return; }
        this.errors.ret = '';
        this.forms.ret = { ...blankForms().ret, requestId: uuid(), equipmentId: eq.id, loanId: loanId || eq.loans[0].id };
        this.syncReturnQty();
        this.open('returnModal');
      },
      syncReturnQty() {
        const loan = this.returnLoan;
        if (loan) this.forms.ret.quantity = loan.outstandingQuantity;
      },
      async submitReturn() {
        await this.guard('ret', async () => {
          const f = this.forms.ret;
          await this.mutate('post', `api/loans/${encodeURIComponent(f.loanId)}/return`, {
            requestId: f.requestId, equipmentId: f.equipmentId, quantity: f.quantity, condition: f.condition, note: f.note
          });
          this.close('returnModal');
          this.toast('บันทึกการคืนอุปกรณ์สำเร็จ');
        });
      },

      // ---------------------------------------------------------------- receive / issue
      get stockList() {
        const issue = this.forms.stock.mode === 'issue';
        return this.equipment.filter(e => e.isActive && (!issue || (e.trackingType === 'Consumable' && e.available > 0)));
      },
      get stockEq() { return this.byId(this.forms.stock.equipmentId); },
      openStock(mode, pre) {
        this.errors.stock = '';
        this.forms.stock = { ...blankForms().stock, requestId: uuid(), mode, personName: this.defaultPerson() };
        const list = this.stockList;
        if (!list.length) { this.toast(mode === 'issue' ? 'ไม่มีวัสดุสิ้นเปลืองคงเหลือให้เบิก' : 'ยังไม่มีรายการในคลัง'); return; }
        this.forms.stock.equipmentId = pre && list.some(e => e.id === pre.id) ? pre.id : list[0].id;
        this.open('stockModal');
      },
      async submitStock() {
        await this.guard('stock', async () => {
          const { mode, ...payload } = this.forms.stock;
          await this.mutate('post', mode === 'issue' ? 'api/stock/issue' : 'api/stock/receive', payload);
          this.close('stockModal');
          this.toast(mode === 'issue' ? 'เบิกวัสดุสำเร็จ' : 'รับเข้าคลังสำเร็จ');
        });
      },

      // ---------------------------------------------------------------- projects & assets
      openProject() {
        this.errors.project = '';
        this.forms.project = blankForms().project;
        this.open('projectModal');
      },
      async submitProject() {
        await this.guard('project', async () => {
          await this.mutate('post', 'api/master-data', { kind: 'project', ...this.forms.project });
          this.close('projectModal');
          this.toast('เพิ่มโครงการสำเร็จ');
        });
      },

      get assignEq() { return this.byId(this.forms.assign.equipmentId); },
      openAssign() {
        if (!this.masterData.projects.length) { this.toast('กรุณาเพิ่มโครงการก่อนจัดสรรอุปกรณ์'); return; }
        const list = this.assignables;
        if (!list.length) { this.toast('ไม่มีอุปกรณ์พร้อมจัดสรร'); return; }
        this.errors.assign = '';
        this.forms.assign = { ...blankForms().assign, requestId: uuid(), projectId: this.masterData.projects[0].id, equipmentId: list[0].id };
        this.open('assignModal');
      },
      async submitAssign() {
        await this.guard('assign', async () => {
          await this.mutate('post', 'api/projects/assign', this.forms.assign);
          this.close('assignModal');
          this.toast('จัดสรรอุปกรณ์ให้โครงการสำเร็จ');
        });
      },

      openProjAction(mode, eq, a) {
        this.errors.projAction = '';
        const preferred = mode === 'return' ? eq.locationId : a.locationId;
        const locs = this.activeLocations;
        this.forms.projAction = {
          ...blankForms().projAction, requestId: uuid(), mode,
          summary: `${eq.name} (${a.projectName}) • คงค้าง ${this.fmtNum(a.remainingQuantity)} ${eq.unit}`,
          equipmentId: eq.id, assignmentId: a.assignmentId, projectId: a.projectId, fromLocationId: a.locationId,
          remaining: a.remainingQuantity, max: a.remainingQuantity, quantity: a.remainingQuantity,
          toLocationId: locs.some(l => l.id === preferred) ? preferred : (locs[0] ? locs[0].id : '')
        };
        this.open('projActionModal');
      },
      async submitProjAction() {
        await this.guard('projAction', async () => {
          const f = this.forms.projAction;
          if (f.mode === 'return') {
            await this.mutate('post', 'api/projects/return', {
              requestId: f.requestId, assignmentId: f.assignmentId, quantity: f.quantity,
              condition: f.condition, toLocationId: f.toLocationId, note: f.note
            });
            this.toast('นำอุปกรณ์กลับเข้าคลังสำเร็จ');
          } else {
            await this.mutate('post', 'api/transfers', {
              requestId: f.requestId, equipmentId: f.equipmentId, assignmentId: f.assignmentId,
              projectId: f.projectId, fromLocationId: f.fromLocationId, toLocationId: f.toLocationId,
              quantity: f.remaining, note: f.note
            });
            this.toast('เคลื่อนย้ายสถานที่สำเร็จ');
          }
          this.close('projActionModal');
        });
      },

      openAsset() {
        const list = this.activeEquipment;
        if (!list.length) { this.toast('ยังไม่มีรายการในคลัง'); return; }
        this.errors.asset = '';
        this.forms.asset = { ...blankForms().asset, equipmentId: list[0].id };
        this.open('assetModal');
      },
      async submitAsset() {
        await this.guard('asset', async () => {
          await this.mutate('post', 'api/assets', this.forms.asset);
          this.close('assetModal');
          this.toast('เพิ่ม Serial Number สำเร็จ');
        });
      },

      // ---------------------------------------------------------------- condition & stock take
      openCondition(pre) {
        const list = this.activeEquipment;
        if (!list.length) { this.toast('ยังไม่มีรายการในคลัง'); return; }
        this.errors.cond = '';
        this.forms.cond = { ...blankForms().cond, requestId: uuid(), equipmentId: pre ? pre.id : list[0].id };
        this.open('condModal');
      },
      async submitCondition() {
        const f = this.forms.cond;
        const dispose = f.toBucket === 'DISPOSE';
        const cfm = await this.ask(dispose ? 'ยืนยันการตัดจำหน่าย' : 'ยืนยันการเปลี่ยนสภาพอุปกรณ์',
          `เปลี่ยนสถานะจำนวน ${f.quantity} จาก ${BUCKET_TEXT[f.fromBucket]} -> ${BUCKET_TEXT[f.toBucket]}`,
          { okText: 'ยืนยันดำเนินการ' });
        if (!cfm) return;
        await this.guard('cond', async () => {
          await this.mutate('post', 'api/condition', {
            requestId: f.requestId, equipmentId: f.equipmentId, fromBucket: f.fromBucket,
            toBucket: dispose ? '' : f.toBucket, dispose, quantity: f.quantity, reason: f.reason
          });
          this.close('condModal');
          this.toast('บันทึกการเปลี่ยนสภาพสำเร็จ');
        });
      },

      get stEq() { return this.byId(this.forms.st.equipmentId); },
      get stVariance() {
        const eq = this.stEq;
        const counted = this.forms.st.counted;
        if (!eq || counted === '' || counted === null) return null;
        return Math.round((Number(counted) - eq.available) * 1000) / 1000;
      },
      openSt(mode) {
        const list = this.activeEquipment;
        if (!list.length) { this.toast('ยังไม่มีรายการในคลัง'); return; }
        this.errors.st = '';
        this.forms.st = { ...blankForms().st, requestId: uuid(), mode, equipmentId: list[0].id };
        this.open('stModal');
      },
      async submitSt() {
        const f = this.forms.st;
        if (f.mode === 'adjust') {
          const cfm = await this.ask('ยืนยันปรับยอดสต็อกโดยตรง', `ต้องการปรับยอดคงเหลือเป็น ${f.counted} ใช่หรือไม่?`, { okText: 'ยืนยันปรับยอด' });
          if (!cfm) return;
        }
        await this.guard('st', async () => {
          if (f.mode === 'adjust') {
            await this.mutate('post', 'api/stock/adjust', {
              requestId: f.requestId, equipmentId: f.equipmentId, newAvailable: Number(f.counted), reason: f.reason
            });
            this.toast('ปรับยอดสต็อกสำเร็จ');
          } else {
            const res = await this.mutate('post', 'api/stock-takes', {
              requestId: f.requestId, equipmentId: f.equipmentId, countedQty: Number(f.counted), reason: f.reason
            });
            this.toast(`บันทึกตรวจนับ ${res.stockTakeId} สำเร็จ (ผลต่าง ${res.variance})`);
          }
          this.close('stModal');
          this.loadStockTakes();
        });
      },
      async loadStockTakes() {
        if (!this.permissions.canStockTake) return;
        try {
          this.stockTakes = await Api.get('api/stock-takes');
        } catch (err) { this.toast('โหลดรายการตรวจนับไม่สำเร็จ: ' + err.message); }
      },
      async decideStockTake(st, approve) {
        const sign = st.variance > 0 ? '+' : '';
        const cfm = await this.ask(approve ? 'ยืนยันอนุมัติปรับยอดสต็อก' : 'ยืนยันไม่อนุมัติผลตรวจนับ',
          `${st.equipmentName}: ยอดระบบ ${this.fmtNum(st.systemQty)} -> นับจริง ${this.fmtNum(st.countedQty)} (ผลต่าง ${sign}${this.fmtNum(st.variance)} ${st.unit})`,
          { requireReason: true, okText: approve ? 'อนุมัติและปรับยอด' : 'ไม่อนุมัติ' });
        if (!cfm) return;
        await this.guard(null, async () => {
          await this.mutate('post', `api/stock-takes/${encodeURIComponent(st.stockTakeId)}/decision`, { approve, reason: cfm.reason });
          this.toast(approve ? 'อนุมัติและปรับยอดสต็อกสำเร็จ' : 'ปฏิเสธรายการตรวจนับแล้ว');
          await this.loadStockTakes();
        });
      },

      // ---------------------------------------------------------------- QR codes
      baseUrl() { return this.appUrl || (location.origin + location.pathname); },
      qrUrl(kind, value) {
        const u = new URL(this.baseUrl());
        u.searchParams.set(kind, value);
        return u.href;
      },
      get qrTargets() {
        if (this.qrGen.kind === 'equipment') return this.activeEquipment.map(e => ({ value: e.id, label: `${e.id} — ${e.name}` }));
        if (this.qrGen.kind === 'category') return this.activeCategories.map(c => ({ value: c.name, label: c.name }));
        return this.activeLocations.map(l => ({ value: l.id, label: `${l.id} — ${l.name}` }));
      },
      showQrFromGenerator() {
        const target = this.qrTargets.find(o => o.value === this.qrGen.target);
        if (!target) { this.toast('กรุณาเลือกรายการ'); return; }
        this.showQR(this.qrGen.kind, target.value, target.label);
      },
      showQR(kind, value, title) {
        try {
          const link = this.qrUrl(kind, value);
          this.qr = { title, link };
          this.$refs.qrCanvas.replaceChildren();
          new QRCode(this.$refs.qrCanvas, { text: link, width: 220, height: 220 });
          this.open('qrModal');
        } catch (err) { this.toast('สร้าง QR Code ไม่สำเร็จ: ' + err.message); }
      },
      saveQrPng() {
        const c = this.$refs.qrCanvas.querySelector('canvas');
        if (!c) return;
        const out = document.createElement('canvas');
        out.width = out.height = 260;
        const ctx = out.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, 260, 260);
        ctx.drawImage(c, 20, 20);
        const a = document.createElement('a');
        a.href = out.toDataURL('image/png');
        a.download = 'equipment-hub-qr.png';
        a.click();
      },

      // FR-07-04..06 & BR-14: a scan only opens details / a filtered view, it never writes
      applyQrParams(params) {
        const eqId = params.get('equipment');
        const cat = params.get('category');
        const loc = params.get('location');
        const reset = { search: '', categoryId: '', trackingType: '', status: 'all', locationId: '', projectId: '', borrower: '', lowOnly: false };
        if (eqId) {
          const eq = this.byId(eqId);
          if (!eq) throw new Error('ไม่พบอุปกรณ์รหัส: ' + eqId);
          this.setTab('inventory');
          this.filters = { ...reset, search: eqId, status: eq.isActive ? 'all' : 'ยกเลิกการใช้งาน' };
          this.openDetail(eq);
        } else if (cat) {
          const lc = cat.toLowerCase();
          const catObj = this.masterData.categories.find(c => c.name.toLowerCase() === lc ||
            (c.legacyAliases || '').split(',').map(s => s.trim().toLowerCase()).includes(lc));
          this.setTab('inventory');
          this.filters = { ...reset, categoryId: catObj ? catObj.id : '', search: catObj ? '' : cat };
          this.toast('เปิดรายการหมวดหมู่: ' + (catObj ? catObj.name : cat));
        } else if (loc) {
          const locObj = this.masterData.locations.find(l => l.id === loc || l.name === loc);
          if (!locObj) throw new Error('ไม่พบสถานที่จัดเก็บ: ' + loc);
          this.setTab('inventory');
          this.filters = { ...reset, locationId: locObj.id };
          this.toast('เปิดรายการในสถานที่: ' + locObj.name);
        } else {
          throw new Error('QR Code ไม่ใช่ของระบบนี้');
        }
      },
      applyUrlParams() {
        if (!this.ready) return;
        const p = new URLSearchParams(location.search);
        if (p.has('equipment') || p.has('category') || p.has('location')) {
          try { this.applyQrParams(p); } catch (err) { this.toast(err.message); }
        }
      },
      handleScannedText(text) {
        let u;
        try { u = new URL(text); } catch (err) { throw new Error('QR Code ไม่ใช่ของระบบนี้'); }
        const expected = new URL(this.baseUrl());
        const sameApp = u.origin + u.pathname === expected.origin + expected.pathname || u.origin === location.origin;
        // labels printed by the Apps Script edition keep working inside the in-app scanner
        const legacy = /(^|\.)script\.google(usercontent)?\.com$/i.test(u.hostname);
        if (!sameApp && !legacy) throw new Error('QR Code นี้ไม่ได้มาจากระบบ EQUIPMENT HUB นี้');
        this.applyQrParams(u.searchParams);
      },
      openScan() {
        this.scan.error = '';
        this.$refs.scanFile.value = '';
        this.open('scanModal');
      },
      stopLiveCamera() {
        if (this.scan.raf) cancelAnimationFrame(this.scan.raf);
        this.scan.raf = 0;
        if (this.scan.stream) this.scan.stream.getTracks().forEach(t => t.stop());
        this.scan.stream = null;
        this.scan.live = false;
      },
      async startLiveCamera() {
        this.scan.error = '';
        try {
          if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            throw new Error('เบราว์เซอร์นี้ไม่รองรับกล้องสด หรือหน้าเว็บไม่ได้เปิดผ่าน HTTPS');
          }
          const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
          this.scan.stream = stream;
          this.scan.live = true;
          const video = this.$refs.liveVideo;
          video.srcObject = stream;
          await video.play();
          const canvas = document.createElement('canvas');
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          const tick = () => {
            if (!this.scan.stream) return;
            if (video.readyState === video.HAVE_ENOUGH_DATA && video.videoWidth) {
              canvas.width = video.videoWidth;
              canvas.height = video.videoHeight;
              ctx.drawImage(video, 0, 0);
              const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const hit = jsQR(data.data, data.width, data.height);
              if (hit && hit.data) {
                this.stopLiveCamera();
                try {
                  this.handleScannedText(hit.data);
                  this.close('scanModal');
                } catch (err) { this.scan.error = err.message; }
                return;
              }
            }
            this.scan.raf = requestAnimationFrame(tick);
          };
          this.scan.raf = requestAnimationFrame(tick);
        } catch (err) {
          this.stopLiveCamera();
          this.scan.error = 'ไม่สามารถเปิดกล้องสดได้: ' + err.message + ' (กรุณาใช้ปุ่มถ่ายรูปด้านล่าง)';
        }
      },
      async scanFromFile(ev) {
        this.scan.error = '';
        const file = ev.target.files[0];
        if (!file) return;
        const url = URL.createObjectURL(file);
        try {
          const img = new Image();
          img.src = url;
          await img.decode();
          const c = document.createElement('canvas');
          const scale = Math.min(1, 2000 / Math.max(img.width, img.height));
          c.width = Math.round(img.width * scale);
          c.height = Math.round(img.height * scale);
          const ctx = c.getContext('2d');
          ctx.drawImage(img, 0, 0, c.width, c.height);
          const d = ctx.getImageData(0, 0, c.width, c.height);
          const hit = jsQR(d.data, d.width, d.height);
          if (!hit) throw new Error('ไม่พบ QR Code ในรูปภาพ กรุณาถ่ายใหม่ให้ชัดเจน');
          this.handleScannedText(hit.data);
          this.close('scanModal');
        } catch (err) {
          this.scan.error = err.message;
        } finally {
          URL.revokeObjectURL(url);
        }
      },

      // batch labels (A4)
      get batchSelected() { return this.batch.items.filter(i => i.checked); },
      get printVars() {
        const cols = this.batch.size;
        return `--cols:${cols};--height:${({ 2: '80mm', 3: '60mm', 4: '48mm' })[cols]};--qrsize:${({ 2: '48mm', 3: '35mm', 4: '28mm' })[cols]}`;
      },
      openBatch() {
        this.batch.error = '';
        this.refreshBatch();
        this.open('batchModal');
      },
      refreshBatch() {
        const { kind, categoryId } = this.batch;
        const items = [];
        if (kind === 'equipment' || kind === 'all') {
          this.activeEquipment.filter(e => !categoryId || e.categoryId === categoryId)
            .forEach(e => items.push({ kind: 'equipment', value: e.id, title: e.name, sub: e.id + ' • ' + e.categoryName, checked: true }));
        }
        if (kind === 'category' || kind === 'all') {
          this.activeCategories.filter(c => !categoryId || c.id === categoryId)
            .forEach(c => items.push({ kind: 'category', value: c.name, title: c.name, sub: 'หมวดหมู่', checked: true }));
        }
        if (kind === 'location' || kind === 'all') {
          this.activeLocations.forEach(l => items.push({ kind: 'location', value: l.id, title: l.name, sub: 'สถานที่ • ' + l.id, checked: true }));
        }
        this.batch.items = items;
        this.batch.preview = [];
        this.batch.error = '';
      },
      setBatchAll(checked) {
        this.batch.items.forEach(i => { i.checked = checked; });
        this.batch.preview = [];
      },
      buildBatchLabels() {
        const selected = this.batchSelected;
        const copies = Number(this.batch.copies);
        if (!selected.length) throw new Error('กรุณาเลือกอย่างน้อย 1 รายการ');
        if (!Number.isInteger(copies) || copies < 1 || copies > 100) throw new Error('จำนวนป้ายต้องอยู่ระหว่าง 1–100');
        if (selected.length * copies > 500) throw new Error('พิมพ์ได้สูงสุด 500 ป้ายต่อรอบ กรุณาแบ่งรอบ');
        const labels = [];
        for (const item of selected) {
          const tmp = document.createElement('div');
          new QRCode(tmp, { text: this.qrUrl(item.kind, item.value), width: 320, height: 320, correctLevel: QRCode.CorrectLevel.M });
          const src = tmp.querySelector('canvas');
          if (!src) throw new Error('สร้าง QR ไม่สำเร็จ');
          const out = document.createElement('canvas');
          out.width = out.height = 400;
          const ctx = out.getContext('2d');
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, 400, 400);
          ctx.drawImage(src, 40, 40);
          const label = { src: out.toDataURL('image/png'), title: item.title, sub: item.sub };
          for (let i = 0; i < copies; i++) labels.push(label);
        }
        return labels;
      },
      async runBatch(print) {
        this.batch.error = '';
        this.batch.busy = true;
        try {
          await new Promise(r => setTimeout(r));       // let the "busy" state paint first
          const labels = this.buildBatchLabels();
          this.batch.preview = labels;
          if (print) {
            this.printLabels = labels;
            await this.$nextTick();
            await Promise.all([...document.querySelectorAll('#printArea img')].map(i => i.decode().catch(() => null)));
            this.close('batchModal');
            window.print();
            this.open('batchModal');
          }
        } catch (err) {
          this.batch.error = err.message;
        } finally {
          this.batch.busy = false;
        }
      },

      // ---------------------------------------------------------------- history, audit, CSV
      async loadTransactions() {
        this.txLoading = true;
        try {
          this.transactions = await Api.get('api/transactions', { ...this.txFilters, limit: 250 });
        } catch (err) {
          this.toast('โหลดประวัติไม่สำเร็จ: ' + err.message);
        } finally {
          this.txLoading = false;
        }
      },
      async loadAudit() {
        try {
          this.auditLogs = await Api.get('api/audit-logs', { limit: 150 });
        } catch (err) { this.toast(err.message); }
      },
      downloadCsv(filename, headers, rows) {
        const esc = v => {
          let s = String(v === undefined || v === null ? '' : v);
          // neutralise spreadsheet formulas in exported text
          if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
          return '"' + s.replace(/"/g, '""') + '"';
        };
        const lines = [headers.map(esc).join(','), ...rows.map(r => r.map(esc).join(','))];
        const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      },
      exportInventoryCsv() {
        this.downloadCsv('equipment-inventory.csv',
          ['ID', 'Name', 'Category', 'TrackingType', 'Unit', 'Available', 'Borrowed', 'InUse', 'Damaged', 'Repair', 'TotalBook', 'UnitPrice', 'StockValue', 'Location', 'Brand', 'Model'],
          this.equipment.map(e => [e.id, e.name, e.categoryName, e.trackingType, e.unit, e.available, e.borrowed, e.inUse, e.damaged, e.repair, e.totalBook, e.unitPrice, e.stockValue, e.locationName, e.brand, e.model]));
      },
      exportTxCsv() {
        if (!this.transactions.length) { this.toast('ไม่มีข้อมูลธุรกรรมให้ส่งออก'); return; }
        this.downloadCsv('equipment-transactions.csv',
          ['Timestamp', 'TransactionID', 'Type', 'EquipmentID', 'EquipmentName', 'Quantity', 'Unit', 'Person', 'Actor', 'Project', 'Condition', 'Note'],
          this.transactions.map(t => [t.timestamp, t.transactionId, t.type, t.equipmentId, t.equipmentName, t.quantity, t.unit, t.personName, t.actorId, t.projectName, t.condition, t.note]));
      },

      // ---------------------------------------------------------------- settings & admin tools
      async saveMaster(kind) {
        await this.guard(null, async () => {
          const form = this.settingsForms[kind];
          const body = { kind, ...form };
          if (kind === 'unit') body.decimals = Number(form.decimals);
          await this.mutate('post', 'api/master-data', body);
          Object.keys(form).forEach(k => { form[k] = k === 'decimals' ? '0' : ''; });
          this.toast({ category: 'เพิ่มหมวดหมู่สำเร็จ', location: 'เพิ่มสถานที่สำเร็จ', unit: 'บันทึกหน่วยนับสำเร็จ' }[kind]);
        });
      },
      async loadUsers() {
        try { this.users = await Api.get('api/users'); } catch (err) { this.toast(err.message); }
      },
      async saveUser() {
        await this.guard(null, async () => {
          this.users = await Api.post('api/users', { ...this.settingsForms.user, isActive: true });
          this.settingsForms.user = { email: '', displayName: '', role: 'User' };
          this.toast('บันทึกสิทธิ์ผู้ใช้งานสำเร็จ');
        });
      },
      async saveAuthMode() {
        const next = this.authModeDraft;
        if (next === 'STRICT') {
          const cfm = await this.ask('ยืนยันเปลี่ยนเป็นโหมด STRICT',
            'โหมด STRICT อนุญาตเฉพาะผู้ที่เข้าสู่ระบบด้วยอีเมลที่อยู่ในตาราง Users เท่านั้น ผู้ที่เปิดลิงก์โดยไม่เข้าสู่ระบบจะใช้งานไม่ได้',
            { okText: 'ยืนยันเปลี่ยนโหมด' });
          if (!cfm) { this.authModeDraft = this.authMode; return; }
        }
        await this.guard(null, async () => {
          try {
            await Api.put('api/settings/auth-mode', { mode: next });
          } catch (err) {
            this.authModeDraft = this.authMode;
            throw err;
          }
          this.toast('บันทึกโหมดการเข้าถึงผ่านลิงก์สำเร็จ');
          await this.bootstrap();
        });
      },
      showAdminOut(obj) { this.adminOut = JSON.stringify(obj, null, 2); },
      async adminBackup() {
        await this.guard(null, async () => {
          this.showAdminOut(await Api.post('api/admin/backup'));
          this.toast('สำรองฐานข้อมูลสำเร็จ');
        });
      },
      async adminReconcile() {
        const cfm = await this.ask('ตรวจสอบและกู้คืนความสอดคล้องยอด', 'ระบบจะตรวจหาธุรกรรมค้าง (PENDING) และอัปเดตสถานะให้ตรงกับสมุดบัญชี', { okText: 'เริ่มตรวจสอบ' });
        if (!cfm) return;
        await this.guard(null, async () => {
          const res = await this.mutate('post', 'api/admin/reconcile', { fix: true });
          this.showAdminOut(res);
          this.toast(res.healthy ? 'ฐานข้อมูลสมดุลสมบูรณ์' : 'ตรวจสอบเสร็จสิ้น กรุณาดูรายงาน');
        });
      },
      async adminMigrate() {
        const cfm = await this.ask('รัน Migration v2 (Idempotent)', 'ระบบจะสำรองไฟล์ก่อน ตรวจสอบข้อมูลเดิม และสร้างยอดเปิดคลังโดยไม่สร้างยอดซ้ำ', { okText: 'รัน Migration' });
        if (!cfm) return;
        await this.guard(null, async () => {
          const res = await this.mutate('post', 'api/admin/migrate', {});
          this.showAdminOut(res);
          this.toast(res.ok ? 'Migration สำเร็จ' : (res.message || 'พบข้อมูลผิดปกติ'));
        });
      },
      async adminReload() {
        const cfm = await this.ask('โหลดข้อมูลใหม่จากฐานข้อมูล', 'ใช้เมื่อมีการแก้ไขข้อมูลในฐานข้อมูลโดยตรง ระบบจะบันทึกรายการที่ค้างอยู่ก่อนแล้วอ่านข้อมูลทั้งหมดใหม่', { okText: 'โหลดข้อมูลใหม่' });
        if (!cfm) return;
        await this.guard(null, async () => {
          await this.mutate('post', 'api/admin/reload', {});
          this.toast('โหลดข้อมูลล่าสุดจากฐานข้อมูลแล้ว');
          this.loadTabData();
        });
      },

      // CSV batch import (PR-09)
      openImport() {
        this.importCsv = { rows: [], preview: '', error: '' };
        this.$refs.importFile.value = '';
        this.open('importModal');
      },
      async parseImport(ev) {
        const file = ev.target.files[0];
        if (!file) return;
        const lines = (await file.text()).replace(/^﻿/, '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        if (lines.length < 2) {
          this.importCsv = { rows: [], preview: '', error: 'ไฟล์ CSV ต้องมีอย่างน้อย 1 แถวข้อมูล' };
          return;
        }
        const rows = lines.slice(1).map(line => {
          const cols = line.split(',').map(c => c.replace(/^"|"$/g, '').trim());
          return {
            name: cols[0] || '', type: cols[1] || 'อื่น ๆ', trackingType: cols[2] || 'Borrowable',
            unit: cols[3] || 'ชิ้น', quantity: Number(cols[4] || 1), unitPrice: Number(cols[5] || 0),
            minimumStock: Number(cols[6] || 0), brand: cols[7] || '', model: cols[8] || '', description: cols[9] || ''
          };
        });
        this.importCsv = {
          rows, error: '',
          preview: `พบ ${rows.length} รายการพร้อมนำเข้า (ตัวอย่าง: ${rows.slice(0, 3).map(r => r.name).join(', ')})`
        };
      },
      async submitImport() {
        if (this.busy) return;
        this.busy = true;
        this.importCsv.error = '';
        try {
          const res = await this.mutate('post', 'api/equipment/import', { rows: this.importCsv.rows });
          if (!res.ok) {
            this.importCsv.error = 'พบข้อผิดพลาดก่อนนำเข้า:\n' + res.errors.join('\n');
            return;
          }
          this.close('importModal');
          this.toast(`นำเข้าอุปกรณ์สำเร็จ ${res.imported} รายการ`);
        } catch (err) {
          this.importCsv.error = err.message;
        } finally {
          this.busy = false;
        }
      }
    };
  }

  document.addEventListener('alpine:init', () => Alpine.data('hub', hub));
})();
