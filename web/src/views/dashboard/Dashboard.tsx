'use client'

// React Imports
import { useMemo } from 'react'

// Next Imports
import Link from 'next/link'

// MUI Imports
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardActionArea from '@mui/material/CardActionArea'
import CardContent from '@mui/material/CardContent'
import MenuItem from '@mui/material/MenuItem'
import Typography from '@mui/material/Typography'

// Component Imports
import CustomAvatar from '@core/components/mui/Avatar'
import CustomTextField from '@core/components/mui/TextField'
import DataTable from '@components/ui/DataTable'
import EmptyState from '@components/ui/EmptyState'
import PageHeader from '@components/ui/PageHeader'
import StatusChip from '@components/ui/StatusChip'
import ChartCard from './ChartCard'

// Type Imports
import type { ThemeColor } from '@core/types'

// Util Imports
import { useHub } from '@/store/HubProvider'
import { TRACKING_LABEL, fmtMoney, fmtNum } from '@/lib/format'
import { SERIES, shorten } from '@/lib/chart'

// Value axis from 0 to a round number just above the longest bar (leaves room for the end label)
const axisTo = (values: number[]) => {
  const top = Math.max(1, ...values) * 1.12
  const step = Math.max(1, Math.ceil(top / 5))

  return { min: 0, max: step * 5, tickAmount: 5 }
}

type Kpi = { title: string; stats: string; subtitle: string; icon: string; color: ThemeColor }

const KpiCard = ({ title, stats, subtitle, icon, color }: Kpi) => (
  <Card className='bs-full'>
    <CardContent className='flex justify-between gap-2'>
      <div className='flex flex-col gap-1 grow min-is-0'>
        <Typography color='text.primary'>{title}</Typography>
        <Typography variant='h4' className='break-words'>
          {stats}
        </Typography>
        <Typography variant='body2'>{subtitle}</Typography>
      </div>
      <CustomAvatar color={color} skin='light' variant='rounded' size={42}>
        <i className={`${icon} text-[26px]`} aria-hidden />
      </CustomAvatar>
    </CardContent>
  </Card>
)

type Quick = { label: string; hint: string; icon: string; color: ThemeColor; onClick?: () => void; href?: string }

const QuickAction = ({ label, hint, icon, color, onClick, href }: Quick) => (
  <Card>
    <CardActionArea {...(href ? { component: Link, href } : { onClick })} className='bs-full'>
      <CardContent className='flex items-center gap-3 !p-4'>
        <CustomAvatar color={color} skin='light' variant='rounded' size={40}>
          <i className={`${icon} text-[22px]`} aria-hidden />
        </CustomAvatar>
        <div className='min-is-0'>
          <Typography color='text.primary' className='font-medium'>
            {label}
          </Typography>
          <Typography variant='body2' className='truncate'>
            {hint}
          </Typography>
        </div>
      </CardContent>
    </CardActionArea>
  </Card>
)

