'use client'

// React Imports
import { useEffect, useMemo, useState } from 'react'

// MUI Imports
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'
import Checkbox from '@mui/material/Checkbox'
import Collapse from '@mui/material/Collapse'
import FormControlLabel from '@mui/material/FormControlLabel'
import InputAdornment from '@mui/material/InputAdornment'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Typography from '@mui/material/Typography'

// Component Imports
import CustomTextField from '@core/components/mui/TextField'
import EmptyState from '@components/ui/EmptyState'
import PageHeader from '@components/ui/PageHeader'
import Pager from '@components/ui/Pager'
import StatusChip from '@components/ui/StatusChip'
import { Select } from '@views/dialogs/fields'

// Style Imports
import tableStyles from '@core/styles/table.module.css'

// Util Imports
import { useHub } from '@/store/HubProvider'
import { TRACKING_LABEL, fmtMoney, fmtNum, has, imgUrl } from '@/lib/format'
import { blankInvFilters } from '@/lib/types'
import type { Equipment, InvFilters } from '@/lib/types'

const STATUSES = ['พร้อมใช้งาน', 'กำลังถูกยืม', 'กำลังใช้งาน', 'ใกล้หมด', 'หมดคลัง', 'เกินกำหนดคืน', 'ชำรุด', 'ส่งซ่อม', 'สูญหาย', 'ยกเลิกการใช้งาน']

const matches = (e: Equipment, f: InvFilters) => {
  const q = f.search.trim().toLowerCase()
  const borrower = f.borrower.trim().toLowerCase()

  if (!e.isActive && f.status !== 'ยกเลิกการใช้งาน') return false

  if (
    q &&
    !(
      has(e.id, q) ||
      has(e.name, q) ||
      has(e.description, q) ||
      has(e.specification, q) ||
      has(e.brand, q) ||
      has(e.model, q) ||
      (e.assets || []).some(a => has(a.serialNumber, q) || has(a.assetId, q))
    )
  )
    return false
  if (f.categoryId && e.categoryId !== f.categoryId) return false
  if (f.trackingType && e.trackingType !== f.trackingType) return false

  if (
    f.locationId &&
    e.locationId !== f.locationId &&
    !(e.assets || []).some(a => a.locationId === f.locationId) &&
    !(e.assignments || []).some(a => a.locationId === f.locationId)
  )
    return false
  if (f.projectId && !(e.assignments || []).some(a => a.projectId === f.projectId)) return false
  if (borrower && !(e.loans || []).some(l => has(l.name, borrower))) return false
  if (f.lowOnly && !e.isLowStock && !e.isOutOfStock) return false

  switch (f.status) {
    case 'พร้อมใช้งาน':
      return e.available > 0 && e.isActive
    case 'กำลังถูกยืม':
      return e.borrowed > 0
    case 'กำลังใช้งาน':
      return e.inUse > 0
    case 'ใกล้หมด':
      return e.isLowStock
    case 'หมดคลัง':
      return e.isOutOfStock
    case 'เกินกำหนดคืน':
      return e.isOverdue
    case 'ชำรุด':
      return e.damaged > 0
    case 'ส่งซ่อม':
      return e.repair > 0
    case 'สูญหาย':
      return e.lost > 0
    case 'ยกเลิกการใช้งาน':
      return !e.isActive || e.retired > 0
    default:
      return true
  }
}

const stockParts = (e: Equipment) => {
  const parts = []

  if (e.borrowed > 0) parts.push('ยืม ' + fmtNum(e.borrowed))
  if (e.inUse > 0) parts.push('โครงการ ' + fmtNum(e.inUse))
  if (e.damaged > 0) parts.push('ชำรุด ' + fmtNum(e.damaged))
  if (e.repair > 0) parts.push('ซ่อม ' + fmtNum(e.repair))

  return parts.join(' | ')
}

