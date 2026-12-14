'use client'

import { useState } from 'react'

import FormDialog, { useSubmit } from '@components/ui/FormDialog'
import EquipmentSelect from '@components/ui/EquipmentSelect'
import { Grid2, Select, Text, num } from './fields'
import { useHub } from '@/store/HubProvider'
import { fmtNum, minFor, stepFor, uuid } from '@/lib/format'

export const ProjectDialog = () => {
  const hub = useHub()
  const { busy, error, run } = useSubmit()
  const [f, setF] = useState({ name: '', responsiblePerson: '', locationId: '', note: '' })
  const set = (patch: Partial<typeof f>) => setF(prev => ({ ...prev, ...patch }))

  const submit = () =>
    run(async () => {
      await hub.mutate('post', 'api/master-data', { kind: 'project', ...f, name: f.name.trim() })
      hub.closeDialog()
      hub.notify('เพิ่มโครงการสำเร็จ')
    })

  return (
    <FormDialog title='เพิ่มโครงการใหม่' onClose={hub.closeDialog} onSubmit={submit} submitText='บันทึกโครงการ' busy={busy} error={error}>
      <Text label='ชื่อโครงการ' required autoFocus maxLength={150} value={f.name} onChange={v => set({ name: v })} />
      <Grid2>
        <Text label='ผู้รับผิดชอบโครงการ' maxLength={120} value={f.responsiblePerson} onChange={v => set({ responsiblePerson: v })} />
        <Select
          label='สถานที่ติดตั้งหลัก'
          value={f.locationId}
          onChange={v => set({ locationId: v })}
          emptyLabel='– ไม่ระบุ –'
          options={hub.activeLocations.map(l => ({ value: l.id, label: l.name }))}
        />
      </Grid2>
      <Text label='หมายเหตุ' maxLength={200} value={f.note} onChange={v => set({ note: v })} />
    </FormDialog>
  )
}

export const AssignDialog = () => {
  const hub = useHub()
  const list = hub.assignables
  const { busy, error, run } = useSubmit()

  const [f, setF] = useState(() => ({
    requestId: uuid(),
    projectId: hub.masterData.projects[0]?.id || '',
    equipmentId: list[0]?.id || '',
    quantity: '1',
    responsiblePerson: '',
    locationId: '',
    assetId: '',
    note: ''
  }))

  const set = (patch: Partial<typeof f>) => setF(prev => ({ ...prev, ...patch }))
  const eq = hub.byId(f.equipmentId)

  const submit = () =>
    run(async () => {
      await hub.mutate('post', 'api/projects/assign', {
        ...f,
        quantity: num(f.quantity),
        responsiblePerson: f.responsiblePerson.trim()
      })
      hub.closeDialog()
      hub.notify('จัดสรรอุปกรณ์ให้โครงการสำเร็จ')
    })

  return (
    <FormDialog
      title='จัดสรรอุปกรณ์ประจำโครงการ'
      onClose={hub.closeDialog}
      onSubmit={submit}
      submitText='ยืนยันการจัดสรร'
      busy={busy}
      error={error}
    >
      <Select
        label='โครงการ'
        required
        value={f.projectId}
        onChange={v => set({ projectId: v })}
        options={hub.masterData.projects.map(p => ({ value: p.id, label: p.name }))}
      />
      <EquipmentSelect
        label='อุปกรณ์/ครุภัณฑ์'
        options={list}
        value={f.equipmentId}
        onChange={id => set({ equipmentId: id, assetId: '' })}
        optionLabel={e => `${e.name} (${e.id}) — พร้อมใช้ ${fmtNum(e.available)} ${e.unit}`}
      />
      <Grid2>
        <Text
          label='จำนวน'
          required
          type='number'
          min={minFor(eq)}
          step={stepFor(eq)}
          max={eq ? eq.available : null}
          value={f.quantity}
          onChange={v => set({ quantity: v })}
        />
        <Text label='ผู้รับผิดชอบ' required maxLength={120} value={f.responsiblePerson} onChange={v => set({ responsiblePerson: v })} />
        <Select
          label='สถานที่ติดตั้ง'
          value={f.locationId}
          onChange={v => set({ locationId: v })}
          emptyLabel='– ตามสถานที่โครงการ –'
          options={hub.activeLocations.map(l => ({ value: l.id, label: l.name }))}
        />
        <Select
          label='Serial Number (ถ้ามี)'
          value={f.assetId}
          onChange={v => set({ assetId: v })}
          emptyLabel='– ไม่ระบุรายชิ้น –'
          options={(eq ? eq.assets : []).map(a => ({ value: a.assetId, label: `${a.assetId} (${a.serialNumber || '-'})` }))}
        />
      </Grid2>
      <Text label='หมายเหตุ' maxLength={200} value={f.note} onChange={v => set({ note: v })} />
    </FormDialog>
  )
}

