interface BoardAgentEvent {
  sessionId?: string; turnId?: string; sourceEvent?: string; text?: string; contentType?: string;
}
interface BoardAgentOptions {
  sessionId?: string; appDataWorkspace: string; sessionName: string; model: string; enableTools: boolean;
}
interface WhiteboardHost {
  locale: string;
  storage: { get(key: string): Promise<any>; set(key: string, value: unknown): Promise<void> };
  on(event: string, handler: (data: { state: string; filename: string }) => void): void;
  off(event: string, handler: (data: { state: string; filename: string }) => void): void;
  onLocaleChange(fn: (language: string) => void): void;
  onDeactivate(fn: () => void): void;
  clipboard: { writeText(value: string): Promise<void> };
  agent?: {
    ensureSession(options: BoardAgentOptions): Promise<{sessionId: string; whiteboardAgentVersion?: number; whiteboardSessionVersion?: number}>;
    whiteboardSession?(request: {appDataWorkspace: string; sessionId: string} & (
      {action: 'clear'; knownTurnIds: string[]} | {action: 'recordMermaid'; turnId: string; source: string}
    )): Promise<void>;
    run(prompt: string, options: BoardAgentOptions & {
      runId: string; displayText: string; contextFiles: {name: string; content: string}[];
      imageContexts: {id: string; data_url: string; mime_type: string}[];
    }): Promise<{sessionId: string; turnId: string}>;
    turnText(sessionId: string, turnId: string, includeCompaction?: boolean): Promise<{text: string; compactionApplied?: boolean; terminalStatus?: 'completed' | 'failed' | 'cancelled'; whiteboardProposal?: unknown}>;
    cancel(sessionId: string, turnId: string): Promise<void>;
    onEvent(fn: (event: BoardAgentEvent) => void): void;
    offEvent(fn: (event: BoardAgentEvent) => void): void;
    expose(handlers: { observe(): Promise<unknown>; actions: string[]; act(action: Record<string, unknown>): Promise<unknown> }): boolean;
  };
  ai: {
    getModels(): Promise<{ name: string; modelName?: string; model_name?: string }[]>;
  };
}
interface Window { app: WhiteboardHost }
