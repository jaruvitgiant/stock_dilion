'use client'

// Application state for Dilion IT: one provider that every page and dialog reads from.
// Writes go through `mutate`: the server answers with the fresh state, so the UI never needs a manual reload.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { useRouter } from 'next/navigation'

import { toast } from 'react-toastify'

import { Api } from '@/lib/api'
import type { Dashboard, Equipment, InvFilters, MasterData, SyncState, User } from '@/lib/types'
import { blankInvFilters } from '@/lib/types'

export type DialogState =
  | { type: 'detail'; id: string }
  | { type: 'eq'; id?: string }
  | { type: 'borrow'; preId?: string }
  | { type: 'return'; eqId: string; loanId?: string }
  | { type: 'stock'; mode: 'issue' | 'receive'; preId?: string; forProject?: boolean }
  | { type: 'project'; thenUseId?: string }
  | { type: 'assign'; preId?: string }
  | { type: 'projAction'; mode: 'return' | 'transfer'; eqId: string; assignmentId: string }
  | { type: 'asset' }
  | { type: 'condition'; preId?: string }
  | { type: 'stockTake'; mode: 'stockTake' | 'adjust'; preId?: string }
  | { type: 'scan' }
  | { type: 'batch' }
  | { type: 'import' }
  | null

export type ConfirmState = {
  title: string
  message: string
  requireReason: boolean
  okText: string
  danger: boolean
  resolve: (v: { confirmed: true; reason: string } | null) => void
} | null

type AskOptions = { requireReason?: boolean; okText?: string; danger?: boolean }
type NotifyKind = 'success' | 'error' | 'info' | 'warning'

type HubContextValue = {
  ready: boolean
  refreshing: boolean
  fromCache: boolean
  needLogin: boolean
  loadError: string
  user: User | null
  authMode: string
  googleClientId: string
  needsSetup: boolean
  permissions: Record<string, boolean>
  appUrl: string
  masterData: MasterData
  equipment: Equipment[]
  dashboard: Dashboard | null
  sync: SyncState
  dashPeriod: string
  stockTakes: any[]
  stockTakesLoading: boolean
  invFilters: InvFilters
  setInvFilters: (f: InvFilters) => void
  dialog: DialogState
  openDialog: (d: DialogState) => void
  closeDialog: () => void
  qr: { kind: string; value: string; title: string } | null
  showQR: (kind: string, value: string, title: string) => void
  closeQR: () => void
  confirm: ConfirmState
  ask: (title: string, message: string, opts?: AskOptions) => Promise<{ confirmed: true; reason: string } | null>
  notify: (msg: string, kind?: NotifyKind) => void
  bootstrap: () => Promise<void>
  mutate: (method: 'post' | 'put', path: string, body?: unknown) => Promise<any>
  setDashPeriod: (p: string) => Promise<void>
  reloadDashboard: () => Promise<void>
  loadStockTakes: () => Promise<void>
  showLogin: () => Promise<void>
  cancelLogin: () => void
  logout: () => Promise<void>
  byId: (id?: string | null) => Equipment | null
  locName: (id?: string) => string
  defaultPerson: () => string
  qrUrl: (kind: string, value: string) => string
  handleScannedText: (text: string) => void
  // derived lists
  activeCategories: MasterData['categories']
  activeLocations: MasterData['locations']
  activeEquipment: Equipment[]
  consumables: Equipment[]
  borrowables: Equipment[]
  assignables: Equipment[]
  // guarded openers (they tell the user why nothing opens instead of showing an empty form)
  openBorrow: (pre?: Equipment | null) => void
  openReturn: (eq: Equipment, loanId?: string) => void
  openStock: (mode: 'issue' | 'receive', pre?: Equipment | null) => void
  openAssign: () => void
  openProjectUse: (eq: Equipment) => void
  openAsset: () => void
  openCondition: (pre?: Equipment | null) => void
  openStockTake: (mode: 'stockTake' | 'adjust', pre?: Equipment | null) => void
}

const HubContext = createContext<HubContextValue | null>(null)

export const useHub = () => {
  const ctx = useContext(HubContext)

  if (!ctx) throw new Error('useHub must be used within HubProvider')

  return ctx
}

