import { msg } from '../i18n/index';
import type { Role } from 'chessops/types';
import type { GuessReport } from './guess-the-move';

export type Side = 'white' | 'black';

export type EvalSymbol = '=' | '+=' | '=+' | '+/-' | '-/+' | '+-' | '-+' | '∞' | '⇄';

export const EVAL_SYMBOLS: { symbol: EvalSymbol; label: string }[] = [
  { symbol: '+-', get label() { return msg.evaluations.whiteWinning; } },
  { symbol: '+/-', get label() { return msg.evaluations.whiteMuchBetter; } },
  { symbol: '+=', get label() { return msg.evaluations.whiteSlightlyBetter; } },
  { symbol: '=', get label() { return msg.evaluations.equal; } },
  { symbol: '=+', get label() { return msg.evaluations.blackSlightlyBetter; } },
  { symbol: '-/+', get label() { return msg.evaluations.blackMuchBetter; } },
  { symbol: '-+', get label() { return msg.evaluations.blackWinning; } },
  { symbol: '∞', get label() { return msg.evaluations.unclear; } },
  { symbol: '⇄', get label() { return msg.evaluations.counterplay; } },
];

export type StudyMethod = 'guess_the_move' | 'sorcerer';
export type InputLevel = 'calc_tree' | 'first_move';
export type SorcererPhase = 'first_pass' | 'memory_replay' | 'reflection' | 'second_pass';

export interface PliedPosition {
  ply: number; // 0 = initial position, 1 = after 1.e4, 2 = after 1...e5 ...
  moveNumber: number;
  turnAfter: Side;
  fen: string;
  san?: string;
  uci?: string;
  comment?: string;
}

export interface ParsedGame {
  id: string;
  chapterName?: string;
  studyName?: string;
  orientation?: Side;
  white: string;
  black: string;
  event: string;
  site: string;
  date: string;
  result: string;
  round?: string;
  pgn: string;
  positions: PliedPosition[];
}

export type RawMoveToken =
  | { kind: 'coord'; from: string; to: string }
  | { kind: 'san'; text: string };

export interface CandidateLine {
  id: string;
  tokens: RawMoveToken[];
  evalSymbol?: EvalSymbol;
  note: string;
  variations?: CandidateLine[];
  // The full line includes the shared prefix, which is hidden in the subvariation.
  branchOffset?: number;
  /** Set only on read-only lines built from the variant analysis; never saved with the study. */
  suggestion?: { opponent: boolean; gainPct: number; symbol: EvalSymbol };
}

export type BlindSpotType =
  | 'empty_origin'
  | 'wrong_color'
  | 'illegal_move'
  | 'king_in_check'
  | 'invalid_san'
  | 'invalid_square';

export interface BlindSpotDiagnostic {
  stepIndex: number; // Zero-based index in the user's line.
  rawToken: string;
  type: BlindSpotType;
  // Parameters used by describeBlindSpot to explain the error in the active language.
  turn: Side;
  from?: string;
  to?: string;
  piece?: Role;
  pieceColor?: Side;
}

export interface LineValidationResult {
  lineId: string;
  valid: boolean;
  sanMoves: string[];
  uciMoves: string[];
  validPrefixCount: number;
  finalFen: string;
  blindSpot?: BlindSpotDiagnostic;
}

export interface MoveScoreResult {
  points: number;
  maxPoints: number;
  matchedMasterMove: boolean;
  masterSan: string;
  userFirstSan?: string;
  verdict: string;
  lineResults: LineValidationResult[];
  blindSpotCount: number;
}

export interface PlyChallengeEntry {
  ply: number; // Ply of the frozen position before the master's move.
  lines: CandidateLine[];
  freeNote: string;
  evaluated: boolean;
  score?: MoveScoreResult;
  guessMove?: RawMoveToken;
}

export interface SorcererSession {
  phase: SorcererPhase;
  firstPass?: { ply: number; revealedPly: number };
  memoryReplay?: boolean[];
  markedPlies: number[];
  reflectionText: string;
  secondPassPgn?: string;
  secondPassPath?: number[];
  notesByPly: Record<number, string>;
  improvementsByPly: Record<number, CandidateLine[]>;
}

/** What the variant analysis said about one calculated line. */
export interface LineFeedback {
  lineId: string;
  /** The line as the user typed it, so the feedback makes sense outside the app. */
  label?: string;
  /** Set when the line has an impossible move. */
  invalid?: { rawToken: string; text: string };
  /** The user's own evaluation when the analysis ran, and what the engine says for the line's last position. */
  userSymbol?: EvalSymbol;
  engineSymbol?: EvalSymbol;
}

/** Better options the user should have considered, as a short line in SAN. */
export interface BetterOption {
  lineId: string;
  /** Number of moves of the user's line played before the better option (0 = the suggested move itself). */
  offset: number;
  opponent: boolean;
  san: string;
  /** The same line as moves, so it can be shown and navigated like the user's own lines. */
  tokens?: RawMoveToken[];
  symbol: EvalSymbol;
  /** How much better than the move in the line, in percent. */
  gainPct: number;
}

export interface PlyAnalysis {
  /** Fingerprint of the lines at analysis time; the feedback is hidden once the lines change. */
  signature: string;
  lines: LineFeedback[];
  better: BetterOption[];
  engineName?: string;
}

export interface StudySession {
  gameId: string;
  method: StudyMethod;
  guessReport?: GuessReport;
  orientation?: Side;
  resumePly?: number;
  entries: Record<number, PlyChallengeEntry>;
  /** Variant analysis by ply (Lance do Mestre). */
  variantAnalysis?: Record<number, PlyAnalysis>;
  sorcerer: SorcererSession;
  notebookNotes: Record<number, string>;
  gameNoteBefore: string;
  gameNoteAfter: string;
  oneSentenceSummary: string;
  updatedAt: string;
}
