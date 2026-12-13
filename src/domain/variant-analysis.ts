import { msg } from '../i18n/index';
import { describeBlindSpot, validateCandidateLine } from './blind-calc';
import { judgeGuess, linesNeedingEvaluation } from './guess-the-move';
import type { CandidateLine, LineFeedback, ParsedGame, PlyAnalysis, StudySession } from './types';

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

/** Checks that every move of every line is possible; the first impossible move is explained. */
export function validateLines(game: ParsedGame, ply: number, lines: readonly CandidateLine[]): LineFeedback[] {
  const { fen } = game.positions[ply];
  return analyzableLines(game, ply, lines).map((line) => {
    const result = validateCandidateLine(fen, line);
    return {
      lineId: line.id,
      userSymbol: line.evalSymbol,
      ...(result.valid || !result.blindSpot ? {} : {
        invalid: { rawToken: result.blindSpot.rawToken, text: describeBlindSpot(result.blindSpot) },
      }),
    };
  });
}

export function currentAnalysis(session: StudySession, ply: number): PlyAnalysis | undefined {
  const analysis = session.variantAnalysis?.[ply];
  const lines = session.entries[ply]?.lines;
  return analysis && lines && analysis.signature === linesSignature(lines) ? analysis : undefined;
}

/** Feedback lines for the PGN and the screen, always signed so they differ from the user's own notes. */
export function feedbackNotes(analysis: PlyAnalysis): string[] {
  return analysis.lines.flatMap((feedback) => {
    const parts: string[] = [];
    if (feedback.invalid) parts.push(msg.analysis.invalidMove(feedback.invalid.rawToken, feedback.invalid.text));
    return parts.length ? [`${FEEDBACK_AUTHOR} ${parts.join(' ')}`] : [];
  });
}

export { FEEDBACK_AUTHOR };
