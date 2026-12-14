'use client'

// Small form building blocks shared by every dialog, so all forms look and behave the same.
import type { ReactNode } from 'react'

import MenuItem from '@mui/material/MenuItem'
import type { TextFieldProps } from '@mui/material/TextField'

import CustomTextField from '@core/components/mui/TextField'

export const Grid2 = ({ children }: { children: ReactNode }) => (
  <div className='grid grid-cols-1 sm:grid-cols-2 gap-5'>{children}</div>
)

type TextProps = Omit<TextFieldProps, 'onChange' | 'value'> & {
  value: string | number
  onChange: (v: string) => void
  maxLength?: number
  min?: string | number
  max?: string | number | null
  step?: string | number
}

export const Text = ({ value, onChange, maxLength, min, max, step, slotProps, ...rest }: TextProps) => (
  <CustomTextField
    fullWidth
    value={value ?? ''}
    onChange={e => onChange(e.target.value)}
    {...rest}
    slotProps={{
      ...slotProps,
      htmlInput: {
        maxLength,
        min,
        max: max === null ? undefined : max,
        step,
        // a required text must contain something other than spaces
        ...(rest.required && (!rest.type || rest.type === 'text') && !rest.multiline ? { pattern: '.*\\S.*', title: 'กรุณากรอกข้อมูล' } : {}),
        ...(rest.type === 'number' ? { inputMode: 'decimal' } : {}),
        ...(slotProps as any)?.htmlInput
      }
    }}
  />
)

type Option = { value: string; label: string }

export const Select = ({
  options,
  emptyLabel,
  ariaLabel,
  ...rest
}: Omit<TextProps, 'maxLength' | 'min' | 'max' | 'step'> & { options: Option[]; emptyLabel?: string; ariaLabel?: string }) => (
  <CustomTextField
    select
    fullWidth
    {...rest}
    value={rest.value ?? ''}
    onChange={e => rest.onChange(e.target.value)}
    slotProps={{
      select: { displayEmpty: true, ...(ariaLabel ? { SelectDisplayProps: { 'aria-label': ariaLabel } } : {}) },
      ...(ariaLabel ? { htmlInput: { 'aria-label': ariaLabel } } : {})
    }}
  >
    {emptyLabel !== undefined && <MenuItem value=''>{emptyLabel}</MenuItem>}
    {options.map(o => (
      <MenuItem key={o.value} value={o.value}>
        {o.label}
      </MenuItem>
    ))}
  </CustomTextField>
)

/** Number typed by the user -> number for the API ('' stays ''). */
export const num = (v: string | number) => (v === '' || v === null || v === undefined ? '' : Number(v))
