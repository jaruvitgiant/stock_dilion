'use client'

import { useState } from 'react'

import Alert from '@mui/material/Alert'

import FormDialog, { useSubmit } from '@components/ui/FormDialog'
import EquipmentSelect from '@components/ui/EquipmentSelect'
import { Grid2, Select, Text, num } from './fields'
import { useHub } from '@/store/HubProvider'
import { BUCKET_TEXT, fmtNum, minFor, stepFor, uuid } from '@/lib/format'

/** `forProject`: issuing for a project, so naming the project is required. */
export const StockDialog = ({ mode, preId, forProject }: { mode: 'issue' | 'receive'; preId?: string; forProject?: boolean }) => {
  const hub = useHub()
  const projects = hub.masterData.projects
  const issue = mode === 'issue'
  const list = issue ? hub.consumables.filter(e => e.available > 0) : hub.activeEquipment
  const { busy, error, run } = useSubmit()

  const [f, setF] = useState(() => ({
    requestId: uuid(),
    equipmentId: preId && list.some(e => e.id === preId) ? preId : list[0]?.id || '',
    quantity: '',
    personName: hub.defaultPerson(),
    projectId: forProject && projects.length === 1 ? projects[0].id : '',
    purpose: '',
    note: ''
  }))

  const set = (patch: Partial<typeof f>) => setF(prev => ({ ...prev, ...patch }))
  const eq = hub.byId(f.equipmentId)

  const submit = () =>
    run(async () => {
      await hub.mutate('post', issue ? 'api/stock/issue' : 'api/stock/receive', {
        ...f,
        personName: f.personName.trim(),
        quantity: num(f.quantity)
      })
      hub.closeDialog()
      hub.notify(forProject ? 'เบิกไปใช้ในโครงการสำเร็จ' : issue ? 'เบิกวัสดุสำเร็จ' : 'รับเข้าคลังสำเร็จ')
    })

  return (
    <FormDialog
      title={forProject ? 'เบิกไปใช้ในโครงการ' : issue ? 'เบิกวัสดุสิ้นเปลือง' : 'รับวัสดุ/อุปกรณ์เข้าคลัง'}
      subtitle={
        issue
          ? 'เบิกออกแล้วลดยอดคงเหลือทันที (รองรับทศนิยมสำหรับหน่วยวัด เช่น 2.5 เมตร)'
          : 'รับเข้าแล้วเพิ่มยอดพร้อมใช้งานในคลัง'
      }
      onClose={hub.closeDialog}
      onSubmit={submit}
      submitText={issue ? 'ยืนยันการเบิก' : 'ยืนยันรับเข้า'}
      busy={busy}
      error={error}
    >
      <EquipmentSelect
        label='เลือกรายการ'
        options={list}
        value={f.equipmentId}
        onChange={id => set({ equipmentId: id })}
        optionLabel={e => `${e.name} (${e.id}) — คงเหลือ ${fmtNum(e.available)} ${e.unit}`}
      />
      <Grid2>
        <Text
          label='จำนวน'
          required
          type='number'
          autoFocus={!!preId}
          min={minFor(eq)}
          step={stepFor(eq)}
          max={issue && eq ? eq.available : null}
          value={f.quantity}
          onChange={v => set({ quantity: v })}
          helperText={
            eq
              ? `หน่วย: ${eq.unit} (${eq.unitDecimals > 0 ? 'ทศนิยมสูงสุด ' + eq.unitDecimals + ' ตำแหน่ง' : 'จำนวนเต็มเท่านั้น'}) • คงเหลือ ${fmtNum(eq.available)}`
              : undefined
          }
        />
        <Text
          label={issue ? 'ชื่อผู้เบิก' : 'ผู้รับเข้า / ผู้ส่งมอบ'}
          required
          maxLength={120}
          value={f.personName}
          onChange={v => set({ personName: v })}
        />
        {issue && (
          <Select
            label={forProject ? 'โครงการ' : 'โครงการที่อ้างอิง (ไม่บังคับ)'}
            required={forProject}
            value={f.projectId}
            onChange={v => set({ projectId: v })}
            emptyLabel={!forProject ? '– ไม่ระบุโครงการ –' : f.projectId ? undefined : '– เลือกโครงการ –'}
            options={projects.map(p => ({ value: p.id, label: p.name }))}
          />
        )}
        <Text label='วัตถุประสงค์' maxLength={200} value={f.purpose} onChange={v => set({ purpose: v })} />
      </Grid2>
      <Text label='หมายเหตุ' maxLength={200} value={f.note} onChange={v => set({ note: v })} />
    </FormDialog>
  )
}

