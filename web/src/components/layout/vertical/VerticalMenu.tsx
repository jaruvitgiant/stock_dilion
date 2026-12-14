// Next Imports
import { usePathname } from 'next/navigation'

// MUI Imports
import Chip from '@mui/material/Chip'
import { useTheme } from '@mui/material/styles'

// Third-party Imports
import PerfectScrollbar from 'react-perfect-scrollbar'

// Component Imports
import { Menu, MenuItem, MenuSection } from '@menu/vertical-menu'

// Hook Imports
import useVerticalNav from '@menu/hooks/useVerticalNav'
import { useHub } from '@/store/HubProvider'

// Style Imports
import menuItemStyles from '@core/styles/vertical/menuItemStyles'
import menuSectionStyles from '@core/styles/vertical/menuSectionStyles'

// Config Imports
import { navItems, currentNav } from '@configs/navigation'

type Props = {
  scrollMenu: (container: any, isPerfectScrollbar: boolean) => void
}

const VerticalMenu = ({ scrollMenu }: Props) => {
  // Hooks
  const theme = useTheme()
  const verticalNavOptions = useVerticalNav()
  const pathname = usePathname()
  const { dashboard } = useHub()

  // Vars
  const { isBreakpointReached } = verticalNavOptions
  const ScrollWrapper = isBreakpointReached ? 'div' : PerfectScrollbar
  const overdue = dashboard ? dashboard.kpis.overdueCount : 0
  const active = currentNav(pathname)
  const sections = [...new Set(navItems.map(n => n.section))]

  return (
    <ScrollWrapper
      {...(isBreakpointReached
        ? {
            className: 'bs-full overflow-y-auto overflow-x-hidden',
            onScroll: container => scrollMenu(container, false)
          }
        : {
            options: { wheelPropagation: false, suppressScrollX: true },
            onScrollY: container => scrollMenu(container, true)
          })}
    >
      <Menu
        popoutMenuOffset={{ mainAxis: 23 }}
        menuItemStyles={menuItemStyles(verticalNavOptions, theme)}
        renderExpandedMenuItemIcon={{ icon: <i className='tabler-circle text-xs' /> }}
        menuSectionStyles={menuSectionStyles(verticalNavOptions, theme)}
      >
        {sections.map(section => (
          <MenuSection key={section} label={section}>
            {navItems
              .filter(n => n.section === section)
              .map(n => (
                <MenuItem
                  key={n.href}
                  href={n.href}
                  icon={<i className={n.icon} />}
                  exactMatch={false}
                  activeUrl={active && active.href === n.href ? pathname : '\u0000'}
                  suffix={
                    n.href === '/borrow/' && overdue > 0 ? (
                      <Chip label={overdue} size='small' color='error' title={`เกินกำหนดคืน ${overdue} รายการ`} />
                    ) : undefined
                  }
                >
                  {n.label}
                </MenuItem>
              ))}
          </MenuSection>
        ))}
      </Menu>
    </ScrollWrapper>
  )
}

export default VerticalMenu
