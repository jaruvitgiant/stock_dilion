// React Imports
import type { ReactNode } from 'react'

// MUI Imports
import CircularProgress from '@mui/material/CircularProgress'
import Typography from '@mui/material/Typography'

type Props = {
  icon?: string
  title: string
  hint?: string
  action?: ReactNode
  loading?: boolean
}

/** What a list shows when it has nothing to show: says why, and what to do next. */
const EmptyState = ({ icon = 'tabler-inbox', title, hint, action, loading }: Props) => (
  <div className='flex flex-col items-center justify-center gap-2 text-center plb-10 pli-6' role='status'>
    {loading ? <CircularProgress size={28} /> : <i className={`${icon} text-[40px] text-textDisabled`} aria-hidden />}
    <Typography color='text.primary' className='font-medium'>
      {title}
    </Typography>
    {hint && <Typography variant='body2'>{hint}</Typography>}
    {action}
  </div>
)

export default EmptyState
