'use client'

import { useEffect, useMemo, useState } from 'react'

import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'

import DataTable from '@components/ui/DataTable'
import EmptyState from '@components/ui/EmptyState'
import PageHeader from '@components/ui/PageHeader'
import StatusChip from '@components/ui/StatusChip'
import { Select } from '@views/dialogs/fields'
import { useHub } from '@/store/HubProvider'
import { fmtNum } from '@/lib/format'

const ST_LABEL: Record<string, string> = { PENDING: 'รออนุมัติ', APPROVED: 'อนุมัติแล้ว', REJECTED: 'ไม่อนุมัติ', MATCHED: 'ยอดตรง' }

const Condition = () => {
  const hub = useHub()
  const perm = hub.permissions
  const { stockTakes, loadStockTakes, ready } = hub
  const [status, setStatus] = useState('')
  const [countState, setCountState] = useState('')

  useEffect(() => {
    if (ready) loadStockTakes()
  }, [ready, loadStockTakes, perm.canStockTake])

  const conditionItems = useMemo(
    () => hub.equipment.filter(e => e.damaged > 0 || e.repair > 0 || e.lost > 0 || e.retired > 0 || !e.isActive),
    [hub.equipment]
  )

  // Items to count: every active item, with the result of its latest stock take
  const lastTake = useMemo(() => {
    const map = new Map<string, any>()

    stockTakes.forEach(s => {
      if (!map.has(s.equipmentId)) map.set(s.equipmentId, s)
    })

    return map
  }, [stockTakes])

  const countRows = useMemo(
    () =>
      hub.activeEquipment.filter(e => {
        const last = lastTake.get(e.id)

        if (countState === 'never') return !last
        if (countState === 'pending') return last && last.status === 'PENDING'
        if (countState === 'counted') return !!last

        return true
      }),
    [hub.activeEquipment, lastTake, countState]
  )

  const takes = useMemo(() => (status ? stockTakes.filter(s => s.status === status) : stockTakes), [stockTakes, status])
  const pending = stockTakes.filter(s => s.status === 'PENDING').length

  const decide = async (st: any, approve: boolean) => {
    const sign = st.variance > 0 ? '+' : ''

    const cfm = await hub.ask(
      approve ? 'ยืนยันอนุมัติปรับยอดสต็อก' : 'ยืนยันไม่อนุมัติผลตรวจนับ',
      `${st.equipmentName}: ยอดระบบ ${fmtNum(st.systemQty)} → นับจริง ${fmtNum(st.countedQty)} (ผลต่าง ${sign}${fmtNum(st.variance)} ${st.unit})`,
      { requireReason: true, okText: approve ? 'อนุมัติและปรับยอด' : 'ไม่อนุมัติ', danger: !approve }
    )

    if (!cfm) return

    try {
      await hub.mutate('post', `api/stock-takes/${encodeURIComponent(st.stockTakeId)}/decision`, { approve, reason: cfm.reason })
      hub.notify(approve ? 'อนุมัติและปรับยอดสต็อกสำเร็จ' : 'ปฏิเสธรายการตรวจนับแล้ว')
      await loadStockTakes()
    } catch (err: any) {
      hub.notify(err.message, 'error')
    }
  }

  return (
    <>
      <PageHeader title='สภาพอุปกรณ์และการตรวจนับสต็อก' subtitle='บันทึกชำรุด ส่งซ่อม ตัดจำหน่าย และตรวจนับยอดจริงเทียบกับระบบ'>
        {perm.canChangeCondition && (
          <Button variant='tonal' startIcon={<i className='tabler-tool' />} onClick={() => hub.openCondition(null)}>
            เปลี่ยนสภาพ / ส่งซ่อม
          </Button>
        )}
        {perm.canAdjustStock && (
          <Button variant='tonal' color='error' startIcon={<i className='tabler-scale' />} onClick={() => hub.openStockTake('adjust', null)}>
            ปรับยอดสต็อก (Admin)
          </Button>
        )}
        {perm.canStockTake && (
          <Button variant='contained' startIcon={<i className='tabler-clipboard-check' />} onClick={() => hub.openStockTake('stockTake', null)}>
            บันทึกตรวจนับสต็อก
          </Button>
        )}
      </PageHeader>

      <div className='flex flex-col gap-6'>
        {perm.canApproveAdjust && pending > 0 && (
          <Alert
            severity='warning'
            icon={<i className='tabler-alert-triangle' />}
            action={
              <Button color='inherit' size='small' onClick={() => { setStatus('PENDING'); document.getElementById('stock-take-history')?.scrollIntoView({ behavior: 'smooth' }) }}>
                ดูรายการ
              </Button>
            }
          >{`มีผลตรวจนับรออนุมัติ ${pending} รายการ`}</Alert>
        )}

        {perm.canStockTake ? (
          <DataTable
            title='ตรวจนับสต็อก'
            subheader='ค้นหารายการที่ต้องการ แล้วกด "ตรวจนับ" เพื่อบันทึกจำนวนที่นับได้จริง'
            rows={countRows}
            rowKey={e => e.id}
            searchText={e => `${e.id} ${e.name} ${e.categoryName} ${e.locationName || ''} ${e.brand || ''} ${e.model || ''}`}
            searchPlaceholder='ค้นหา ชื่อ, รหัส, หมวดหมู่, สถานที่...'
            filtered={!!countState}
            filters={
              <div className='is-[210px]'>
                <Select
                  value={countState}
                  onChange={setCountState}
                  emptyLabel='ทุกรายการ'
                  options={[
                    { value: 'never', label: 'ยังไม่เคยตรวจนับ' },
                    { value: 'counted', label: 'เคยตรวจนับแล้ว' },
                    { value: 'pending', label: 'ผลล่าสุดรออนุมัติ' }
                  ]}
                  ariaLabel='กรองสถานะการตรวจนับ'
                />
              </div>
            }
            emptyIcon='tabler-package-off'
            emptyTitle='ยังไม่มีรายการในคลัง'
            columns={[
              { key: 'id', label: 'รหัส', render: e => e.id },
              { key: 'n', label: 'อุปกรณ์/วัสดุ', wrap: true, render: e => <span className='text-textPrimary'>{e.name}</span> },
              { key: 'c', label: 'หมวดหมู่', render: e => e.categoryName },
              { key: 'l', label: 'สถานที่', render: e => e.locationName || '–' },
              { key: 'a', label: 'ยอดในระบบ', align: 'right', render: e => `${fmtNum(e.available)} ${e.unit}` },
              {
                key: 'last',
                label: 'ตรวจนับล่าสุด',
                render: e => {
                  const last = lastTake.get(e.id)

                  return last ? (
                    <span className='flex items-center gap-2'>
                      <StatusChip label={ST_LABEL[last.status] || last.status} color={last.status === 'PENDING' ? 'warning' : last.status === 'REJECTED' ? 'error' : 'success'} />
                      {last.timestamp}
                    </span>
                  ) : (
                    'ยังไม่เคยตรวจนับ'
                  )
                }
              },
              {
                key: 'act',
                label: 'ดำเนินการ',
                render: e => (
                  <Button size='small' variant='contained' onClick={() => hub.openStockTake('stockTake', e)}>
                    ตรวจนับ
                  </Button>
                )
              }
            ]}
          />
        ) : (
          <Card>
            <EmptyState icon='tabler-lock' title='การตรวจนับสต็อกใช้ได้เฉพาะเจ้าหน้าที่คลังหรือผู้ดูแลระบบ' hint='หากต้องการสิทธิ์ กรุณาติดต่อผู้ดูแลระบบ' />
          </Card>
        )}

        {perm.canStockTake && (
          <div id='stock-take-history' className='scroll-mbs-[90px]'>
            <DataTable
              title='ประวัติการตรวจนับและการอนุมัติ'
              rows={takes}
              rowKey={s => s.stockTakeId}
              loading={hub.stockTakesLoading}
              searchText={s => `${s.stockTakeId} ${s.equipmentName} ${s.equipmentId} ${s.countedBy}`}
              searchPlaceholder='ค้นหา รหัสตรวจนับ, อุปกรณ์, ผู้ตรวจนับ...'
              filtered={!!status}
              filters={
                <div className='is-[190px]'>
                  <Select
                    value={status}
                    onChange={setStatus}
                    emptyLabel='ทุกสถานะ'
                    options={Object.entries(ST_LABEL).map(([value, label]) => ({ value, label }))}
                    ariaLabel='กรองสถานะผลตรวจนับ'
                  />
                </div>
              }
              emptyIcon='tabler-clipboard-off'
              emptyTitle='ยังไม่มีรายการตรวจนับสต็อก'
              emptyHint='กด "ตรวจนับ" ที่รายการด้านบนเพื่อเริ่มบันทึก'
              columns={[
                { key: 'id', label: 'รหัสตรวจนับ', render: s => s.stockTakeId },
                { key: 'e', label: 'อุปกรณ์', wrap: true, render: s => <span className='text-textPrimary'>{`${s.equipmentName} (${s.equipmentId})`}</span> },
                { key: 'sys', label: 'ยอดระบบ', align: 'right', render: s => `${fmtNum(s.systemQty)} ${s.unit}` },
                { key: 'cnt', label: 'นับได้จริง', align: 'right', render: s => `${fmtNum(s.countedQty)} ${s.unit}` },
                { key: 'var', label: 'ผลต่าง', align: 'right', render: s => <strong className={s.variance === 0 ? '' : 'text-error'}>{(s.variance > 0 ? '+' : '') + fmtNum(s.variance)}</strong> },
                { key: 'st', label: 'สถานะ', render: s => <StatusChip label={ST_LABEL[s.status] || s.status} color={s.status === 'PENDING' ? 'warning' : s.status === 'REJECTED' ? 'error' : 'success'} /> },
                {
                  key: 'by',
                  label: 'ผู้ตรวจนับ / เวลา',
                  render: s => (
                    <span className='flex flex-col leading-snug'>
                      <span>{s.countedBy}</span>
                      <small>{s.timestamp}</small>
                    </span>
                  )
                },
                {
                  key: 'act',
                  label: 'อนุมัติ',
                  render: s =>
                    s.status === 'PENDING' && perm.canApproveAdjust ? (
                      <div className='flex gap-2'>
                        <Button size='small' variant='contained' color='success' onClick={() => decide(s, true)}>
                          อนุมัติปรับยอด
                        </Button>
                        <Button size='small' variant='tonal' color='error' onClick={() => decide(s, false)}>
                          ไม่อนุมัติ
                        </Button>
                      </div>
                    ) : (
                      '–'
                    )
                }
              ]}
            />
          </div>
        )}

        <DataTable
          title='อุปกรณ์ที่ชำรุด / ส่งซ่อม / สูญหาย / ยกเลิก'
          rows={conditionItems}
          rowKey={e => e.id}
          searchText={e => `${e.id} ${e.name} ${e.categoryName}`}
          searchPlaceholder='ค้นหา ชื่อ, รหัส...'
          emptyIcon='tabler-circle-check'
          emptyTitle='ไม่มีอุปกรณ์ในสถานะชำรุด ส่งซ่อม สูญหาย หรือยกเลิก'
          columns={[
            { key: 'id', label: 'รหัส', render: e => e.id },
            { key: 'n', label: 'อุปกรณ์', wrap: true, render: e => <span className='text-textPrimary'>{e.name + (e.isActive ? '' : ' (ยกเลิกการใช้งาน)')}</span> },
            { key: 'a', label: 'พร้อมใช้', align: 'right', render: e => `${fmtNum(e.available)} ${e.unit}` },
            { key: 'd', label: 'ชำรุด', align: 'right', render: e => fmtNum(e.damaged) },
            { key: 'r', label: 'ส่งซ่อม', align: 'right', render: e => fmtNum(e.repair) },
            { key: 'l', label: 'สูญหาย', align: 'right', render: e => fmtNum(e.lost) },
            { key: 't', label: 'ยกเลิกใช้งาน', align: 'right', render: e => fmtNum(e.retired) },
            {
              key: 'act',
              label: 'จัดการ',
              render: e =>
                perm.canChangeCondition && e.isActive ? (
                  <Button size='small' variant='tonal' onClick={() => hub.openCondition(e)}>
                    จัดการสภาพ
                  </Button>
                ) : (
                  '–'
                )
            }
          ]}
        />
      </div>
    </>
  )
}

export default Condition
