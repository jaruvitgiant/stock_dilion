import type { ApexOptions } from 'apexcharts'

// Categorical series colours, in FIXED order (colour follows the series, never its rank).
// Validated for colour-blind separation and contrast on the card surface of each mode
// (light #ffffff, dark #2f3349); dark mode uses its own steps, not an automatic flip.
export const SERIES = {
  light: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac'],
  dark: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b']
}

const text = 'var(--mui-palette-text-secondary)'
const divider = 'var(--mui-palette-divider)'

/** Shared look of every chart: quiet grid and axes, legend on top, tooltip on hover. */
export const baseOptions = (mode: 'light' | 'dark', horizontal = false): ApexOptions => ({
  chart: {
    parentHeightOffset: 0,
    toolbar: { show: false },
    zoom: { enabled: false },
    fontFamily: 'inherit',
    animations: { speed: 250 },
    background: 'transparent'
  },
  theme: { mode },
  colors: SERIES[mode],
  dataLabels: { enabled: false },
  stroke: { show: true, width: 2, colors: ['transparent'] },
  legend: {
    position: 'top',
    horizontalAlign: 'left',
    fontSize: '13px',
    labels: { colors: text },
    markers: { offsetX: -3 },
    itemMargin: { horizontal: 10 }
  },
  grid: {
    borderColor: divider,
    strokeDashArray: 4,
    xaxis: { lines: { show: horizontal } },
    yaxis: { lines: { show: !horizontal } },
    padding: { top: -10, right: 8 }
  },
  plotOptions: {
    bar: {
      horizontal,
      borderRadius: 4,
      borderRadiusApplication: 'end',
      columnWidth: '58%',
      barHeight: '62%'
    }
  },
  xaxis: {
    axisBorder: { show: false },
    axisTicks: { show: false },
    labels: { style: { colors: text, fontSize: '13px' } }
  },
  yaxis: { labels: { style: { colors: text, fontSize: '13px' }, maxWidth: 190 } },
  tooltip: { shared: true, intersect: false },
  states: { hover: { filter: { type: 'none' } }, active: { filter: { type: 'none' } } }
})

export const shorten = (s: string, n = 24) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
