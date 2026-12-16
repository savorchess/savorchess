import { msg } from '../i18n/index';
import { Chess } from 'chessops/chess';
import { parseFen, makeFen } from 'chessops/fen';
import { parseSan, makeSan } from 'chessops/san';
import { parseSquare, makeUci } from 'chessops/util';
import type { Move } from 'chessops/types';
import type {
  BlindSpotDiagnostic,
  CandidateLine,
  LineValidationResult,
  RawMoveToken,
  Side,
} from './types';

export function tokenToRawString(token: RawMoveToken): string {
  return token.kind === 'coord' ? `${token.from}:${token.to}` : token.text;
}

/**
 * Formats the raw line without revealing piece names for coordinate tokens.
 * Example: "4.b5:a4 f6:e4 5.e1:e4"
 */
export function formatRawLine(
  tokens: RawMoveToken[],
  startMoveNumber: number,
  startTurn: Side,
): string {
  if (!tokens.length) return '';

  const parts: string[] = [];
  let moveNum = startMoveNumber;
  let turn: Side = startTurn;

  tokens.forEach((tok, idx) => {
    const raw = tokenToRawString(tok);
    if (turn === 'white') {
      parts.push(`${moveNum}.${raw}`);
      turn = 'black';
    } else {
      if (idx === 0) {
        parts.push(`${moveNum}...${raw}`);
      } else {
        parts.push(raw);
      }
      moveNum += 1;
      turn = 'white';
    }
  });

  return parts.join(' ');
}

/**
 * Formats a validated SAN sequence from the starting move.
 */
export function formatSanLine(
  sans: string[],
  startMoveNumber: number,
  startTurn: Side,
): string {
  const tokens: RawMoveToken[] = sans.map((text) => ({ kind: 'san', text }));
  return formatRawLine(tokens, startMoveNumber, startTurn);
}

/**
 * Splits free-form algebraic notation into tokens without validating it.
 * Accepts input such as "4.Ba4 Nxe4 5.Rxe4" or "Ba4 Nxe4 Rxe4" or "4...Nxe4 5.Rxe4".
 */
