import type { ThemeColor } from '@core/types'
import type { Equipment } from './types'

export const uuid = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : 'req-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10)

export const fmtNum = (n: unknown) => Number(n || 0).toLocaleString('th-TH', { maximumFractionDigits: 3 })

export const fmtMoney = (n: unknown) =>
  Number(n || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ฿'

/** Status label -> chip colour. One mapping for the whole app so a status always looks the same. */
export const statusColor = (label: string): ThemeColor => {
  if (['พร้อมใช้งาน', 'พร้อมให้ยืม', 'พร้อมใช้', 'ปกติ', 'APPROVED', 'MATCHED'].includes(label)) return 'success'
  if (['กำลังถูกยืม', 'กำลังยืม', 'ยืมอยู่', 'ใกล้หมด', 'ส่งซ่อม', 'PENDING'].includes(label)) return 'warning'
  if (['หมดคลัง', 'เกินกำหนดคืน', 'ชำรุด', 'สูญหาย', 'REJECTED'].includes(label)) return 'error'
  if (label === 'กำลังใช้งาน') return 'info'

  return 'secondary'
}

export const TRACKING_LABEL: Record<string, string> = {
  Borrowable: 'อุปกรณ์ยืม-คืน',
  Consumable: 'วัสดุสิ้นเปลือง',
  Asset: 'ครุภัณฑ์ประจำโครงการ'
}

export const BUCKET_TEXT: Record<string, string> = {
  AVAILABLE: 'พร้อมใช้งาน',
  DAMAGED: 'ชำรุด',
  REPAIR: 'ส่งซ่อม',
  LOST: 'สูญหาย',
  RETIRED: 'ยกเลิกการใช้งาน',
  DISPOSE: 'ตัดจำหน่ายออกจากบัญชี'
}

export const imgUrl = (e?: Pick<Equipment, 'imageSrc'> | null) => {
  const src = (e && e.imageSrc) || ''

  if (!src) return ''
  if (src.startsWith('/')) return src

  return /^https:\/\//i.test(src) ? src : ''
}

// Whole-number units: min 1 / step 1. (min 0.001 with step 1 would make the browser reject every
// integer, because valid values are counted from `min`.)
export const stepFor = (eq?: Equipment | null) => (eq && eq.unitDecimals > 0 ? 'any' : '1')
export const minFor = (eq?: Equipment | null) => (eq && eq.unitDecimals > 0 ? '0.001' : '1')

export const has = (v: unknown, needle: string) => String(v || '').toLowerCase().includes(needle)

export function downloadCsv(filename: string, headers: string[], rows: unknown[][]) {
  const esc = (v: unknown) => {
    let s = String(v === undefined || v === null ? '' : v)

    // neutralise spreadsheet formulas in exported text
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s

    return '"' + s.replace(/"/g, '""') + '"'
  }

  const lines = [headers.map(esc).join(','), ...rows.map(r => r.map(esc).join(','))]
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')

  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export async function compressImage(file: File): Promise<string> {
  const url = URL.createObjectURL(file)

  try {
    const img = new Image()

    img.src = url
    await img.decode()
    const canvas = document.createElement('canvas')
    let scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight))

    for (let i = 0; i < 12; i++) {
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
      const ctx = canvas.getContext('2d')!

      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      const src = canvas.toDataURL('image/jpeg', 0.82)

      if (src.length < 2600000 && src.startsWith('data:image/jpeg;')) return src
      scale *= 0.7
    }

    throw new Error('too large')
  } catch {
    throw new Error('เปิดรูปภาพไม่ได้ กรุณาเลือกไฟล์ JPG/PNG/WebP')
  } finally {
    URL.revokeObjectURL(url)
  }
}
