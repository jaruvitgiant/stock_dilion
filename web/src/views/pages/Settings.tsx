'use client'

import { useCallback, useEffect, useState } from 'react'

import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'
import CardHeader from '@mui/material/CardHeader'
import Typography from '@mui/material/Typography'

import DataTable from '@components/ui/DataTable'
import PageHeader from '@components/ui/PageHeader'
import StatusChip from '@components/ui/StatusChip'
import { Select, Text } from '@views/dialogs/fields'
import { useSubmit } from '@components/ui/FormDialog'
import { useHub } from '@/store/HubProvider'
import { Api } from '@/lib/api'

const AUTH_MODES = [
  { value: 'PUBLIC_ADMIN', label: 'ทุกคนที่มีลิงก์ — ใช้งานได้ทุกฟังก์ชัน (ค่าเริ่มต้น)' },
  { value: 'PUBLIC_STOREKEEPER', label: 'ทุกคนที่มีลิงก์ — สิทธิ์เจ้าหน้าที่คลัง (Storekeeper)' },
  { value: 'OPEN_USER', label: 'ทุกคนที่มีลิงก์ — ยืม-คืนและเบิกวัสดุเท่านั้น (User)' },
  { value: 'STRICT', label: 'เฉพาะผู้ที่เข้าสู่ระบบด้วยบัญชีที่ลงทะเบียนไว้เท่านั้น (Strict)' }
]

// One "add" form + its list, used for categories, locations and units
const MasterCard = (props: {
  title: string
  kind: 'category' | 'location' | 'unit'
  canEdit: boolean
  form: React.ReactNode
  submitText: string
  onSubmit: () => Promise<void>
  table: React.ReactNode
}) => {
  const { busy, error, run } = useSubmit()

  return (
    <div className='flex flex-col gap-4'>
      {props.canEdit && (
        <Card>
          <CardHeader title={props.title} />
          <CardContent>
            <form
              className='grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-4 items-end'
              onSubmit={e => {
                e.preventDefault()
                run(props.onSubmit)
              }}
            >
              {props.form}
              <Button type='submit' variant='contained' disabled={busy} startIcon={<i className='tabler-plus' />}>
                {props.submitText}
              </Button>
            </form>
            {error && (
              <Alert severity='error' className='mbs-4'>
                {error}
              </Alert>
            )}
          </CardContent>
        </Card>
      )}
      {props.table}
    </div>
  )
}

