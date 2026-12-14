'use client'

import { useMemo, useState } from 'react'

import Button from '@mui/material/Button'
import Checkbox from '@mui/material/Checkbox'
import FormControlLabel from '@mui/material/FormControlLabel'

import DataTable from '@components/ui/DataTable'
import PageHeader from '@components/ui/PageHeader'
import StatusChip from '@components/ui/StatusChip'
import { useHub } from '@/store/HubProvider'
import { fmtNum } from '@/lib/format'

const Borrow = () => {
  const hub = useHub()
  const [overdueOnly, setOverdueOnly] = useState(false)

  const rows = useMemo(() => {
    const out = hub.equipment.flatMap(eq => (eq.loans || []).map(loan => ({ eq, loan })))

    return overdueOnly ? out.filter(r => r.loan.isOverdue) : out
  }, [hub.equipment, overdueOnly])

  return (
    <>
      <PageHeader title='ยืม-คืนเครื่องมือและอุปกรณ์' subtitle='รายการที่กำลังถูกยืม — คืนได้ทั้งหมดหรือบางส่วน'>
        <Button variant='contained' startIcon={<i className='tabler-plus' />} onClick={() => hub.openBorrow(null)}>
          ทำรายการยืมอุปกรณ์
        </Button>
      </PageHeader>
      <DataTable
        title='รายการที่กำลังถูกยืม'
        rows={rows}
        rowKey={r => r.loan.id}
        searchText={r => `${r.eq.name} ${r.eq.id} ${r.loan.name} ${r.loan.purpose || ''} ${r.loan.locationName || ''}`}
        searchPlaceholder='ค้นหา อุปกรณ์, รหัส, ผู้ยืม...'
        filtered={overdueOnly}
        filters={<FormControlLabel control={<Checkbox checked={overdueOnly} onChange={e => setOverdueOnly(e.target.checked)} />} label='เฉพาะที่เกินกำหนดคืน' />}
        emptyIcon='tabler-circle-check'
        emptyTitle='ไม่มีรายการที่กำลังถูกยืมในขณะนี้'
        emptyHint='กด "ทำรายการยืมอุปกรณ์" เพื่อบันทึกการยืมรายการใหม่'
        columns={[
          { key: 'eq', label: 'อุปกรณ์', wrap: true, render: r => <span className='text-textPrimary'>{`${r.eq.name} (${r.eq.id})`}</span> },
          { key: 'who', label: 'ผู้ยืม', render: r => r.loan.name },
          { key: 'qty', label: 'ค้างคืน / ยืมทั้งหมด', align: 'right', render: r => `${fmtNum(r.loan.outstandingQuantity)} / ${fmtNum(r.loan.borrowedQuantity)} ${r.eq.unit}` },
          { key: 'date', label: 'วันเวลายืม', render: r => r.loan.date },
          { key: 'due', label: 'กำหนดคืน', render: r => r.loan.dueDate || '–' },
          { key: 'dur', label: 'ระยะเวลายืม', render: r => r.loan.duration || '–' },
          { key: 'pur', label: 'วัตถุประสงค์/สถานที่', wrap: true, render: r => r.loan.purpose || r.loan.locationName || '–' },
          { key: 'cond', label: 'สภาพก่อนยืม', render: r => r.loan.beforeCondition || '–' },
          { key: 'st', label: 'สถานะ', render: r => <StatusChip label={r.loan.isOverdue ? 'เกินกำหนดคืน' : 'กำลังยืม'} /> },
          {
            key: 'act',
            label: 'จัดการ',
            render: r => (
              <Button size='small' variant='contained' onClick={() => hub.openReturn(r.eq, r.loan.id)}>
                คืนอุปกรณ์
              </Button>
            )
          }
        ]}
      />
    </>
  )
}

export default Borrow
