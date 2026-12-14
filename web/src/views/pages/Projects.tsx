'use client'

import { useMemo } from 'react'

import Button from '@mui/material/Button'

import DataTable from '@components/ui/DataTable'
import PageHeader from '@components/ui/PageHeader'
import StatusChip from '@components/ui/StatusChip'
import { useHub } from '@/store/HubProvider'
import { fmtNum } from '@/lib/format'

const Projects = () => {
  const hub = useHub()
  const perm = hub.permissions
  const assignments = useMemo(() => hub.equipment.flatMap(eq => (eq.assignments || []).map(a => ({ eq, a }))), [hub.equipment])
  const assets = useMemo(() => hub.equipment.flatMap(eq => (eq.assets || []).map(ast => ({ eq, ast }))), [hub.equipment])

  return (
    <>
      <PageHeader title='โครงการและครุภัณฑ์ประจำโครงการ' subtitle='จัดสรรอุปกรณ์ให้โครงการ นำกลับคลัง และทะเบียน Serial Number'>
        {perm.canManageProjects && (
          <Button variant='tonal' color='secondary' startIcon={<i className='tabler-plus' />} onClick={() => hub.openDialog({ type: 'project' })}>
            เพิ่มโครงการ
          </Button>
        )}
        {perm.canManageEquipment && (
          <Button variant='tonal' startIcon={<i className='tabler-barcode' />} onClick={hub.openAsset}>
            เพิ่ม Serial Number
          </Button>
        )}
        {perm.canManageProjects && (
          <Button variant='contained' startIcon={<i className='tabler-arrow-up-right' />} onClick={hub.openAssign}>
            จัดสรรอุปกรณ์ให้โครงการ
          </Button>
        )}
      </PageHeader>
      <div className='flex flex-col gap-6'>
        <div className='grid grid-cols-1 xl:grid-cols-2 gap-6'>
          <DataTable
            title='รายชื่อโครงการ'
            rows={hub.masterData.projects}
            rowKey={p => p.id}
            pageSize={5}
            searchText={p => `${p.id} ${p.name} ${p.responsiblePerson || ''}`}
            searchPlaceholder='ค้นหาโครงการ...'
            emptyIcon='tabler-building-factory-2'
            emptyTitle='ยังไม่มีโครงการ'
            emptyHint={perm.canManageProjects ? 'กด "เพิ่มโครงการ" เพื่อสร้างโครงการแรก' : undefined}
            columns={[
              { key: 'id', label: 'รหัส', render: p => p.id },
              { key: 'n', label: 'ชื่อโครงการ', wrap: true, render: p => <span className='text-textPrimary'>{p.name}</span> },
              { key: 'r', label: 'ผู้รับผิดชอบ', render: p => p.responsiblePerson || '–' },
              { key: 'l', label: 'สถานที่', render: p => hub.locName(p.locationId) || '–' },
              { key: 's', label: 'สถานะ', render: p => <StatusChip label={p.status} color='info' /> }
            ]}
          />
          <DataTable
            title='ครุภัณฑ์ที่จัดสรรประจำโครงการ'
            rows={assignments}
            rowKey={r => r.a.assignmentId}
            pageSize={5}
            searchText={r => `${r.a.projectName} ${r.eq.name} ${r.eq.id} ${r.a.responsiblePerson}`}
            searchPlaceholder='ค้นหา โครงการ, อุปกรณ์, ผู้รับผิดชอบ...'
            emptyIcon='tabler-package-export'
            emptyTitle='ยังไม่มีการจัดสรรอุปกรณ์ประจำโครงการ'
            columns={[
              { key: 'p', label: 'โครงการ', render: r => r.a.projectName },
              { key: 'e', label: 'อุปกรณ์', wrap: true, render: r => <span className='text-textPrimary'>{`${r.eq.name} (${r.eq.id})`}</span> },
              { key: 'q', label: 'จำนวนใช้งาน', align: 'right', render: r => `${fmtNum(r.a.remainingQuantity)} ${r.eq.unit}` },
              { key: 'r', label: 'ผู้รับผิดชอบ', render: r => r.a.responsiblePerson },
              { key: 'l', label: 'สถานที่ติดตั้ง', render: r => r.a.locationName || '–' },
              { key: 'd', label: 'วันที่นำออก', render: r => r.a.assignedAt || '–' },
              {
                key: 'act',
                label: 'จัดการ',
                render: r =>
                  perm.canManageProjects ? (
                    <div className='flex gap-2'>
                      <Button size='small' variant='contained' onClick={() => hub.openDialog({ type: 'projAction', mode: 'return', eqId: r.eq.id, assignmentId: r.a.assignmentId })}>
                        นำกลับคลัง
                      </Button>
                      <Button size='small' variant='tonal' color='secondary' onClick={() => hub.openDialog({ type: 'projAction', mode: 'transfer', eqId: r.eq.id, assignmentId: r.a.assignmentId })}>
                        เคลื่อนย้าย
                      </Button>
                    </div>
                  ) : (
                    '–'
                  )
              }
            ]}
          />
        </div>
        <DataTable
          title='ทะเบียนครุภัณฑ์รายชิ้น (Serial Number)'
          rows={assets}
          rowKey={r => r.ast.assetId}
          searchText={r => `${r.ast.assetId} ${r.ast.serialNumber || ''} ${r.eq.id} ${r.eq.name} ${r.ast.locationName || ''}`}
          searchPlaceholder='ค้นหา Serial Number, รหัส, อุปกรณ์...'
          emptyIcon='tabler-barcode'
          emptyTitle='ยังไม่มีทะเบียนครุภัณฑ์รายชิ้น / Serial Number'
          columns={[
            { key: 'id', label: 'รหัสรายชิ้น', render: r => r.ast.assetId },
            { key: 'e', label: 'อุปกรณ์', wrap: true, render: r => <span className='text-textPrimary'>{`${r.eq.id} • ${r.eq.name}`}</span> },
            { key: 'sn', label: 'Serial Number', render: r => r.ast.serialNumber || '–' },
            { key: 'c', label: 'สภาพ', render: r => <StatusChip label={r.ast.condition} /> },
            { key: 'l', label: 'สถานที่', render: r => r.ast.locationName || '–' },
            { key: 'n', label: 'หมายเหตุ', wrap: true, render: r => r.ast.note || '–' }
          ]}
        />
      </div>
    </>
  )
}

export default Projects