const Settings = () => {
  const hub = useHub()
  const { permissions: perm, masterData: md, ready, notify } = hub
  const [cat, setCat] = useState({ name: '', legacyAliases: '' })
  const [loc, setLoc] = useState({ name: '', description: '' })
  const [unit, setUnit] = useState({ name: '', decimals: '0' })
  const emptyUser = { username: '', password: '', email: '', displayName: '', role: 'User' }
  const [newUser, setNewUser] = useState(emptyUser)
  const [users, setUsers] = useState<any[]>([])
  const [usersLoading, setUsersLoading] = useState(false)
  const [modeDraft, setModeDraft] = useState(hub.authMode)
  const [adminOut, setAdminOut] = useState('')
  const [adminBusy, setAdminBusy] = useState(false)
  const userForm = useSubmit()

  useEffect(() => setModeDraft(hub.authMode), [hub.authMode])

  const loadUsers = useCallback(async () => {
    setUsersLoading(true)

    try {
      setUsers(await Api.get('api/users'))
    } catch (err: any) {
      notify(err.message, 'error')
    } finally {
      setUsersLoading(false)
    }
  }, [notify])

  useEffect(() => {
    if (ready && perm.canManageUsers) loadUsers()
  }, [ready, perm.canManageUsers, loadUsers])

  const saveMaster = async (kind: string, body: Record<string, unknown>, done: string, reset: () => void) => {
    await hub.mutate('post', 'api/master-data', { kind, ...body })
    reset()
    notify(done)
  }

  const toggleActive = async (u: any) => {
    try {
      setUsers(
        await Api.post('api/users', {
          userId: u.userId,
          username: u.username,
          email: u.email,
          displayName: u.displayName,
          role: u.role,
          isActive: !u.isActive
        })
      )
      notify(u.isActive ? 'ปิดใช้งานบัญชีแล้ว' : 'เปิดใช้งานบัญชีแล้ว')
    } catch (err: any) {
      notify(err.message, 'error')
    }
  }

  const resetPassword = async (u: any) => {
    const password = window.prompt(`ตั้งรหัสผ่านใหม่ให้ "${u.username || u.email}" (8 ตัวอักษรขึ้นไป)`)

    if (!password) return

    try {
      setUsers(
        await Api.post('api/users', {
          userId: u.userId,
          username: u.username || u.email.split('@')[0],
          email: u.email,
          displayName: u.displayName,
          role: u.role,
          isActive: u.isActive,
          password
        })
      )
      notify('ตั้งรหัสผ่านใหม่สำเร็จ')
    } catch (err: any) {
      notify(err.message, 'error')
    }
  }

  const saveAuthMode = async () => {
    if (modeDraft === 'STRICT') {
      const cfm = await hub.ask(
        'ยืนยันเปลี่ยนเป็นโหมด STRICT',
        'โหมด STRICT อนุญาตเฉพาะผู้ที่เข้าสู่ระบบด้วยบัญชีที่ลงทะเบียนไว้เท่านั้น ผู้ที่เปิดลิงก์โดยไม่เข้าสู่ระบบจะใช้งานไม่ได้',
        { okText: 'ยืนยันเปลี่ยนโหมด' }
      )

      if (!cfm) return setModeDraft(hub.authMode)
    }

    try {
      await Api.put('api/settings/auth-mode', { mode: modeDraft })
      notify('บันทึกโหมดการเข้าถึงผ่านลิงก์สำเร็จ')
      await hub.bootstrap()
    } catch (err: any) {
      setModeDraft(hub.authMode)
      notify(err.message, 'error')
    }
  }

  const admin = async (opts: { confirm?: [string, string, string]; run: () => Promise<any>; done: (res: any) => string }) => {
    if (opts.confirm) {
      const cfm = await hub.ask(opts.confirm[0], opts.confirm[1], { okText: opts.confirm[2], danger: false })

      if (!cfm) return
    }

    setAdminBusy(true)

    try {
      const res = await opts.run()

      if (res !== undefined) setAdminOut(JSON.stringify(res, null, 2))
      notify(opts.done(res))
    } catch (err: any) {
      notify(err.message, 'error')
    } finally {
      setAdminBusy(false)
    }
  }

  return (
    <>
      <PageHeader title='ตั้งค่า' subtitle='ข้อมูลมาตรฐาน สิทธิ์ผู้ใช้งาน และการบำรุงรักษาระบบ' />
      {!perm.canManageMasterData && (
        <Alert severity='info' className='mbe-6' icon={<i className='tabler-info-circle' />}>
          คุณดูข้อมูลมาตรฐานได้ แต่การเพิ่มหรือแก้ไขทำได้เฉพาะเจ้าหน้าที่คลังหรือผู้ดูแลระบบ
        </Alert>
      )}
      <div className='flex flex-col gap-6'>
        <div className='grid grid-cols-1 xl:grid-cols-2 gap-6'>
          <MasterCard
            title='เพิ่มหมวดหมู่'
            kind='category'
            canEdit={!!perm.canManageMasterData}
            submitText='เพิ่มหมวดหมู่'
            onSubmit={() => saveMaster('category', { name: cat.name.trim(), legacyAliases: cat.legacyAliases.trim() }, 'เพิ่มหมวดหมู่สำเร็จ', () => setCat({ name: '', legacyAliases: '' }))}
            form={
              <>
                <Text label='ชื่อหมวดหมู่' required maxLength={100} value={cat.name} onChange={v => setCat({ ...cat, name: v })} />
                <Text label='ชื่อเดิม / Alias' placeholder='คั่นด้วย ,' maxLength={200} value={cat.legacyAliases} onChange={v => setCat({ ...cat, legacyAliases: v })} />
              </>
            }
            table={
              <DataTable
                title='หมวดหมู่'
                rows={md.categories}
                rowKey={c => c.id}
                pageSize={5}
                searchText={c => `${c.id} ${c.name} ${c.legacyAliases || ''}`}
                searchPlaceholder='ค้นหาหมวดหมู่...'
                emptyTitle='ยังไม่มีหมวดหมู่'
                columns={[
                  { key: 'id', label: 'รหัส', render: c => c.id },
                  { key: 'n', label: 'หมวดหมู่', render: c => <span className='text-textPrimary'>{c.name}</span> },
                  { key: 'a', label: 'Aliases', wrap: true, render: c => c.legacyAliases || '–' }
                ]}
              />
            }
          />
          <MasterCard
            title='เพิ่มสถานที่จัดเก็บ / ติดตั้ง'
            kind='location'
            canEdit={!!perm.canManageMasterData}
            submitText='เพิ่มสถานที่'
            onSubmit={() => saveMaster('location', { name: loc.name.trim(), description: loc.description.trim() }, 'เพิ่มสถานที่สำเร็จ', () => setLoc({ name: '', description: '' }))}
            form={
              <>
                <Text label='ชื่อสถานที่' required maxLength={120} value={loc.name} onChange={v => setLoc({ ...loc, name: v })} />
                <Text label='รายละเอียด' maxLength={200} value={loc.description} onChange={v => setLoc({ ...loc, description: v })} />
              </>
            }
            table={
              <DataTable
                title='สถานที่จัดเก็บและติดตั้ง'
                rows={md.locations}
                rowKey={l => l.id}
                pageSize={5}
                searchText={l => `${l.id} ${l.name} ${l.description || ''}`}
                searchPlaceholder='ค้นหาสถานที่...'
                emptyTitle='ยังไม่มีสถานที่'
                columns={[
                  { key: 'id', label: 'รหัส', render: l => l.id },
                  { key: 'n', label: 'สถานที่', render: l => <span className='text-textPrimary'>{l.name}</span> },
                  { key: 'd', label: 'รายละเอียด', wrap: true, render: l => l.description || '–' }
                ]}
              />
            }
          />
        </div>

        <div className='grid grid-cols-1 xl:grid-cols-2 gap-6'>
          <MasterCard
            title='เพิ่ม / แก้ไขหน่วยนับ'
            kind='unit'
            canEdit={!!perm.canManageMasterData}
            submitText='บันทึกหน่วยนับ'
            onSubmit={() => saveMaster('unit', { name: unit.name.trim(), decimals: Number(unit.decimals) }, 'บันทึกหน่วยนับสำเร็จ', () => setUnit({ name: '', decimals: '0' }))}
            form={
              <>
                <Text label='ชื่อหน่วย' required placeholder='เช่น เมตร, กิโลกรัม' maxLength={30} value={unit.name} onChange={v => setUnit({ ...unit, name: v })} />
                <Select
                  label='ทศนิยม'
                  value={unit.decimals}
                  onChange={v => setUnit({ ...unit, decimals: v })}
                  options={[
                    { value: '0', label: 'จำนวนเต็มเท่านั้น' },
                    { value: '2', label: 'ทศนิยม 2 ตำแหน่ง' },
                    { value: '3', label: 'ทศนิยม 3 ตำแหน่ง' }
                  ]}
                />
              </>
            }
            table={
              <DataTable
                title='หน่วยนับ'
                rows={md.units}
                rowKey={u => u.name}
                pageSize={5}
                emptyTitle='ยังไม่มีหน่วยนับ'
                columns={[
                  { key: 'n', label: 'หน่วยนับ', render: u => <span className='text-textPrimary'>{u.name}</span> },
                  { key: 'd', label: 'ทศนิยม', render: u => (u.decimals > 0 ? `${u.decimals} ตำแหน่ง` : 'จำนวนเต็ม') }
                ]}
              />
            }
          />

          {perm.canManageUsers && (
            <div className='flex flex-col gap-4'>
              <Card>
                <CardHeader title='การเข้าถึงผ่านลิงก์' subheader='กำหนดสิทธิ์ของผู้ที่เปิดระบบโดยไม่ได้เข้าสู่ระบบ' />
                <CardContent className='flex flex-col gap-4'>
                  <div className='grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-4 items-end'>
                    <Select label='โหมดการเข้าถึง (Link Access Mode)' value={modeDraft} onChange={setModeDraft} options={AUTH_MODES} />
                    <Button variant='contained' disabled={modeDraft === hub.authMode} onClick={saveAuthMode}>
                      บันทึกโหมด
                    </Button>
                  </div>
                  <Typography variant='body2'>ผู้ที่เข้าสู่ระบบด้วยบัญชีที่อยู่ในตารางผู้ใช้ จะได้บทบาทตามที่กำหนดไว้เป็นรายบุคคล</Typography>
                </CardContent>
              </Card>
              <Card>
                <CardHeader title='เพิ่มผู้ใช้ / กำหนดบทบาท' />
                <CardContent>
                  <form
                    className='grid grid-cols-1 sm:grid-cols-2 gap-4 items-end'
                    onSubmit={e => {
                      e.preventDefault()
                      userForm.run(async () => {
                        setUsers(
                          await Api.post('api/users', {
                            ...newUser,
                            username: newUser.username.trim().toLowerCase(),
                            email: newUser.email.trim(),
                            displayName: newUser.displayName.trim(),
                            isActive: true
                          })
                        )
                        setNewUser(emptyUser)
                        notify('บันทึกสิทธิ์ผู้ใช้งานสำเร็จ')
                      })
                    }}
                  >
                    <Text
                      label='ชื่อผู้ใช้ (ใช้เข้าสู่ระบบ)'
                      required
                      autoComplete='off'
                      placeholder='a-z 0-9 . _ - (3-32 ตัว)'
                      maxLength={32}
                      value={newUser.username}
                      onChange={v => setNewUser({ ...newUser, username: v })}
                    />
                    <Text
                      label='รหัสผ่าน'
                      type='password'
                      required
                      autoComplete='new-password'
                      placeholder='อย่างน้อย 8 ตัวอักษร'
                      maxLength={128}
                      value={newUser.password}
                      onChange={v => setNewUser({ ...newUser, password: v })}
                    />
                    <Text label='ชื่อที่แสดง' maxLength={100} value={newUser.displayName} onChange={v => setNewUser({ ...newUser, displayName: v })} />
                    <Text label='อีเมล (ไม่บังคับ)' type='email' value={newUser.email} onChange={v => setNewUser({ ...newUser, email: v })} />
                    <Select
                      label='บทบาท'
                      value={newUser.role}
                      onChange={v => setNewUser({ ...newUser, role: v })}
                      options={[
                        { value: 'User', label: 'User (ผู้ใช้งานทั่วไป)' },
                        { value: 'Storekeeper', label: 'Storekeeper (เจ้าหน้าที่คลัง)' },
                        { value: 'Admin', label: 'Admin (ผู้ดูแลระบบ)' },
                        { value: 'SuperAdmin', label: 'SuperAdmin (จัดการผู้ใช้และการตั้งค่าได้)' }
                      ]}
                    />
                    <div>
                      <Button type='submit' variant='contained' disabled={userForm.busy} startIcon={<i className='tabler-user-plus' />}>
                        บันทึกผู้ใช้
                      </Button>
                    </div>
                  </form>
                  {userForm.error && (
                    <Alert severity='error' className='mbs-4'>
                      {userForm.error}
                    </Alert>
                  )}
                </CardContent>
              </Card>
              <DataTable
                title='ผู้ใช้งานที่ลงทะเบียน'
                rows={users}
                rowKey={u => u.userId}
                loading={usersLoading}
                pageSize={5}
                searchText={u => `${u.username} ${u.email} ${u.displayName} ${u.role}`}
                searchPlaceholder='ค้นหาผู้ใช้...'
                emptyIcon='tabler-users'
                emptyTitle='ยังไม่มีผู้ใช้ที่ลงทะเบียน'
                columns={[
                  { key: 'id', label: 'รหัส', render: u => u.userId },
                  { key: 'u', label: 'ชื่อผู้ใช้', render: u => <span className='text-textPrimary'>{u.username || '–'}</span> },
                  { key: 'e', label: 'อีเมล', render: u => u.email || '–' },
                  { key: 'n', label: 'ชื่อ', render: u => u.displayName || '–' },
                  { key: 'r', label: 'บทบาท', render: u => <StatusChip label={u.role} color='info' /> },
                  { key: 's', label: 'สถานะ', render: u => <StatusChip label={u.isActive ? 'ใช้งาน' : 'ปิดใช้งาน'} color={u.isActive ? 'success' : 'secondary'} /> },
                  {
                    key: 'a',
                    label: 'จัดการ',
                    render: u => (
                      <div className='flex gap-2'>
                        <Button size='small' variant='tonal' onClick={() => resetPassword(u)}>
                          ตั้งรหัสผ่าน
                        </Button>
                        <Button size='small' variant='tonal' color={u.isActive ? 'error' : 'success'} onClick={() => toggleActive(u)}>
                          {u.isActive ? 'ปิดใช้งาน' : 'เปิดใช้งาน'}
                        </Button>
                      </div>
                    )
                  }
                ]}
              />
            </div>
          )}
        </div>

        {perm.canBackupRestore && (
          <Card>
            <CardHeader title='เครื่องมือบำรุงรักษา (เฉพาะ Admin)' subheader='สำรองข้อมูล ตรวจความสอดคล้อง และนำเข้ารายการจาก CSV' />
            <CardContent className='flex flex-col gap-4'>
              <div className='flex flex-wrap gap-3'>
                <Button variant='contained' color='success' disabled={adminBusy} startIcon={<i className='tabler-database-export' />} onClick={() => admin({ run: () => Api.post('api/admin/backup'), done: () => 'สำรองฐานข้อมูลสำเร็จ' })}>
                  สำรองฐานข้อมูล
                </Button>
                <Button
                  variant='tonal'
                  disabled={adminBusy}
                  startIcon={<i className='tabler-stethoscope' />}
                  onClick={() =>
                    admin({
                      confirm: ['ตรวจสอบและกู้คืนความสอดคล้องยอด', 'ระบบจะตรวจหาธุรกรรมค้าง (PENDING) และอัปเดตสถานะให้ตรงกับสมุดบัญชี', 'เริ่มตรวจสอบ'],
                      run: () => hub.mutate('post', 'api/admin/reconcile', { fix: true }),
                      done: res => (res.healthy ? 'ฐานข้อมูลสมดุลสมบูรณ์' : 'ตรวจสอบเสร็จสิ้น กรุณาดูรายงานด้านล่าง')
                    })
                  }
                >
                  ตรวจความสอดคล้องยอด
                </Button>
                <Button
                  variant='tonal'
                  color='secondary'
                  disabled={adminBusy}
                  startIcon={<i className='tabler-transfer' />}
                  onClick={() =>
                    admin({
                      confirm: ['รัน Migration v2 (Idempotent)', 'ระบบจะสำรองไฟล์ก่อน ตรวจสอบข้อมูลเดิม และสร้างยอดเปิดคลังโดยไม่สร้างยอดซ้ำ', 'รัน Migration'],
                      run: () => hub.mutate('post', 'api/admin/migrate', {}),
                      done: res => (res.ok ? 'Migration สำเร็จ' : res.message || 'พบข้อมูลผิดปกติ')
                    })
                  }
                >
                  ตรวจสอบ / รัน Migration v2
                </Button>
                <Button
                  variant='tonal'
                  color='secondary'
                  disabled={adminBusy}
                  startIcon={<i className='tabler-reload' />}
                  onClick={() =>
                    admin({
                      confirm: ['โหลดข้อมูลใหม่จากฐานข้อมูล', 'ใช้เมื่อมีการแก้ไขข้อมูลในฐานข้อมูลโดยตรง ระบบจะบันทึกรายการที่ค้างอยู่ก่อนแล้วอ่านข้อมูลทั้งหมดใหม่', 'โหลดข้อมูลใหม่'],
                      run: async () => {
                        await hub.mutate('post', 'api/admin/reload', {})
                      },
                      done: () => 'โหลดข้อมูลล่าสุดจากฐานข้อมูลแล้ว'
                    })
                  }
                >
                  โหลดข้อมูลใหม่จากฐานข้อมูล
                </Button>
                <Button variant='tonal' color='secondary' startIcon={<i className='tabler-file-import' />} onClick={() => hub.openDialog({ type: 'import' })}>
                  นำเข้าอุปกรณ์จาก CSV
                </Button>
              </div>
              <Typography variant='body2'>
                หากมีการแก้ไขข้อมูลในฐานข้อมูลโดยตรง (ไม่ผ่านหน้าเว็บนี้) ให้กด “โหลดข้อมูลใหม่จากฐานข้อมูล” เพื่อให้หน้าเว็บแสดงข้อมูลล่าสุด
              </Typography>
              {adminOut && (
                <pre className='rounded border p-4 overflow-auto max-bs-[320px] text-sm bg-actionHover' aria-label='ผลลัพธ์ล่าสุด'>
                  {adminOut}
                </pre>
              )}
            </CardContent>
          </Card>
        )}
      </div>
    </>
  )
}

export default Settings
