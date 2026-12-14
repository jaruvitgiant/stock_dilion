// EQUIPMENT HUB 2.0 — HTTP client for the FastAPI backend + local snapshot cache.
(() => {
  'use strict';
  const SNAPSHOT_KEY = 'eqhub:snapshot:v1';

  class ApiError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }

  async function request(method, path, { params, body } = {}) {
    // Relative to the page so the app also works behind a sub-path reverse proxy
    const url = new URL(path.replace(/^\//, ''), document.baseURI);
    Object.entries(params || {}).forEach(([k, v]) => {
      if (v !== '' && v !== null && v !== undefined && v !== false) url.searchParams.set(k, v);
    });
    let res;
    try {
      res = await fetch(url, {
        method,
        credentials: 'same-origin',
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
    } catch (err) {
      throw new ApiError('เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ กรุณาตรวจสอบเครือข่ายแล้วลองใหม่', 0);
    }
    let data = null;
    try { data = await res.json(); } catch (err) { /* non-JSON response */ }
    if (!res.ok) {
      const detail = data && data.detail;
      const message = typeof detail === 'string' && detail
        ? detail
        : (res.status === 422 ? 'ข้อมูลที่ส่งไม่ถูกต้อง กรุณาตรวจสอบแบบฟอร์ม' : 'เกิดข้อผิดพลาด (' + res.status + ')');
      throw new ApiError(message, res.status);
    }
    return data;
  }

  window.Api = {
    ApiError,
    get: (path, params) => request('GET', path, { params }),
    post: (path, body, params) => request('POST', path, { body: body === undefined ? {} : body, params }),
    put: (path, body, params) => request('PUT', path, { body: body === undefined ? {} : body, params }),

    // Last known state, kept in the browser so the next visit paints instantly
    // while fresh data is fetched in the background (stale-while-revalidate).
    loadSnapshot() {
      try {
        const snap = JSON.parse(localStorage.getItem(SNAPSHOT_KEY) || 'null');
        return snap && Array.isArray(snap.equipment) && snap.user ? snap : null;
      } catch (err) { return null; }
    },
    saveSnapshot(snapshot) {
      try { localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(snapshot)); } catch (err) { /* quota / private mode */ }
    },
    clearSnapshot() {
      try { localStorage.removeItem(SNAPSHOT_KEY); } catch (err) { /* ignore */ }
    }
  };
})();
