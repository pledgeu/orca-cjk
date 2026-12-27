import cjkIcon from '../../../../resources/cjk.png'
import upstreamLogo from '../../../../resources/logo.svg'
import { isCjkDesktop } from './cjk-workspace'

export { isCjkDesktop }
export const desktopLogo = isCjkDesktop ? cjkIcon : upstreamLogo
