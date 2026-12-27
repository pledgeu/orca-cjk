// @protected-copy scope=file
import { ChevronRight, CodeXml, ListChecks, ShieldCheck } from 'lucide-react'
import type { CjkRun, CjkWorkspaceTool } from '#shared/orca-cjk'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { CopyText } from './CjkControls'
import { stepError, stepLabels } from './cjk-run-labels'

function Program({ tool, receipt }: { tool: CjkWorkspaceTool; receipt?: string }) {
  const t = useTranslate()
  const { code } = tool
  if (!code) {
    return null
  }
  return (
    <details className="space-y-2">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted-foreground hover:text-foreground">
        <CodeXml className="size-3.5" />
        {tool.editedCode
          ? t('orcaCjk.verificationScript', 'Verification code and log')
          : t('orcaCjk.showProgram', 'JavaScript and execution log')}
      </summary>
      <div className="overflow-hidden rounded-lg border">
        <div className="flex items-center justify-between border-b bg-muted/50 px-3">
          <span className="font-mono">{t('orcaCjk.javascript', 'JavaScript')}</span>
          <CopyText text={code} label={t('orcaCjk.copyProgram', 'Copy code')} />
        </div>
        <pre dir="ltr" className="scrollbar-sleek max-h-72 overflow-auto p-3 font-mono text-xs">
          {code}
        </pre>
      </div>
      {!!tool.reads?.length && (
        <p className="text-muted-foreground">
          {t('orcaCjk.filesRead', 'Read {{names}}', { names: tool.reads.join(', ') })}
        </p>
      )}
      {receipt && !tool.error && <p className="whitespace-pre-wrap">{receipt}</p>}
      {tool.log && (
        <pre
          dir="ltr"
          className="scrollbar-sleek max-h-48 overflow-auto rounded-md bg-muted p-3 font-mono whitespace-pre-wrap"
        >
          {tool.log}
        </pre>
      )}
    </details>
  )
}

export function RepositoryCommands({ tool }: { tool: CjkWorkspaceTool }) {
  const t = useTranslate()
  return (
    <div className="space-y-1.5 text-xs select-text">
      {tool.error && <p className="text-destructive">{tool.error}</p>}
      {!!tool.writes?.length && (
        <p className="wrap-anywhere">
          {t('orcaCjk.codeChanges', 'Changed files · {{names}}', { names: tool.writes.join(', ') })}
        </p>
      )}
      {tool.commands?.map((command) => (
        <details key={command.id} className="group/command min-w-0">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted-foreground hover:text-foreground">
            <ChevronRight className="size-3.5 shrink-0 group-open/command:rotate-90" />
            <span className="shrink-0 font-mono">{command.name}</span>
            <span className="min-w-0 truncate font-mono text-foreground">{command.input}</span>
            <span className={command.ok ? 'shrink-0' : 'shrink-0 text-destructive'}>
              {command.ok ? t('orcaCjk.completed', 'Completed') : t('orcaCjk.failed', 'Failed')}
            </span>
          </summary>
          <div className="my-1.5 divide-y overflow-hidden rounded-md border">
            <pre
              dir="ltr"
              className="scrollbar-sleek max-h-36 overflow-auto bg-muted px-3 py-2 font-mono whitespace-pre-wrap wrap-anywhere"
            >
              {command.input}
            </pre>
            {command.output && (
              <pre
                dir="ltr"
                className="scrollbar-sleek max-h-64 overflow-auto px-3 py-2 font-mono whitespace-pre-wrap wrap-anywhere"
              >
                {command.output}
              </pre>
            )}
          </div>
        </details>
      ))}
      {tool.log && (
        <pre
          dir="ltr"
          className="scrollbar-sleek max-h-48 overflow-auto rounded-md bg-muted p-3 font-mono whitespace-pre-wrap wrap-anywhere"
        >
          {tool.log}
        </pre>
      )}
    </div>
  )
}

