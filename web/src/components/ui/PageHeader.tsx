// React Imports
import type { ReactNode } from 'react'

// MUI Imports
import Typography from '@mui/material/Typography'

/** Page title + the page's primary actions, always in the same place. */
const PageHeader = ({ title, subtitle, children }: { title: string; subtitle?: string; children?: ReactNode }) => (
  <div className='flex flex-wrap items-center justify-between gap-4 mbe-6'>
    <div>
      <Typography variant='h4' component='h1'>
        {title}
      </Typography>
      {subtitle && <Typography>{subtitle}</Typography>}
    </div>
    {children && <div className='flex flex-wrap items-center gap-3'>{children}</div>}
  </div>
)

export default PageHeader