const Dashboard = () => {
  const hub = useHub()
  const { dashboard: d, equipment, permissions: perm } = hub

  const activeLoanCount = useMemo(() => equipment.reduce((n, e) => n + (e.loans ? e.loans.length : 0), 0), [equipment])

  // Figures derived from the item list (each item counted once per chart)
  const derived = useMemo(() => {
    const active = equipment.filter(e => e.isActive)
    const byType = ['Borrowable', 'Consumable', 'Asset'].map(t => active.filter(e => e.trackingType === t).length)
    const catCount = new Map<string, number>()

    active.forEach(e => catCount.set(e.categoryName || 'ไม่ระบุ', (catCount.get(e.categoryName || 'ไม่ระบุ') || 0) + 1))
    const cats = [...catCount.entries()].sort((a, b) => b[1] - a[1])
    const topCats = cats.slice(0, 8)
    const rest = cats.slice(8).reduce((n, c) => n + c[1], 0)

    if (rest > 0) topCats.push(['อื่น ๆ', rest])

    const status: [string, number][] = [
      ['พร้อมใช้งาน', active.filter(e => e.available > 0).length],
      ['กำลังถูกยืม', active.filter(e => e.borrowed > 0).length],
      ['ประจำโครงการ', active.filter(e => e.inUse > 0).length],
      ['ใกล้หมด', active.filter(e => e.isLowStock && !e.isOutOfStock).length],
      ['หมดคลัง', active.filter(e => e.isOutOfStock).length],
      ['ชำรุด / ส่งซ่อม', active.filter(e => e.damaged > 0 || e.repair > 0).length],
      ['เกินกำหนดคืน', active.filter(e => e.isOverdue).length]
    ]

    return { total: active.length, byType, topCats, status }
  }, [equipment])

  if (!d) return <EmptyState loading title='กำลังโหลดภาพรวม...' />

  const k = d.kpis

  const kpis: Kpi[] = [
    { title: 'จำนวนรายการทั้งหมด', stats: fmtNum(k.totalItems) + ' รายการ', subtitle: 'นับตามรหัสอุปกรณ์ไม่ซ้ำ', icon: 'tabler-packages', color: 'primary' },
    { title: 'มูลค่าคลังคงเหลือ', stats: fmtMoney(k.stockValue), subtitle: 'พร้อมใช้ × ราคาต่อหน่วย', icon: 'tabler-coin', color: 'success' },
    { title: 'มูลค่าทรัพย์สินทั้งหมด', stats: fmtMoney(k.totalAssetValue), subtitle: 'ไม่รวมค่าเสื่อม', icon: 'tabler-building-bank', color: 'info' },
    {
      title: 'รายการกำลังถูกยืม',
      stats: fmtNum(k.activeLoanCount) + ' รายการ',
      subtitle: `เกินกำหนดคืน ${fmtNum(k.overdueCount)} รายการ`,
      icon: 'tabler-arrows-exchange',
      color: k.overdueCount > 0 ? 'error' : 'warning'
    },
    {
      title: 'วัสดุใกล้หมด / หมดคลัง',
      stats: fmtNum(k.lowStockCount) + ' / ' + fmtNum(k.outOfStockCount),
      subtitle: `ชำรุด ${fmtNum(k.damagedItemCount)} • ส่งซ่อม ${fmtNum(k.repairItemCount)}`,
      icon: 'tabler-alert-triangle',
      color: k.lowStockCount + k.outOfStockCount > 0 ? 'warning' : 'success'
    }
  ]

  const quick: Quick[] = [
    { label: 'ยืมอุปกรณ์', hint: 'เลือกของแล้วบันทึกผู้ยืม', icon: 'tabler-arrow-up-right', color: 'primary', onClick: () => hub.openBorrow(null) },
    { label: 'คืนอุปกรณ์', hint: activeLoanCount ? `ค้างคืน ${activeLoanCount} รายการ` : 'ไม่มีรายการค้างคืน', icon: 'tabler-arrow-back-up', color: 'info', href: '/borrow/' },
    { label: 'เบิกวัสดุ', hint: 'วัสดุสิ้นเปลือง', icon: 'tabler-bottle', color: 'warning', onClick: () => hub.openStock('issue', null) },
    ...(perm.canReceiveStock
      ? [{ label: 'รับเข้าคลัง', hint: 'เพิ่มยอดคงเหลือ', icon: 'tabler-package-import', color: 'success' as ThemeColor, onClick: () => hub.openStock('receive', null) }]
      : []),
    { label: 'สแกน QR', hint: 'เปิดหน้าอุปกรณ์ทันที', icon: 'tabler-scan', color: 'secondary', onClick: () => hub.openDialog({ type: 'scan' }) },
    { label: 'ค้นหาอุปกรณ์', hint: `ทั้งหมด ${fmtNum(hub.activeEquipment.length)} รายการ`, icon: 'tabler-search', color: 'secondary', href: '/inventory/' }
  ]

  const low = [...d.lowStockItems].sort((a, b) => a.available - a.minimumStock - (b.available - b.minimumStock)).slice(0, 10)
  const cons = [...d.consumableSummary].sort((a, b) => b.consumed - a.consumed).slice(0, 10)
  const statsMax = Math.max(0, ...d.statsSeries.flatMap(x => [x.RECEIVE, x.ISSUE, x.BORROW, x.RETURN]))
  const lowAllZero = low.every(i => !i.available && !i.minimumStock)
  const periodLabel = ({ daily: 'รายวัน', monthly: 'รายเดือน', yearly: 'รายปี' } as Record<string, string>)[hub.dashPeriod]

  return (
    <>
      <PageHeader title='ภาพรวมคลังอุปกรณ์และวัสดุ' subtitle='สรุปสถานะล่าสุด และทางลัดสำหรับงานที่ทำบ่อย'>
        <CustomTextField
          select
          value={hub.dashPeriod}
          onChange={e => hub.setDashPeriod(e.target.value)}
          className='is-[170px]'
          slotProps={{ htmlInput: { 'aria-label': 'ช่วงเวลาสถิติ' } }}
        >
          <MenuItem value='daily'>สถิติรายวัน</MenuItem>
          <MenuItem value='monthly'>สถิติรายเดือน</MenuItem>
          <MenuItem value='yearly'>สถิติรายปี</MenuItem>
        </CustomTextField>
        <Button variant='tonal' startIcon={<i className='tabler-refresh' />} onClick={() => hub.reloadDashboard()}>
          อัปเดตสถิติ
        </Button>
      </PageHeader>

      <div className='flex flex-col gap-6'>
        <section aria-label='ทำรายการด่วน' className='grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4'>
          {quick.map(q => (
            <QuickAction key={q.label} {...q} />
          ))}
        </section>

        <section aria-label='ตัวเลขสำคัญ' className='grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-6'>
          {kpis.map(c => (
            <KpiCard key={c.title} {...c} />
          ))}
        </section>

        <div className='grid grid-cols-1 lg:grid-cols-3 gap-6'>
          <div className='lg:col-span-2'>
            <ChartCard
              title='การเคลื่อนไหวของคลัง'
              subheader={`จำนวนธุรกรรม${periodLabel} — รับเข้า / เบิกออก / ยืม / คืน`}
              type='bar'
              height={330}
              empty={!d.statsSeries.length}
              emptyTitle='ยังไม่มีข้อมูลธุรกรรมในช่วงเวลานี้'
              series={[
                { name: 'รับเข้า', data: d.statsSeries.map(s => s.RECEIVE) },
                { name: 'เบิกออก', data: d.statsSeries.map(s => s.ISSUE) },
                { name: 'ยืม', data: d.statsSeries.map(s => s.BORROW) },
                { name: 'คืน', data: d.statsSeries.map(s => s.RETURN) }
              ]}
              options={base => ({
                ...base,
                xaxis: { ...base.xaxis, categories: d.statsSeries.map(s => s.period) },
                yaxis: {
                  ...base.yaxis,
                  min: 0,
                  ...(statsMax < 5 ? { max: Math.max(1, statsMax), tickAmount: Math.max(1, statsMax) } : { forceNiceScale: true }),
                  labels: { ...(base.yaxis as any).labels, formatter: (v: number) => fmtNum(Math.round(v)) }
                },
                tooltip: { ...base.tooltip, y: { formatter: (v: number) => `${fmtNum(v)} ครั้ง` } }
              })}
            />
          </div>
          <ChartCard
            title='สัดส่วนประเภทรายการ'
            subheader={`รวม ${fmtNum(derived.total)} รายการที่ใช้งานอยู่`}
            type='donut'
            height={330}
            empty={!derived.total}
            emptyTitle='ยังไม่มีรายการในคลัง'
            series={derived.byType}
            options={(base, mode) => ({
              ...base,
              labels: ['Borrowable', 'Consumable', 'Asset'].map(t => TRACKING_LABEL[t]),
              stroke: { width: 2, colors: ['var(--mui-palette-background-paper)'] },
              legend: { ...base.legend, position: 'bottom', horizontalAlign: 'center' },
              dataLabels: {
                enabled: true,
                formatter: (v: number) => `${Math.round(v)}%`,
                style: { fontSize: '13px', fontWeight: 500, colors: ['#fff'] },
                dropShadow: { enabled: false }
              },
              tooltip: { y: { formatter: (v: number) => `${fmtNum(v)} รายการ` } },
              plotOptions: {
                pie: {
                  donut: {
                    size: '68%',
                    labels: {
                      show: true,
                      value: { fontSize: '1.5rem', fontWeight: 500, color: 'var(--mui-palette-text-primary)', formatter: v => fmtNum(v) },
                      name: { fontSize: '13px', color: 'var(--mui-palette-text-secondary)' },
                      total: {
                        show: true,
                        label: 'ทั้งหมด',
                        fontSize: '13px',
                        color: 'var(--mui-palette-text-secondary)',
                        formatter: () => fmtNum(derived.total)
                      }
                    }
                  }
                }
              },
              colors: SERIES[mode].slice(0, 3)
            })}
          />
        </div>

        <div className='grid grid-cols-1 lg:grid-cols-2 gap-6'>
          <ChartCard
            title='จำนวนรายการตามสถานะ'
            subheader='หนึ่งรายการอาจอยู่ได้มากกว่าหนึ่งสถานะ'
            type='bar'
            horizontal
            height={320}
            empty={!derived.total}
            emptyTitle='ยังไม่มีรายการในคลัง'
            series={[{ name: 'จำนวนรายการ', data: derived.status.map(s => s[1]) }]}
            options={base => ({
              ...base,
              legend: { show: false },
              xaxis: { ...base.xaxis, ...axisTo(derived.status.map(s => s[1])), categories: derived.status.map(s => s[0]), labels: { ...base.xaxis!.labels, formatter: (v: string) => fmtNum(Math.round(Number(v))) } },
              dataLabels: {
                enabled: true,
                textAnchor: 'start',
                offsetX: 6,
                formatter: (v: number) => fmtNum(v),
                style: { fontSize: '13px', fontWeight: 500, colors: ['var(--mui-palette-text-primary)'] }
              },
              plotOptions: { bar: { ...base.plotOptions!.bar, dataLabels: { position: 'top' } } },
              tooltip: { y: { formatter: (v: number) => `${fmtNum(v)} รายการ` } }
            })}
          />
          <ChartCard
            title='จำนวนรายการตามหมวดหมู่'
            subheader='หมวดหมู่ที่มีรายการมากที่สุด'
            type='bar'
            horizontal
            height={320}
            empty={!derived.topCats.length}
            emptyTitle='ยังไม่มีรายการในคลัง'
            series={[{ name: 'จำนวนรายการ', data: derived.topCats.map(c => c[1]) }]}
            options={base => ({
              ...base,
              legend: { show: false },
              xaxis: { ...base.xaxis, ...axisTo(derived.topCats.map(c => c[1])), categories: derived.topCats.map(c => shorten(c[0])), labels: { ...base.xaxis!.labels, formatter: (v: string) => fmtNum(Math.round(Number(v))) } },
              dataLabels: {
                enabled: true,
                textAnchor: 'start',
                offsetX: 6,
                formatter: (v: number) => fmtNum(v),
                style: { fontSize: '13px', fontWeight: 500, colors: ['var(--mui-palette-text-primary)'] }
              },
              plotOptions: { bar: { ...base.plotOptions!.bar, dataLabels: { position: 'top' } } },
              tooltip: { y: { formatter: (v: number) => `${fmtNum(v)} รายการ` } }
            })}
          />
        </div>

        <div className='grid grid-cols-1 lg:grid-cols-2 gap-6'>
          <ChartCard
            title='วัสดุใกล้หมดเทียบเกณฑ์ขั้นต่ำ'
            subheader='10 รายการที่ต่ำกว่าเกณฑ์มากที่สุด (หน่วยตามแต่ละรายการ)'
            type='bar'
            horizontal
            height={Math.max(240, low.length * 46 + 70)}
            empty={!low.length || lowAllZero}
            emptyTitle={low.length ? `${low.length} รายการหมดคลัง (คงเหลือ 0) — ดูรายละเอียดในตารางแจ้งเตือนด้านล่าง` : 'ไม่มีรายการใกล้หมดหรือหมดคลัง'}
            series={[
              { name: 'คงเหลือ', data: low.map(i => i.available) },
              { name: 'เกณฑ์ขั้นต่ำ', data: low.map(i => i.minimumStock) }
            ]}
            options={base => ({
              ...base,
              xaxis: { ...base.xaxis, categories: low.map(i => shorten(i.name)) },
              tooltip: { ...base.tooltip, y: { formatter: (v: number, o: any) => `${fmtNum(v)} ${low[o.dataPointIndex]?.unit || ''}` } }
            })}
          />
          <ChartCard
            title='การใช้วัสดุสิ้นเปลือง'
            subheader='10 รายการที่เบิกใช้มากที่สุด (หน่วยตามแต่ละรายการ)'
            type='bar'
            horizontal
            height={Math.max(240, cons.length * 56 + 70)}
            empty={!cons.length}
            emptyTitle='ยังไม่มีรายการวัสดุสิ้นเปลือง'
            action={
              <Button component={Link} href='/consumables/' size='small'>
                ดูทั้งหมด
              </Button>
            }
            series={[
              { name: 'รับเข้า', data: cons.map(c => c.received) },
              { name: 'ใช้ไป (เบิก)', data: cons.map(c => c.consumed) },
              { name: 'คงเหลือ', data: cons.map(c => c.available) }
            ]}
            options={base => ({
              ...base,
              xaxis: { ...base.xaxis, categories: cons.map(c => shorten(c.name)) },
              tooltip: { ...base.tooltip, y: { formatter: (v: number, o: any) => `${fmtNum(v)} ${cons[o.dataPointIndex]?.unit || ''}` } }
            })}
          />
        </div>

        <div className='grid grid-cols-1 xl:grid-cols-2 gap-6'>
          <DataTable
            title='ผู้กำลังยืมและรายการเกินกำหนด'
            rows={d.activeBorrowers}
            rowKey={b => b.loanId}
            pageSize={5}
            searchText={b => `${b.borrowerName} ${b.equipmentName} ${b.equipmentId}`}
            searchPlaceholder='ค้นหาผู้ยืมหรืออุปกรณ์...'
            emptyIcon='tabler-circle-check'
            emptyTitle='ไม่มีรายการยืมค้างคืน'
            columns={[
              { key: 'who', label: 'ผู้ยืม', render: b => b.borrowerName },
              { key: 'eq', label: 'อุปกรณ์', render: b => `${b.equipmentName} (${b.equipmentId})` },
              { key: 'qty', label: 'ค้างคืน', align: 'right', render: b => `${fmtNum(b.outstandingQuantity)} ${b.unit}` },
              { key: 'due', label: 'กำหนดคืน', render: b => b.dueDate || 'ไม่กำหนด' },
              { key: 'st', label: 'สถานะ', render: b => <StatusChip label={b.isOverdue ? 'เกินกำหนดคืน' : b.duration || 'ยืมอยู่'} color={b.isOverdue ? 'error' : 'warning'} /> }
            ]}
          />
          <DataTable
            title='แจ้งเตือนวัสดุใกล้หมด / หมดคลัง'
            rows={d.lowStockItems}
            rowKey={i => i.id + i.status}
            pageSize={5}
            searchText={i => `${i.name} ${i.id}`}
            searchPlaceholder='ค้นหาวัสดุ...'
            emptyIcon='tabler-circle-check'
            emptyTitle='ไม่มีรายการใกล้หมดหรือหมดคลัง'
            columns={[
              { key: 'n', label: 'อุปกรณ์/วัสดุ', render: i => `${i.name} (${i.id})` },
              { key: 'a', label: 'คงเหลือ', align: 'right', render: i => `${fmtNum(i.available)} ${i.unit}` },
              { key: 'm', label: 'เกณฑ์ขั้นต่ำ', align: 'right', render: i => `${fmtNum(i.minimumStock)} ${i.unit}` },
              { key: 's', label: 'สถานะ', render: i => <StatusChip label={i.status} /> }
            ]}
          />
        </div>

        <DataTable
          title='สรุปจำนวนแยกตามหน่วยนับ'
          subheader='ไม่รวมจำนวนต่างหน่วยเข้าด้วยกัน'
          rows={d.unitSummaries}
          rowKey={u => u.unit}
          emptyTitle='ยังไม่มีข้อมูลสต็อก'
          columns={[
            { key: 'u', label: 'หน่วยนับ', render: u => u.unit },
            { key: 'c', label: 'จำนวนรายการ', align: 'right', render: u => fmtNum(u.itemCount) },
            { key: 'a', label: 'พร้อมใช้', align: 'right', render: u => fmtNum(u.available) },
            { key: 'b', label: 'ถูกยืม', align: 'right', render: u => fmtNum(u.borrowed) },
            { key: 'i', label: 'ประจำโครงการ', align: 'right', render: u => fmtNum(u.inUse) },
            { key: 'd', label: 'ชำรุด/ซ่อม', align: 'right', render: u => fmtNum(u.damaged + u.repair) },
            { key: 't', label: 'รวมตามบัญชี', align: 'right', render: u => fmtNum(u.totalBook) }
          ]}
        />
      </div>
    </>
  )
}

export default Dashboard
