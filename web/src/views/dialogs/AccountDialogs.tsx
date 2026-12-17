'use client'

import { useState } from 'react'

import Alert from '@mui/material/Alert'

import FormDialog, { useSubmit } from '@components/ui/FormDialog'
import { Text } from './fields'
import { useHub } from '@/store/HubProvider'
import { Api } from '@/lib/api'

const MIN_PASSWORD = 8

const passwordProblem = (password: string, confirm: string) => {
  if (password.length < MIN_PASSWORD) return `รหัสผ่านต้องยาวอย่างน้อย ${MIN_PASSWORD} ตัวอักษร`
  if (password !== confirm) return 'รหัสผ่านทั้งสองช่องไม่ตรงกัน'

  return ''
}

/** Creates the first SuperAdmin. From then on the server requires everybody to sign in (STRICT). */
export const SetupDialog = ({ onClose }: { onClose: () => void }) => {
  const { bootstrap, notify } = useHub()
  const [f, setF] = useState({ username: '', displayName: '', password: '', confirm: '' })
  const set = (patch: Partial<typeof f>) => setF(prev => ({ ...prev, ...patch }))
  const { busy, error, setError, run } = useSubmit()

  const submit = () => {
    const problem = passwordProblem(f.password, f.confirm)

    if (problem) return setError(problem)
    run(async () => {
      await Api.post('api/auth/setup', { username: f.username.trim(), displayName: f.displayName.trim(), password: f.password })
      Api.clearSnapshot()
      notify('สร้างบัญชีผู้ดูแลสำเร็จ และเข้าสู่ระบบแล้ว')
      onClose()
      await bootstrap()
    })
  }

  return (
    <FormDialog
      title='สร้างบัญชีผู้ดูแลสูงสุด (SuperAdmin)'
      subtitle='บัญชีแรกของระบบ ใช้เพิ่มผู้ใช้และกำหนดสิทธิ์ให้แต่ละคน'
      onClose={onClose}
      onSubmit={submit}
      submitText='สร้างบัญชีและเปิดใช้การเข้าสู่ระบบ'
      busy={busy}
      error={error}
    >
      <Alert severity='warning'>
        หลังสร้างบัญชีแล้ว <strong>ทุกคนต้องเข้าสู่ระบบก่อนใช้งาน</strong> ให้เพิ่มบัญชีผู้ใช้คนอื่นที่หน้า “ตั้งค่า” ต่อทันที
        (เปลี่ยนโหมดการเข้าถึงได้ที่หน้าเดียวกัน) และเก็บรหัสผ่านนี้ไว้ให้ดี
      </Alert>
      <Text label='ชื่อผู้ใช้' required autoFocus autoComplete='username' maxLength={32} helperText='3-32 ตัว ใช้ a-z 0-9 จุด ขีดกลาง ขีดล่าง' value={f.username} onChange={v => set({ username: v })} />
      <Text label='ชื่อที่แสดง' maxLength={100} value={f.displayName} onChange={v => set({ displayName: v })} />
      <Text label='รหัสผ่าน' required type='password' autoComplete='new-password' maxLength={128} helperText={`อย่างน้อย ${MIN_PASSWORD} ตัวอักษร`} value={f.password} onChange={v => set({ password: v })} />
      <Text label='ยืนยันรหัสผ่าน' required type='password' autoComplete='new-password' maxLength={128} value={f.confirm} onChange={v => set({ confirm: v })} />
    </FormDialog>
  )
}

export const ChangePasswordDialog = ({ onClose }: { onClose: () => void }) => {
  const { notify } = useHub()
  const [f, setF] = useState({ current: '', next: '', confirm: '' })
  const set = (patch: Partial<typeof f>) => setF(prev => ({ ...prev, ...patch }))
  const { busy, error, setError, run } = useSubmit()

  const submit = () => {
    const problem = passwordProblem(f.next, f.confirm)

    if (problem) return setError(problem)
    run(async () => {
      await Api.post('api/auth/password', { currentPassword: f.current, newPassword: f.next })
      notify('เปลี่ยนรหัสผ่านสำเร็จ')
      onClose()
    })
  }

  return (
    <FormDialog
      title='เปลี่ยนรหัสผ่าน'
      subtitle='อุปกรณ์อื่นที่เข้าสู่ระบบด้วยรหัสผ่านเดิมจะต้องเข้าสู่ระบบใหม่'
      onClose={onClose}
      onSubmit={submit}
      submitText='เปลี่ยนรหัสผ่าน'
      busy={busy}
      error={error}
    >
      <Text label='รหัสผ่านปัจจุบัน' required autoFocus type='password' autoComplete='current-password' maxLength={128} value={f.current} onChange={v => set({ current: v })} />
      <Text label='รหัสผ่านใหม่' required type='password' autoComplete='new-password' maxLength={128} helperText={`อย่างน้อย ${MIN_PASSWORD} ตัวอักษร`} value={f.next} onChange={v => set({ next: v })} />
      <Text label='ยืนยันรหัสผ่านใหม่' required type='password' autoComplete='new-password' maxLength={128} value={f.confirm} onChange={v => set({ confirm: v })} />
    </FormDialog>
  )
}