export function parseFreeSanInput(input: string): RawMoveToken[] {
  const cleaned = input
    .replace(/\d+\.+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return [];
  return cleaned.split(' ').map((text) => ({ kind: 'san', text }));
}

function normalizePortugueseSan(raw: string): string {
  // Accepts Portuguese T/D/B/C/R alongside English R/Q/B/N/K.
  const trimmed = raw.trim().replace(/[!?]+$/g, '');
  if (/^[TCDBR]/.test(trimmed)) {
    const map: Record<string, string> = {
      T: 'R',
      C: 'N',
      D: 'Q',
      B: 'B',
      R: 'K',
    };
    const first = trimmed[0];
    // In English SAN, "Re1" moves a rook to e1. In Portuguese, R means king.
    // Automatically convert only unambiguous Portuguese letters (T, C, and D).
    if (first === 'T' || first === 'C' || first === 'D') {
      return map[first] + trimmed.slice(1);
    }
  }
  return trimmed;
}

function resolveCoordMove(pos: Chess, fromStr: string, toStr: string): Move | null {
  const from = parseSquare(fromStr);
  const to = parseSquare(toStr);
  if (from === undefined || to === undefined) return null;

  const piece = pos.board.get(from);
  if (!piece) return null;

  // Handle standard castling entered as e1:g1, e1:c1, e8:g8, or e8:c8.
  if (piece.role === 'king') {
    if (fromStr === 'e1' && toStr === 'g1') {
      const castle: Move = { from, to: parseSquare('h1')! };
      if (pos.isLegal(castle)) return castle;
    }
    if (fromStr === 'e1' && toStr === 'c1') {
      const castle: Move = { from, to: parseSquare('a1')! };
      if (pos.isLegal(castle)) return castle;
    }
    if (fromStr === 'e8' && toStr === 'g8') {
      const castle: Move = { from, to: parseSquare('h8')! };
      if (pos.isLegal(castle)) return castle;
    }
    if (fromStr === 'e8' && toStr === 'c8') {
      const castle: Move = { from, to: parseSquare('a8')! };
      if (pos.isLegal(castle)) return castle;
    }
  }

  // Default to queen promotion when a coordinate move reaches the back rank.
  const isPromotionRank = to < 8 || to >= 56;
  const candidate: Move =
    piece.role === 'pawn' && isPromotionRank
      ? { from, to, promotion: 'queen' }
      : { from, to };

  return pos.isLegal(candidate) ? candidate : null;
}

export function describeBlindSpot(spot: BlindSpotDiagnostic): string {
  const { rawToken: token, from = '', to = '', piece = 'pawn', pieceColor = 'white' } = spot;
  const side = msg.sides[spot.turn];
  switch (spot.type) {
    case 'invalid_square': return msg.blindSpot.invalidSquare(token);
    case 'empty_origin': return msg.blindSpot.emptyOrigin(token, from);
    case 'wrong_color': return msg.blindSpot.wrongColor(token, side, from, msg.pieces[piece], msg.sides[pieceColor]);
    case 'king_in_check': return msg.blindSpot.kingInCheck(token, side, msg.pieces[piece], from, to);
    case 'illegal_move': return msg.blindSpot.illegalMove(token, msg.pieces[piece], from, to);
    case 'invalid_san': return msg.blindSpot.invalidSan(token, side);
  }
}

/**
 * Validates a candidate line after blind entry,
 * identifying and explaining visualization errors.
 */
export function validateCandidateLine(
  startFen: string,
  line: CandidateLine,
): LineValidationResult {
  const setup = parseFen(startFen).unwrap();
  const pos = Chess.fromSetup(setup).unwrap();

  const sanMoves: string[] = [];
  const uciMoves: string[] = [];

  for (let i = 0; i < line.tokens.length; i++) {
    const token = line.tokens[i];
    const rawStr = tokenToRawString(token);

    if (token.kind === 'coord') {
      const fromSq = parseSquare(token.from);
      const toSq = parseSquare(token.to);

      if (fromSq === undefined || toSq === undefined) {
        return {
          lineId: line.id,
          valid: false,
          sanMoves,
          uciMoves,
          validPrefixCount: i,
          finalFen: makeFen(pos.toSetup()),
          blindSpot: {
            stepIndex: i,
            rawToken: rawStr,
            type: 'invalid_square',
            turn: pos.turn,
          },
        };
      }

      const piece = pos.board.get(fromSq);
      if (!piece) {
        return {
          lineId: line.id,
          valid: false,
          sanMoves,
          uciMoves,
          validPrefixCount: i,
          finalFen: makeFen(pos.toSetup()),
          blindSpot: {
            stepIndex: i,
            rawToken: rawStr,
            type: 'empty_origin',
            turn: pos.turn,
            from: token.from,
          },
        };
      }

      if (piece.color !== pos.turn) {
        return {
          lineId: line.id,
          valid: false,
          sanMoves,
          uciMoves,
          validPrefixCount: i,
          finalFen: makeFen(pos.toSetup()),
          blindSpot: {
            stepIndex: i,
            rawToken: rawStr,
            type: 'wrong_color',
            turn: pos.turn,
            from: token.from,
            piece: piece.role,
            pieceColor: piece.color,
          },
        };
      }

      const move = resolveCoordMove(pos, token.from, token.to);
      if (!move) {
        const inCheck = pos.isCheck();
        return {
          lineId: line.id,
          valid: false,
          sanMoves,
          uciMoves,
          validPrefixCount: i,
          finalFen: makeFen(pos.toSetup()),
          blindSpot: {
            stepIndex: i,
            rawToken: rawStr,
            type: inCheck ? 'king_in_check' : 'illegal_move',
            turn: pos.turn,
            from: token.from,
            to: token.to,
            piece: piece.role,
          },
        };
      }

      sanMoves.push(makeSan(pos, move));
      uciMoves.push(makeUci(move));
      pos.play(move);
    } else {
      const normalized = normalizePortugueseSan(token.text);
      const move = parseSan(pos, normalized) || parseSan(pos, token.text);
      if (!move) {
        return {
          lineId: line.id,
          valid: false,
          sanMoves,
          uciMoves,
          validPrefixCount: i,
          finalFen: makeFen(pos.toSetup()),
          blindSpot: {
            stepIndex: i,
            rawToken: rawStr,
            type: 'invalid_san',
            turn: pos.turn,
          },
        };
      }
      sanMoves.push(makeSan(pos, move));
      uciMoves.push(makeUci(move));
      pos.play(move);
    }
  }

  return {
    lineId: line.id,
    valid: true,
    sanMoves,
    uciMoves,
    validPrefixCount: line.tokens.length,
    finalFen: makeFen(pos.toSetup()),
  };
}

/**
 * Backspace in the calculated lines: removes the move just before `cursor`, what follows it in the
 * same line and the variations that depend on it. `path` goes from the root line to the selected one;
 * alternatives to the removed move are kept. Returns where the cursor goes, or nothing to delete.
 */
export function deleteFromCursor(
  lines: CandidateLine[],
  path: readonly CandidateLine[],
  cursor: number,
): { line?: CandidateLine; cursor: number } | undefined {
  const cut = cursor - 1;
  if (cut < 0 || !path.length || path.some((line) => line.suggestion)) return;
  // In the shared prefix, the move belongs to the ancestor that owns that prefix.
  let depth = path.length - 1;
  while (depth > 0 && (path[depth].branchOffset ?? 0) > cut) depth--;
  const owner = path[depth];
  if (cut >= owner.tokens.length) return;
  owner.tokens.length = cut;
  if (owner.variations) owner.variations = owner.variations.filter((line) => (line.branchOffset ?? 0) <= cut);
  if (cut > (owner.branchOffset ?? 0)) return { line: owner, cursor: cut };

  // No move of its own is left: any alternative takes the line's place.
  const parent = path[depth - 1];
  const siblings = parent ? parent.variations! : lines;
  siblings.splice(siblings.indexOf(owner), 1, ...(owner.variations ?? []));
  return { line: parent, cursor: cut };
}
