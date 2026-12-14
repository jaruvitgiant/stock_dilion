'use client'

import { useState } from 'react'

import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import Typography from '@mui/material/Typography'

import FormDialog, { useSubmit } from '@components/ui/FormDialog'
import { Text } from './fields'
import { useHub } from '@/store/HubProvider'

/** Confirmation for actions that are hard to undo (FR-10-08). Can require a reason for the audit log. */
export const ConfirmDialog = () => {
  const { confirm } = useHub()
  const [reason, setReason] = useState('')
  const [missing, setMissing] = useState(false)

  if (!confirm) return null

  const answer = (ok: boolean) => {
    if (ok && confirm.requireReason && !reason.trim()) return setMissing(true)
    confirm.resolve(ok ? { confirmed: true, reason: reason.trim() } : null)
  }

  return (
    <Dialog open maxWidth='xs' fullWidth onClose={() => answer(false)} closeAfterTransition={false}>
      <form
        onSubmit={e => {
          e.preventDefault()
          e.stopPropagation()
          answer(true)
        }}
      >
        <DialogTitle>{confirm.title}</DialogTitle>
        <DialogContent className='flex flex-col gap-4'>
          <Typography>{confirm.message}</Typography>
          {confirm.requireReason && (
            <Text
              label='เหตุผล'
              required
              autoFocus
              maxLength={250}
              placeholder='กรุณาระบุเหตุผล'
              value={reason}
              onChange={v => {
                setReason(v)
                setMissing(false)
              }}
              error={missing}
              helperText={missing ? 'กรุณาระบุเหตุผลก่อนยืนยัน' : 'เหตุผลจะถูกบันทึกใน Audit Log'}
            />
          )}
        </DialogContent>
        <DialogActions>
          <Button variant='tonal' color='secondary' onClick={() => answer(false)}>
            ยกเลิก
          </Button>
          <Button type='submit' variant='contained' color={confirm.danger ? 'error' : 'primary'} autoFocus={!confirm.requireReason}>
            {confirm.okText}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}

type ImportRow = Record<string, string | number>

export const ImportDialog = () => {
  const hub = useHub()
  const { busy, error, setError, run } = useSubmit()
  const [rows, setRows] = useState<ImportRow[]>([])
  const [fileName, setFileName] = useState('')

  const parse = async (file?: File) => {
    if (!file) return
    setError('')
    setFileName(file.name)

    const lines = (await file.text())
      .replace(/^﻿/, '')
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(Boolean)

    if (lines.length < 2) {
      setRows([])

      return setError('ไฟล์ CSV ต้องมีแถวหัวตาราง และอย่างน้อย 1 แถวข้อมูล')
    }

    setRows(
      lines.slice(1).map(line => {
        const cols = line.split(',').map(c => c.replace(/^"|"$/g, '').trim())

        return {
          name: cols[0] || '',
          type: cols[1] || 'อื่น ๆ',
          trackingType: cols[2] || 'Borrowable',
          unit: cols[3] || 'ชิ้น',
          quantity: Number(cols[4] || 1),
          unitPrice: Number(cols[5] || 0),
          minimumStock: Number(cols[6] || 0),
          brand: cols[7] || '',
          model: cols[8] || '',
          description: cols[9] || ''
        }
      })
    )
  }

  const submit = () =>
    run(async () => {
      const res = await hub.mutate('post', 'api/equipment/import', { rows })

      if (!res.ok) throw new Error('พบข้อผิดพลาดก่อนนำเข้า (ยังไม่มีรายการใดถูกบันทึก):\n' + res.errors.join('\n'))
      hub.closeDialog()
      hub.notify(`นำเข้าอุปกรณ์สำเร็จ ${res.imported} รายการ`)
    })

  return (
    <FormDialog
      title='นำเข้าอุปกรณ์จาก CSV'
      subtitle='ไฟล์ .csv เข้ารหัส UTF-8 แถวแรกเป็นหัวตาราง'
      onClose={hub.closeDialog}
      onSubmit={submit}
      submitText='ยืนยันนำเข้า'
      submitDisabled={!rows.length}
      busy={busy}
      error={error}
    >
      <Alert severity='info' icon={<i className='tabler-info-circle' />}>
        ลำดับคอลัมน์: <code>Name, Category, TrackingType, Unit, Quantity, UnitPrice, MinimumStock, Brand, Model, Description</code>
        <br />
        TrackingType ใช้ค่า Borrowable / Consumable / Asset
      </Alert>
      <div className='flex flex-wrap items-center gap-3'>
        <Button variant='tonal' component='label' startIcon={<i className='tabler-upload' />}>
          เลือกไฟล์ CSV
          <input type='file' accept='.csv,text/csv' hidden onChange={e => parse(e.target.files?.[0])} />
        </Button>
        <Typography variant='body2'>{fileName || 'ยังไม่ได้เลือกไฟล์'}</Typography>
      </div>
      {rows.length > 0 && (
        <Alert severity='success' icon={<i className='tabler-circle-check' />}>
          {`พบ ${rows.length} รายการพร้อมนำเข้า (ตัวอย่าง: ${rows.slice(0, 3).map(r => r.name).join(', ')})`}
        </Alert>
      )}
    </FormDialog>
  )
}
