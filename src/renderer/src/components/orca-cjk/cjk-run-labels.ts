// @protected-copy scope=file
import type { CjkRun, CjkStep } from '#shared/orca-cjk'
import type { Translate } from '@/i18n/use-translate'

export function modeLabels(t: Translate) {
  return {
    single: t('orcaCjk.single', 'Single model'),
    team: t('orcaCjk.team', 'Parallel'),
    heming: t('orcaCjk.heming', 'Orca Heming')
  }
}

export function runLabels(t: Translate) {
  return {
    running: t('orcaCjk.running', 'Running'),
    completed: t('orcaCjk.completed', 'Completed'),
    failed: t('orcaCjk.incomplete', 'Incomplete'),
    cancelled: t('orcaCjk.cancelled', 'Canceled'),
    interrupted: t('orcaCjk.interrupted', 'Interrupted')
  }
}

export function stageLabels(t: Translate) {
  return {
    draft: t('orcaCjk.draft', 'Draft'),
    review: t('orcaCjk.review', 'Review'),
    final: t('orcaCjk.final', 'Final')
  }
}

export function stepLabels(t: Translate) {
  return {
    ...runLabels(t),
    queued: t('orcaCjk.queued', 'Queued'),
    failed: t('orcaCjk.failed', 'Failed'),
    blocked: t('orcaCjk.blocked', 'Blocked'),
    unknown: t('orcaCjk.unknownOutcome', 'Outcome unknown'),
    needs_repair: t('orcaCjk.needsRepair', 'Needs repair')
  }
}

export function stepError(t: Translate, step: CjkStep): string | undefined {
  const code = step.errorCode
  if (!code) {
    return step.error
  }
  const reasons: Record<string, string> = {
    interrupted: step.sent
      ? t('orcaCjk.interruptedStep', 'Interrupted before the gateway response could be confirmed.')
      : t('orcaCjk.skipped', 'This request was never sent.'),
    http: t('orcaCjk.httpError', 'Gateway request failed. Check the model and endpoint.'),
    invalid_key: t('orcaCjk.invalidKey', 'HTTP 401 · Invalid or expired key.'),
    forbidden: t('orcaCjk.forbidden', 'HTTP 403 · This key cannot access the model.'),
    rate_limit: t('orcaCjk.rateLimit', 'HTTP 429 · Gateway rate limit.'),
    redirect: t('orcaCjk.redirect', 'Redirect blocked. Use the final gateway address.'),
    timeout: t('orcaCjk.timedOut', 'The request timed out.'),
    network: t('orcaCjk.network', 'The network connection failed.'),
    invalid_response: t('orcaCjk.badResponse', 'The gateway returned an invalid response.'),
    tool_call: t(
      'orcaCjk.toolCall',
      'The model requested a tool. Only text responses are supported.'
    ),
    length: t('orcaCjk.length', 'The gateway truncated the output.'),
    content_filter: t('orcaCjk.filtered', 'The gateway blocked the content.'),
    incomplete: t('orcaCjk.incompleteReply', 'The gateway did not return a complete reply.'),
    review_format: t('orcaCjk.reviewFormat', 'The review could not be matched to the drafts.'),
    budget: t('orcaCjk.callLimitReached', 'The request limit was reached.'),
    ledger: t('orcaCjk.ledgerError', 'Could not save run history.')
  }
  return reasons[code] ?? step.error ?? code
}

export function interruptedText(t: Translate, run: CjkRun): string {
  return t(
    'orcaCjk.interruptedNote',
    'Run interrupted · {{sent}} sent · {{unknown}} with unknown charges. Nothing was resent.',
    {
      sent: run.calls,
      unknown: run.steps.filter((s) => !s.reused && s.sent && s.billed === 'unknown').length
    }
  )
}

export function runError(t: Translate, run: CjkRun): string | undefined {
  if (run.status === 'cancelled') {
    return t('orcaCjk.cancelNote', 'Run canceled. Requests already sent may still incur charges.')
  }
  if (run.errorCode === 'incomplete') {
    return t(
      'orcaCjk.failureNote',
      'Some steps could not finish. Check the run details for available replies.'
    )
  }
  if (run.errorCode === 'ledger') {
    return t('orcaCjk.ledgerError', 'Could not save run history.')
  }
  if (run.errorCode === 'unexpected') {
    return t(
      'orcaCjk.unexpected',
      'The run stopped unexpectedly. Requests already sent may still incur charges.'
    )
  }
  return run.error
}

export function sensitivityLabels(t: Translate) {
  return {
    public: t('orcaCjk.public', 'Public'),
    personal: t('orcaCjk.personal', 'Personal'),
    sensitive: t('orcaCjk.sensitive', 'Sensitive')
  }
}
