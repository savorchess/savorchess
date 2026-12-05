export type EngineMode = 'off' | 'wasm' | 'native';

export interface EngineScore {
  type: 'cp' | 'mate';
  value: number; // Centipawns or moves to mate from the side to move's perspective.
}

export interface EngineLineEval {
  multipv: number;
  depth: number;
  score: EngineScore;
  pv: string[]; // Moves in UCI notation.
}

export interface EngineEvalRequest {
  fen: string;
  depth?: number;
  movetimeMs?: number;
  multipv?: number;
  searchMoves?: string[]; // For example, ["e2e4"] evaluates the user's move specifically.
}

export interface EngineEvalResult {
  fen: string;
  bestMove: string | null;
  lines: EngineLineEval[];
}

export interface EngineAdapter {
  readonly mode: EngineMode;
  readonly label: string;
  init(): Promise<void>;
  evaluate(req: EngineEvalRequest): Promise<EngineEvalResult>;
  stop(): void;
  dispose(): void;
}