// Row / card actions: the same set, in the same order, in both views
const Actions = ({ e, compact }: { e: Equipment; compact?: boolean }) => {
  const hub = useHub()
  const perm = hub.permissions
  const consumable = e.trackingType === 'Consumable'
  const out = e.available <= 0 || !e.isActive

  return (
    <div className='flex flex-wrap gap-2'>
      {consumable && (
        <Button size='small' variant='contained' disabled={out} onClick={() => hub.openStock('issue', e)}>
          {compact ? 'เบิก' : 'เบิกวัสดุ'}
        </Button>
      )}
      {consumable && perm.canReceiveStock && e.isActive && !compact && (
        <Button size='small' variant='tonal' color='success' onClick={() => hub.openStock('receive', e)}>
          รับเข้า
        </Button>
      )}
      {!consumable && e.allowBorrow && (
        <Button size='small' variant='contained' disabled={out} onClick={() => hub.openBorrow(e)}>
          ยืม
        </Button>
      )}
      {!consumable && e.allowBorrow && e.borrowed > 0 && (
        <Button size='small' variant='tonal' onClick={() => hub.openReturn(e)}>
          คืน
        </Button>
      )}
      {(consumable ? perm.canIssue : perm.canManageProjects) && (
        <Button
          size='small'
          variant='tonal'
          color='info'
          disabled={out}
          onClick={() => hub.openProjectUse(e)}
          aria-label={`เบิก ${e.name} ไปใช้ในโครงการ`}
        >
          {compact ? 'ใช้ในโครงการ' : 'เบิกไปใช้ในโครงการ'}
        </Button>
      )}
      <Button size='small' variant='tonal' color='secondary' onClick={() => hub.openDialog({ type: 'detail', id: e.id })}>
        {compact ? 'ดู' : 'รายละเอียด'}
      </Button>
      {!compact && (
        <Button size='small' variant='tonal' color='secondary' onClick={() => hub.showQR('equipment', e.id, e.name)} aria-label={`QR Code ของ ${e.name}`}>
          QR
        </Button>
      )}
      {compact && perm.canManageEquipment && e.isActive && (
        <Button size='small' variant='tonal' color='secondary' onClick={() => hub.openDialog({ type: 'eq', id: e.id })}>
          แก้ไข
        </Button>
      )}
    </div>
  )
}

const EquipmentCard = ({ e }: { e: Equipment }) => {
  const hub = useHub()
  const [imgOk, setImgOk] = useState(true)
  const src = imgUrl(e)
  const open = () => hub.openDialog({ type: 'detail', id: e.id })

  return (
    <Card component='article' className='flex flex-col'>
      <button
        type='button'
        onClick={open}
        aria-label={`ดูรายละเอียด ${e.name}`}
        className='relative bs-[150px] is-full flex items-center justify-center bg-actionHover cursor-pointer overflow-hidden'
      >
        {src && imgOk ? (
          <img src={src} alt='' loading='lazy' decoding='async' referrerPolicy='no-referrer' className='bs-full is-full object-cover' onError={() => setImgOk(false)} />
        ) : (
          <i className='tabler-package text-[48px] text-textDisabled' aria-hidden />
        )}
        <span className='absolute top-2 left-2 right-2 flex flex-wrap gap-1 [&>*]:bg-backgroundPaper [&>*]:shadow-xs'>
          {e.statusBadges.slice(0, 3).map(b => (
            <StatusChip key={b} label={b} />
          ))}
        </span>
      </button>
      <CardContent className='flex flex-col gap-2 grow !p-4'>
        <div className='flex justify-between gap-2'>
          <Typography variant='caption' className='truncate'>
            {e.categoryName}
          </Typography>
          <Typography variant='caption' className='shrink-0'>{`${e.id} • ${TRACKING_LABEL[e.trackingType] || e.trackingType}`}</Typography>
        </div>
        <Typography variant='h6' component='h3' className='cursor-pointer leading-snug' onClick={open}>
          {e.name}
        </Typography>
        {[e.brand, e.model, e.locationName].filter(Boolean).length > 0 && (
          <Typography variant='body2'>{[e.brand, e.model, e.locationName].filter(Boolean).join(' • ')}</Typography>
        )}
        <div className='grow'>
          <Typography color='text.primary'>
            <span className='text-xl font-medium'>{fmtNum(e.available)}</span>
            {` ${e.unit} พร้อมใช้ / ทั้งหมด ${fmtNum(e.totalBook)}`}
          </Typography>
          {stockParts(e) && <Typography variant='body2'>{stockParts(e)}</Typography>}
          {e.loans.length > 0 && (
            <Typography variant='body2'>{'ผู้ยืม: ' + e.loans.map(l => `${l.name} (${fmtNum(l.outstandingQuantity)})`).join(', ')}</Typography>
          )}
        </div>
        <Actions e={e} />
      </CardContent>
    </Card>
  )
}

