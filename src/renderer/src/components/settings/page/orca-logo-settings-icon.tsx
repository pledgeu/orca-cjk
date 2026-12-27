import { createElement } from 'react'
import type { LucideProps } from 'lucide-react'
import { desktopLogo, isCjkDesktop } from '@/app-shell/desktop-brand'
import { cn } from '@/lib/class-names'

export function OrcaLogoSettingsIcon({ className }: LucideProps): React.JSX.Element {
  return createElement('img', {
    src: desktopLogo,
    alt: '',
    'aria-hidden': true,
    className: cn('object-contain', !isCjkDesktop && 'invert dark:invert-0', className)
  })
}
