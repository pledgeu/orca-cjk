import type { OrcaCjkApi } from '#shared/orca-cjk'
import cjkIcon from '../../../../../resources/cjk.png'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { Connection } from './CjkConnection'
import { Documents } from './CjkDocuments'
import { Evaluation } from './CjkEvaluation'
import { History } from './CjkHistory'
import { Limits } from './CjkLimits'
import { Estimate, Prices } from './CjkPrices'
import { Results } from './CjkResults'
import { Skills, updateSkill } from './CjkSkills'
import { Team } from './CjkTeam'
import { Template } from './CjkTemplate'
import { Actions } from './CjkActions'
import { useCjkWorkbench } from './use-cjk-workbench'

type Workbench = ReturnType<typeof useCjkWorkbench>

const CJK_BRAND = 'cjk'

function Setup({
  api,
  workbench: w
}: {
  api: OrcaCjkApi
  workbench: Workbench
}): React.JSX.Element | null {
  const t = useTranslate()
  const {
    profile,
    models,
    config,
    setConfig,
    prompt,
    setPrompt,
    attempted,
    setError,
    library,
    changes
  } = w
  if (!profile) {
    return null
  }
  return (
    <>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label htmlFor="cjk-task">{t('orcaCjk.prompt', 'Task')}</Label>
          <Template api={api} config={config} />
        </div>
        <Textarea
          id="cjk-task"
          className="min-h-24 resize-y"
          maxLength={64000}
          placeholder={t(
            'orcaCjk.promptPlaceholder',
            'Describe the goal, supporting materials and expected output…'
          )}
          value={prompt}
          aria-invalid={attempted && !prompt.trim()}
          onChange={(e) => {
            setPrompt(e.target.value)
            setError('')
          }}
        />
      </div>
      <Team
        config={config}
        keys={profile.keys}
        models={models}
        library={library}
        onManage={() => w.setPage('skills')}
        attempted={attempted}
        onChange={(next) => {
          setConfig(next)
          setError('')
        }}
      />
      {config.mode === 'single' && (
        <Documents selection={w.selection} disabled={w.running || w.busy} />
      )}
      {changes.map(({ saved, latest, key }) => (
        <div key={key} className="flex flex-wrap items-center gap-2 rounded-md border p-3">
          <span role="status" className="mr-auto text-sm wrap-anywhere">
            {latest
              ? t('orcaCjk.changed', 'Skill changed')
              : t('orcaCjk.missingFile', 'Skill unavailable in this library')}{' '}
            · {saved.name} · {saved.digest?.slice(0, 8)}{' '}
            {latest && <>→ {latest.digest?.slice(0, 8)}</>}
          </span>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              w.keepVersion(key)
              setError('')
            }}
          >
            {t('orcaCjk.keepVersion', 'Use saved version')}
          </Button>
          <Button
            variant="outline"
            size="xs"
            onClick={() => {
              setConfig(updateSkill(config, saved, latest))
              setError('')
            }}
          >
            {latest
              ? t('orcaCjk.useLatest', 'Use new version')
              : t('orcaCjk.detach', 'Remove from setup')}
          </Button>
        </div>
      ))}
      <Limits
        config={config}
        documentMinimum={w.selection.documents?.minimumCalls}
        onChange={(next) => {
          setConfig(next)
          setError('')
        }}
      />
      {!w.selection.documents && (
        <Estimate config={config} prompt={prompt} prices={w.prices} profile={profile} />
      )}
    </>
  )
}

function WorkbenchPanel({
  children,
  ...props
}: Pick<
  React.ComponentProps<typeof TabsContent>,
  'value' | 'children' | 'forceMount' | 'inert'
>): React.JSX.Element {
  return (
    <TabsContent {...props} className="min-h-0 data-[state=inactive]:hidden">
      <div className="scrollbar-sleek h-full space-y-5 overflow-y-auto px-5 py-2">{children}</div>
    </TabsContent>
  )
}

