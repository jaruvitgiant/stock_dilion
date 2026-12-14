// HTTP client for the FastAPI backend + local snapshot cache (stale-while-revalidate).
const SNAPSHOT_KEY = 'eqhub:snapshot:v1'

export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

type Params = Record<string, string | number | boolean | null | undefined>

async function request<T = any>(method: string, path: string, opts: { params?: Params; body?: unknown } = {}): Promise<T> {
  const url = new URL('/' + path.replace(/^\//, ''), window.location.origin)

  Object.entries(opts.params || {}).forEach(([k, v]) => {
    if (v !== '' && v !== null && v !== undefined && v !== false) url.searchParams.set(k, String(v))
  })

  let res: Response

  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: opts.body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    })
  } catch {
    throw new ApiError('เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ กรุณาตรวจสอบเครือข่ายแล้วลองใหม่', 0)
  }

  let data: any = null

  try {
    data = await res.json()
  } catch {
    /* non-JSON response */
  }

  if (!res.ok) {
    const detail = data && data.detail

    const message =
      typeof detail === 'string' && detail
        ? detail
        : res.status === 422
          ? 'ข้อมูลที่ส่งไม่ถูกต้อง กรุณาตรวจสอบแบบฟอร์ม'
          : `เกิดข้อผิดพลาด (${res.status})`

    throw new ApiError(message, res.status)
  }

  return data as T
}

export const Api = {
  get: <T = any>(path: string, params?: Params) => request<T>('GET', path, { params }),
  post: <T = any>(path: string, body?: unknown, params?: Params) =>
    request<T>('POST', path, { body: body === undefined ? {} : body, params }),
  put: <T = any>(path: string, body?: unknown, params?: Params) =>
    request<T>('PUT', path, { body: body === undefined ? {} : body, params }),

  loadSnapshot(): any | null {
    try {
      const snap = JSON.parse(localStorage.getItem(SNAPSHOT_KEY) || 'null')

      return snap && Array.isArray(snap.equipment) && snap.user ? snap : null
    } catch {
      return null
    }
  },
  saveSnapshot(snapshot: unknown) {
    try {
      localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(snapshot))
    } catch {
      /* quota / private mode */
    }
  },
  clearSnapshot() {
    try {
      localStorage.removeItem(SNAPSHOT_KEY)
    } catch {
      /* ignore */
    }
  }
}