const emptyMaster: MasterData = { categories: [], locations: [], projects: [], units: [], conditions: [] }

export const HubProvider = ({ children }: { children: ReactNode }) => {
  const router = useRouter()

  const [ready, setReady] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [fromCache, setFromCache] = useState(false)
  const [needLogin, setNeedLogin] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [user, setUser] = useState<User | null>(null)
  const [authMode, setAuthMode] = useState('PUBLIC_ADMIN')
  const [googleClientId, setGoogleClientId] = useState('')
  const [needsSetup, setNeedsSetup] = useState(false)
  const [permissions, setPermissions] = useState<Record<string, boolean>>({})
  const [appUrl, setAppUrl] = useState('')
  const [masterData, setMasterData] = useState<MasterData>(emptyMaster)
  const [equipment, setEquipment] = useState<Equipment[]>([])
  const [dashboard, setDashboard] = useState<Dashboard | null>(null)
  const [sync, setSyncState] = useState<SyncState>({ pending: 0, synced: true, lastError: '', backend: '' })
  const [dashPeriod, setDashPeriodState] = useState('monthly')
  const [stockTakes, setStockTakes] = useState<any[]>([])
  const [stockTakesLoading, setStockTakesLoading] = useState(false)
  const [invFilters, setInvFilters] = useState<InvFilters>(blankInvFilters)
  const [dialog, setDialog] = useState<DialogState>(null)
  const [qr, setQr] = useState<HubContextValue['qr']>(null)
  const [confirm, setConfirm] = useState<ConfirmState>(null)

  // Latest values for callbacks that must not be re-created on every render
  const live = useRef({ ready, refreshing, dashPeriod, equipment, masterData, appUrl, permissions })

  live.current = { ready, refreshing, dashPeriod, equipment, masterData, appUrl, permissions }
  const syncTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const snapshotTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const snapshot = useRef<any>({})

  const notify = useCallback((msg: string, kind: NotifyKind = 'success') => {
    toast[kind](msg)
  }, [])

  const applyState = useCallback((state: any) => {
    if (!state) return
    if (state.masterData) setMasterData(state.masterData)
    if (state.equipment) setEquipment(state.equipment)
    if (state.dashboard) setDashboard(state.dashboard)
    snapshot.current = { ...snapshot.current, ...state }
  }, [])

  const applyBootstrap = useCallback(
    (res: any) => {
      setUser(res.user)
      setAuthMode(res.authMode || 'PUBLIC_ADMIN')
      setGoogleClientId(res.googleClientId || '')
      setNeedsSetup(!!res.needsSetup)
      setPermissions(res.permissions || {})
      setAppUrl(res.appUrl || '')
      snapshot.current = {
        user: res.user,
        authMode: res.authMode,
        googleClientId: res.googleClientId,
        permissions: res.permissions,
        appUrl: res.appUrl
      }
      applyState(res)
    },
    [applyState]
  )

  const saveSnapshotSoon = useCallback(() => {
    clearTimeout(snapshotTimer.current)
    snapshotTimer.current = setTimeout(() => {
      const s = snapshot.current

      Api.saveSnapshot({
        user: s.user,
        authMode: s.authMode,
        googleClientId: s.googleClientId,
        permissions: s.permissions,
        appUrl: s.appUrl,
        masterData: s.masterData,
        equipment: s.equipment,
        dashboard: s.dashboard
      })
    }, 250)
  }, [])

  const setSync = useCallback((next?: SyncState) => {
    if (!next) return
    setSyncState(next)
    clearTimeout(syncTimer.current)

    if (!next.synced) {
      syncTimer.current = setTimeout(
        async () => {
          try {
            setSync(await Api.get('api/sync/status'))
          } catch {
            setSync({ ...next })
          }
        },
        next.lastError ? 5000 : 1200
      )
    }
  }, [])

  const loadStockTakes = useCallback(async () => {
    if (!live.current.permissions.canStockTake) return
    setStockTakesLoading(true)

    try {
      setStockTakes(await Api.get('api/stock-takes'))
    } catch (err: any) {
      notify('โหลดรายการตรวจนับไม่สำเร็จ: ' + err.message, 'error')
    } finally {
      setStockTakesLoading(false)
    }
  }, [notify])

  const showLogin = useCallback(async () => {
    setNeedLogin(true)

    try {
      const cfg = await Api.get('api/auth/config')

      setGoogleClientId(cfg.googleClientId || '')
    } catch (err: any) {
      setLoadError('โหลดหน้าจอเข้าสู่ระบบไม่สำเร็จ: ' + err.message)
    }
  }, [])

  const bootstrap = useCallback(async () => {
    if (live.current.refreshing) return
    live.current.refreshing = true
    setRefreshing(true)

    try {
      const res = await Api.get('api/bootstrap', { period: live.current.dashPeriod })

      applyBootstrap(res)
      setSync(res.sync)
      setFromCache(false)
      setNeedLogin(false)
      setLoadError('')
      setReady(true)
      saveSnapshotSoon()
    } catch (err: any) {
      if (err.status === 401) {
        Api.clearSnapshot()
        setReady(false)
        setFromCache(false)
        setLoadError(err.message)
        await showLogin()
      } else if (!live.current.ready) {
        setLoadError('ไม่สามารถโหลดระบบได้: ' + err.message)
      } else {
        notify('อัปเดตข้อมูลไม่สำเร็จ: ' + err.message, 'error')
      }
    } finally {
      live.current.refreshing = false
      setRefreshing(false)
    }
  }, [applyBootstrap, notify, saveSnapshotSoon, setSync, showLogin])

  const mutate = useCallback(
    async (method: 'post' | 'put', path: string, body?: unknown) => {
      const res = await Api[method](path, body, { period: live.current.dashPeriod })

      applyState(res.state)
      setSync(res.sync)
      saveSnapshotSoon()

      return res.result
    },
    [applyState, saveSnapshotSoon, setSync]
  )

  const reloadDashboard = useCallback(async () => {
    try {
      setDashboard(await Api.get('api/dashboard', { period: live.current.dashPeriod }))
    } catch (err: any) {
      notify(err.message, 'error')
    }
  }, [notify])

  const setDashPeriod = useCallback(
    async (p: string) => {
      live.current.dashPeriod = p
      setDashPeriodState(p)
      await reloadDashboard()
    },
    [reloadDashboard]
  )

  const logout = useCallback(async () => {
    // The session cookie is HttpOnly: only the server can remove it. If it cannot be reached the user
    // is still signed in, so say so instead of pretending.
    try {
      await Api.post('api/auth/logout')
    } catch (err: any) {
      notify('ออกจากระบบไม่สำเร็จ: ' + err.message, 'error')

      return
    }

    // a refresh that started before the logout must not bring the old account back
    while (live.current.refreshing) await new Promise(resolve => setTimeout(resolve, 50))
    clearTimeout(snapshotTimer.current)
    Api.clearSnapshot()
    setDialog(null)
    setQr(null)
    setStockTakes([])
    await bootstrap()

    // Link-access modes still let anonymous visitors in; show the sign-in screen so the next person can sign in
    await showLogin()
    notify('ออกจากระบบแล้ว')
  }, [bootstrap, notify, showLogin])

  const ask = useCallback<HubContextValue['ask']>(
    (title, message, opts = {}) =>
      new Promise(resolve => {
        setConfirm({
          title,
          message,
          requireReason: !!opts.requireReason,
          okText: opts.okText || 'ยืนยัน',
          danger: opts.danger !== false,
          resolve: v => {
            setConfirm(null)
            resolve(v)
          }
        })
      }),
    []
  )

  const byId = useCallback((id?: string | null) => live.current.equipment.find(e => e.id === id) || null, [])

  const locName = useCallback((id?: string) => {
    const l = live.current.masterData.locations.find(x => x.id === id)

    return l ? l.name : ''
  }, [])

  const defaultPerson = useCallback(() => (user && !user.isLinkUser ? user.displayName || '' : ''), [user])

  const baseUrl = useCallback(() => live.current.appUrl || window.location.origin + '/', [])

  const qrUrl = useCallback(
    (kind: string, value: string) => {
      const u = new URL(baseUrl())

      u.searchParams.set(kind, value)

      return u.href
    },
    [baseUrl]
  )

  // FR-07-04..06 & BR-14: a scan only opens details / a filtered view, it never writes
  const applyQrParams = useCallback(
    (params: URLSearchParams) => {
      const eqId = params.get('equipment')
      const cat = params.get('category')
      const loc = params.get('location')
      const reset = blankInvFilters()
      const md = live.current.masterData

      if (eqId) {
        const eq = live.current.equipment.find(e => e.id === eqId)

        if (!eq) throw new Error('ไม่พบอุปกรณ์รหัส: ' + eqId)
        setInvFilters({ ...reset, search: eqId, status: eq.isActive ? 'all' : 'ยกเลิกการใช้งาน' })
        router.push('/inventory/')
        setDialog({ type: 'detail', id: eq.id })
      } else if (cat) {
        const lc = cat.toLowerCase()

        const catObj = md.categories.find(
          c =>
            c.name.toLowerCase() === lc ||
            (c.legacyAliases || '')
              .split(',')
              .map(s => s.trim().toLowerCase())
              .includes(lc)
        )

        setInvFilters({ ...reset, categoryId: catObj ? catObj.id : '', search: catObj ? '' : cat })
        router.push('/inventory/')
        notify('เปิดรายการหมวดหมู่: ' + (catObj ? catObj.name : cat), 'info')
      } else if (loc) {
        const locObj = md.locations.find(l => l.id === loc || l.name === loc)

        if (!locObj) throw new Error('ไม่พบสถานที่จัดเก็บ: ' + loc)
        setInvFilters({ ...reset, locationId: locObj.id })
        router.push('/inventory/')
        notify('เปิดรายการในสถานที่: ' + locObj.name, 'info')
      } else {
        throw new Error('QR Code ไม่ใช่ของระบบนี้')
      }
    },
    [notify, router]
  )

  const handleScannedText = useCallback(
    (text: string) => {
      let u: URL

      try {
        u = new URL(text)
      } catch {
        throw new Error('QR Code ไม่ใช่ของระบบนี้')
      }

      const expected = new URL(baseUrl())
      const sameApp = u.origin + u.pathname === expected.origin + expected.pathname || u.origin === window.location.origin

      // labels printed by the Apps Script edition keep working inside the in-app scanner
      const legacy = /(^|\.)script\.google(usercontent)?\.com$/i.test(u.hostname)

      if (!sameApp && !legacy) throw new Error('QR Code นี้ไม่ได้มาจากระบบ Dilion IT นี้')
      applyQrParams(u.searchParams)
    },
    [applyQrParams, baseUrl]
  )

  // ---------------------------------------------------------------- boot
  const booted = useRef(false)

  useEffect(() => {
    if (booted.current) return
    booted.current = true

    // Cache-first paint: show the last known state instantly, then revalidate.
    const snap = Api.loadSnapshot()

    if (snap) {
      applyBootstrap(snap)
      setFromCache(true)
      setReady(true)
      live.current.ready = true
    }

    bootstrap()
  }, [applyBootstrap, bootstrap])

  // QR links (?equipment= / ?category= / ?location=) open the matching view once data is there
  const urlHandled = useRef(false)

  useEffect(() => {
    if (!ready || fromCache || urlHandled.current) return
    urlHandled.current = true
    const p = new URLSearchParams(window.location.search)

    if (p.has('equipment') || p.has('category') || p.has('location')) {
      try {
        applyQrParams(p)
      } catch (err: any) {
        notify(err.message, 'error')
      }
    }
  }, [ready, fromCache, applyQrParams, notify])

  // ---------------------------------------------------------------- derived lists
  const derived = useMemo(() => {
    const activeEquipment = equipment.filter(e => e.isActive)

    return {
      activeCategories: masterData.categories.filter(c => c.isActive),
      activeLocations: masterData.locations.filter(l => l.isActive),
      activeEquipment,
      consumables: activeEquipment.filter(e => e.trackingType === 'Consumable'),
      borrowables: activeEquipment.filter(e => e.allowBorrow && e.trackingType !== 'Consumable' && e.available > 0),
      assignables: activeEquipment.filter(e => e.trackingType !== 'Consumable' && e.available > 0)
    }
  }, [equipment, masterData])

  // ---------------------------------------------------------------- guarded openers
  const openBorrow = (pre?: Equipment | null) => {
    if (!derived.borrowables.length) return notify('ไม่มีอุปกรณ์พร้อมให้ยืมในขณะนี้', 'warning')
    setDialog({ type: 'borrow', preId: pre?.id })
  }

  const openReturn = (eq: Equipment, loanId?: string) => {
    if (!eq || !eq.loans || !eq.loans.length) return notify('ไม่พบรายการค้างคืน', 'warning')
    setDialog({ type: 'return', eqId: eq.id, loanId })
  }

  const openStock = (mode: 'issue' | 'receive', pre?: Equipment | null) => {
    const list = mode === 'issue' ? derived.consumables.filter(e => e.available > 0) : derived.activeEquipment

    if (!list.length) {
      return notify(mode === 'issue' ? 'ไม่มีวัสดุสิ้นเปลืองคงเหลือให้เบิก' : 'ยังไม่มีรายการในคลัง', 'warning')
    }

    setDialog({ type: 'stock', mode, preId: pre?.id })
  }

  const openAssign = () => {
    if (!masterData.projects.length) return notify('กรุณาเพิ่มโครงการก่อนจัดสรรอุปกรณ์', 'warning')
    if (!derived.assignables.length) return notify('ไม่มีอุปกรณ์พร้อมจัดสรร', 'warning')
    setDialog({ type: 'assign' })
  }

  // "Use in a project" for one item: consumables are issued against the project, everything else is assigned to it
  const openProjectUse = (eq: Equipment) => {
    if (!eq.isActive || eq.available <= 0) return notify('รายการนี้ไม่มียอดพร้อมใช้ให้เบิก', 'warning')

    if (!masterData.projects.length) {
      if (!permissions.canManageProjects) return notify('ยังไม่มีโครงการในระบบ กรุณาแจ้งเจ้าหน้าที่คลังให้เพิ่มโครงการ', 'warning')
      notify('ยังไม่มีโครงการ กรุณาสร้างโครงการก่อน แล้วระบบจะพาไปหน้าเบิกต่อ', 'info')

      return setDialog({ type: 'project', thenUseId: eq.id })
    }

    setDialog(
      eq.trackingType === 'Consumable'
        ? { type: 'stock', mode: 'issue', preId: eq.id, forProject: true }
        : { type: 'assign', preId: eq.id }
    )
  }

  const needItems = () => {
    if (derived.activeEquipment.length) return true
    notify('ยังไม่มีรายการในคลัง', 'warning')

    return false
  }

  const openAsset = () => needItems() && setDialog({ type: 'asset' })
  const openCondition = (pre?: Equipment | null) => needItems() && setDialog({ type: 'condition', preId: pre?.id })

  const openStockTake = (mode: 'stockTake' | 'adjust', pre?: Equipment | null) =>
    needItems() && setDialog({ type: 'stockTake', mode, preId: pre?.id })

  const value: HubContextValue = {
    ready,
    refreshing,
    fromCache,
    needLogin,
    loadError,
    user,
    authMode,
    googleClientId,
    needsSetup,
    permissions,
    appUrl,
    masterData,
    equipment,
    dashboard,
    sync,
    dashPeriod,
    stockTakes,
    stockTakesLoading,
    invFilters,
    setInvFilters,
    dialog,
    openDialog: setDialog,
    closeDialog: () => setDialog(null),
    qr,
    showQR: (kind, value, title) => setQr({ kind, value, title }),
    closeQR: () => setQr(null),
    confirm,
    ask,
    notify,
    bootstrap,
    mutate,
    setDashPeriod,
    reloadDashboard,
    loadStockTakes,
    showLogin,
    cancelLogin: () => setNeedLogin(false),
    logout,
    byId,
    locName,
    defaultPerson,
    qrUrl,
    handleScannedText,
    ...derived,
    openBorrow,
    openReturn,
    openStock,
    openAssign,
    openProjectUse,
    openAsset,
    openCondition,
    openStockTake
  }

  return <HubContext.Provider value={value}>{children}</HubContext.Provider>
}
