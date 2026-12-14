'use client'

// React Imports
import { useEffect, useState } from 'react'

// Type Imports
import type { ChildrenType, Mode, SystemMode } from '@core/types'
import type { Settings } from '@core/contexts/settingsContext'

// Context Imports
import { VerticalNavProvider } from '@menu/contexts/verticalNavContext'
import { SettingsProvider } from '@core/contexts/settingsContext'
import ThemeProvider from '@components/theme'
import { HubProvider } from '@/store/HubProvider'

// Styled Component Imports
import AppReactToastify from '@/libs/styles/AppReactToastify'

// Config Imports
import themeConfig from '@configs/themeConfig'

// The app is a static export: theme settings live in a browser cookie, so they are read on the
// client (the template reads them on the server). Nothing renders until that first read, which
// keeps the first paint in the right colour scheme.
const readSettingsCookie = (): Settings => {
  try {
    const hit = document.cookie.split('; ').find(c => c.startsWith(themeConfig.settingsCookieName + '='))

    return hit ? JSON.parse(decodeURIComponent(hit.split('=').slice(1).join('='))) : {}
  } catch {
    return {}
  }
}

const Providers = ({ children }: ChildrenType) => {
  const [boot, setBoot] = useState<{ settings: Settings; mode: Mode; systemMode: SystemMode } | null>(null)

  useEffect(() => {
    const settings = readSettingsCookie()

    setBoot({
      settings,
      mode: settings.mode || themeConfig.mode,
      systemMode: window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    })
  }, [])

  if (!boot) return null

  return (
    <VerticalNavProvider>
      <SettingsProvider settingsCookie={boot.settings} mode={boot.mode}>
        <ThemeProvider direction='ltr' systemMode={boot.systemMode}>
          <HubProvider>{children}</HubProvider>
          <AppReactToastify hideProgressBar autoClose={3800} />
        </ThemeProvider>
      </SettingsProvider>
    </VerticalNavProvider>
  )
}

export default Providers
