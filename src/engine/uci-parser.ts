import type { EngineLineEval, EngineScore } from './types';

/**
 * Parses an `info ...` line from the UCI protocol.
 * Example: "info depth 18 seldepth 24 multipv 1 score cp 45 nodes 12345 pv e2e4 e7e5"
 */
export function parseUciInfoLine(line: string): EngineLineEval | null {
  if (!line.startsWith('info ')) return null;
  const tokens = line.trim().split(/\s+/);

  let depth = 0;
  let multipv = 1;
  let score: EngineScore | null = null;
  let pv: string[] = [];

  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === 'depth' && i + 1 < tokens.length) {
      depth = Number(tokens[++i]);
    } else if (tok === 'multipv' && i + 1 < tokens.length) {
      multipv = Number(tokens[++i]);
    } else if (tok === 'score' && i + 2 < tokens.length) {
      const kind = tokens[++i];
      const val = Number(tokens[++i]);
      if ((kind === 'cp' || kind === 'mate') && !Number.isNaN(val)) {
        score = { type: kind, value: val };
      }
    } else if (tok === 'pv') {
      pv = tokens.slice(i + 1);
      break;
    }
  }

  if (!score || !pv.length) return null;
  return { multipv, depth, score, pv };
}

/**
 * Parses a `bestmove <uci> [ponder <uci>]` line.
 */
export function parseUciBestMove(line: string): string | null {
  if (!line.startsWith('bestmove ')) return null;
  const parts = line.trim().split(/\s+/);
  return parts[1] && parts[1] !== '(none)' ? parts[1] : null;
}
