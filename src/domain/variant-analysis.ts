import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { parseUci } from 'chessops/util';
import { makeSan } from 'chessops/san';
import { symbolForScore, type SymbolLimits } from '../engine/eval-symbols';
import type { EngineAdapter, EngineEvalResult } from '../engine/types';
import { msg } from '../i18n/index';
import { describeBlindSpot, formatRawLine, formatSanLine, tokenToRawString, validateCandidateLine } from './blind-calc';
import { engineUci, judgeGuess, linesNeedingEvaluation } from './guess-the-move';
import { scoreToPlayerPerspective } from './scoring';
import type { BetterOption, CandidateLine, EvalSymbol, LineFeedback, ParsedGame, PlyAnalysis, RawMoveToken, StudySession } from './types';

const FEEDBACK_AUTHOR = '[SavorChess]';

/** A line the user still has to evaluate before the analysis can run. */
export interface MissingEvaluation {
  ply: number;
  line: CandidateLine;
}

function flatten(lines: readonly CandidateLine[]): CandidateLine[] {
  return lines.flatMap((line) => [line, ...flatten(line.variations ?? [])]);
}

/** Fingerprint of everything the analysis depends on in a set of lines. */
export function linesSignature(lines: readonly CandidateLine[]): string {
  return JSON.stringify(flatten(lines).map(({ id, tokens, evalSymbol }) => [id, tokens, evalSymbol ?? null]));
}

/**
 * Lines the analysis looks at: every calculated line whose first move is not the master's.
 * Positions where the user only matched the master are left out.
 */
export function analyzableLines(game: ParsedGame, ply: number, lines: readonly CandidateLine[]): CandidateLine[] {
  return flatten(lines).filter((line) => line.tokens.length && judgeGuess(game, ply, line.tokens[0]) !== 'master');
}

export function plysWithLines(game: ParsedGame, session: StudySession): number[] {
  return Object.keys(session.entries).map(Number).sort((a, b) => a - b)
    .filter((ply) => analyzableLines(game, ply, session.entries[ply].lines).length > 0);
}

/** Lines without the user's evaluation, over all positions. Empty means the analysis can run. */
export function missingEvaluations(game: ParsedGame, session: StudySession): MissingEvaluation[] {
  return plysWithLines(game, session).flatMap((ply) =>
    linesNeedingEvaluation(game, ply, session.entries[ply].lines).map((line) => ({ ply, line })));
}

function moveNumberAt(game: ParsedGame, ply: number): number {
  const pos = game.positions[ply];
  return pos.moveNumber + (ply > 0 && pos.turnAfter === 'white' ? 1 : 0);
}

/** A better option is at least this much better than the move in the line, in percent. */
const BETTER_THRESHOLD_PCT = 20;
const MAX_BETTER_PER_MOVE = 3;
const ALTERNATIVES_SEARCHED = 6;
const PV_PLIES_SHOWN = 4;

function pvAsSan(fen: string, pv: string[]): { text: string; tokens: RawMoveToken[] } {
  const position = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
  const startNumber = position.fullmoves;
  const startTurn = position.turn;
  const sans: string[] = [];
  for (const uci of pv.slice(0, PV_PLIES_SHOWN)) {
    const move = parseUci(uci);
    if (!move || !position.isLegal(move)) break;
    sans.push(makeSan(position, move));
    position.play(move);
  }
  return { text: formatSanLine(sans, startNumber, startTurn), tokens: sans.map((text) => ({ kind: 'san' as const, text })) };
}

/**
 * For each move of a valid line, looks for alternatives for the same side that are clearly better
 * (by the same ratio the scoring uses: loss over max(|better score|, 1 pawn)). At most three per move.
 */
async function betterOptionsFor(
  startFen: string,
  line: CandidateLine,
  uciMoves: string[],
  userTurn: 'white' | 'black',
  engine: Pick<EngineAdapter, 'evaluate'>,
  limits: SymbolLimits,
  moveMs: number,
  signal: AbortSignal,
  cache: Map<string, EngineEvalResult>,
  tick: () => void,
): Promise<BetterOption[]> {
  const position = Chess.fromSetup(parseFen(startFen).unwrap()).unwrap();
  const options: BetterOption[] = [];
  for (const [offset, playedUci] of uciMoves.entries()) {
    const fen = makeFen(position.toSetup());
    const turn = position.turn;
    const played = engineUci(position, playedUci);
    const search = async (searchMoves?: string[]) => {
      const key = `${fen}|${searchMoves?.join(',') ?? ''}`;
      let result = cache.get(key);
      if (!result) {
        signal.throwIfAborted();
        result = await engine.evaluate({ fen, movetimeMs: moveMs, multipv: searchMoves ? 1 : ALTERNATIVES_SEARCHED, searchMoves });
        signal.throwIfAborted();
        cache.set(key, result);
      }
      return result;
    };
    const top = (await search()).lines;
    const playedLine = top.find(({ pv }) => pv[0] && engineUci(position, pv[0]) === played)
      ?? (await search([played])).lines.find(({ pv }) => pv[0] && engineUci(position, pv[0]) === played);
    if (playedLine) {
      const playedScore = scoreToPlayerPerspective(playedLine.score);
      top.filter(({ pv }) => pv[0] && engineUci(position, pv[0]) !== played)
        .map((candidate) => {
          const score = scoreToPlayerPerspective(candidate.score);
          return { candidate, gain: score - playedScore, pct: ((score - playedScore) / Math.max(Math.abs(score), 1)) * 100 };
        })
        .filter(({ pct }) => pct >= BETTER_THRESHOLD_PCT)
        .sort((a, b) => b.gain - a.gain)
        .slice(0, MAX_BETTER_PER_MOVE)
        .forEach(({ candidate, pct }) => {
          const shown = pvAsSan(fen, candidate.pv);
          options.push({
          lineId: line.id,
          offset,
          opponent: turn !== userTurn,
          san: shown.text,
          tokens: shown.tokens,
          symbol: symbolForScore(candidate.score, turn === 'white', limits),
          gainPct: Math.round(pct),
          });
        });
    }
    tick();
    const move = parseUci(playedUci);
    if (!move || !position.isLegal(move)) break;
    position.play(move);
  }
  return options;
}

