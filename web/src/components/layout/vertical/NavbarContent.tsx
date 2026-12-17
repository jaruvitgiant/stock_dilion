'use client'

// React Imports
import { useState } from 'react'

// Next Imports
import { usePathname } from 'next/navigation'

// MUI Imports
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import CircularProgress from '@mui/material/CircularProgress'
import Divider from '@mui/material/Divider'
import IconButton from '@mui/material/IconButton'
import Menu from '@mui/material/Menu'
import MenuItem from '@mui/material/MenuItem'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'

// Third-party Imports
import classnames from 'classnames'

// Component Imports
import NavToggle from './NavToggle'
import ModeDropdown from '@components/layout/shared/ModeDropdown'
import CustomAvatar from '@core/components/mui/Avatar'
import { ChangePasswordDialog, SetupDialog } from '@views/dialogs/AccountDialogs'

// Hook Imports
import { useHub } from '@/store/HubProvider'

// Util Imports
import { verticalLayoutClasses } from '@layouts/utils/layoutClasses'
import { currentNav } from '@configs/navigation'

// Shows where every save stands: nothing is "maybe saved".
const SyncChip = () => {
  const { sync, fromCache, refreshing } = useHub()
  const onSheets = sync.backend === 'google-sheets'

  let label = onSheets ? 'บันทึกลง Google Sheets แล้ว' : 'บันทึกข้อมูลแล้ว'
  let color: 'success' | 'warning' | 'error' | 'secondary' = 'success'
  let icon = 'tabler-cloud-check'

  let title = sync.lastSyncAt
    ? 'ซิงก์ล่าสุด ' + new Date(sync.lastSyncAt).toLocaleString('th-TH')
    : 'ข้อมูลตรงกับฐานข้อมูลแล้ว'

  if (fromCache) {
    label = refreshing ? 'กำลังอัปเดต...' : 'ออฟไลน์'
    color = refreshing ? 'warning' : 'secondary'
    icon = refreshing ? 'tabler-refresh' : 'tabler-cloud-off'
    title = 'กำลังแสดงข้อมูลที่บันทึกไว้ล่าสุดในเครื่องนี้'
  } else if (!sync.synced) {
    if (sync.lastError) {
      label = 'ซิงก์ไม่สำเร็จ กำลังลองใหม่'
      color = 'error'
      icon = 'tabler-cloud-exclamation'
      title = 'ข้อมูลถูกเก็บไว้ที่เซิร์ฟเวอร์อย่างปลอดภัยและจะซิงก์ใหม่อัตโนมัติ: ' + sync.lastError
    } else {
      label = onSheets ? 'กำลังซิงก์ลง Google Sheets...' : 'กำลังบันทึก...'
      color = 'warning'
      icon = 'tabler-cloud-upload'
      title = `รอซิงก์ ${sync.pending} ชุดข้อมูล`
    }
  }

  return (
    <Tooltip title={title}>
      <Chip
        role='status'
        size='small'
        variant='tonal'
        color={color}
        icon={<i className={icon} aria-hidden />}
        label={label}
        className='max-md:hidden'
      />
    </Tooltip>
  )
}

const UserMenu = () => {
  const { user, needLogin, needsSetup, showLogin, logout } = useHub()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [dialog, setDialog] = useState<'setup' | 'password' | null>(null)
  const signedIn = user && !user.isLinkUser

  const name = user ? user.displayName || user.username || user.email || 'ผู้ใช้งาน' : needLogin ? 'ยังไม่ได้เข้าสู่ระบบ' : 'กำลังตรวจสอบสิทธิ์...'
  const role = user ? user.role : '–'

  return (
    <>
      <Button
        color='secondary'
        onClick={e => setAnchor(e.currentTarget)}
        className='gap-2 normal-case pli-2'
        aria-haspopup='menu'
        aria-label={`บัญชีผู้ใช้: ${name} (${role})`}
      >
        <CustomAvatar skin='light' color='primary' size={34}>
          <i className='tabler-user' />
        </CustomAvatar>
        <span className='flex flex-col items-start max-sm:hidden'>
          <Typography color='text.primary' className='font-medium leading-tight max-is-[160px] truncate'>
            {name}
          </Typography>
          <Typography variant='caption'>{role}</Typography>
        </span>
      </Button>
      <Menu
        anchorEl={anchor}
        open={!!anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        <div className='flex flex-col pli-4 plb-2 min-is-[220px]'>
          <Typography color='text.primary' className='font-medium'>
            {name}
          </Typography>
          <Typography variant='body2'>{`บทบาท: ${role}`}</Typography>
        </div>
        <Divider className='mlb-1' />
        {user?.isLinkUser && !needsSetup && (
          <MenuItem
            className='gap-3'
            onClick={() => {
              setAnchor(null)
              showLogin()
            }}
          >
            <i className='tabler-login' /> เข้าสู่ระบบ
          </MenuItem>
        )}
        {user?.isLinkUser && needsSetup && (
          <MenuItem
            className='gap-3'
            onClick={() => {
              setAnchor(null)
              setDialog('setup')
            }}
          >
            <i className='tabler-user-plus' /> สร้างบัญชีผู้ดูแล (เปิดใช้การเข้าสู่ระบบ)
          </MenuItem>
        )}
        {signedIn && user.username && (
          <MenuItem
            className='gap-3'
            onClick={() => {
              setAnchor(null)
              setDialog('password')
            }}
          >
            <i className='tabler-lock' /> เปลี่ยนรหัสผ่าน
          </MenuItem>
        )}
        {signedIn && (
          <MenuItem
            className='gap-3'
            onClick={() => {
              setAnchor(null)
              logout()
            }}
          >
            <i className='tabler-logout' /> ออกจากระบบ
          </MenuItem>
        )}
      </Menu>
      {dialog === 'setup' && <SetupDialog onClose={() => setDialog(null)} />}
      {dialog === 'password' && <ChangePasswordDialog onClose={() => setDialog(null)} />}
    </>
  )
}

const NavbarContent = () => {
  const pathname = usePathname()
  const { ready, refreshing, bootstrap, openDialog } = useHub()
  const nav = currentNav(pathname)

  return (
    <div className={classnames(verticalLayoutClasses.navbarContent, 'flex items-center justify-between gap-4 is-full')}>
      <div className='flex items-center gap-3 min-is-0'>
        <NavToggle />
        {nav && (
          <div className='flex items-center gap-2 min-is-0' aria-label='ตำแหน่งปัจจุบัน'>
            <i className={classnames(nav.icon, 'text-xl text-textSecondary max-sm:hidden')} aria-hidden />
            <Typography color='text.primary' className='font-medium truncate'>
              {nav.label}
            </Typography>
          </div>
        )}
      </div>
      <div className='flex items-center gap-1'>
        <SyncChip />
        <Tooltip title='สแกน QR Code'>
          <span>
            <IconButton
              className='text-textPrimary'
              aria-label='สแกน QR Code'
              disabled={!ready}
              onClick={() => openDialog({ type: 'scan' })}
            >
              <i className='tabler-scan' />
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title='โหลดข้อมูลล่าสุด'>
          <span>
            <IconButton
              className='text-textPrimary'
              aria-label='โหลดข้อมูลล่าสุด'
              disabled={refreshing}
              onClick={() => bootstrap()}
            >
              {refreshing ? <CircularProgress size={20} color='inherit' /> : <i className='tabler-refresh' />}
            </IconButton>
          </span>
        </Tooltip>
        <ModeDropdown />
        <UserMenu />
      </div>
    </div>
  )
}

export default NavbarContent
