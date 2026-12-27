import { app } from 'electron'
import cjkIcon from '../../../../resources/cjk.png?asset'
import classicIcon from '../../../../resources/icon.png?asset'
import classicDevIcon from '../../../../resources/icon-dev.png?asset'
import classicDevMacIcon from '../../../../resources/icon-dev-mac.png?asset'

export function classicAppIcon(): string {
  if (app?.isPackaged) {
    return classicIcon
  }
  if (process.env.ORCA_CJK_DEV === '1') {
    return cjkIcon
  }
  return process.platform === 'darwin' ? classicDevMacIcon : classicDevIcon
}
