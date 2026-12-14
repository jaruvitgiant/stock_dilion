'use client'

// Component Imports
import CustomAutocomplete from '@core/components/mui/Autocomplete'
import CustomTextField from '@core/components/mui/TextField'

// Type Imports
import type { Equipment } from '@/lib/types'

type Props = {
  label: string
  options: Equipment[]
  value: string
  onChange: (id: string) => void
  optionLabel: (e: Equipment) => string
  helperText?: string
  autoFocus?: boolean
}

/** Pick one item by typing part of its name or code — no scrolling through a long list. */
const EquipmentSelect = ({ label, options, value, onChange, optionLabel, helperText, autoFocus }: Props) => (
  <CustomAutocomplete
    fullWidth
    disableClearable
    options={options}
    value={(options.find(e => e.id === value) || null) as Equipment}
    onChange={(_, v) => onChange(v ? v.id : '')}
    getOptionLabel={optionLabel}
    getOptionKey={e => e.id}
    isOptionEqualToValue={(a, b) => a.id === b.id}
    noOptionsText='ไม่พบรายการที่ค้นหา'
    renderInput={params => (
      <CustomTextField
        {...params}
        label={label}
        required
        autoFocus={autoFocus}
        placeholder='พิมพ์ชื่อหรือรหัสเพื่อค้นหา'
        helperText={helperText}
      />
    )}
  />
)

export default EquipmentSelect
