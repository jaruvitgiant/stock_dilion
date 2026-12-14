'use client'

import { useState } from 'react'

import FormDialog, { useSubmit } from '@components/ui/FormDialog'
import EquipmentSelect from '@components/ui/EquipmentSelect'
import { Grid2, Select, Text, num } from './fields'
import { useHub } from '@/store/HubProvider'
import { fmtNum, minFor, stepFor, uuid } from '@/lib/format'

export const BorrowDialog = ({ preId }: { preId?: string }) => {
  const hub = useHub()
  const list = hub.borrowables
  const { busy, error, run } = useSubmit()

  const [f, setF] = useState(() => ({
    requestId: uuid(),
    equipmentId: preId && list.some(e => e.id === preId) ? preId : list[0]?.id || '',
    borrowerName: hub.defaultPerson(),
    quantity: '1' as string,
    dueDate: '',
    locationId: '',
    beforeCondition: 'พร้อมใช้งาน',
    assetId: '',
    purpose: '',
    note: ''
  }))

  const set = (patch: Partial<typeof f>) => setF(prev => ({ ...prev, ...patch }))
  const eq = hub.byId(f.equipmentId)

  const submit = () =>
    run(async () => {
      await hub.mutate('post', 'api/loans', {
        ...f,
        borrowerName: f.borrowerName.trim(),
        quantity: num(f.quantity),
        dueDate: f.dueDate ? new Date(f.dueDate).toISOString() : ''
      })
      hub.closeDialog()
      hub.notify('บันทึกการยืมอุปกรณ์สำเร็จ')
    })

  return (
    <FormDialog
      title='ยืมอุปกรณ์'
      subtitle={eq ? `พร้อมใช้งาน ${fmtNum(eq.available)} ${eq.unit}` : ''}
      onClose={hub.closeDialog}
      onSubmit={submit}
      submitText='ยืนยันการยืม'
      busy={busy}
      error={error}
    >
      <EquipmentSelect
        label='เลือกอุปกรณ์'
        options={list}
        value={f.equipmentId}
        onChange={id => set({ equipmentId: id, assetId: '' })}
        optionLabel={e => `${e.name} (${e.id}) — พร้อมใช้ ${fmtNum(e.available)} ${e.unit}`}
      />
      <Grid2>
        <Text label='ชื่อผู้ยืม' required maxLength={120} value={f.borrowerName} onChange={v => set({ borrowerName: v })} />
        <Text
          label='จำนวนที่ยืม'
          required
          type='number'
          min={minFor(eq)}
          step={stepFor(eq)}
          max={eq ? eq.available : null}
          value={f.quantity}
          onChange={v => set({ quantity: v })}
          helperText={eq ? `หน่วย: ${eq.unit}` : undefined}
        />
        <Text label='วันเวลากำหนดคืน' type='datetime-local' value={f.dueDate} onChange={v => set({ dueDate: v })} />
        <Select
          label='สถานที่ใช้งาน'
          value={f.locationId}
          onChange={v => set({ locationId: v })}
          emptyLabel='– ไม่ระบุ –'
          options={hub.activeLocations.map(l => ({ value: l.id, label: l.name }))}
        />
        <Select
          label='สภาพก่อนยืม'
          value={f.beforeCondition}
          onChange={v => set({ beforeCondition: v })}
          options={['พร้อมใช้งาน', 'ชำรุดเล็กน้อย (ใช้งานได้)'].map(v => ({ value: v, label: v }))}
        />
        <Select
          label='ระบุ Serial Number (ถ้ามี)'
          value={f.assetId}
          onChange={v => set({ assetId: v })}
          emptyLabel='– ไม่ระบุรายชิ้น –'
          options={(eq ? eq.assets : []).map(a => ({ value: a.assetId, label: `${a.assetId} — S/N: ${a.serialNumber || '-'}` }))}
        />
      </Grid2>
      <Text label='วัตถุประสงค์การใช้งาน' maxLength={200} value={f.purpose} onChange={v => set({ purpose: v })} />
      <Text label='หมายเหตุ' maxLength={200} value={f.note} onChange={v => set({ note: v })} />
    </FormDialog>
  )
}

export const ReturnDialog = ({ eqId, loanId }: { eqId: string; loanId?: string }) => {
  const hub = useHub()
  const eq = hub.byId(eqId)
  const loans = eq ? eq.loans : []
  const { busy, error, run } = useSubmit()

  const [f, setF] = useState(() => {
    const loan = loans.find(l => l.id === loanId) || loans[0]

    return {
      requestId: uuid(),
      loanId: loan ? loan.id : '',
      quantity: loan ? String(loan.outstandingQuantity) : '1',
      condition: 'พร้อมใช้งาน',
      note: ''
    }
  })

  const set = (patch: Partial<typeof f>) => setF(prev => ({ ...prev, ...patch }))
  const loan = loans.find(l => l.id === f.loanId) || null

  const submit = () =>
    run(async () => {
      await hub.mutate('post', `api/loans/${encodeURIComponent(f.loanId)}/return`, {
        requestId: f.requestId,
        equipmentId: eqId,
        quantity: num(f.quantity),
        condition: f.condition,
        note: f.note
      })
      hub.closeDialog()
      hub.notify('บันทึกการคืนอุปกรณ์สำเร็จ')
    })

  return (
    <FormDialog
      title='คืนอุปกรณ์ (รองรับคืนบางส่วน)'
      subtitle={eq ? `${eq.name} (${eq.id}) — หน่วย: ${eq.unit}` : ''}
      onClose={hub.closeDialog}
      onSubmit={submit}
      submitText='ยืนยันการคืน'
      submitDisabled={!loan}
      busy={busy}
      error={error}
    >
      <Select
        label='เลือกรายการยืมที่ค้างคืน'
        required
        value={f.loanId}
        onChange={v => {
          const next = loans.find(l => l.id === v)

          set({ loanId: v, quantity: next ? String(next.outstandingQuantity) : f.quantity })
        }}
        options={loans.map(l => ({
          value: l.id,
          label: `${l.name} • ค้างคืน ${fmtNum(l.outstandingQuantity)}/${fmtNum(l.borrowedQuantity)} ${eq?.unit || ''} • ยืม ${l.date}`
        }))}
      />
      <Grid2>
        <Text
          label='จำนวนที่คืน'
          required
          type='number'
          min={minFor(eq)}
          step={stepFor(eq)}
          max={loan ? loan.outstandingQuantity : null}
          value={f.quantity}
          onChange={v => set({ quantity: v })}
          helperText={loan ? `ค้างคืน ${fmtNum(loan.outstandingQuantity)} ${eq?.unit || ''}` : undefined}
        />
        <Select
          label='สภาพหลังคืน'
          required
          value={f.condition}
          onChange={v => set({ condition: v })}
          options={[
            { value: 'พร้อมใช้งาน', label: 'พร้อมใช้งาน (เพิ่มยอดพร้อมใช้)' },
            { value: 'ชำรุด', label: 'ชำรุด (แยกเข้ากลุ่มชำรุด ไม่เพิ่มยอดพร้อมใช้)' },
            { value: 'สูญหาย', label: 'สูญหาย (บันทึกสูญหาย)' }
          ]}
        />
      </Grid2>
      <Text label='หมายเหตุการคืน' maxLength={200} value={f.note} onChange={v => set({ note: v })} />
    </FormDialog>
  )
}