export default function CjkWorkbench({
  api,
  open,
  onOpenChange
}: {
  api: OrcaCjkApi
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const w = useCjkWorkbench(api, open)
  const {
    profile,
    setProfile,
    config,
    setConfig,
    run,
    running,
    page,
    setPage,
    error,
    setError,
    prices,
    setPrices,
    library,
    setLibrary
  } = w
  const pages = {
    setup: t('orcaCjk.setup', 'Setup'),
    connections: t('orcaCjk.connections', 'Connections'),
    skills: t('orcaCjk.skills', 'Skills'),
    prices: t('orcaCjk.prices', 'Rates'),
    results: t('orcaCjk.results', 'Results'),
    history: t('orcaCjk.history', 'History'),
    evaluation: t('orcaCjk.evaluation', 'Evaluation')
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="orca-cjk-dialog"
        size="flush"
        surface="security"
        className="flex h-[min(45rem,calc(100dvh-3rem))] flex-col overflow-hidden sm:max-w-[min(58rem,calc(100vw-2rem))]"
      >
        <Tabs
          value={page}
          onValueChange={(id) => {
            setPage(id)
            setError('')
          }}
          className="min-h-0 flex-1"
        >
          <div className="flex flex-wrap items-center gap-3 border-b px-5 py-3 pr-12">
            <div className="mr-auto">
              <DialogTitle size="compact">
                <span className="flex items-center gap-2">
                  <img src={cjkIcon} alt="" draggable={false} className="size-6 shrink-0" />
                  {CJK_BRAND}
                  <span className="font-medium text-muted-foreground">
                    {t('orcaCjk.title', 'Models & Skills')}
                  </span>
                </span>
              </DialogTitle>
            </div>
            <DialogDescription className="sr-only">
              {t(
                'orcaCjk.description',
                'Assign models and skills to work together on a text task using your gateway.'
              )}
            </DialogDescription>
            {profile && (
              <div className="scrollbar-sleek max-w-full overflow-auto">
                <TabsList size="sm" aria-label={t('orcaCjk.title', 'Models & Skills')}>
                  {Object.entries(pages).map(([id, label]) => (
                    <TabsTrigger
                      key={id}
                      value={id}
                      disabled={
                        w.busy || w.connecting || w.selection.choosing || (id === 'results' && !run)
                      }
                    >
                      {id === 'results' && running && <LoadingSpinner className="size-3" />}
                      {label}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </div>
            )}
          </div>
          {profile ? (
            <>
              <WorkbenchPanel value="setup" inert={w.busy}>
                <Setup api={api} workbench={w} />
              </WorkbenchPanel>
              <WorkbenchPanel value="connections">
                <Connection
                  api={api}
                  profile={profile}
                  onProfile={(next) => {
                    setProfile(next)
                    if (next.keys.length < profile.keys.length) {
                      setPrices((list) =>
                        list.filter((price) => next.keys.some((k) => k.id === price.keyId))
                      )
                    }
                  }}
                  onModels={(id, list) =>
                    setProfile(
                      (prev) =>
                        prev && {
                          ...prev,
                          keys: prev.keys.map((k) => (k.id === id ? { ...k, models: list } : k))
                        }
                    )
                  }
                  busy={w.connecting}
                  locked={running}
                  onBusy={w.setConnecting}
                />
                {profile.keys.length > 0 && (
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={w.connecting}
                      onClick={() => setPage('setup')}
                    >
                      {t('orcaCjk.back', 'Back to setup')}
                    </Button>
                  </div>
                )}
              </WorkbenchPanel>
              <WorkbenchPanel value="skills" forceMount>
                <Skills
                  api={api}
                  config={config}
                  library={library}
                  onChange={setConfig}
                  onLibrary={setLibrary}
                />
              </WorkbenchPanel>
              <WorkbenchPanel value="prices" forceMount>
                <Prices
                  api={api}
                  profile={profile}
                  prices={prices}
                  onChange={setPrices}
                  onConnect={() => setPage('connections')}
                />
              </WorkbenchPanel>
              <WorkbenchPanel value="results">
                {run && (
                  <Results
                    key={run.id}
                    run={run}
                    prices={prices}
                    onStop={running ? (id) => void w.stop(id) : undefined}
                    onRetry={w.retry}
                  />
                )}
              </WorkbenchPanel>
              <WorkbenchPanel value="history">
                <History
                  api={api}
                  prices={prices}
                  onRetry={w.retry}
                  onDelete={w.forget}
                  running={running}
                  onLive={() => setPage('results')}
                  onNew={() => setPage('setup')}
                />
              </WorkbenchPanel>
              <WorkbenchPanel value="evaluation">
                <Evaluation api={api} />
              </WorkbenchPanel>
              <Actions api={api} workbench={w} />
            </>
          ) : (
            <div className="flex items-center gap-3 p-6 text-sm">
              {error ? (
                <>
                  <p role="alert">{error}</p>
                  <Button variant="outline" onClick={w.reload}>
                    {t('orcaCjk.retry', 'Reload')}
                  </Button>
                </>
              ) : (
                <>
                  <LoadingSpinner className="size-4" />
                  {t('orcaCjk.loading', 'Loading your settings…')}
                </>
              )}
            </div>
          )}
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
