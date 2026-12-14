'use client'

import { useCallback, useEffect, useState } from 'react'

import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'

import DataTable from '@components/ui/DataTable'
import PageHeader from '@components/ui/PageHeader'
import StatusChip from '@components/ui/StatusChip'
import { Select, Text } from '@views/dialogs/fields'
import { useHub } from '@/store/HubProvider'
import { Api } from '@/lib/api'
import { downloadCsv, fmtNum } from '@/lib/format'

const TYPES: [string, string][] = [
  ['OPENING', 'ยอดเปิดคลัง'],
  ['RECEIVE', 'รับเข้าคลัง'],
  ['ISSUE', 'เบิกวัสดุ'],
  ['BORROW', 'ยืมอุปกรณ์'],
  ['RETURN', 'คืนอุปกรณ์'],
  ['ASSIGN_PROJECT', 'จัดสรรโครงการ'],
  ['RETURN_PROJECT', 'นำกลับจากโครงการ'],
  ['TRANSFER', 'เคลื่อนย้าย'],
  ['CONDITION_CHANGE', 'เปลี่ยนสภาพ'],
  ['ADJUST', 'ปรับยอด'],
  ['DISPOSE', 'ตัดจำหน่าย'],
  ['REVERSAL', 'กลับรายการ']
]

const TYPE_TEXT = Object.fromEntries(TYPES)
const blank = { search: '', type: 'all', startDate: '', endDate: '' }

