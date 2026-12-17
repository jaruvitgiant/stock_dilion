'use client'

import { useHub } from '@/store/HubProvider'
import { DetailDialog, EquipmentDialog } from './EquipmentDialogs'
import { BorrowDialog, ReturnDialog } from './LoanDialogs'
import { ConditionDialog, StockDialog, StockTakeDialog } from './StockDialogs'
import { AssetDialog, AssignDialog, ProjActionDialog, ProjectDialog } from './ProjectDialogs'
import { BatchDialog, QrDialog, ScanDialog } from './QrDialogs'
import { ConfirmDialog, ImportDialog } from './MiscDialogs'

/** Renders whichever dialog is open. Dialogs mount fresh each time, so forms always start clean. */
const DialogHost = () => {
  const { dialog: d, qr, confirm } = useHub()

  return (
    <>
      {d?.type === 'detail' && <DetailDialog key={d.id} id={d.id} />}
      {d?.type === 'eq' && <EquipmentDialog id={d.id} />}
      {d?.type === 'borrow' && <BorrowDialog preId={d.preId} />}
      {d?.type === 'return' && <ReturnDialog eqId={d.eqId} loanId={d.loanId} />}
      {d?.type === 'stock' && <StockDialog key={d.mode} mode={d.mode} preId={d.preId} forProject={d.forProject} />}
      {d?.type === 'project' && <ProjectDialog thenUseId={d.thenUseId} />}
      {d?.type === 'assign' && <AssignDialog preId={d.preId} />}
      {d?.type === 'projAction' && <ProjActionDialog mode={d.mode} eqId={d.eqId} assignmentId={d.assignmentId} />}
      {d?.type === 'asset' && <AssetDialog />}
      {d?.type === 'condition' && <ConditionDialog preId={d.preId} />}
      {d?.type === 'stockTake' && <StockTakeDialog key={d.mode} mode={d.mode} preId={d.preId} />}
      {d?.type === 'scan' && <ScanDialog />}
      {d?.type === 'batch' && <BatchDialog />}
      {d?.type === 'import' && <ImportDialog />}
      {qr && <QrDialog />}
      {confirm && <ConfirmDialog />}
    </>
  )
}

export default DialogHost
