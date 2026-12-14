'use client'

import { useMemo, useState } from 'react'

import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'
import CardHeader from '@mui/material/CardHeader'

import CustomAutocomplete from '@core/components/mui/Autocomplete'
import CustomTextField from '@core/components/mui/TextField'
import PageHeader from '@components/ui/PageHeader'
import { Select } from '@views/dialogs/fields'
import { useHub } from '@/store/HubProvider'

type Target = { value: string; label: string }

const QrPage = () => {
  const hub = useHub()
  const [kind, setKind] = useState('equipment')
  const [target, setTarget] = useState<Target | null>(null)

  const targets: Target[] = useMemo(() => {
    if (kind === 'equipment') return hub.activeEquipment.map(e => ({ value: e.id, label: `${e.id} — ${e.name}` }))
    if (kind === 'category') return hub.activeCategories.map(c => ({ value: c.name, label: c.name }))

    return hub.activeLocations.map(l => ({ value: l.id, label: `${l.id} — ${l.name}` }))
  }, [kind, hub.activeEquipment, hub.activeCategories, hub.activeLocations])

  return (
    <>
      <PageHeader title='QR Code' subtitle='สร้าง สแกน และพิมพ์ป้าย QR ของอุปกรณ์ หมวดหมู่ และสถานที่จัดเก็บ'>
        <Button variant='tonal' startIcon={<i className='tabler-scan' />} onClick={() => hub.openDialog({ type: 'scan' })}>
          สแกน QR Code
        </Button>
        <Button variant='contained' startIcon={<i className='tabler-printer' />} onClick={() => hub.openDialog({ type: 'batch' })}>
          พิมพ์ QR หลายรายการ (A4)
        </Button>
      </PageHeader>
      <div className='grid grid-cols-1 lg:grid-cols-2 gap-6'>
        <Card>
          <CardHeader title='สร้าง QR รายการเดียว' subheader='เลือกประเภท แล้วพิมพ์ชื่อหรือรหัสเพื่อค้นหารายการ' />
          <CardContent>
            <form
              className='flex flex-col gap-5'
              onSubmit={e => {
                e.preventDefault()
                if (!target) return hub.notify('กรุณาเลือกรายการ', 'warning')
                hub.showQR(kind, target.value, target.label)
              }}
            >
              <Select
                label='ประเภท QR'
                value={kind}
                onChange={v => {
                  setKind(v)
                  setTarget(null)
                }}
                options={[
                  { value: 'equipment', label: 'รายอุปกรณ์' },
                  { value: 'category', label: 'หมวดหมู่' },
                  { value: 'location', label: 'สถานที่จัดเก็บ' }
                ]}
              />
              <CustomAutocomplete
                fullWidth
                options={targets}
                value={target}
                onChange={(_, v) => setTarget(v)}
                getOptionKey={o => o.value}
                isOptionEqualToValue={(a, b) => a.value === b.value}
                noOptionsText='ไม่พบรายการที่ค้นหา'
                renderInput={params => <CustomTextField {...params} label='เลือกรายการ' placeholder='พิมพ์ชื่อหรือรหัสเพื่อค้นหา' />}
              />
              <div>
                <Button type='submit' variant='contained' startIcon={<i className='tabler-qrcode' />}>
                  สร้าง QR Code
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
        <Card>
          <CardHeader title='คำแนะนำการใช้งาน QR Code' />
          <CardContent>
            <ul className='list-disc pis-5 flex flex-col gap-2 text-textSecondary'>
              <li>
                รูปแบบลิงก์เหมือนเวอร์ชันเดิม (<code>?equipment=...</code>, <code>?category=...</code>) และรองรับ QR สถานที่จัดเก็บ (<code>?location=...</code>)
              </li>
              <li>ป้าย QR เดิมที่พิมพ์จากเวอร์ชัน Apps Script สแกนผ่านปุ่ม “สแกน QR” ในแอปนี้ได้โดยไม่ต้องพิมพ์ใหม่</li>
              <li>เมื่อสแกน QR อุปกรณ์ ระบบจะเปิดหน้ารายละเอียดล่าสุดพร้อมปุ่มทำรายการ ไม่บันทึกธุรกรรมโดยอัตโนมัติ</li>
              <li>พิมพ์ป้าย A4 ได้สูงสุด 500 ป้ายต่อรอบ เลือกขนาด 2 / 3 / 4 คอลัมน์ และบันทึกเป็น PDF ผ่านหน้าพิมพ์ของเบราว์เซอร์</li>
              <li>กล้องสดใช้ได้เมื่อเปิดระบบผ่าน HTTPS เท่านั้น หากเปิดผ่าน HTTP ให้ใช้ “ถ่ายรูป / เลือกรูป QR”</li>
            </ul>
          </CardContent>
        </Card>
      </div>
    </>
  )
}

export default QrPage
