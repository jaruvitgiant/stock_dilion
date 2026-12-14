// The app's sections: one list drives the side menu, the page title in the top bar and the manual.
export type NavItem = { href: string; label: string; icon: string; section: string }

export const navItems: NavItem[] = [
  { href: '/', label: 'ภาพรวม', icon: 'tabler-smart-home', section: 'งานประจำวัน' },
  { href: '/inventory/', label: 'คลังอุปกรณ์', icon: 'tabler-packages', section: 'งานประจำวัน' },
  { href: '/borrow/', label: 'ยืม-คืน', icon: 'tabler-arrows-exchange', section: 'งานประจำวัน' },
  { href: '/consumables/', label: 'วัสดุสิ้นเปลือง', icon: 'tabler-bottle', section: 'งานประจำวัน' },
  { href: '/projects/', label: 'โครงการ', icon: 'tabler-building-factory-2', section: 'บริหารคลัง' },
  { href: '/condition/', label: 'สภาพ / ตรวจนับ', icon: 'tabler-clipboard-check', section: 'บริหารคลัง' },
  { href: '/qr/', label: 'QR Code', icon: 'tabler-qrcode', section: 'บริหารคลัง' },
  { href: '/history/', label: 'ประวัติและรายงาน', icon: 'tabler-history', section: 'รายงานและระบบ' },
  { href: '/settings/', label: 'ตั้งค่า', icon: 'tabler-settings', section: 'รายงานและระบบ' }
]

const norm = (p: string) => (p.endsWith('/') ? p : p + '/')

export const currentNav = (pathname: string) => navItems.find(n => norm(n.href) === norm(pathname || '/'))
