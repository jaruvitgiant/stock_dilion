'use client'

// React Imports
import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'

// MUI Imports
import Card from '@mui/material/Card'
import CardHeader from '@mui/material/CardHeader'
import InputAdornment from '@mui/material/InputAdornment'

// Component Imports
import CustomTextField from '@core/components/mui/TextField'
import EmptyState from './EmptyState'
import Pager from './Pager'

// Style Imports
import tableStyles from '@core/styles/table.module.css'

export type Column<T> = {
  key: string
  label: string
  render: (row: T) => ReactNode
  align?: 'right' | 'center'
  wrap?: boolean
}

type Props<T> = {
  title?: string
  subheader?: string
  action?: ReactNode
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string
  /** Text a row is searched by. Providing it shows the search box. */
  searchText?: (row: T) => string
  searchPlaceholder?: string
  /** Extra filter controls shown next to the search box. */
  filters?: ReactNode
  /** True when `filters` currently narrow the list (changes the empty message). */
  filtered?: boolean
  emptyIcon?: string
  emptyTitle: string
  emptyHint?: string
  emptyAction?: ReactNode
  loading?: boolean
  pageSize?: number
}

/** The one table of the app: search, filters, numbered pages, loading and empty states. */
function DataTable<T>(props: Props<T>) {
  const { columns, rows, rowKey, searchText, filters, loading } = props

  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(props.pageSize || 10)

  const found = useMemo(() => {
    const q = query.trim().toLowerCase()

    return q && searchText ? rows.filter(r => searchText(r).toLowerCase().includes(q)) : rows
  }, [rows, query, searchText])

  const pages = Math.max(1, Math.ceil(found.length / pageSize))

  useEffect(() => {
    if (page > pages) setPage(pages)
  }, [page, pages])

  const visible = found.slice((page - 1) * pageSize, page * pageSize)
  const narrowed = !!query.trim() || !!props.filtered

  return (
    <Card>
      {(props.title || props.action) && (
        <CardHeader title={props.title} subheader={props.subheader} action={props.action} className='flex-wrap gap-2' />
      )}
      {(searchText || filters) && (
        <div className='flex flex-wrap items-center gap-3 pli-6 pbe-4'>
          {searchText && (
            <CustomTextField
              value={query}
              onChange={e => {
                setQuery(e.target.value)
                setPage(1)
              }}
              placeholder={props.searchPlaceholder || 'ค้นหา...'}
              className='grow min-is-[220px] max-is-[420px]'
              slotProps={{
                htmlInput: { 'aria-label': props.searchPlaceholder || 'ค้นหา', type: 'search' },
                input: {
                  startAdornment: (
                    <InputAdornment position='start'>
                      <i className='tabler-search' aria-hidden />
                    </InputAdornment>
                  )
                }
              }}
            />
          )}
          {filters}
        </div>
      )}
      {loading && !rows.length ? (
        <EmptyState loading title='กำลังโหลดข้อมูล...' />
      ) : !found.length ? (
        narrowed ? (
          <EmptyState
            icon='tabler-search-off'
            title='ไม่พบรายการที่ตรงกับคำค้นหรือตัวกรอง'
            hint='ลองเปลี่ยนคำค้น หรือล้างตัวกรองแล้วค้นหาใหม่'
          />
        ) : (
          <EmptyState icon={props.emptyIcon} title={props.emptyTitle} hint={props.emptyHint} action={props.emptyAction} />
        )
      ) : (
        <>
          <div className='overflow-x-auto'>
            <table className={tableStyles.table}>
              <thead>
                <tr>
                  {columns.map(c => (
                    <th key={c.key} scope='col' style={c.align ? { textAlign: c.align } : undefined}>
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visible.map(row => (
                  <tr key={rowKey(row)}>
                    {columns.map(c => (
                      <td
                        key={c.key}
                        style={c.align ? { textAlign: c.align } : undefined}
                        className={c.wrap ? 'whitespace-normal min-is-[180px]' : undefined}
                      >
                        {c.render(row)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager
            className='pli-6 plb-3 border-bs'
            total={found.length}
            page={page}
            pageSize={pageSize}
            onPage={setPage}
            onPageSize={s => {
              setPageSize(s)
              setPage(1)
            }}
          />
        </>
      )}
    </Card>
  )
}

export default DataTable
