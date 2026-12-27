import { containsSecretLike } from '#shared/crash-reporting/crash-report-redaction'
import { CREDENTIAL } from '../workspace/document-validation'

export function repositorySensitive(text: string) {
  const value = text.replaceAll(
    /(["'])npm:([a-z0-9][a-z0-9._-]{0,213})@(?=[~^]?\d+\.\d+\.\d+\1)/gi,
    '$1npm-$2@'
  )
  return (
    CREDENTIAL.test(value) ||
    containsSecretLike(value) ||
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(value)
  )
}
