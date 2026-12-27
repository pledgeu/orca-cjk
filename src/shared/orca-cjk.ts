export type CjkSkill = {
  id: string
  name: string
  content: string
  digest?: string
  updatedAt?: number
  source?: 'personal' | 'project' | 'paste'
  description?: string
  changed?: boolean
}

export type CjkMember = {
  id: string
  keyId?: string
  model: string
  role: string
  skillIds: string[]
}

export type CjkConfig = {
  mode: 'single' | 'team' | 'heming'
  members: CjkMember[]
  editor: CjkMember
  skills: CjkSkill[]
  concurrency: number
  maxCalls: number
  requiredMembers?: string[]
  reviewStyle?: 'batch' | 'per-draft'
  reviewersPerDraft?: number
  stream?: boolean
  timeoutMs?: number
  maxWaitMs?: number
  temperature?: number
  seed?: number
  saveBodies?: boolean
  sensitivity?: 'public' | 'personal' | 'sensitive'
}

type Conversation = { workspaceId?: string; parentId?: string }
export type CjkRequest = CjkConfig &
  Conversation & { prompt: string; documentsId?: string; repository?: boolean }
export type CjkConnection = { baseUrl: string; apiKey: string }
export type ModelInfo = {
  id: string
  seenAt: number
  capabilities?: { usage?: boolean; finishReason?: string; stream?: boolean }
}
export type CjkProfile = {
  baseUrl: string
  keyStorage: 'none' | 'session' | 'encrypted'
  keys: {
    id: string
    name: string
    keyStorage: 'session' | 'encrypted'
    baseUrl: string
    revision?: string
    models?: ModelInfo[]
  }[]
  config?: CjkConfig
}
export type PriceEntry = {
  keyId: string
  model: string
  currency: string
  inputPerMillion: number
  outputPerMillion: number
  cachedInputPerMillion?: number
  updatedAt?: number
}

export function minimumDocumentCalls(names: readonly string[]): number {
  return names.filter((name) => /\.csv$/i.test(name)).length > 1 ? 3 : 2
}

export type CjkWorkspaceTool = {
  commands?: { id: string; name: string; input: string; output: string; ok: boolean }[]
  action:
    | 'repository'
    | 'invalid'
    | 'plan'
    | 'run'
    | 'verify'
    | 'inspect'
    | 'draft'
    | 'revise'
    | 'finish'
  title: string
  plan?: string[]
  code?: string
  editedCode?: string
  reads?: string[]
  writes?: string[]
  log?: string
  assertions?: number
  verified?: boolean
  error?: string
}

export type CjkStep = {
  tool?: CjkWorkspaceTool
  id: string
  seq: number
  stage: 'draft' | 'review' | 'final'
  memberId: string
  keyId: string
  model: string
  host: string
  status:
    | 'queued'
    | 'running'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'blocked'
    | 'unknown'
    | 'needs_repair'
  sent: boolean
  billed: 'known' | 'unknown' | 'none'
  startedAt?: number
  finishedAt?: number
  finishReason?: string
  streamed?: boolean
  targetIds?: string[]
  reused?: boolean
  repeated?: boolean
  errorCode?: string
  text?: string
  error?: string
  reviews?: { memberId: string; text: string }[]
  returnedModel?: string
  requestId?: string
  usage?: { input?: number; output?: number; total?: number; cached?: number }
  costEstimate?: number
  currency?: string
  price?: PriceEntry
}

export type CjkSnapshot = Omit<CjkConfig, 'skills'> & { skills: Omit<CjkSkill, 'content'>[] }
export type CjkRun = Conversation & {
  id: string
  seq: number
  mode: CjkConfig['mode']
  startedAt: number
  finishedAt?: number
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
  steps: CjkStep[]
  calls: number
  attempted: number
  planned: number
  sourceId?: string
  snapshot?: CjkSnapshot
  promptDigest?: string
  connectionDigest?: string
  prompt?: string
  repository?: boolean
  workspace?: boolean
  outputDirectory?: string
  retryable?: boolean
  costEstimate?: number
  currency?: string
  pinned?: boolean
  answer?: string
  errorCode?: string
  error?: string
}
export type CjkRunSummary = Conversation & {
  id: string
  createdAt: number
  mode: CjkConfig['mode']
  status: CjkRun['status']
  callsAttempted: number
  memberCount: number
  pinned: boolean
  preview: string
  usage?: CjkStep['usage']
  costEstimate?: number
  currency?: string
  unknownCharges: number
}
export type CjkEvalSummary = {
  createdAt: number
  questions: number
  incomplete?: boolean
  results: {
    name: string
    scored: number
    calls: number
    tokens: number | null
    passRate: number | null
    p95Ms: number
    costPerSuccess: number | null
    currency?: string
    repeated: boolean
  }[]
}

export type OrcaCjkApi = {
  profile(): Promise<CjkProfile>
  connect(
    connection: CjkConnection,
    remember: boolean,
    keyId?: string,
    name?: string
  ): Promise<CjkProfile>
  disconnect(keyId?: string): Promise<CjkProfile>
  models(keyId?: string, refresh?: boolean): Promise<ModelInfo[]>
  saveConfig(config: CjkConfig): Promise<void>
  chooseDocuments(): Promise<{ id: string; names: string[] } | null>
  readTaskDocuments(workspaceId: string): Promise<{ id: string; names: string[] }>
  clearDocuments(id: string): Promise<void>
  start(request: CjkRequest): Promise<CjkRun>
  current(): Promise<CjkRun | null>
  cancel(runId: string, memberId?: string): Promise<void>
  onProgress(callback: (run: CjkRun) => void): () => void
  history(query?: {
    limit?: number
    before?: string
    workspaceId?: string
  }): Promise<CjkRunSummary[]>
  getRun(id: string): Promise<CjkRun | null>
  deleteRun(id: string): Promise<void>
  pinRun(id: string, pinned: boolean): Promise<void>
  retryStep(id: string, seq: number, repair?: boolean): Promise<CjkRun>
  exportRun(id: string, format: 'json' | 'markdown' | 'csv'): Promise<string>
  saveExport(name: string, contents: string): Promise<boolean>
  prices(): Promise<PriceEntry[]>
  savePrice(entry: PriceEntry): Promise<void>
  deletePrice(keyId: string, model: string): Promise<void>
  listSkills(): Promise<CjkSkill[]>
  importSkill(source: 'file' | 'paste', payload: string, name?: string): Promise<CjkSkill>
  deleteSkill(id: string, expectedDigest?: string): Promise<void>
  renameSkill(id: string, name: string, expectedDigest?: string): Promise<CjkSkill>
  latestEval(): Promise<CjkEvalSummary | null>
}
