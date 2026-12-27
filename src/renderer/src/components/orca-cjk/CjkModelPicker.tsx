// @protected-copy scope=file
import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'

export function ModelPicker({
  label,
  models,
  value,
  onChange,
  missing
}: {
  label: string
  models: string[]
  value: string
  onChange: (model: string) => void
  missing: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const title = t('orcaCjk.chooseModel', 'Choose a model for {{label}}', { label })
  return (
    <div className="relative min-w-0">
      <Input
        variant="code"
        className="h-8"
        aria-label={t('orcaCjk.modelLabel', '{{label}} model ID', { label })}
        spellCheck={false}
        maxLength={256}
        placeholder={
          models.length
            ? t('orcaCjk.selectOrEnter', 'Select or enter a model ID')
            : t('orcaCjk.enterModel', 'Enter a model ID')
        }
        adornment={models.length ? 'trailing' : 'none'}
        aria-invalid={missing}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {models.length > 0 && (
        <Popover open={open} onOpenChange={setOpen}>
          <Tooltip>
            <TooltipTrigger asChild>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  size="icon-toolbar"
                  variant="ghost"
                  className="absolute top-0.5 right-0.5"
                  aria-label={title}
                >
                  <ChevronDown />
                </Button>
              </PopoverTrigger>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {title}
            </TooltipContent>
          </Tooltip>
          <PopoverContent tone="security" className="w-80 max-w-[calc(100vw-2rem)]" wheelScroll>
            <Command label={title}>
              <CommandInput placeholder={t('orcaCjk.searchModel', 'Search model IDs')} />
              <CommandList className="max-h-60">
                <CommandEmpty>
                  {t('orcaCjk.noMatch', 'No matches. Enter a model ID directly.')}
                </CommandEmpty>
                {models.map((id) => (
                  <CommandItem
                    key={id}
                    value={id}
                    selection="palette"
                    className="wrap-anywhere"
                    onSelect={() => {
                      onChange(id)
                      setOpen(false)
                    }}
                  >
                    {id}
                  </CommandItem>
                ))}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      )}
    </div>
  )
}
