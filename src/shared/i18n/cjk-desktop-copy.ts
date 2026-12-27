import { isCatalogObject } from './i18n-catalog-object'

// Brand only the desktop shell. Accounts, remote services, integrations and upstream links keep their names.
const desktopSections = [
  'menu.',
  'tray.',
  'settings.general.about.',
  'settings.about.channel.',
  'components.onboarding.',
  'auto.components.onboarding.',
  'auto.components.Landing.',
  'auto.components.sidebar.SidebarSettingsHelpMenu.',
  'auto.components.settings.GeneralUpdateSettingsSection.',
  'auto.components.status.bar.ResourceUsageStatusSegment.',
  'app.recoverableError.',
  'agentCliUpdate.',
  'installedBundleReplaced.',
  'rendererRecovery.'
]

const desktopLabels = new Set([
  'auto.App.5096cbbc86',
  'auto.components.settings.appearance.search.18b4c4c30b',
  'auto.components.crash.report.CrashReportDialog.835037edc9',
  'auto.main.window.dashboard.popout.window.title',
  'resourceManager.owner.orca',
  'statusBar.attention.orca',
  'updates.installOnQuit.quit',
  'native.dialog.spaceTitle'
])

export function cjkDesktopCopy(key: string, text: string): string {
  if (key === 'menu.showMobileButton' || (!text.includes('Orca') && text !== 'ORCA')) {
    return text
  }
  if (!desktopLabels.has(key) && !desktopSections.some((prefix) => key.startsWith(prefix))) {
    return text
  }
  return text === 'ORCA' ? 'cjk' : text.replaceAll('Orca', 'cjk')
}

// Apply the name before interpolation so a project or file named Orca remains untouched.
export function cjkDesktopCatalog(
  catalog: Record<string, unknown>,
  prefix = ''
): Record<string, unknown> {
  const result = { ...catalog }
  for (const [key, value] of Object.entries(catalog)) {
    if (typeof value === 'string') {
      result[key] = cjkDesktopCopy(`${prefix}${key}`, value)
    } else if (isCatalogObject(value)) {
      result[key] = cjkDesktopCatalog(value, `${prefix}${key}.`)
    }
  }
  return result
}