const History = () => {
  const hub = useHub()
  const { ready, notify, permissions: perm } = hub
  const [filters, setFilters] = useState(blank)
  const [rows, setRows] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [audit, setAudit] = useState<any[] | null>(null)
  const [auditLoading, setAuditLoading] = useState(false)
  const set = (patch: Partial<typeof blank>) => setFilters(prev => ({ ...prev, ...patch }))

  const load = useCallback(
    async (f: typeof blank) => {
      setLoading(true)

      try {
        setRows(await Api.get('api/transactions', { ...f, limit: 250 }))
      } catch (err: any) {
        notify('โหลดประวัติไม่สำเร็จ: ' + err.message, 'error')
      } finally {
        setLoading(false)
      }
    },
    [notify]
  )

  useEffect(() => {
    if (ready) load(blank)
  }, [ready, load])

  const loadAudit = async () => {
    setAuditLoading(true)
    setAudit(a => a || [])

    try {
      setAudit(await Api.get('api/audit-logs', { limit: 150 }))
      setTimeout(() => document.getElementById('audit-log')?.scrollIntoView({ behavior: 'smooth' }), 50)
    } catch (err: any) {
      notify(err.message, 'error')
    } finally {
      setAuditLoading(false)
    }
  }

  const exportInventory = () =>
    downloadCsv(
      'equipment-inventory.csv',
      ['ID', 'Name', 'Category', 'TrackingType', 'Unit', 'Available', 'Borrowed', 'InUse', 'Damaged', 'Repair', 'TotalBook', 'UnitPrice', 'StockValue', 'Location', 'Brand', 'Model'],
      hub.equipment.map(e => [e.id, e.name, e.categoryName, e.trackingType, e.unit, e.available, e.borrowed, e.inUse, e.damaged, e.repair, e.totalBook, e.unitPrice, e.stockValue, e.locationName, e.brand, e.model])
    )

  const exportTx = () => {
    if (!rows.length) return notify('ไม่มีข้อมูลธุรกรรมให้ส่งออก', 'warning')
    downloadCsv(
      'equipment-transactions.csv',
      ['Timestamp', 'TransactionID', 'Type', 'EquipmentID', 'EquipmentName', 'Quantity', 'Unit', 'Person', 'Actor', 'Project', 'Condition', 'Note'],
      rows.map(t => [t.timestamp, t.transactionId, t.type, t.equipmentId, t.equipmentName, t.quantity, t.unit, t.personName, t.actorId, t.projectName, t.condition, t.note])
    )
  }

  const isFiltered = JSON.stringify(filters) !== JSON.stringify(blank)

  return (
    <>
      <PageHeader title='ประวัติธุรกรรมและรายงาน' subtitle='ค้นหาย้อนหลัง และส่งออกรายงานเป็นไฟล์ CSV (เปิดด้วย Excel ได้)'>
        <Button variant='tonal' color='secondary' startIcon={<i className='tabler-download' />} onClick={exportInventory}>
          ส่งออกคลังอุปกรณ์ (CSV)
        </Button>
        <Button variant='tonal' color='secondary' startIcon={<i className='tabler-download' />} onClick={exportTx}>
          ส่งออกธุรกรรม (CSV)
        </Button>
        {perm.canViewAuditLog && (
          <Button variant='tonal' startIcon={<i className='tabler-file-search' />} onClick={loadAudit} disabled={auditLoading}>
            ดู Audit Log
          </Button>
        )}
      </PageHeader>
      <div className='flex flex-col gap-6'>
        <Card>
          <CardContent>
            <form
              className='grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[2fr_1.4fr_1fr_1fr_auto] gap-4 items-end'
              onSubmit={e => {
                e.preventDefault()
                load(filters)
              }}
            >
              <Text label='คำค้น' placeholder='รหัส, อุปกรณ์, ผู้ทำรายการ, หมายเหตุ...' value={filters.search} onChange={v => set({ search: v })} />
              <Select
                label='ประเภทธุรกรรม'
                value={filters.type}
                onChange={v => set({ type: v })}
                options={[{ value: 'all', label: 'ทุกประเภทธุรกรรม' }, ...TYPES.map(([value, label]) => ({ value, label: `${label} (${value})` }))]}
              />
              <Text label='ตั้งแต่วันที่' type='date' value={filters.startDate} onChange={v => set({ startDate: v })} />
              <Text label='ถึงวันที่' type='date' value={filters.endDate} onChange={v => set({ endDate: v })} />
              <div className='flex gap-2'>
                <Button type='submit' variant='contained' disabled={loading} startIcon={<i className='tabler-search' />}>
                  ค้นหา
                </Button>
                {isFiltered && (
                  <Button
                    color='secondary'
                    onClick={() => {
                      setFilters(blank)
                      load(blank)
                    }}
                  >
                    ล้าง
                  </Button>
                )}
              </div>
            </form>
          </CardContent>
        </Card>
        <DataTable
          title='ประวัติธุรกรรม'
          subheader='แสดงสูงสุด 250 รายการล่าสุดตามเงื่อนไข'
          rows={rows}
          rowKey={t => t.transactionId}
          loading={loading}
          pageSize={25}
          emptyIcon='tabler-history-off'
          emptyTitle={loading ? 'กำลังโหลดประวัติ...' : 'ไม่พบประวัติธุรกรรมตามเงื่อนไข'}
          emptyHint={isFiltered ? 'ลองขยายช่วงวันที่ หรือกด "ล้าง" เพื่อดูทั้งหมด' : undefined}
          columns={[
            { key: 'ts', label: 'วันเวลา', render: t => t.timestamp },
            { key: 'id', label: 'รหัสธุรกรรม', render: t => t.transactionId },
            { key: 'ty', label: 'ประเภท', render: t => <StatusChip label={TYPE_TEXT[t.type] || t.type} color='info' /> },
            { key: 'eq', label: 'อุปกรณ์', wrap: true, render: t => <span className='text-textPrimary'>{`${t.equipmentName} (${t.equipmentId})`}</span> },
            { key: 'q', label: 'จำนวน', align: 'right', render: t => `${fmtNum(t.quantity)} ${t.unit}` },
            { key: 'p', label: 'ผู้เกี่ยวข้อง / ผู้บันทึก', render: t => [t.personName, t.actorId].filter(Boolean).join(' / ') || '–' },
            { key: 'pl', label: 'โครงการ / สถานที่', render: t => [t.projectName, t.toLocationName || t.fromLocationName].filter(Boolean).join(' • ') || '–' },
            { key: 'n', label: 'สภาพ / หมายเหตุ', wrap: true, render: t => [t.condition, t.purpose, t.note].filter(Boolean).join(' • ') || '–' }
          ]}
        />
        {audit !== null && (
          <div id='audit-log' className='scroll-mbs-[90px]'>
            <DataTable
              title='บันทึกการตรวจสอบ (Audit Log)'
              subheader='150 รายการล่าสุด'
              rows={audit}
              rowKey={l => l.auditId}
              loading={auditLoading}
              searchText={l => `${l.actorId} ${l.action} ${l.entityId} ${l.reason || ''}`}
              searchPlaceholder='ค้นหา ผู้ดำเนินการ, กิจกรรม, เป้าหมาย...'
              emptyTitle='ยังไม่มีบันทึกการตรวจสอบ'
              columns={[
                { key: 'ts', label: 'เวลา', render: l => l.timestamp },
                { key: 'a', label: 'ผู้ดำเนินการ', render: l => l.actorId },
                { key: 'ac', label: 'กิจกรรม', render: l => l.action },
                { key: 'e', label: 'เป้าหมาย', render: l => l.entityId },
                { key: 'r', label: 'เหตุผล', wrap: true, render: l => l.reason || '–' },
                { key: 'd', label: 'ก่อน → หลัง', wrap: true, render: l => `${(l.before || '').slice(0, 60)} → ${(l.after || '').slice(0, 60)}` }
              ]}
            />
          </div>
        )}
      </div>
    </>
  )
}

export default History
