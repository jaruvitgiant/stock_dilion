'use client'

import { useMemo, useState } from 'react'

import Button from '@mui/material/Button'

import DataTable from '@components/ui/DataTable'
import PageHeader from '@components/ui/PageHeader'
import StatusChip from '@components/ui/StatusChip'
import { Select } from '@views/dialogs/fields'
import { useHub } from '@/store/HubProvider'
import { fmtNum } from '@/lib/format'
import type { Equipment } from '@/lib/types'

const stateOf = (e: Equipment) => (e.isOutOfStock ? 'หมดคลัง' : e.isLowStock ? 'ใกล้หมด' : 'พร้อมใช้')

const Consumables = () => {
  const hub = useHub()
  const perm = hub.permissions
  const [categoryId, setCategoryId] = useState('')
  const [state, setState] = useState('')

  const rows = useMemo(
    () => hub.consumables.filter(e => (!categoryId || e.categoryId === categoryId) && (!state || stateOf(e) === state)),
    [hub.consumables, categoryId, state]
  )

  const categories = useMemo(() => {
    const used = new Set(hub.consumables.map(e => e.categoryId))

    return hub.activeCategories.filter(c => used.has(c.id))
  }, [hub.consumables, hub.activeCategories])

  return (
    <>
      <PageHeader title='วัสดุสิ้นเปลือง' subtitle='รับเข้าคลัง เบิกออก และติดตามยอดคงเหลือเทียบเกณฑ์ขั้นต่ำ'>
        {perm.canReceiveStock && (
          <Button variant='tonal' color='success' startIcon={<i className='tabler-package-import' />} onClick={() => hub.openStock('receive', null)}>
            รับเข้าคลัง
          </Button>
        )}
        <Button variant='contained' startIcon={<i className='tabler-bottle' />} onClick={() => hub.openStock('issue', null)}>
          เบิกวัสดุ
        </Button>
      </PageHeader>
      <DataTable
        rows={rows}
        rowKey={e => e.id}
        searchText={e => `${e.id} ${e.name} ${e.categoryName} ${e.brand || ''} ${e.model || ''} ${e.locationName || ''}`}
        searchPlaceholder='ค้นหา ชื่อวัสดุ, รหัส, หมวดหมู่, ยี่ห้อ...'
        filtered={!!categoryId || !!state}
        filters={
          <>
            <div className='is-[200px]'>
              <Select value={categoryId} onChange={setCategoryId} emptyLabel='ทุกหมวดหมู่' options={categories.map(c => ({ value: c.id, label: c.name }))} ariaLabel='กรองหมวดหมู่' />
            </div>
            <div className='is-[170px]'>
              <Select value={state} onChange={setState} emptyLabel='ทุกสถานะ' options={['พร้อมใช้', 'ใกล้หมด', 'หมดคลัง'].map(s => ({ value: s, label: s }))} ariaLabel='กรองสถานะ' />
            </div>
            {(categoryId || state) && (
              <Button size='small' color='secondary' startIcon={<i className='tabler-x' />} onClick={() => { setCategoryId(''); setState('') }}>
                ล้างตัวกรอง
              </Button>
            )}
          </>
        }
        emptyIcon='tabler-bottle-off'
        emptyTitle='ยังไม่มีรายการวัสดุสิ้นเปลือง'
        emptyHint='เพิ่มรายการในหน้าคลังอุปกรณ์ โดยเลือกประเภทการติดตามเป็น "วัสดุสิ้นเปลือง"'
        columns={[
          { key: 'id', label: 'รหัส', render: e => e.id },
          { key: 'name', label: 'ชื่อวัสดุ', wrap: true, render: e => <span className='text-textPrimary'>{e.name}</span> },
          { key: 'cat', label: 'หมวดหมู่', render: e => e.categoryName },
          { key: 'unit', label: 'หน่วย', render: e => e.unit },
          { key: 'rec', label: 'รับเข้าสะสม', align: 'right', render: e => fmtNum(e.received) },
          { key: 'con', label: 'เบิกใช้ไป', align: 'right', render: e => fmtNum(e.consumed) },
          { key: 'av', label: 'คงเหลือ', align: 'right', render: e => <strong className='text-textPrimary'>{`${fmtNum(e.available)} ${e.unit}`}</strong> },
          { key: 'min', label: 'เกณฑ์ขั้นต่ำ', align: 'right', render: e => fmtNum(e.minimumStock) },
          { key: 'st', label: 'สถานะ', render: e => <StatusChip label={stateOf(e)} /> },
          {
            key: 'act',
            label: 'ดำเนินการ',
            render: e => (
              <div className='flex gap-2'>
                <Button size='small' variant='contained' disabled={e.available <= 0} onClick={() => hub.openStock('issue', e)}>
                  เบิก
                </Button>
                {perm.canReceiveStock && (
                  <Button size='small' variant='tonal' color='success' onClick={() => hub.openStock('receive', e)}>
                    รับเข้า
                  </Button>
                )}
                <Button size='small' variant='tonal' color='secondary' onClick={() => hub.openDialog({ type: 'detail', id: e.id })}>
                  ดู
                </Button>
              </div>
            )
          }
        ]}
      />
    </>
  )
}

export default Consumables
