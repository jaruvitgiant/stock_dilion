'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import Checkbox from '@mui/material/Checkbox'
import FormControlLabel from '@mui/material/FormControlLabel'
import Typography from '@mui/material/Typography'

import QRCode from 'qrcode'
import jsQR from 'jsqr'

import FormDialog from '@components/ui/FormDialog'
import { Grid2, Select, Text } from './fields'
import { useHub } from '@/store/HubProvider'

// QR as a PNG data URL with a white quiet zone, so it scans on dark screens and prints cleanly
const qrPng = (text: string, size: number) =>
  QRCode.toDataURL(text, { width: size, margin: 2, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } })

export const QrDialog = () => {
  const hub = useHub()
  const qr = hub.qr
  const [src, setSrc] = useState('')
  const [error, setError] = useState('')
  const link = qr ? hub.qrUrl(qr.kind, qr.value) : ''

  useEffect(() => {
    if (!link) return
    qrPng(link, 260)
      .then(setSrc)
      .catch(err => setError('สร้าง QR Code ไม่สำเร็จ: ' + err.message))
  }, [link])

  if (!qr) return null

  return (
    <FormDialog
      title={qr.title}
      subtitle='สแกนเพื่อเปิดหน้ารายการนี้ในระบบ'
      onClose={hub.closeQR}
      maxWidth='xs'
      error={error}
      extraActions={
        <Button variant='tonal' component='a' href={src} download='dilion-it-qr.png' disabled={!src} startIcon={<i className='tabler-download' />}>
          บันทึก PNG
        </Button>
      }
    >
      <div className='flex flex-col items-center gap-3'>
        {src ? (
          <img src={src} alt={`QR Code ของ ${qr.title}`} width={240} height={240} className='rounded border' />
        ) : (
          <div className='bs-[240px] is-[240px] rounded border' />
        )}
        <a href={link} target='_blank' rel='noopener' className='text-primary break-all text-center'>
          เปิดลิงก์โดยตรง
        </a>
      </div>
    </FormDialog>
  )
}

export const ScanDialog = () => {
  const hub = useHub()
  const [live, setLive] = useState(false)
  const [error, setError] = useState('')
  const videoRef = useRef<HTMLVideoElement>(null)
  const stream = useRef<MediaStream | null>(null)
  const raf = useRef(0)

  const stop = () => {
    if (raf.current) cancelAnimationFrame(raf.current)
    raf.current = 0
    stream.current?.getTracks().forEach(t => t.stop())
    stream.current = null
    setLive(false)
  }

  useEffect(() => stop, [])

  const found = (text: string) => {
    hub.closeDialog()
    hub.handleScannedText(text)
  }

  const start = async () => {
    setError('')

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('เบราว์เซอร์นี้ไม่รองรับกล้องสด หรือหน้าเว็บไม่ได้เปิดผ่าน HTTPS')
      }

      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })

      stream.current = s
      setLive(true)
      const video = videoRef.current!

      video.srcObject = s
      await video.play()
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!

      const tick = () => {
        if (!stream.current) return

        if (video.readyState === video.HAVE_ENOUGH_DATA && video.videoWidth) {
          canvas.width = video.videoWidth
          canvas.height = video.videoHeight
          ctx.drawImage(video, 0, 0)
          const data = ctx.getImageData(0, 0, canvas.width, canvas.height)
          const hit = jsQR(data.data, data.width, data.height)

          if (hit && hit.data) {
            stop()

            try {
              found(hit.data)
            } catch (err: any) {
              setError(err.message)
            }

            return
          }
        }

        raf.current = requestAnimationFrame(tick)
      }

      raf.current = requestAnimationFrame(tick)
    } catch (err: any) {
      stop()
      setError('ไม่สามารถเปิดกล้องสดได้: ' + err.message + ' — กรุณาใช้ปุ่ม "ถ่ายรูป / เลือกรูป" แทน')
    }
  }

  const fromFile = async (file?: File) => {
    setError('')
    if (!file) return
    const url = URL.createObjectURL(file)

    try {
      const img = new Image()

      img.src = url
      await img.decode()
      const c = document.createElement('canvas')
      const scale = Math.min(1, 2000 / Math.max(img.width, img.height))

      c.width = Math.round(img.width * scale)
      c.height = Math.round(img.height * scale)
      const ctx = c.getContext('2d')!

      ctx.drawImage(img, 0, 0, c.width, c.height)
      const d = ctx.getImageData(0, 0, c.width, c.height)
      const hit = jsQR(d.data, d.width, d.height)

      if (!hit) throw new Error('ไม่พบ QR Code ในรูปภาพ กรุณาถ่ายใหม่ให้ชัดเจน')
      found(hit.data)
    } catch (err: any) {
      setError(err.message)
    } finally {
      URL.revokeObjectURL(url)
    }
  }

  return (
    <FormDialog
      title='สแกน QR Code'
      subtitle='เปิดกล้องสด หรือถ่ายรูป/เลือกรูป QR — การสแกนจะเปิดหน้ารายการเท่านั้น ไม่บันทึกธุรกรรม'
      onClose={hub.closeDialog}
      error={error}
    >
      <div className='flex flex-wrap gap-3'>
        {!live ? (
          <Button variant='contained' startIcon={<i className='tabler-video' />} onClick={start}>
            เปิดกล้องสด
          </Button>
        ) : (
          <Button variant='tonal' color='secondary' startIcon={<i className='tabler-player-stop' />} onClick={stop}>
            ปิดกล้อง
          </Button>
        )}
        <Button variant='tonal' component='label' startIcon={<i className='tabler-camera' />}>
          ถ่ายรูป / เลือกรูป QR
          <input type='file' accept='image/*' capture='environment' hidden onChange={e => fromFile(e.target.files?.[0])} />
        </Button>
      </div>
      <video ref={videoRef} playsInline muted className={live ? 'is-full rounded border bg-black' : 'hidden'} />
      {!live && (
        <Typography variant='body2'>กล้องสดใช้ได้เมื่อเปิดระบบผ่าน HTTPS หรือ localhost เท่านั้น (ข้อกำหนดของเบราว์เซอร์)</Typography>
      )}
    </FormDialog>
  )
}

