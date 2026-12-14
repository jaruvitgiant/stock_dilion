// MUI Imports
import InitColorSchemeScript from '@mui/material/InitColorSchemeScript'

// Third-party Imports
import 'react-perfect-scrollbar/dist/css/styles.css'

// Component Imports
import Providers from '@components/Providers'
import AppShell from '@components/AppShell'

// Type Imports
import type { ChildrenType } from '@core/types'

// Style Imports
import '@/app/fonts.css'
import '@/app/globals.css'
import '@assets/iconify-icons/generated-icons.css'

export const metadata = {
  title: 'Dilion IT',
  description: 'Dilion IT — ระบบบริหารจัดการคลังอุปกรณ์ วัสดุสิ้นเปลือง เครื่องมือ และครุภัณฑ์ประจำโครงการ'
}

export const viewport = { width: 'device-width', initialScale: 1 }

const RootLayout = ({ children }: ChildrenType) => {
  return (
    <html id='__next' lang='th' dir='ltr' suppressHydrationWarning>
      <body className='flex is-full min-bs-full flex-auto flex-col'>
        <InitColorSchemeScript attribute='data' defaultMode='system' />
        <Providers>
          <AppShell>{children}</AppShell>
        </Providers>
      </body>
    </html>
  )
}

export default RootLayout