export const ProjActionDialog = (props: { mode: 'return' | 'transfer'; eqId: string; assignmentId: string }) => {
  const hub = useHub()
  const { mode } = props
  const eq = hub.byId(props.eqId)
  const a = eq?.assignments.find(x => x.assignmentId === props.assignmentId)
  const locs = hub.activeLocations
  const { busy, error, run } = useSubmit()

  // Values captured when the dialog opens: the assignment disappears from state once it is fully returned
  const [init] = useState(() => {
    const preferred = mode === 'return' ? eq?.locationId : a?.locationId

    return {
      requestId: uuid(),
      summary: eq && a ? `${eq.name} (${a.projectName}) • คงค้าง ${fmtNum(a.remainingQuantity)} ${eq.unit}` : '',
      projectId: a?.projectId || '',
      fromLocationId: a?.locationId || '',
      remaining: a?.remainingQuantity || 0,
      toLocationId: locs.some(l => l.id === preferred) ? preferred || '' : locs[0]?.id || ''
    }
  })

  const [f, setF] = useState({ quantity: String(init.remaining), condition: 'พร้อมใช้งาน', toLocationId: init.toLocationId, note: '' })
  const set = (patch: Partial<typeof f>) => setF(prev => ({ ...prev, ...patch }))

  const submit = () =>
    run(async () => {
      if (mode === 'return') {
        await hub.mutate('post', 'api/projects/return', {
          requestId: init.requestId,
          assignmentId: props.assignmentId,
          quantity: num(f.quantity),
          condition: f.condition,
          toLocationId: f.toLocationId,
          note: f.note
        })
        hub.notify('นำอุปกรณ์กลับเข้าคลังสำเร็จ')
      } else {
        await hub.mutate('post', 'api/transfers', {
          requestId: init.requestId,
          equipmentId: props.eqId,
          assignmentId: props.assignmentId,
          projectId: init.projectId,
          fromLocationId: init.fromLocationId,
          toLocationId: f.toLocationId,
          quantity: init.remaining,
          note: f.note
        })
        hub.notify('เคลื่อนย้ายสถานที่สำเร็จ')
      }

      hub.closeDialog()
    })

  return (
    <FormDialog
      title={mode === 'return' ? 'นำอุปกรณ์กลับเข้าคลัง' : 'เคลื่อนย้ายสถานที่ติดตั้ง'}
      subtitle={init.summary}
      onClose={hub.closeDialog}
      onSubmit={submit}
      submitText='ยืนยัน'
      busy={busy}
      error={error}
    >
      <Grid2>
        {mode === 'return' && (
          <Text
            label='จำนวน'
            required
            type='number'
            min='0.001'
            step='any'
            max={init.remaining}
            value={f.quantity}
            onChange={v => set({ quantity: v })}
          />
        )}
        {mode === 'return' && (
          <Select
            label='สภาพเมื่อนำกลับ'
            value={f.condition}
            onChange={v => set({ condition: v })}
            options={['พร้อมใช้งาน', 'ชำรุด', 'สูญหาย'].map(v => ({ value: v, label: v }))}
          />
        )}
        <Select
          label='สถานที่ปลายทาง'
          value={f.toLocationId}
          onChange={v => set({ toLocationId: v })}
          options={locs.map(l => ({ value: l.id, label: l.name }))}
        />
      </Grid2>
      <Text label='หมายเหตุ' maxLength={200} value={f.note} onChange={v => set({ note: v })} />
    </FormDialog>
  )
}

export const AssetDialog = () => {
  const hub = useHub()
  const list = hub.activeEquipment
  const { busy, error, run } = useSubmit()
  const [f, setF] = useState(() => ({ equipmentId: list[0]?.id || '', serialNumber: '', locationId: '', note: '' }))
  const set = (patch: Partial<typeof f>) => setF(prev => ({ ...prev, ...patch }))

  const submit = () =>
    run(async () => {
      await hub.mutate('post', 'api/assets', { ...f, serialNumber: f.serialNumber.trim() })
      hub.closeDialog()
      hub.notify('เพิ่ม Serial Number สำเร็จ')
    })

  return (
    <FormDialog
      title='เพิ่มทะเบียนครุภัณฑ์รายชิ้น (Serial Number)'
      onClose={hub.closeDialog}
      onSubmit={submit}
      busy={busy}
      error={error}
    >
      <EquipmentSelect
        label='เลือกอุปกรณ์'
        options={list}
        value={f.equipmentId}
        onChange={id => set({ equipmentId: id })}
        optionLabel={e => `${e.name} (${e.id})`}
      />
      <Grid2>
        <Text label='Serial Number' required maxLength={120} value={f.serialNumber} onChange={v => set({ serialNumber: v })} />
        <Select
          label='สถานที่'
          value={f.locationId}
          onChange={v => set({ locationId: v })}
          emptyLabel='– ไม่ระบุ –'
          options={hub.activeLocations.map(l => ({ value: l.id, label: l.name }))}
        />
      </Grid2>
      <Text label='หมายเหตุ' maxLength={200} value={f.note} onChange={v => set({ note: v })} />
    </FormDialog>
  )
}
