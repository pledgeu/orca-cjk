import cjkIcon from '../../../../resources/cjk.png'
import upstreamLogo from '../../../../resources/logo.svg'

export const isCjkDesktop = import.meta.env.DEV && import.meta.env.RENDERER_VITE_CJK_DESKTOP === '1'
export const desktopLogo = isCjkDesktop ? cjkIcon : upstreamLogo
