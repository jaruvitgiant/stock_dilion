'use client'

// React Imports
import { useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'

// MUI Imports
import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import Typography from '@mui/material/Typography'
import type { ButtonProps } from '@mui/material/Button'
import type { DialogProps } from '@mui/material/Dialog'

// Component Imports
import DialogCloseButton from '@components/dialogs/DialogCloseButton'

/** Runs one save at a time and keeps the server's error message next to the form. */
export const useSubmit = () => {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)

  const run = async (fn: () => Promise<void>) => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')

    try {
      await fn()
    } catch (err: any) {
      setError(err?.message || 'เกิดข้อผิดพลาด กรุณาลองใหม่')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  return { busy, error, setError, run }
}

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement

// Says in Thai what is wrong with a field (the browser's own bubbles follow the browser language)
const describeInvalid = (el: Field) => {
  const raw = el.closest('.MuiFormControl-root')?.querySelector('label')?.textContent || 'ข้อมูล'
  const label = raw.replace(/\s*\*\s*$/, '').trim()
  const v = el.validity
  const input = el as HTMLInputElement

  if (v.valueMissing || v.patternMismatch) return `กรุณากรอก “${label}”`
  if (v.badInput) return `“${label}” ต้องเป็นตัวเลข`
  if (v.rangeOverflow) return `“${label}” ต้องไม่เกิน ${input.max}`
  if (v.rangeUnderflow) return `“${label}” ต้องไม่น้อยกว่า ${input.min}`
  if (v.stepMismatch) return `“${label}” ต้องเป็นจำนวนเต็ม (หน่วยนี้ไม่รองรับทศนิยม)`
  if (v.typeMismatch) return `“${label}” มีรูปแบบไม่ถูกต้อง`
  if (v.tooLong) return `“${label}” ยาวเกินกำหนด`

  return `“${label}” ไม่ถูกต้อง`
}

type Props = {
  title: string
  subtitle?: ReactNode
  onClose: () => void
  onSubmit?: () => void
  submitText?: string
  submitColor?: ButtonProps['color']
  submitDisabled?: boolean
  cancelText?: string
  busy?: boolean
  error?: string
  maxWidth?: DialogProps['maxWidth']
  extraActions?: ReactNode
  children: ReactNode
}

/** Every dialog of the app: same title, same error box, same button order (cancel, then the main action). */
const FormDialog = (props: Props) => {
  const { title, subtitle, onClose, onSubmit, busy, children } = props
  const [invalid, setInvalid] = useState('')
  const error = invalid || props.error

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    e.stopPropagation()
    if (!onSubmit || busy) return

    const bad = [...e.currentTarget.elements].find(el => 'validity' in el && !(el as Field).validity.valid) as Field | undefined

    if (bad) {
      setInvalid(describeInvalid(bad))
      bad.focus()

      return
    }

    setInvalid('')
    onSubmit()
  }

  return (
    <Dialog
      open
      fullWidth
      maxWidth={props.maxWidth || 'sm'}
      scroll='body'
      onClose={busy ? undefined : onClose}
      closeAfterTransition={false}
      sx={{ '& .MuiDialog-paper': { overflow: 'visible' } }}
    >
      <form onSubmit={handleSubmit} noValidate>
        <DialogCloseButton onClick={onClose} disableRipple aria-label='ปิด' disabled={busy}>
          <i className='tabler-x' />
        </DialogCloseButton>
        <DialogTitle className='flex flex-col gap-1 sm:pbs-10 sm:pbe-4 sm:pli-10'>
          <span className='text-xl font-medium'>{title}</span>
          {subtitle && (
            <Typography component='span' variant='body2'>
              {subtitle}
            </Typography>
          )}
        </DialogTitle>
        <DialogContent className='flex flex-col gap-5 sm:pli-10 !pbs-2'>
          {children}
          {error && (
            <Alert severity='error' className='whitespace-pre-line'>
              {error}
            </Alert>
          )}
        </DialogContent>
        <DialogActions className='flex-wrap gap-2 sm:pbe-10 sm:pli-10'>
          {props.extraActions}
          <Button variant='tonal' color='secondary' onClick={onClose} disabled={busy}>
            {props.cancelText || (onSubmit ? 'ยกเลิก' : 'ปิด')}
          </Button>
          {onSubmit && (
            <Button
              type='submit'
              variant='contained'
              color={props.submitColor || 'primary'}
              disabled={busy || props.submitDisabled}
            >
              {busy ? 'กำลังบันทึก...' : props.submitText || 'บันทึก'}
            </Button>
          )}
        </DialogActions>
      </form>
    </Dialog>
  )
}

export default FormDialog
