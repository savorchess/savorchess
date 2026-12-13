import { castlingSide, Chess } from 'chessops/chess';
import { msg } from '../i18n/index';
import { parseFen } from 'chessops/fen';
import { isNormal } from 'chessops/types';
import { kingCastlesTo, makeUci, parseUci } from 'chessops/util';
import type { EngineAdapter, EngineScore } from '../engine/types';
import { loadEngineMoveMs } from '../engine/settings';
import { tokenToRawString, validateCandidateLine } from './blind-calc';
import { calculateGuessTheMovePoints, scoreToPlayerPerspective } from './scoring';
import type { BlindSpotDiagnostic, CandidateLine, ParsedGame, PlyChallengeEntry, RawMoveToken } from './types';

const BRILLIANT_GAIN = 1;

export const GUESS_CATEGORIES = {
  brilliant: { get label() { return msg.guess.categories.brilliant; }, mark: '!!' },
  better: { get label() { return msg.guess.categories.better; }, mark: '!' },
  master: { get label() { return msg.guess.categories.master; }, mark: '' },
  strong: { get label() { return msg.guess.categories.strong; }, mark: '' },
  acceptable: { get label() { return msg.guess.categories.acceptable; }, mark: '' },
  weaker: { get label() { return msg.guess.categories.weaker; }, mark: '' },
  forced: { get label() { return msg.guess.categories.forced; }, mark: '' },
  illegal: { get label() { return msg.guess.categories.illegal; }, mark: '' },
} as const;

type Category = keyof typeof GUESS_CATEGORIES;
type Choice = { ply: number; token: RawMoveToken };

interface ScoredMove {
  ply: number;
  master: string;
  chosen: string;
  category: Category;
  points: number;
  blindSpot?: BlindSpotDiagnostic;
}

export interface GuessReport {
  moves: ScoredMove[];
  points: number;
  masterPoints: number;
  counts: Record<Category, number>;
  engineName?: string;
}

export function guessChoices(game: ParsedGame, entries: Record<number, PlyChallengeEntry>): Choice[] {
  return game.positions.slice(0, -1).flatMap(({ ply }) => {
    const token = entries[ply]?.guessMove;
    return token ? [{ ply, token }] : [];
  });
}

function isOnlyLegalMove(position: Chess): boolean {
  let total = 0;
  for (const [from, destinations] of position.allDests()) {
    for (const to of destinations) {
      if (position.board.pawn.has(from) && (to < 8 || to >= 56)) return false;
      if (++total > 1) return false;
    }
  }
  return total === 1;
}

export function engineUci(position: Chess, uci: string): string {
  const move = parseUci(uci);
  if (!move || !isNormal(move)) return uci;
  const side = castlingSide(position, move);
  return side ? makeUci({ ...move, to: kingCastlesTo(position.turn, side) }) : uci;
}

export type GuessVerdict = 'master' | 'different' | 'none';

/**
 * Compares a suggested first move with the master's move at the same position.
 * Only an identical move counts as 'master'; a forced move, an illegal one or a position without a
 * master move is 'none' (no feedback, nothing to evaluate).
 */
export function judgeGuess(game: ParsedGame, ply: number, token: RawMoveToken | undefined): GuessVerdict {
  const position = game.positions[ply];
  const masterUci = game.positions[ply + 1]?.uci;
  if (!token || !position || !masterUci) return 'none';
  const chess = Chess.fromSetup(parseFen(position.fen).unwrap()).unwrap();
  if (isOnlyLegalMove(chess)) return 'none';
  const validated = validateCandidateLine(position.fen, { id: String(ply), note: '', tokens: [token] });
  if (!validated.valid) return 'none';
  return engineUci(chess, validated.uciMoves[0]) === engineUci(chess, masterUci) ? 'master' : 'different';
}

/** Lines (and sub-lines) the user must still evaluate: every line whose first move is not the master's. */
export function linesNeedingEvaluation(game: ParsedGame, ply: number, lines: readonly CandidateLine[]): CandidateLine[] {
  return lines.flatMap((line) => [
    ...(!line.evalSymbol && judgeGuess(game, ply, line.tokens[0]) !== 'master' ? [line] : []),
    ...linesNeedingEvaluation(game, ply, line.variations ?? []),
  ]);
}

export async function scoreGuessGame(
  game: ParsedGame,
  choices: readonly Choice[],
  engine: Pick<EngineAdapter, 'evaluate' | 'label'>,
  signal: AbortSignal,
  onProgress: (completed: number) => void,
): Promise<GuessReport> {
  const counts: GuessReport['counts'] = {
    brilliant: 0, better: 0, master: 0, strong: 0, acceptable: 0, weaker: 0, illegal: 0, forced: 0,
  };
  const report: GuessReport = { moves: [], points: 0, masterPoints: 0, counts };
  const searchMs = loadEngineMoveMs();

  for (const { ply, token } of choices) {
    signal.throwIfAborted();
    const { fen } = game.positions[ply];
    const { san: master = '', uci: masterUci = '' } = game.positions[ply + 1];
    const position = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
    const validated = validateCandidateLine(fen, { id: String(ply), note: '', tokens: [token] });
    const chosen = validated.sanMoves[0] ?? tokenToRawString(token);
    const move: ScoredMove = { ply, master, chosen, category: 'illegal', points: 0 };
    const forced = isOnlyLegalMove(position);
    if (!forced) report.masterPoints += 3;

    if (!validated.valid) {
      move.blindSpot = validated.blindSpot;
    } else if (forced) {
      move.category = 'forced';
    } else if (engineUci(position, validated.uciMoves[0]) === engineUci(position, masterUci)) {
      move.category = 'master';
      move.points = calculateGuessTheMovePoints(true, false).points;
    } else {
      const user = engineUci(position, validated.uciMoves[0]);
      const search = async (searchMove?: string) => {
        signal.throwIfAborted();
        const result = await engine.evaluate({ fen, movetimeMs: searchMs, multipv: 1, searchMoves: searchMove ? [searchMove] : undefined });
        signal.throwIfAborted();
        return result;
      };
      const restrictedScore = async (uci: string): Promise<EngineScore> => {
        const result = await search(uci);
        const line = result.lines.find(({ pv }) => engineUci(position, pv[0]) === uci);
        if (!line) throw new Error(msg.engine.noEvaluation(uci));
        return line.score;
      };
      const masterScore = await restrictedScore(engineUci(position, masterUci));
      const userScore = await restrictedScore(user);
      report.engineName = engine.label;
      const score = calculateGuessTheMovePoints(false, false, masterScore, userScore);
      move.points = score.points;
      const gain = scoreToPlayerPerspective(userScore) - scoreToPlayerPerspective(masterScore);
      if (score.points === 4) {
        const best = gain >= BRILLIANT_GAIN ? (await search()).bestMove : null;
        move.category = best && engineUci(position, best) === user ? 'brilliant' : 'better';
        if (move.category === 'brilliant') move.points = 5;
      } else {
        move.category = score.points === 2 ? 'strong' : score.points === 1 ? 'acceptable' : 'weaker';
      }
    }

    report.moves.push(move);
    report.points += move.points;
    report.counts[move.category]++;
    onProgress(report.moves.length);
  }
  return report;
}