type BatchItem = { kind: string; value: string; title: string; sub: string }
type Label = { src: string; title: string; sub: string }

const SIZE: Record<string, { height: string; qr: string }> = {
  '2': { height: '80mm', qr: '48mm' },
  '3': { height: '60mm', qr: '35mm' },
  '4': { height: '48mm', qr: '28mm' }
}

export const BatchDialog = () => {
  const hub = useHub()
  const [kind, setKind] = useState('equipment')
  const [categoryId, setCategoryId] = useState('')
  const [size, setSize] = useState('3')
  const [copies, setCopies] = useState('1')
  const [search, setSearch] = useState('')
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set())
  const [preview, setPreview] = useState<Label[]>([])
  const [printing, setPrinting] = useState<Label[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const items = useMemo(() => {
    const out: BatchItem[] = []

    if (kind === 'equipment' || kind === 'all') {
      hub.activeEquipment
        .filter(e => !categoryId || e.categoryId === categoryId)
        .forEach(e => out.push({ kind: 'equipment', value: e.id, title: e.name, sub: e.id + ' • ' + e.categoryName }))
    }

    if (kind === 'category' || kind === 'all') {
      hub.activeCategories
        .filter(c => !categoryId || c.id === categoryId)
        .forEach(c => out.push({ kind: 'category', value: c.name, title: c.name, sub: 'หมวดหมู่' }))
    }

    if (kind === 'location' || kind === 'all') {
      hub.activeLocations.forEach(l => out.push({ kind: 'location', value: l.id, title: l.name, sub: 'สถานที่ • ' + l.id }))
    }

    return out
  }, [kind, categoryId, hub.activeEquipment, hub.activeCategories, hub.activeLocations])

  const keyOf = (i: BatchItem) => i.kind + ':' + i.value
  const selected = items.filter(i => !unchecked.has(keyOf(i)))
  const q = search.trim().toLowerCase()
  const shown = q ? items.filter(i => (i.title + ' ' + i.sub).toLowerCase().includes(q)) : items
  const reset = () => setPreview([])

  const build = async () => {
    const n = Number(copies)

    if (!selected.length) throw new Error('กรุณาเลือกอย่างน้อย 1 รายการ')
    if (!Number.isInteger(n) || n < 1 || n > 100) throw new Error('จำนวนป้ายต้องอยู่ระหว่าง 1–100')
    if (selected.length * n > 500) throw new Error('พิมพ์ได้สูงสุด 500 ป้ายต่อรอบ กรุณาแบ่งรอบ')
    const labels: Label[] = []

    for (const item of selected) {
      const label = { src: await qrPng(hub.qrUrl(item.kind, item.value), 400), title: item.title, sub: item.sub }

      for (let i = 0; i < n; i++) labels.push(label)
    }

    return labels
  }

  const run = async (print: boolean) => {
    setError('')
    setBusy(true)

    try {
      const labels = await build()

      setPreview(labels)
      if (print) setPrinting(labels)
    } catch (err: any) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  // Print once the label sheet is in the document and its images are decoded
  useEffect(() => {
    if (!printing) return
    let cancelled = false

    const go = async () => {
      await Promise.all([...document.querySelectorAll<HTMLImageElement>('#printArea img')].map(i => i.decode().catch(() => null)))
      if (cancelled) return
      window.print()
      setPrinting(null)
    }

    go()

    return () => {
      cancelled = true
    }
  }, [printing])

  return (
    <FormDialog
      title='พิมพ์ QR Code หลายรายการ (A4)'
      subtitle='เลือกอุปกรณ์ หมวดหมู่ หรือสถานที่จัดเก็บ สูงสุด 500 ป้ายต่อรอบ'
      onClose={hub.closeDialog}
      onSubmit={() => run(true)}
      submitText='พิมพ์ / บันทึก PDF'
      busy={busy}
      error={error}
      maxWidth='md'
      extraActions={
        <Button variant='tonal' disabled={busy} onClick={() => run(false)}>
          สร้างตัวอย่างป้าย
        </Button>
      }
    >
      <Grid2>
        <Select
          label='ประเภท QR'
          value={kind}
          onChange={v => {
            setKind(v)
            setUnchecked(new Set())
            reset()
          }}
          options={[
            { value: 'equipment', label: 'อุปกรณ์' },
            { value: 'category', label: 'หมวดหมู่' },
            { value: 'location', label: 'สถานที่จัดเก็บ' },
            { value: 'all', label: 'ทั้งหมด' }
          ]}
        />
        <Select
          label='กรองหมวดหมู่'
          value={categoryId}
          onChange={v => {
            setCategoryId(v)
            reset()
          }}
          emptyLabel='ทุกหมวดหมู่'
          options={hub.activeCategories.map(c => ({ value: c.id, label: c.name }))}
        />
        <Select
          label='ขนาดป้าย'
          value={size}
          onChange={setSize}
          options={[
            { value: '3', label: 'กลาง (3 คอลัมน์)' },
            { value: '2', label: 'ใหญ่ (2 คอลัมน์)' },
            { value: '4', label: 'เล็ก (4 คอลัมน์)' }
          ]}
        />
        <Text
          label='จำนวนป้ายต่อรายการ'
          type='number'
          min='1'
          max='100'
          step='1'
          value={copies}
          onChange={v => {
            setCopies(v)
            reset()
          }}
        />
      </Grid2>
      <div className='flex flex-wrap items-center gap-3'>
        <Text placeholder='ค้นหาในรายการ...' value={search} onChange={setSearch} className='grow max-is-[280px]' fullWidth={false} />
        <Button size='small' variant='tonal' color='secondary' onClick={() => { setUnchecked(new Set()); reset() }}>
          เลือกทั้งหมด
        </Button>
        <Button size='small' variant='tonal' color='secondary' onClick={() => { setUnchecked(new Set(items.map(keyOf))); reset() }}>
          ยกเลิกทั้งหมด
        </Button>
        <Typography variant='body2'>{`เลือก ${selected.length} รายการ (${selected.length * (Number(copies) || 1)} ป้าย)`}</Typography>
      </div>
      <div className='flex flex-col max-bs-[220px] overflow-y-auto rounded border pli-3'>
        {shown.length === 0 && <Typography className='plb-4 text-center'>ไม่พบรายการ</Typography>}
        {shown.map(item => (
          <FormControlLabel
            key={keyOf(item)}
            label={`${item.title} — ${item.sub}`}
            control={
              <Checkbox
                size='small'
                checked={!unchecked.has(keyOf(item))}
                onChange={e => {
                  const next = new Set(unchecked)

                  if (e.target.checked) next.delete(keyOf(item))
                  else next.add(keyOf(item))
                  setUnchecked(next)
                  reset()
                }}
              />
            }
          />
        ))}
      </div>
      {preview.length > 0 && (
        <>
          <Alert severity='info'>{`ตัวอย่าง ${preview.length} ป้าย — กด "พิมพ์ / บันทึก PDF" เพื่อเปิดหน้าพิมพ์ของเบราว์เซอร์`}</Alert>
          <div className='grid gap-2 max-bs-[260px] overflow-y-auto' style={{ gridTemplateColumns: `repeat(${size}, minmax(0, 1fr))` }}>
            {preview.slice(0, 24).map((l, i) => (
              <div key={i} className='flex flex-col items-center text-center rounded border p-2 bg-white text-black'>
                <img src={l.src} alt={'QR ' + l.title} className='is-full max-is-[110px]' />
                <strong className='text-xs break-words'>{l.title}</strong>
                <small className='text-[10px]'>{l.sub}</small>
              </div>
            ))}
          </div>
        </>
      )}
      {printing &&
        createPortal(
          <section
            id='printArea'
            aria-hidden
            style={{ '--cols': size, '--height': SIZE[size].height, '--qrsize': SIZE[size].qr } as React.CSSProperties}
          >
            <div className='batch-sheet'>
              {printing.map((l, i) => (
                <div key={i} className='batch-label'>
                  <img src={l.src} alt={'QR ' + l.title} />
                  <strong>{l.title}</strong>
                  <small>{l.sub}</small>
                </div>
              ))}
            </div>
          </section>,
          document.body
        )}
    </FormDialog>
  )
}
