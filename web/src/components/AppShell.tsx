'use client'

// React Imports
import { useEffect, useRef, useState } from 'react'

// MUI Imports
import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'
import CircularProgress from '@mui/material/CircularProgress'
import Typography from '@mui/material/Typography'

// Type Imports
import type { ChildrenType } from '@core/types'

// Layout Imports
import LayoutWrapper from '@layouts/LayoutWrapper'
import VerticalLayout from '@layouts/VerticalLayout'

// Component Imports
import Navigation from '@components/layout/vertical/Navigation'
import Navbar from '@components/layout/vertical/Navbar'
import Footer from '@components/layout/vertical/Footer'
import Logo from '@components/layout/shared/Logo'
import DialogHost from '@views/dialogs/DialogHost'
import { Text } from '@views/dialogs/fields'

// Hook Imports
import { useHub } from '@/store/HubProvider'
import { Api } from '@/lib/api'

declare const google: any

const loadScript = (src: string) =>
  new Promise<void>((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve()
    const s = document.createElement('script')

    s.src = src
    s.async = true
    s.onload = () => resolve()
    s.onerror = () => reject(new Error('เครือข่ายไม่พร้อมใช้งาน'))
    document.head.append(s)
  })

const Centered = ({ children }: ChildrenType) => (
  <div className='flex flex-col items-center justify-center min-bs-[100dvh] p-6 gap-6'>
    <Logo />
    {children}
  </div>
)

// Sign-in (STRICT mode, or optional identification)
const LoginScreen = () => {
  const { googleClientId, ready, cancelLogin, bootstrap } = useHub()
  const btnRef = useRef<HTMLDivElement>(null)
  const errorRef = useRef<HTMLDivElement>(null)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [loginError, setLoginError] = useState('')

  const submitPassword = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setLoginError('')

    try {
      await Api.post('api/auth/login', { username: username.trim(), password })
      setPassword('')
      await bootstrap()
    } catch (err: any) {
      setLoginError(err.message)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (!googleClientId) return
    let cancelled = false

    loadScript('https://accounts.google.com/gsi/client')
      .then(() => {
        if (cancelled || !btnRef.current) return
        google.accounts.id.initialize({
          client_id: googleClientId,
          callback: async (response: any) => {
            try {
              await Api.post('api/auth/google', { credential: response.credential })
              await bootstrap()
            } catch (err: any) {
              if (errorRef.current) errorRef.current.textContent = err.message
            }
          }
        })
        btnRef.current.replaceChildren()
        google.accounts.id.renderButton(btnRef.current, { theme: 'outline', size: 'large', locale: 'th' })
      })
      .catch(err => {
        if (errorRef.current) errorRef.current.textContent = 'โหลดหน้าจอเข้าสู่ระบบไม่สำเร็จ: ' + err.message
      })

    return () => {
      cancelled = true
    }
  }, [googleClientId, bootstrap])

  return (
    <Centered>
      <Card className='is-full max-is-[440px]'>
        <CardContent className='flex flex-col gap-4 items-center text-center'>
          <Typography variant='h4' component='h1'>
            เข้าสู่ระบบ Dilion IT
          </Typography>
          <Typography>กรอกชื่อผู้ใช้และรหัสผ่านที่ได้รับจากผู้ดูแลระบบ</Typography>
          <form className='flex flex-col gap-4 is-full text-start' onSubmit={submitPassword}>
            <Text
              label='ชื่อผู้ใช้'
              required
              autoFocus
              autoComplete='username'
              maxLength={32}
              value={username}
              onChange={setUsername}
            />
            <Text
              label='รหัสผ่าน'
              type='password'
              required
              autoComplete='current-password'
              maxLength={128}
              value={password}
              onChange={setPassword}
            />
            {loginError && (
              <Alert severity='error' role='alert'>
                {loginError}
              </Alert>
            )}
            <Button type='submit' variant='contained' disabled={busy} startIcon={busy ? <CircularProgress size={18} color='inherit' /> : <i className='tabler-login' />}>
              เข้าสู่ระบบ
            </Button>
          </form>
          {googleClientId && (
            <>
              <Typography variant='body2'>หรือ</Typography>
              <div ref={btnRef} className='min-bs-[44px]' />
              <div ref={errorRef} role='alert' className='text-error' />
            </>
          )}
          {ready && (
            <Button variant='tonal' color='secondary' onClick={cancelLogin}>
              ใช้งานต่อโดยไม่เข้าสู่ระบบ
            </Button>
          )}
        </CardContent>
      </Card>
    </Centered>
  )
}

const AppShell = ({ children }: ChildrenType) => {
  const { ready, needLogin, loadError, refreshing, bootstrap, fromCache } = useHub()

  if (needLogin) return <LoginScreen />

  if (!ready) {
    return (
      <Centered>
        {loadError ? (
          <Alert
            severity='error'
            className='max-is-[520px]'
            action={
              <Button color='inherit' size='small' disabled={refreshing} onClick={() => bootstrap()}>
                ลองใหม่
              </Button>
            }
          >
            {loadError}
            <br />
            ตรวจสอบว่าเครื่องนี้เชื่อมต่อเครือข่ายเดียวกับเซิร์ฟเวอร์ แล้วกด “ลองใหม่”
          </Alert>
        ) : (
          <div className='flex items-center gap-3' role='status'>
            <CircularProgress size={24} />
            <Typography>กำลังโหลดข้อมูลระบบ...</Typography>
          </div>
        )}
      </Centered>
    )
  }

  return (
    <>
      <LayoutWrapper
        systemMode='light'
        verticalLayout={
          <VerticalLayout navigation={<Navigation />} navbar={<Navbar />} footer={<Footer />}>
            {fromCache && (
              <Alert severity='warning' className='mbe-6' icon={<i className='tabler-cloud-off' />}>
                กำลังแสดงข้อมูลที่บันทึกไว้ล่าสุดในเครื่องนี้
                {refreshing ? ' — กำลังอัปเดตจากเซิร์ฟเวอร์...' : ' — ยังเชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ข้อมูลอาจไม่เป็นปัจจุบัน'}
              </Alert>
            )}
            {children}
          </VerticalLayout>
        }
        horizontalLayout={<></>}
      />
      <DialogHost />
    </>
  )
}

export default AppShell