export const ConditionDialog = ({ preId }: { preId?: string }) => {
  const hub = useHub()
  const list = hub.activeEquipment
  const { busy, error, run } = useSubmit()

  const [f, setF] = useState(() => ({
    requestId: uuid(),
    equipmentId: preId || list[0]?.id || '',
    fromBucket: 'AVAILABLE',
    toBucket: 'DAMAGED',
    quantity: '1',
    reason: ''
  }))

  const set = (patch: Partial<typeof f>) => setF(prev => ({ ...prev, ...patch }))
  const opt = (keys: string[], extra: Record<string, string> = {}) => keys.map(k => ({ value: k, label: extra[k] || BUCKET_TEXT[k] }))

  const submit = async () => {
    const dispose = f.toBucket === 'DISPOSE'

    const cfm = await hub.ask(
      dispose ? 'ยืนยันการตัดจำหน่าย' : 'ยืนยันการเปลี่ยนสภาพอุปกรณ์',
      `เปลี่ยนสถานะจำนวน ${f.quantity} จาก ${BUCKET_TEXT[f.fromBucket]} → ${BUCKET_TEXT[f.toBucket]}`,
      { okText: 'ยืนยันดำเนินการ', danger: dispose }
    )

    if (!cfm) return
    await run(async () => {
      await hub.mutate('post', 'api/condition', {
        requestId: f.requestId,
        equipmentId: f.equipmentId,
        fromBucket: f.fromBucket,
        toBucket: dispose ? '' : f.toBucket,
        dispose,
        quantity: num(f.quantity),
        reason: f.reason.trim()
      })
      hub.closeDialog()
      hub.notify('บันทึกการเปลี่ยนสภาพสำเร็จ')
    })
  }

  return (
    <FormDialog
      title='เปลี่ยนสภาพอุปกรณ์ / ส่งซ่อม / ตัดจำหน่าย'
      onClose={hub.closeDialog}
      onSubmit={submit}
      submitText='ดำเนินการ'
      busy={busy}
      error={error}
    >
      <EquipmentSelect
        label='เลือกอุปกรณ์'
        options={list}
        value={f.equipmentId}
        onChange={id => set({ equipmentId: id })}
        optionLabel={e => `${e.name} (${e.id}) — ว่าง ${fmtNum(e.available)} | ชำรุด ${fmtNum(e.damaged)} | ซ่อม ${fmtNum(e.repair)}`}
      />
      <Grid2>
        <Select
          label='จากกลุ่มสถานะ'
          required
          value={f.fromBucket}
          onChange={v => set({ fromBucket: v })}
          options={opt(['AVAILABLE', 'DAMAGED', 'REPAIR', 'LOST', 'RETIRED'])}
        />
        <Select
          label='ไปยังกลุ่มสถานะ'
          required
          value={f.toBucket}
          onChange={v => set({ toBucket: v })}
          options={opt(['DAMAGED', 'REPAIR', 'AVAILABLE', 'LOST', 'RETIRED', 'DISPOSE'], {
            AVAILABLE: 'พร้อมใช้งาน (ซ่อมเสร็จ)',
            DISPOSE: 'ตัดจำหน่ายออกจากบัญชี (Admin)'
          })}
        />
        <Text label='จำนวน' required type='number' min='0.001' step='any' value={f.quantity} onChange={v => set({ quantity: v })} />
      </Grid2>
      <Text
        label='เหตุผล'
        required
        maxLength={250}
        placeholder='ระบุอาการชำรุด ใบส่งซ่อม หรือเหตุผล'
        value={f.reason}
        onChange={v => set({ reason: v })}
      />
    </FormDialog>
  )
}

