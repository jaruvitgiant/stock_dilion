// MUI Imports
import Chip from '@mui/material/Chip'

// Type Imports
import type { ThemeColor } from '@core/types'

// Util Imports
import { statusColor } from '@/lib/format'

/** Status label as a tonal chip. Colour comes from one shared mapping; the text always carries the meaning. */
const StatusChip = ({ label, color }: { label: string; color?: ThemeColor }) => (
  <Chip label={label} size='small' variant='tonal' color={color || statusColor(label)} />
)

export default StatusChip