const Inventory = () => {
  const hub = useHub()
  const { equipment, invFilters: f, setInvFilters, permissions: perm } = hub
  const [view, setView] = useState<'card' | 'table'>('card')
  const [showFilters, setShowFilters] = useState(false)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(12)
  const [searchDraft, setSearchDraft] = useState(f.search)

  useEffect(() => {
    setShowFilters(window.matchMedia('(min-width: 900px)').matches)
    const saved = localStorage.getItem('dilion:inv-view')

    if (saved === 'table' || saved === 'card') setView(saved)
  }, [])

  // The search box updates the list 200 ms after typing stops
  useEffect(() => setSearchDraft(f.search), [f.search])

  useEffect(() => {
    if (searchDraft === f.search) return
    const t = setTimeout(() => setInvFilters({ ...f, search: searchDraft }), 200)

    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchDraft])

  const set = (patch: Partial<InvFilters>) => setInvFilters({ ...f, ...patch })
  const filtered = useMemo(() => equipment.filter(e => matches(e, f)), [equipment, f])
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize))

  useEffect(() => setPage(1), [f, pageSize])
  useEffect(() => {
    if (page > pages) setPage(pages)
  }, [page, pages])

  const visible = filtered.slice((page - 1) * pageSize, page * pageSize)
  const activeCount = [f.categoryId, f.trackingType, f.status !== 'all' ? f.status : '', f.locationId, f.projectId, f.borrower.trim(), f.lowOnly].filter(Boolean).length
  const narrowed = activeCount > 0 || !!f.search.trim()

  const clear = () => {
    setSearchDraft('')
    setInvFilters(blankInvFilters())
  }

  const goPage = (p: number) => {
    setPage(p)
    document.getElementById('inventory-results')?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  return (
    <>
      <PageHeader title='คลังอุปกรณ์และวัสดุทั้งหมด' subtitle='ค้นหา ดูรายละเอียด และทำรายการยืม / เบิก ได้จากหน้านี้'>
        <Button variant='tonal' color='warning' startIcon={<i className='tabler-bottle' />} onClick={() => hub.openStock('issue', null)}>
          เบิกวัสดุสิ้นเปลือง
        </Button>
        <Button variant='tonal' startIcon={<i className='tabler-arrow-up-right' />} onClick={() => hub.openBorrow(null)}>
          ยืมอุปกรณ์
        </Button>
        {perm.canManageEquipment && (
          <Button variant='contained' startIcon={<i className='tabler-plus' />} onClick={() => hub.openDialog({ type: 'eq' })}>
            เพิ่มอุปกรณ์/วัสดุ
          </Button>
        )}
      </PageHeader>

      <Card className='mbe-6'>
        <CardContent className='flex flex-col gap-4'>
          <div className='flex flex-wrap items-center gap-3'>
            <CustomTextField
              value={searchDraft}
              onChange={e => setSearchDraft(e.target.value)}
              placeholder='ค้นหา ชื่อ, รหัส, รายละเอียด, รุ่น, S/N...'
              className='grow min-is-[220px]'
              slotProps={{
                htmlInput: { 'aria-label': 'ค้นหาอุปกรณ์', type: 'search' },
                input: {
                  startAdornment: (
                    <InputAdornment position='start'>
                      <i className='tabler-search' aria-hidden />
                    </InputAdornment>
                  )
                }
              }}
            />
            <Button
              variant={showFilters || activeCount ? 'tonal' : 'outlined'}
              color={activeCount ? 'primary' : 'secondary'}
              startIcon={<i className='tabler-filter' />}
              aria-expanded={showFilters}
              onClick={() => setShowFilters(!showFilters)}
            >
              {activeCount ? `ตัวกรอง (${activeCount})` : 'ตัวกรอง'}
            </Button>
            <ToggleButtonGroup
              exclusive
              size='small'
              value={view}
              aria-label='รูปแบบการแสดงผล'
              onChange={(_, v) => {
                if (!v) return
                setView(v)
                localStorage.setItem('dilion:inv-view', v)
              }}
            >
              <ToggleButton value='card' aria-label='มุมมองการ์ด'>
                <i className='tabler-layout-grid' />
              </ToggleButton>
              <ToggleButton value='table' aria-label='มุมมองตาราง'>
                <i className='tabler-list' />
              </ToggleButton>
            </ToggleButtonGroup>
          </div>
          <Collapse in={showFilters} unmountOnExit>
            <div className='grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4 items-end'>
              <Select label='หมวดหมู่' value={f.categoryId} onChange={v => set({ categoryId: v })} emptyLabel='ทุกหมวดหมู่' options={hub.activeCategories.map(c => ({ value: c.id, label: c.name }))} />
              <Select
                label='ประเภทการติดตาม'
                value={f.trackingType}
                onChange={v => set({ trackingType: v })}
                emptyLabel='ทุกประเภท'
                options={Object.entries(TRACKING_LABEL).map(([value, label]) => ({ value, label }))}
              />
              <Select
                label='สถานะ'
                value={f.status}
                onChange={v => set({ status: v })}
                options={[{ value: 'all', label: 'ทุกสถานะ' }, ...STATUSES.map(s => ({ value: s, label: s === 'กำลังใช้งาน' ? 'กำลังใช้งาน (โครงการ)' : s }))]}
              />
              <Select label='สถานที่' value={f.locationId} onChange={v => set({ locationId: v })} emptyLabel='ทุกสถานที่' options={hub.activeLocations.map(l => ({ value: l.id, label: l.name }))} />
              <Select label='โครงการ' value={f.projectId} onChange={v => set({ projectId: v })} emptyLabel='ทุกโครงการ' options={hub.masterData.projects.map(p => ({ value: p.id, label: p.name }))} />
              <CustomTextField fullWidth label='ชื่อผู้ยืม' placeholder='กรองชื่อผู้ยืม...' value={f.borrower} onChange={e => set({ borrower: e.target.value })} />
              <FormControlLabel
                className='sm:col-span-2'
                control={<Checkbox checked={f.lowOnly} onChange={e => set({ lowOnly: e.target.checked })} />}
                label='เฉพาะวัสดุใกล้หมด/หมดคลัง'
              />
            </div>
          </Collapse>
          <div className='flex flex-wrap items-center gap-3' role='status'>
            <Typography>{`พบ ${fmtNum(filtered.length)} รายการ จากทั้งหมด ${fmtNum(equipment.length)} รายการ`}</Typography>
            {narrowed && (
              <Button size='small' color='secondary' startIcon={<i className='tabler-x' />} onClick={clear}>
                ล้างตัวกรองทั้งหมด
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      <div id='inventory-results' className='scroll-mbs-[90px]'>
        {!filtered.length ? (
          <Card>
            {narrowed ? (
              <EmptyState
                icon='tabler-search-off'
                title='ไม่พบรายการอุปกรณ์ที่ตรงกับเงื่อนไข'
                hint='ลองเปลี่ยนคำค้น หรือล้างตัวกรองแล้วค้นหาใหม่'
                action={
                  <Button variant='tonal' onClick={clear}>
                    ล้างตัวกรองทั้งหมด
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon='tabler-package-off'
                title='ยังไม่มีรายการในคลัง'
                hint={perm.canManageEquipment ? 'เริ่มจากเพิ่มอุปกรณ์หรือวัสดุรายการแรก' : 'ติดต่อเจ้าหน้าที่คลังเพื่อเพิ่มรายการ'}
                action={
                  perm.canManageEquipment ? (
                    <Button variant='contained' onClick={() => hub.openDialog({ type: 'eq' })}>
                      เพิ่มอุปกรณ์/วัสดุ
                    </Button>
                  ) : undefined
                }
              />
            )}
          </Card>
        ) : view === 'card' ? (
          <div className='grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6'>
            {visible.map(e => (
              <EquipmentCard key={e.id} e={e} />
            ))}
          </div>
        ) : (
          <Card>
            <div className='overflow-x-auto'>
              <table className={tableStyles.table}>
                <thead>
                  <tr>
                    {['รหัส', 'ชื่ออุปกรณ์', 'หมวดหมู่', 'ประเภท', 'พร้อมใช้', 'ยืม / โครงการ', 'ราคา/หน่วย', 'สถานที่', 'สถานะ', 'จัดการ'].map(h => (
                      <th key={h} scope='col'>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visible.map(e => (
                    <tr key={e.id}>
                      <td>{e.id}</td>
                      <td className='whitespace-normal min-is-[200px] text-textPrimary'>{e.name}</td>
                      <td>{e.categoryName}</td>
                      <td>{TRACKING_LABEL[e.trackingType] || e.trackingType}</td>
                      <td>{`${fmtNum(e.available)} ${e.unit}`}</td>
                      <td>{`${fmtNum(e.borrowed)} / ${fmtNum(e.inUse)}`}</td>
                      <td>{fmtMoney(e.unitPrice)}</td>
                      <td>{e.locationName || '–'}</td>
                      <td>
                        <div className='flex gap-1'>
                          {e.statusBadges.slice(0, 3).map(b => (
                            <StatusChip key={b} label={b} />
                          ))}
                        </div>
                      </td>
                      <td>
                        <div className='flex-nowrap [&>div]:flex-nowrap'>
                          <Actions e={e} compact />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}
        {filtered.length > 0 && (
          <Pager
            className='mbs-6'
            total={filtered.length}
            page={page}
            pageSize={pageSize}
            onPage={goPage}
            onPageSize={setPageSize}
            sizes={[12, 24, 48, 96]}
          />
        )}
      </div>
    </>
  )
}

export default Inventory