function ToolSummary({ tool, receipt }: { tool: CjkWorkspaceTool; receipt?: string }) {
  const t = useTranslate()
  return (
    <>
      {tool.plan && (
        <ol className="list-decimal space-y-0.5 pl-5">
          {tool.plan.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ol>
      )}
      {tool.error && <p className="text-destructive">{tool.error}</p>}
      {!!tool.writes?.length && (
        <p>{t('orcaCjk.draftsWritten', 'Drafted {{names}}', { names: tool.writes.join(', ') })}</p>
      )}
      {tool.verified && (
        <p className="flex items-center gap-1.5 font-medium">
          <ShieldCheck className="size-3.5" />
          {t('orcaCjk.programChecked', 'Read-only verification passed · {{checks}} assertions', {
            checks: tool.assertions
          })}
        </p>
      )}
      {tool.action === 'finish' && <p className="whitespace-pre-wrap">{receipt}</p>}
      {tool.editedCode && <Program tool={{ action: 'run', title: '', code: tool.editedCode }} />}
      {tool.code && <Program tool={tool} receipt={receipt} />}
    </>
  )
}

export function WorkspaceSteps({ run }: { run: CjkRun }) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const statuses = stepLabels(t)
  const billed = run.steps.filter((step) => step.sent)
  const counted = billed.length > 0 && billed.every((step) => step.usage?.total !== undefined)
  const total = billed.reduce((sum, step) => sum + (step.usage?.total ?? 0), 0)
  const verified = run.outputDirectory && run.steps.some((step) => step.tool?.verified)
  const lastCheck = run.repository
    ? run.steps
        .flatMap((step) => step.tool?.commands ?? [])
        .findLast((command) => command.name === 'verify')
    : undefined
  return (
    <details
      className="group text-xs"
      open={run.status === 'running' || !run.answer || lastCheck?.ok === false}
    >
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-1.5 text-muted-foreground hover:text-foreground">
        <ChevronRight className="size-3.5 group-open:rotate-90" />
        {run.repository ? (
          <>
            <CodeXml className="size-3.5" />
            {t('orcaCjk.codeTask', 'Code task')}
            {lastCheck && (
              <span className={lastCheck.ok ? 'font-medium text-foreground' : 'text-destructive'}>
                ·{' '}
                {lastCheck.ok
                  ? t('orcaCjk.codeCheckPassed', 'Last check passed')
                  : t('orcaCjk.codeCheckFailed', 'Last check failed')}
              </span>
            )}
          </>
        ) : verified ? (
          <>
            <ListChecks className="size-3.5" />
            {t('orcaCjk.programComplete', 'Computed and checked')}
          </>
        ) : (
          t('orcaCjk.documents', 'Workspace documents')
        )}
        <span>· {t('orcaCjk.callsSent', 'Requests sent · {{calls}}', { calls: run.calls })}</span>
        {run.finishedAt && (
          <span>
            ·{' '}
            {t('orcaCjk.duration', '{{seconds}} s', {
              seconds: ((run.finishedAt - run.startedAt) / 1000).toFixed(1)
            })}
          </span>
        )}
        {counted && (
          <span>
            ·{' '}
            {t('orcaCjk.totalTokens', '{{total}} tokens', {
              total: total.toLocaleString(locale)
            })}
          </span>
        )}
      </summary>
      <ol className="my-3 space-y-3 border-l pl-4">
        {run.steps.map((step, index) => (
          <li key={step.id} className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-baseline gap-1.5">
              <span className="text-muted-foreground">
                {t('orcaCjk.documentStep', 'Step {{index}}', { index: index + 1 })}
              </span>
              {step.tool && (
                <span className="font-medium">
                  {step.tool.plan ? t('orcaCjk.taskPlan', 'Task plan') : step.tool.title}
                </span>
              )}
              <span className="text-muted-foreground">
                {step.tool?.error
                  ? t('orcaCjk.toolCorrection', 'Needs correction')
                  : statuses[step.status]}
              </span>
            </div>
            {run.repository && step.tool ? (
              <RepositoryCommands tool={step.tool} />
            ) : step.tool ? (
              <ToolSummary tool={step.tool} receipt={step.text} />
            ) : (
              step.text &&
              step.text !== run.answer && <p className="whitespace-pre-wrap">{step.text}</p>
            )}
            {step.error && <p className="text-destructive">{stepError(t, step)}</p>}
          </li>
        ))}
      </ol>
    </details>
  )
}
