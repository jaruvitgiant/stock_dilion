// MUI Imports
import MenuItem from '@mui/material/MenuItem'
import Pagination from '@mui/material/Pagination'
import Typography from '@mui/material/Typography'

// Component Imports
import CustomTextField from '@core/components/mui/TextField'

type Props = {
  total: number
  page: number // 1-based
  pageSize: number
  onPage: (page: number) => void
  onPageSize?: (size: number) => void
  sizes?: number[]
  className?: string
}

/** Numbered pages (1, 2, 3, ...) with the range being shown and an optional rows-per-page choice. */
const Pager = ({ total, page, pageSize, onPage, onPageSize, sizes = [10, 25, 50, 100], className }: Props) => {
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1
  const to = Math.min(page * pageSize, total)

  return (
    <div className={`flex justify-between items-center flex-wrap gap-3 ${className || ''}`}>
      <div className='flex items-center gap-3 flex-wrap'>
        <Typography color='text.disabled'>{`แสดง ${from}–${to} จาก ${total.toLocaleString('th-TH')} รายการ`}</Typography>
        {onPageSize && (
          <CustomTextField
            select
            value={pageSize}
            onChange={e => onPageSize(Number(e.target.value))}
            className='is-[110px]'
            slotProps={{ htmlInput: { 'aria-label': 'จำนวนรายการต่อหน้า' } }}
          >
            {[...new Set([...sizes, pageSize])].sort((a, b) => a - b).map(s => (
              <MenuItem key={s} value={s}>{`${s} / หน้า`}</MenuItem>
            ))}
          </CustomTextField>
        )}
      </div>
      <Pagination
        shape='rounded'
        color='primary'
        variant='tonal'
        count={Math.max(1, Math.ceil(total / pageSize))}
        page={page}
        onChange={(_, p) => onPage(p)}
        siblingCount={1}
        boundaryCount={1}
        showFirstButton
        showLastButton
      />
    </div>
  )
}

export default Pager
