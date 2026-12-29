export type PreviewSignal =
  | { kind: 'document'; path: string; page?: number }
  | { kind: 'target'; page: number; x: number | null; y: number | null }
  | { kind: 'inverse'; path: string; page: number; x: number; y: number }
  | { kind: 'position'; path: string; page: number }
  | { kind: 'closed'; path?: string; page?: number }
  | { kind: 'ready' | 'close' }