/** Checks that every move of every line is possible; the first impossible move is explained. */
export function validateLines(game: ParsedGame, ply: number, lines: readonly CandidateLine[]): LineFeedback[] {
  const { fen } = game.positions[ply];
  return analyzableLines(game, ply, lines).map((line) => {
    const result = validateCandidateLine(fen, line);
    return {
      lineId: line.id,
      label: formatRawLine(line.tokens, moveNumberAt(game, ply), game.positions[ply].turnAfter),
      userSymbol: line.evalSymbol,
      ...(result.valid || !result.blindSpot ? {} : {
        invalid: { rawToken: result.blindSpot.rawToken, text: describeBlindSpot(result.blindSpot) },
      }),
    };
  });
}

/** Symbol for the last position of a line: the engine's, or the exact result when the game ended there. */
async function engineSymbolFor(
  fen: string,
  engine: Pick<EngineAdapter, 'evaluate'>,
  limits: SymbolLimits,
  moveMs: number,
  signal: AbortSignal,
): Promise<EvalSymbol | undefined> {
  const position = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
  const whiteToMove = position.turn === 'white';
  if (position.isCheckmate()) return whiteToMove ? '-+' : '+-';
  if (position.isStalemate() || position.isInsufficientMaterial()) return '=';
  signal.throwIfAborted();
  const result = await engine.evaluate({ fen, movetimeMs: moveMs, multipv: 1 });
  signal.throwIfAborted();
  const score = result.lines[0]?.score;
  return score ? symbolForScore(score, whiteToMove, limits) : undefined;
}

/** Runs the whole analysis: validation of every line plus the engine's symbol for each valid one. */
export async function analyzeVariantLines(
  game: ParsedGame,
  session: StudySession,
  engine: Pick<EngineAdapter, 'evaluate' | 'label'>,
  limits: SymbolLimits,
  moveMs: number,
  signal: AbortSignal,
  onProgress: (completed: number, total: number) => void,
): Promise<Record<number, PlyAnalysis>> {
  const plies = plysWithLines(game, session);
  const countMoves = (ply: number) => analyzableLines(game, ply, session.entries[ply].lines)
    .reduce((sum, line) => sum + validateCandidateLine(game.positions[ply].fen, line).uciMoves.length + 1, 0);
  const total = plies.reduce((sum, ply) => sum + countMoves(ply), 0);
  const result: Record<number, PlyAnalysis> = {};
  const cache = new Map<string, EngineEvalResult>();
  let completed = 0;
  const tick = () => onProgress(++completed, total);
  for (const ply of plies) {
    const lines = session.entries[ply].lines;
    const startFen = game.positions[ply].fen;
    const userTurn = game.positions[ply].turnAfter;
    const byId = new Map(analyzableLines(game, ply, lines).map((line) => [line.id, line]));
    const feedback = validateLines(game, ply, lines);
    const better: BetterOption[] = [];
    for (const item of feedback) {
      const line = byId.get(item.lineId)!;
      const validated = validateCandidateLine(startFen, line);
      if (!item.invalid) item.engineSymbol = await engineSymbolFor(validated.finalFen, engine, limits, moveMs, signal);
      tick();
      better.push(...await betterOptionsFor(startFen, line, validated.uciMoves, userTurn, engine, limits, moveMs, signal, cache, tick));
    }
    result[ply] = { signature: linesSignature(lines), lines: feedback, better, engineName: engine.label };
  }
  return result;
}

export function currentAnalysis(session: StudySession, ply: number): PlyAnalysis | undefined {
  const analysis = session.variantAnalysis?.[ply];
  const lines = session.entries[ply]?.lines;
  return analysis && lines && analysis.signature === linesSignature(lines) ? analysis : undefined;
}

/** Feedback lines for the PGN and the screen, always signed so they differ from the user's own notes. */
export function feedbackNotes(analysis: PlyAnalysis, withLabel = true): string[] {
  return analysis.lines.flatMap((feedback) => {
    const parts: string[] = [];
    if (feedback.invalid) parts.push(msg.analysis.invalidMove(feedback.invalid.rawToken, feedback.invalid.text));
    else if (feedback.engineSymbol) {
      parts.push(msg.analysis.engineView(feedback.engineSymbol, feedback.userSymbol ?? '', feedback.engineSymbol === feedback.userSymbol));
    }
    for (const option of analysis.better.filter(({ lineId }) => lineId === feedback.lineId)) {
      parts.push(msg.analysis.better(option.opponent, option.san, option.symbol, option.gainPct));
    }
    if (!parts.length) return [];
    const label = withLabel && feedback.label ? ` ${msg.analysis.lineLabel(feedback.label)}` : '';
    return [`${FEEDBACK_AUTHOR}${label} ${parts.join(' ')}`];
  });
}

export { FEEDBACK_AUTHOR };
