export type CjkSkill = {
  id: string
  name: string
  content: string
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
}

export type CjkRequest = CjkConfig & { prompt: string }
export type CjkConnection = { baseUrl: string; apiKey: string }
export type CjkProfile = {
  baseUrl: string
  keyStorage: 'none' | 'session' | 'encrypted'
  keys: { id: string; name: string; keyStorage: 'session' | 'encrypted' }[]
  config?: CjkConfig
}

export type CjkStep = {
  stage: 'draft' | 'review' | 'final'
  memberId: string
  model: string
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
  text?: string
  error?: string
  reviews?: { memberId: string; text: string }[]
  returnedModel?: string
  requestId?: string
  usage?: { input?: number; output?: number; total?: number }
}

export type CjkRun = {
  id: string
  status: 'running' | 'completed' | 'failed' | 'cancelled'
  steps: CjkStep[]
  calls: number
  answer?: string
  error?: string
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
  models(keyId?: string): Promise<string[]>
  saveConfig(config: CjkConfig): Promise<void>
  start(request: CjkRequest): Promise<CjkRun>
  current(): Promise<CjkRun | null>
  cancel(runId: string, memberId?: string): Promise<void>
  onProgress(callback: (run: CjkRun) => void): () => void
}
