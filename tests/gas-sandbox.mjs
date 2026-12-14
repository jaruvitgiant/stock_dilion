// Realistic in-memory Google Apps Script sandbox shared by all test files.
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
export const GAS_CODE = fs.readFileSync(path.join(ROOT, 'Code(5).gs'), 'utf8');
export const HTML_CODE = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

// ============================================================================
// Realistic In-Memory Google Apps Script Sandbox
// ============================================================================
export function createGasSandbox({ activeEmail = 'admin@org.test', effectiveEmail = 'admin@org.test' } = {}) {
  const sheetsMap = new Map();
  const propsMap = new Map();
  const driveFiles = new Map();
  const driveFolders = new Map();
  let currentActiveEmail = activeEmail;
  let currentEffectiveEmail = effectiveEmail;

  class MockRange {
    constructor(sheet, row, col, numRows, numCols) {
      this.sheet = sheet;
      this.row = row;
      this.col = col;
      this.numRows = numRows;
      this.numCols = numCols;
    }
    getValues() {
      const out = [];
      for (let r = 0; r < this.numRows; r++) {
        const line = [];
        for (let c = 0; c < this.numCols; c++) {
          const rr = this.row - 1 + r;
          const cc = this.col - 1 + c;
          line.push(this.sheet.data[rr] && this.sheet.data[rr][cc] !== undefined ? this.sheet.data[rr][cc] : '');
        }
        out.push(line);
      }
      return out;
    }
    getDisplayValues() {
      return this.getValues().map(row => row.map(v => (v === null || v === undefined ? '' : String(v))));
    }
    getValue() { return this.getValues()[0][0]; }
    setValues(vals) {
      // Enforce strict Data Validation rules like real Google Sheets does
      for (let r = 0; r < vals.length; r++) {
        for (let c = 0; c < vals[r].length; c++) {
          const v = vals[r][c];
          const allowed = this.sheet.validations.get((this.row + r) + ',' + (this.col + c));
          if (allowed && v !== '' && v !== null && v !== undefined && !allowed.includes(String(v))) {
            const a1 = String.fromCharCode(64 + this.col + c) + (this.row + r);
            throw new Error('ข้อมูลที่ป้อนลงในเซลล์ ' + a1 + ' ละเมิดกฎการตรวจสอบข้อมูลที่ตั้งไว้ในเซลล์นี้ โปรดป้อนค่าใดค่าหนึ่งต่อไปนี้: ' + allowed.join(', '));
          }
        }
      }
      for (let r = 0; r < vals.length; r++) {
        const rr = this.row - 1 + r;
        while (this.sheet.data.length <= rr) this.sheet.data.push([]);
        for (let c = 0; c < vals[r].length; c++) {
          const cc = this.col - 1 + c;
          while (this.sheet.data[rr].length <= cc) this.sheet.data[rr].push('');
          this.sheet.data[rr][cc] = vals[r][c];
        }
      }
      return this;
    }
    setValue(v) { return this.setValues([[v]]); }
    clearContent() {
      const empty = Array.from({ length: this.numRows }, () => Array(this.numCols).fill(''));
      return this.setValues(empty);
    }
    setBackground() { return this; }
    setFontColor() { return this; }
    setFontWeight() { return this; }
    setNumberFormat() { return this; }
    setDataValidation() { return this; }
    clearDataValidations() {
      for (let r = 0; r < this.numRows; r++) {
        for (let c = 0; c < this.numCols; c++) {
          this.sheet.validations.delete((this.row + r) + ',' + (this.col + c));
        }
      }
      return this;
    }
  }

  class MockSheet {
    constructor(name) {
      this.name = name;
      this.data = [];
      this.validations = new Map(); // "row,col" -> allowed values (strict dropdown)
    }
    getName() { return this.name; }
    getMaxRows() { return 1000; }
    getMaxColumns() { return 26; }
    /** Test helper: strict dropdown on a whole column (rows 2..1000), like a v1 sheet. */
    _addColumnValidation(col, allowed) {
      for (let r = 2; r <= 1000; r++) this.validations.set(r + ',' + col, allowed.slice());
    }
    getLastRow() {
      for (let i = this.data.length - 1; i >= 0; i--) {
        if (this.data[i] && this.data[i].some(v => v !== '' && v !== null && v !== undefined)) {
          return i + 1;
        }
      }
      return 0;
    }
    getLastColumn() {
      let max = 0;
      for (const row of this.data) {
        if (!row) continue;
        for (let c = row.length - 1; c >= 0; c--) {
          if (row[c] !== '' && row[c] !== null && row[c] !== undefined) {
            if (c + 1 > max) max = c + 1;
            break;
          }
        }
      }
      return max;
    }
    getRange(a, b, c, d) {
      if (typeof a === 'string') return new MockRange(this, 1, 1, 1, 1);
      return new MockRange(this, a, b, c || 1, d || 1);
    }
    getDataRange() {
      const lr = Math.max(1, this.getLastRow());
      const lc = Math.max(1, this.getLastColumn());
      return new MockRange(this, 1, 1, lr, lc);
    }
    setFrozenRows() {}
  }

  const ss = {
    id: 'MOCK_SS_001',
    name: 'EquipmentHubDB',
    tz: 'Asia/Bangkok',
    getId() { return this.id; },
    getName() { return this.name; },
    getSpreadsheetTimeZone() { return this.tz; },
    setSpreadsheetTimeZone(tz) { this.tz = tz; },
    getSheetByName(name) { return sheetsMap.get(name) || null; },
    insertSheet(name) {
      const s = new MockSheet(name);
      sheetsMap.set(name, s);
      return s;
    }
  };

  function makeDriveFile(id, name, bytes, mimeType, folderId) {
    return {
      _trashed: false,
      getId: () => id,
      getName: () => name,
      getUrl: () => `https://drive.google.com/file/d/${id}/view`,
      getSize: () => bytes.length,
      getMimeType: () => mimeType,
      getBlob: () => ({ getBytes: () => bytes }),
      getParents: () => {
        let done = false;
        return {
          hasNext: () => !done && !!folderId,
          next: () => { done = true; return { getId: () => folderId }; }
        };
      },
      setTrashed(v) { this._trashed = v; },
      makeCopy(newName, folder) {
        const cid = 'FILE_' + crypto.randomBytes(4).toString('hex');
        const copy = makeDriveFile(cid, newName, bytes, mimeType, folder ? folder.getId() : '');
        driveFiles.set(cid, copy);
        return copy;
      }
    };
  }
  driveFiles.set(ss.id, makeDriveFile(ss.id, ss.name, Buffer.from('mock'), 'application/vnd.google-apps.spreadsheet', ''));

  const ctx = {
    console,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    RegExp,
    JSON,
    Error,
    parseInt,
    parseFloat,
    isNaN,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      openById: (id) => {
        if (id !== ss.id) throw new Error('Spreadsheet not found');
        return ss;
      },
      flush: () => {},
      newDataValidation: () => ({ requireValueInList: () => ({ setAllowInvalid: () => ({ build: () => ({}) }) }) })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => (propsMap.has(k) ? propsMap.get(k) : null),
        setProperty: (k, v) => propsMap.set(k, String(v))
      })
    },
    LockService: {
      getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} })
    },
    Session: {
      getActiveUser: () => ({ getEmail: () => currentActiveEmail }),
      getEffectiveUser: () => ({ getEmail: () => currentEffectiveEmail })
    },
    ScriptApp: {
      getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/MOCK_DEPLOY/exec' })
    },
    HtmlService: {
      createHtmlOutputFromFile: () => ({ setTitle: function () { return this; }, addMetaTag: function () { return this; } })
    },
    DriveApp: {
      createFolder: (name) => {
        const fid = 'FLD_' + crypto.randomBytes(4).toString('hex');
        const fld = {
          getId: () => fid,
          getName: () => name,
          createFile: (blob) => {
            const id = 'IMG_' + crypto.randomBytes(4).toString('hex');
            const f = makeDriveFile(id, blob.name, blob.bytes, blob.mimeType, fid);
            driveFiles.set(id, f);
            return f;
          }
        };
        driveFolders.set(fid, fld);
        return fld;
      },
      getFolderById: (fid) => {
        const f = driveFolders.get(fid);
        if (!f) throw new Error('Folder not found');
        return f;
      },
      getFileById: (id) => {
        const f = driveFiles.get(id);
        if (!f) throw new Error('File not found');
        return f;
      }
    },
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      base64Decode: (s) => Array.from(Buffer.from(s, 'base64')),
      base64Encode: (b) => Buffer.from(b).toString('base64'),
      newBlob: (bytes, mimeType, name) => ({ bytes, mimeType, name }),
      formatDate: (d, tz, pattern) => {
        const dt = new Date(d);
        const pad = n => String(n).padStart(2, '0');
        const y = dt.getFullYear(), m = pad(dt.getMonth() + 1), day = pad(dt.getDate());
        const hh = pad(dt.getHours()), mm = pad(dt.getMinutes()), ss2 = pad(dt.getSeconds());
        if (pattern === 'yyyy-MM-dd') return `${y}-${m}-${day}`;
        if (pattern === 'yyyy-MM') return `${y}-${m}`;
        if (pattern === 'yyyy') return `${y}`;
        if (pattern === 'yyyyMMdd-HHmmss') return `${y}${m}${day}-${hh}${mm}${ss2}`;
        return `${day}/${m}/${y} ${hh}:${mm}`;
      }
    },
    MailApp: {
      sent: [],
      sendEmail(to, subject, body) { this.sent.push({ to, subject, body }); }
    }
  };

  vm.createContext(ctx);
  vm.runInContext(GAS_CODE, ctx, { filename: 'Code(5).gs' });

  return {
    ctx,
    ss,
    sheetsMap,
    propsMap,
    driveFiles,
    mail: ctx.MailApp,
    setActiveEmail(email) { currentActiveEmail = email; }
  };
}
