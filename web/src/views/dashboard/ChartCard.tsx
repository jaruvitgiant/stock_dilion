'use client'

// Next Imports
import dynamic from 'next/dynamic'

// MUI Imports
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'
import CardHeader from '@mui/material/CardHeader'
import { useColorScheme } from '@mui/material/styles'

// Third-party Imports
import type { ApexOptions } from 'apexcharts'

// Component Imports
import EmptyState from '@components/ui/EmptyState'

// Util Imports
import { baseOptions } from '@/lib/chart'

const AppReactApexCharts = dynamic(() => import('@/libs/styles/AppReactApexCharts'), { ssr: false })

export const useChartMode = (): 'light' | 'dark' => {
  const { mode, systemMode } = useColorScheme()

  return (mode === 'system' ? systemMode : mode) === 'dark' ? 'dark' : 'light'
}

type Props = {
  title: string
  subheader?: string
  type: 'bar' | 'donut'
  height?: number
  horizontal?: boolean
  series: ApexOptions['series']
  options: (base: ApexOptions, mode: 'light' | 'dark') => ApexOptions
  empty: boolean
  emptyTitle: string
  action?: React.ReactNode
}

const ChartCard = (props: Props) => {
  const mode = useChartMode()

  return (
    <Card className='bs-full'>
      <CardHeader title={props.title} subheader={props.subheader} action={props.action} />
      <CardContent>
        {props.empty ? (
          <EmptyState icon='tabler-chart-bar-off' title={props.emptyTitle} />
        ) : (
          <AppReactApexCharts
            key={mode}
            type={props.type}
            width='100%'
            height={props.height || 320}
            series={props.series}
            options={props.options(baseOptions(mode, props.horizontal), mode)}
          />
        )}
      </CardContent>
    </Card>
  )
}

export default ChartCard