export const StockTakeDialog = ({ mode, preId }: { mode: 'stockTake' | 'adjust'; preId?: string }) => {
  const hub = useHub()
  const list = hub.activeEquipment
  const adjust = mode === 'adjust'
  const { busy, error, run } = useSubmit()

  const [f, setF] = useState(() => ({
    requestId: uuid(),
    equipmentId: preId && list.some(e => e.id === preId) ? preId : list[0]?.id || '',
    counted: '',
    reason: ''
  }))

  const set = (patch: Partial<typeof f>) => setF(prev => ({ ...prev, ...patch }))
  const eq = hub.byId(f.equipmentId)
  const variance = eq && f.counted !== '' ? Math.round((Number(f.counted) - eq.available) * 1000) / 1000 : null

  const submit = async () => {
    if (adjust) {
      const cfm = await hub.ask('ยืนยันปรับยอดสต็อกโดยตรง', `ต้องการปรับยอดคงเหลือเป็น ${f.counted} ใช่หรือไม่?`, {
        okText: 'ยืนยันปรับยอด'
      })

      if (!cfm) return
    }

    await run(async () => {
      if (adjust) {
        await hub.mutate('post', 'api/stock/adjust', {
          requestId: f.requestId,
          equipmentId: f.equipmentId,
          newAvailable: Number(f.counted),
          reason: f.reason.trim()
        })
        hub.notify('ปรับยอดสต็อกสำเร็จ')
      } else {
        const res = await hub.mutate('post', 'api/stock-takes', {
          requestId: f.requestId,
          equipmentId: f.equipmentId,
          countedQty: Number(f.counted),
          reason: f.reason.trim()
        })

        hub.notify(`บันทึกตรวจนับ ${res.stockTakeId} สำเร็จ (ผลต่าง ${res.variance})`)
      }

      hub.closeDialog()
      hub.loadStockTakes()
    })
  }

  return (
    <FormDialog
      title={adjust ? 'ปรับยอดสต็อกโดยตรง (Admin)' : 'บันทึกการตรวจนับสต็อก (Stock Take)'}
      subtitle={
        adjust
          ? 'ระบบจะสร้างธุรกรรม ADJUST และบันทึก Audit Log ทันที'
          : 'หากพบผลต่าง รายการจะรอ Admin อนุมัติก่อนปรับยอดจริง'
      }
      onClose={hub.closeDialog}
      onSubmit={submit}
      submitText={adjust ? 'ปรับยอด' : 'บันทึกผลตรวจนับ'}
      submitColor={adjust ? 'error' : 'primary'}
      busy={busy}
      error={error}
    >
      <EquipmentSelect
        label='เลือกอุปกรณ์/วัสดุ'
        options={list}
        value={f.equipmentId}
        onChange={id => set({ equipmentId: id })}
        optionLabel={e => `${e.name} (${e.id}) — ระบบ ${fmtNum(e.available)} ${e.unit}`}
      />
      <Grid2>
        <Text
          label='ยอดพร้อมใช้ในระบบ'
          value={eq ? `${fmtNum(eq.available)} ${eq.unit}` : ''}
          onChange={() => {}}
          slotProps={{ htmlInput: { readOnly: true } } as any}
        />
        <Text
          label='จำนวนที่นับได้จริง'
          required
          type='number'
          autoFocus={!!preId}
          min='0'
          step={stepFor(eq)}
          value={f.counted}
          onChange={v => set({ counted: v })}
        />
      </Grid2>
      {variance !== null && eq && (
        <Alert severity={variance === 0 ? 'success' : 'warning'} icon={<i className={variance === 0 ? 'tabler-circle-check' : 'tabler-alert-triangle'} />}>
          {variance === 0
            ? 'ยอดตรงกับระบบ (ผลต่าง 0)'
            : `ผลต่าง: ${variance > 0 ? '+' : ''}${fmtNum(variance)} ${eq.unit}${adjust ? '' : ' — รายการจะรออนุมัติก่อนปรับยอด'}`}
        </Alert>
      )}
      <Text label='หมายเหตุ / เหตุผล' required maxLength={250} value={f.reason} onChange={v => set({ reason: v })} />
    </FormDialog>
  )
}
