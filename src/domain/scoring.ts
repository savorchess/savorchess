import { msg } from '../i18n/index';
import { validateCandidateLine } from './blind-calc';
import type { CandidateLine, InputLevel, MoveScoreResult, Side } from './types';
import type { EngineScore } from '../engine/types';

export interface EvalInput {
  masterEval?: EngineScore;
  userEval?: EngineScore;
  isOnlyLegalMove?: boolean;
}

/**
 * Converts an engine score to centipawns from White's perspective.
 * Mate uses a large score adjusted by the distance to mate.
 */
export function scoreToWhiteCp(score: EngineScore, turn: Side): number {
  let val = score.value;
  if (score.type === 'mate') {
    val = score.value > 0 ? 10000 - score.value * 10 : -10000 - score.value * 10;
  }
  // UCI engines generally report scores from the side to move's perspective.
  return turn === 'white' ? val : -val;
}

/**
 * Converts an engine score to pawns from the side to move's perspective.
 */
export function scoreToPlayerPerspective(score: EngineScore): number {
  if (score.type === 'mate') {
    return score.value > 0 ? 100 - score.value : -100 - score.value;
  }
  return score.value / 100.0; // Convert centipawns to pawns (105 cp becomes 1.05).
}

/**
 * SavorChess scoring, based on GM Rafael Leitão's method:
 *
 * - Only legal move: 0 points.
 * - Master's move: 3 points.
 * - Move rated higher than the master's: 4 points.
 * - Alternative with a loss of up to 15%: 2 points.
 * - Slightly inferior move with a loss above 15% and up to 25%: 1 point.
 * - Inferior move with a loss above 25%: -1 point.
 */
export function calculateGuessTheMovePoints(
  matchedMaster: boolean,
  isOnlyMove: boolean,
  masterScore?: EngineScore,
  userScore?: EngineScore,
): { points: number; maxPoints: number; diffPct?: number; verdict: string } {
  const maxPoints = 4; // Highest possible score for beating the master's move.

  if (isOnlyMove) {
    return {
      points: 0,
      maxPoints: 0,
      verdict: msg.scoring.onlyMove,
    };
  }

  // Without an engine evaluation, score by whether the move matches the master's.
  if (!masterScore || !userScore) {
    if (matchedMaster) {
      return {
        points: 3,
        maxPoints: 3,
        verdict: msg.scoring.masterMove,
      };
    }
    return {
      points: 1, // Provisional without engine evaluation.
      maxPoints: 3,
      verdict: msg.scoring.pending,
    };
  }

  const mVal = scoreToPlayerPerspective(masterScore);
  const uVal = scoreToPlayerPerspective(userScore);

  if (matchedMaster) {
    // The player's move matches the master's exactly.
    return {
      points: 3,
      maxPoints: 3,
      verdict: msg.scoring.masterEval(mVal),
    };
  }

  // Award extra points if the engine rates the player's move higher.
  // For example, +1.05 for the master and +1.30 for the player.
  if (uVal > mVal + 0.05) {
    return {
      points: 4,
      maxPoints: 4,
      diffPct: 0,
      verdict: msg.scoring.betterMove(mVal, uVal),
    };
  }

  // Evaluation loss from the side to move's perspective.
  // A worse move gives a positive difference.
  const loss = Math.max(0, mVal - uVal);

  // In even positions, dividing by |mVal| would overstate the loss.
  // Use a floor of one pawn to stabilize scoring in quiet positions.
  const base = Math.max(Math.abs(mVal), 1.0);
  const diffPct = (loss / base) * 100;

  if (diffPct <= 15) {
    return {
      points: 2,
      maxPoints: 3,
      diffPct,
      verdict: msg.scoring.alternative(diffPct),
    };
  }

  if (diffPct <= 25) {
    return {
      points: 1,
      maxPoints: 3,
      diffPct,
      verdict: msg.scoring.slightlyInferior(diffPct),
    };
  }

  return {
    points: -1,
    maxPoints: 3,
    diffPct,
    verdict: msg.scoring.inferior(diffPct),
  };
}

export function scoreChallengeEntry(
  startFen: string,
  masterSan: string,
  lines: CandidateLine[],
  inputLevel: InputLevel,
  evalInfo?: EvalInput,
): MoveScoreResult {
  if (!lines.length || !lines.some((l) => l.tokens.length > 0)) {
    return {
      points: 0,
      maxPoints: 3,
      matchedMasterMove: false,
      masterSan,
      verdict: msg.scoring.noMove,
      lineResults: [],
      blindSpotCount: 0,
    };
  }

  const lineResults = lines
    .filter((l) => l.tokens.length > 0)
    .map((line) => validateCandidateLine(startFen, line));

  const blindSpotCount = lineResults.filter((r) => !r.valid).length;
  const primary = lineResults[0];
  const userFirstSan = primary?.sanMoves[0];

  const matchedMasterMove = lineResults.some(
    (r) => r.sanMoves.length > 0 && r.sanMoves[0] === masterSan,
  );

  // The main line failed to validate from the first move.
  if (!primary?.valid && primary?.validPrefixCount === 0) {
    return {
      points: 0,
      maxPoints: 3,
      matchedMasterMove: false,
      masterSan,
      userFirstSan,
      verdict: msg.scoring.firstMoveBlindSpot(masterSan),
      lineResults,
      blindSpotCount,
    };
  }

  // Score the move with whatever evaluation data is available.
  const calc = calculateGuessTheMovePoints(
    matchedMasterMove,
    evalInfo?.isOnlyLegalMove ?? false,
    evalInfo?.masterEval,
    evalInfo?.userEval,
  );

  // The first move matched the master's, but a later move in the line was invalid.
  if (matchedMasterMove && !primary?.valid && inputLevel === 'calc_tree') {
    return {
      points: Math.max(1, calc.points - 1),
      maxPoints: calc.maxPoints,
      matchedMasterMove: true,
      masterSan,
      userFirstSan: masterSan,
      verdict: msg.scoring.laterBlindSpot(masterSan),
      lineResults,
      blindSpotCount,
    };
  }

  // The player found a legal alternative without engine evaluation.
  if (!evalInfo?.masterEval && !matchedMasterMove && primary?.valid) {
    return {
      points: 1,
      maxPoints: 3,
      matchedMasterMove: false,
      masterSan,
      userFirstSan: userFirstSan || masterSan,
      verdict: msg.scoring.legalAlternative(userFirstSan, masterSan),
      lineResults,
      blindSpotCount,
    };
  }

  return {
    points: calc.points,
    maxPoints: calc.maxPoints,
    matchedMasterMove,
    masterSan,
    userFirstSan: userFirstSan || masterSan,
    verdict: calc.verdict,
    lineResults,
    blindSpotCount,
  };
}
