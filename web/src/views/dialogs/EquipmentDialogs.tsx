'use client'

import { useRef, useState } from 'react'

import Button from '@mui/material/Button'
import Checkbox from '@mui/material/Checkbox'
import FormControlLabel from '@mui/material/FormControlLabel'
import Typography from '@mui/material/Typography'

import FormDialog, { useSubmit } from '@components/ui/FormDialog'
import StatusChip from '@components/ui/StatusChip'
import { Grid2, Select, Text } from './fields'
import { useHub } from '@/store/HubProvider'
import { TRACKING_LABEL, compressImage, fmtMoney, fmtNum, imgUrl, uuid } from '@/lib/format'

export const DetailDialog = ({ id }: { id: string }) => {
  const hub = useHub()
  const e = hub.byId(id)
  const { permissions: perm } = hub
  const [imgOk, setImgOk] = useState(true)
  const { busy, error, run } = useSubmit()

  if (!e) return null

  const fields: [string, string][] = [
    ['พร้อมใช้งาน', `${fmtNum(e.available)} ${e.unit}`],
    ['กำลังถูกยืม', `${fmtNum(e.borrowed)} ${e.unit}`],
    ['ประจำโครงการ', `${fmtNum(e.inUse)} ${e.unit}`],
    ['รวมตามบัญชี', `${fmtNum(e.totalBook)} ${e.unit}`],
    ['ชำรุด / ซ่อม / สูญหาย', `${fmtNum(e.damaged)} / ${fmtNum(e.repair)} / ${fmtNum(e.lost)}`],
    ['เกณฑ์ใกล้หมด', `${fmtNum(e.minimumStock)} ${e.unit}`],
    ['ราคาต่อหน่วย', fmtMoney(e.unitPrice)],
    ['มูลค่าคลัง / ทรัพย์สิน', fmtMoney(e.stockValue) + ' / ' + fmtMoney(e.totalValue)],
    ['ยี่ห้อ / รุ่น', [e.brand, e.model].filter(Boolean).join(' / ') || '–'],
    ['สถานที่จัดเก็บ', e.locationName || '–'],
    ['รายละเอียด', e.description || '–'],
    ['ข้อมูลจำเพาะ', e.specification || '–'],
    ['หมายเหตุ', e.note || '–']
  ]

  const consumable = e.trackingType === 'Consumable'

  const deactivate = async () => {
    const cfm = await hub.ask(
      'ยืนยันยกเลิกการใช้งานอุปกรณ์',
      `รายการ ${e.name} (${e.id}) จะถูกซ่อนจากการจ่าย แต่ยังเก็บประวัติและรหัสเดิมไว้`,
      { requireReason: true, okText: 'ยืนยันยกเลิกใช้งาน' }
    )

    if (!cfm) return
    await run(async () => {
      await hub.mutate('post', `api/equipment/${encodeURIComponent(e.id)}/deactivate`, { reason: cfm.reason, version: e.version })
      hub.closeDialog()
      hub.notify('ยกเลิกการใช้งานเรียบร้อย')
    })
  }

  return (
    <FormDialog
      title={e.name}
      subtitle={`${e.id} • ${e.categoryName} • ${TRACKING_LABEL[e.trackingType] || e.trackingType} • อัปเดตล่าสุด ${e.updatedAt || '-'}`}
      onClose={hub.closeDialog}
      maxWidth='md'
      busy={busy}
      error={error}
      extraActions={
        <div className='flex flex-wrap gap-2 grow'>
          {e.isActive && consumable && (
            <Button variant='contained' disabled={e.available <= 0} onClick={() => hub.openStock('issue', e)}>
              เบิกวัสดุ
            </Button>
          )}
          {e.isActive && consumable && perm.canReceiveStock && (
            <Button variant='tonal' color='success' onClick={() => hub.openStock('receive', e)}>
              รับเข้าคลัง
            </Button>
          )}
          {e.isActive && !consumable && e.allowBorrow && (
            <Button variant='contained' disabled={e.available <= 0} onClick={() => hub.openBorrow(e)}>
              ยืมอุปกรณ์
            </Button>
          )}
          {e.isActive && !consumable && e.allowBorrow && e.borrowed > 0 && (
            <Button variant='tonal' onClick={() => hub.openReturn(e)}>
              คืนอุปกรณ์
            </Button>
          )}
          {e.isActive && (consumable ? perm.canIssue : perm.canManageProjects) && (
            <Button variant='tonal' color='info' disabled={e.available <= 0} onClick={() => hub.openProjectUse(e)}>
              เบิกไปใช้ในโครงการ
            </Button>
          )}
          {e.isActive && perm.canManageEquipment && (
            <Button variant='tonal' color='secondary' onClick={() => hub.openDialog({ type: 'eq', id: e.id })}>
              แก้ไขข้อมูล
            </Button>
          )}
          <Button variant='tonal' color='secondary' onClick={() => hub.showQR('equipment', e.id, e.name)}>
            QR อุปกรณ์
          </Button>
          {e.isActive && perm.canDisposeOrDelete && (
            <Button variant='tonal' color='error' onClick={deactivate}>
              ยกเลิกใช้งาน
            </Button>
          )}
        </div>
      }
    >
      <div className='flex flex-wrap gap-2'>
        {e.statusBadges.map(b => (
          <StatusChip key={b} label={b} />
        ))}
      </div>
      {imgUrl(e) && imgOk && (
        <div className='flex justify-center rounded border overflow-hidden bg-actionHover'>
          <img
            src={imgUrl(e)}
            alt={`รูป ${e.name}`}
            referrerPolicy='no-referrer'
            className='max-bs-[280px] max-is-full object-contain'
            onError={() => setImgOk(false)}
          />
        </div>
      )}
      <dl className='grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3'>
        {fields.map(([k, v]) => (
          <div key={k} className='flex flex-col'>
            <Typography component='dt' variant='body2'>
              {k}
            </Typography>
            <Typography component='dd' color='text.primary' className='font-medium break-words'>
              {v}
            </Typography>
          </div>
        ))}
      </dl>
      {e.loans.length > 0 && (
        <div>
          <Typography variant='h6'>ผู้ถือครอง / กำลังยืมปัจจุบัน</Typography>
          <ul className='list-disc pis-5 mbs-1'>
            {e.loans.map(l => (
              <li key={l.id}>
                {`${l.name} — ค้างคืน ${fmtNum(l.outstandingQuantity)} ${e.unit} (ยืม ${l.date}${l.dueDate ? ', กำหนดคืน ' + l.dueDate : ''})`}
                {l.isOverdue && <span className='text-error font-medium'> เกินกำหนด</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {e.assignments.length > 0 && (
        <div>
          <Typography variant='h6'>ประจำโครงการปัจจุบัน</Typography>
          <ul className='list-disc pis-5 mbs-1'>
            {e.assignments.map(a => (
              <li key={a.assignmentId}>{`${a.projectName} — ${fmtNum(a.remainingQuantity)} ${e.unit} (ผู้รับผิดชอบ: ${a.responsiblePerson})`}</li>
            ))}
          </ul>
        </div>
      )}
      {e.assets.length > 0 && (
        <div>
          <Typography variant='h6'>{`Serial Numbers (${e.assets.length})`}</Typography>
          <Typography variant='body2'>
            {e.assets.map(a => `${a.assetId}: ${a.serialNumber || '-'} (${a.condition})`).join(' | ')}
          </Typography>
        </div>
      )}
    </FormDialog>
  )
}

export const EquipmentDialog = ({ id }: { id?: string }) => {
  const hub = useHub()
  const md = hub.masterData
  const item = id ? hub.byId(id) : null
  const { busy, error, setError, run } = useSubmit()
  const cameraRef = useRef<HTMLInputElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const photoVersion = useRef(0)
  const [photo, setPhoto] = useState<{ file: File | null; preview: string }>({ file: null, preview: '' })

  const [f, setF] = useState(() => ({
    requestId: uuid(),
    name: item?.name || '',
    categoryId: item?.categoryId || hub.activeCategories[0]?.id || '',
    trackingType: item?.trackingType || 'Borrowable',
    allowBorrow: item ? !!item.allowBorrow : true,
    unit: item?.unit || (md.units.some(u => u.name === 'ชิ้น') ? 'ชิ้น' : md.units[0]?.name || 'ชิ้น'),
    quantity: '1',
    unitPrice: String(item?.unitPrice ?? 0),
    minimumStock: String(item?.minimumStock ?? 0),
    locationId: item ? item.locationId || '' : hub.activeLocations[0]?.id || '',
    brand: item?.brand || '',
    model: item?.model || '',
    condition: item?.condition || 'พร้อมใช้งาน',
    description: item?.description || '',
    specification: item?.specification || '',
    serialNumber: '',
    note: item?.note || '',
    reason: ''
  }))

  const set = (patch: Partial<typeof f>) => setF(prev => ({ ...prev, ...patch }))

  const pickPhoto = async (file?: File) => {
    if (!file) return
    const version = ++photoVersion.current

    setPhoto({ file, preview: '' })
    setError('')

    try {
      const src = await compressImage(file)

      if (version === photoVersion.current) setPhoto({ file, preview: src })
    } catch (err: any) {
      if (version === photoVersion.current) {
        setPhoto({ file: null, preview: '' })
        setError(err.message)
      }
    }
  }

  const submit = async () => {
    if (item) {
      const cfm = await hub.ask('ยืนยันการแก้ไขข้อมูลอุปกรณ์', `บันทึกการแก้ไขรายการ ${f.name} (${item.id}) ใช่หรือไม่?`, {
        okText: 'ยืนยันแก้ไข',
        danger: false
      })

      if (!cfm) return
    }

    await run(async () => {
      const payload: Record<string, unknown> = {
        requestId: f.requestId,
        name: f.name.trim(),
        categoryId: f.categoryId,
        trackingType: f.trackingType,
        allowBorrow: f.trackingType === 'Consumable' ? false : !!f.allowBorrow,
        unit: f.unit,
        unitPrice: Number(f.unitPrice || 0),
        minimumStock: Number(f.minimumStock || 0),
        locationId: f.locationId,
        brand: f.brand.trim(),
        model: f.model.trim(),
        condition: f.condition,
        description: f.description.trim(),
        specification: f.specification.trim(),
        note: f.note.trim()
      }

      if (photo.file) payload.imageData = photo.preview || (await compressImage(photo.file))

      if (item) {
        payload.reason = f.reason.trim()
        payload.version = item.version
        await hub.mutate('put', `api/equipment/${encodeURIComponent(item.id)}`, payload)
        hub.notify('แก้ไขข้อมูลอุปกรณ์สำเร็จ')
      } else {
        payload.quantity = Number(f.quantity)
        payload.serialNumber = f.serialNumber.trim()
        await hub.mutate('post', 'api/equipment', payload)
        hub.notify('เพิ่มอุปกรณ์ใหม่สำเร็จ')
      }

      hub.closeDialog()
    })
  }

  return (
    <FormDialog
      title={item ? 'แก้ไขข้อมูลอุปกรณ์: ' + item.id : 'เพิ่มอุปกรณ์ / วัสดุใหม่'}
      subtitle={
        item
          ? 'รหัส ID และประวัติเดิมจะไม่เปลี่ยนแปลง (การแก้ข้อมูลหลักไม่เปลี่ยนยอดสต็อก)'
          : 'ระบบสร้างรหัสอัตโนมัติและบันทึกยอดเริ่มต้นเข้าสมุดบัญชีธุรกรรม'
      }
      onClose={hub.closeDialog}
      onSubmit={submit}
      submitText={item ? 'บันทึกการแก้ไข' : 'บันทึกอุปกรณ์ใหม่'}
      maxWidth='md'
      busy={busy}
      error={error}
    >
      <Grid2>
        <Text label='ชื่ออุปกรณ์/วัสดุ' required autoFocus maxLength={150} value={f.name} onChange={v => set({ name: v })} />
        <Select
          label='หมวดหมู่'
          required
          value={f.categoryId}
          onChange={v => set({ categoryId: v })}
          options={hub.activeCategories.map(c => ({ value: c.id, label: c.name }))}
        />
        <Select
          label='ประเภทการติดตาม'
          required
          value={f.trackingType}
          onChange={v => set({ trackingType: v as any, ...(v === 'Consumable' ? { allowBorrow: false } : {}) })}
          options={[
            { value: 'Borrowable', label: 'อุปกรณ์ยืม-คืน (Borrowable)' },
            { value: 'Consumable', label: 'วัสดุสิ้นเปลือง (Consumable)' },
            { value: 'Asset', label: 'ครุภัณฑ์ประจำโครงการ (Asset)' }
          ]}
        />
        <Select
          label='หน่วยนับ'
          required
          value={f.unit}
          onChange={v => set({ unit: v })}
          options={md.units.map(u => ({ value: u.name, label: u.name + (u.decimals > 0 ? ` (ทศนิยม ${u.decimals} ตำแหน่ง)` : '') }))}
        />
        {!item && (
          <Text
            label='จำนวนเริ่มต้น'
            required
            type='number'
            min='0'
            step='any'
            value={f.quantity}
            onChange={v => set({ quantity: v })}
            helperText='หลังบันทึกแล้ว การปรับยอดต้องทำผ่านรับเข้า/เบิก/ปรับยอด'
          />
        )}
        <Text label='ราคาต่อหน่วย (บาท)' type='number' min='0' step='0.01' value={f.unitPrice} onChange={v => set({ unitPrice: v })} />
        <Text label='เกณฑ์แจ้งเตือนใกล้หมด' type='number' min='0' step='any' value={f.minimumStock} onChange={v => set({ minimumStock: v })} />
        <Select
          label='สถานที่จัดเก็บ'
          value={f.locationId}
          onChange={v => set({ locationId: v })}
          emptyLabel='– ไม่ระบุ –'
          options={hub.activeLocations.map(l => ({ value: l.id, label: l.name }))}
        />
        <Text label='ยี่ห้อ (Brand)' maxLength={100} value={f.brand} onChange={v => set({ brand: v })} />
        <Text label='รุ่น (Model)' maxLength={100} value={f.model} onChange={v => set({ model: v })} />
        <Select
          label='สภาพอุปกรณ์'
          value={f.condition}
          onChange={v => set({ condition: v })}
          options={[...new Set([...md.conditions, f.condition])].map(c => ({ value: c, label: c }))}
        />
        {f.trackingType !== 'Consumable' && (
          <FormControlLabel
            className='sm:mbs-5'
            control={<Checkbox checked={f.allowBorrow} onChange={e => set({ allowBorrow: e.target.checked })} />}
            label='อนุญาตให้ยืม-คืนได้'
          />
        )}
      </Grid2>
      <Text label='รายละเอียด (Description)' multiline rows={2} maxLength={500} value={f.description} onChange={v => set({ description: v })} />
      <Text label='ข้อมูลจำเพาะ (Specification)' multiline rows={2} maxLength={500} value={f.specification} onChange={v => set({ specification: v })} />
      {!item && (
        <Text
          label='Serial Number (ไม่บังคับ)'
          multiline
          rows={2}
          placeholder='เช่น SN-001, SN-002'
          helperText='ใส่หลายรายการคั่นด้วยจุลภาคหรือขึ้นบรรทัดใหม่'
          value={f.serialNumber}
          onChange={v => set({ serialNumber: v })}
        />
      )}
      <Text label='หมายเหตุ' maxLength={300} value={f.note} onChange={v => set({ note: v })} />
      {item && (
        <Text
          label='เหตุผลการแก้ไข (บันทึกใน Audit Log)'
          maxLength={200}
          placeholder='ระบุเหตุผลการแก้ไขข้อมูล'
          value={f.reason}
          onChange={v => set({ reason: v })}
        />
      )}
      <div>
        <Typography variant='body2' color='text.primary' className='mbe-1'>
          รูปภาพอุปกรณ์ (ไม่บังคับ)
        </Typography>
        <div className='flex flex-wrap items-center gap-2'>
          <Button variant='tonal' size='small' startIcon={<i className='tabler-camera' />} onClick={() => cameraRef.current?.click()}>
            ถ่ายรูป
          </Button>
          <Button variant='tonal' color='secondary' size='small' startIcon={<i className='tabler-photo' />} onClick={() => fileRef.current?.click()}>
            เลือกรูป
          </Button>
          <Typography variant='caption'>รองรับ JPG / PNG / WebP — ระบบย่อรูปให้อัตโนมัติ (ด้านยาวไม่เกิน 1600 พิกเซล)</Typography>
        </div>
        <input ref={cameraRef} type='file' accept='image/*' capture='environment' hidden onChange={e => pickPhoto(e.target.files?.[0])} />
        <input ref={fileRef} type='file' accept='image/*' hidden onChange={e => pickPhoto(e.target.files?.[0])} />
        {photo.preview && (
          <div className='flex justify-center rounded border overflow-hidden mbs-3 bg-actionHover'>
            <img src={photo.preview} alt='ตัวอย่างรูป' className='max-bs-[220px] object-contain' />
          </div>
        )}
      </div>
    </FormDialog>
  )
}
