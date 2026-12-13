import type { EvalSymbol } from '../domain/types';
import type { EngineScore } from './types';

/** Centipawn limits, from the side that is better, between the evaluation symbols. */
export interface SymbolLimits {
  equal: number; // below this: "="
  slight: number; // below this: "+=" or "=+"
  clear: number; // below this: "+/-" or "-/+"; from here on: "+-" or "-+"
}

/** Defaults agreed with the Adriano on 13/12/2026 (0.30, 0.80 and 1.50 pawns). */
export const DEFAULT_SYMBOL_LIMITS: SymbolLimits = { equal: 30, slight: 80, clear: 150 };
const STORAGE_KEY = 'savorchess.symbolLimits';
const MAX_LIMIT = 2000;

export function validSymbolLimits(limits: SymbolLimits): boolean {
  const { equal, slight, clear } = limits;
  return [equal, slight, clear].every(Number.isInteger) && equal > 0 && equal < slight && slight < clear && clear <= MAX_LIMIT;
}

export function loadSymbolLimits(): SymbolLimits {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<SymbolLimits> | null;
    const limits = { equal: Number(saved?.equal), slight: Number(saved?.slight), clear: Number(saved?.clear) };
    return validSymbolLimits(limits) ? limits : { ...DEFAULT_SYMBOL_LIMITS };
  } catch {
    return { ...DEFAULT_SYMBOL_LIMITS };
  }
}

/** Saves valid limits; returns whether they were accepted. */
export function saveSymbolLimits(limits: SymbolLimits): boolean {
  if (!validSymbolLimits(limits)) return false;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(limits));
  } catch {
    // The choice still applies until the page closes.
  }
  return true;
}

export function resetSymbolLimits(): SymbolLimits {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing saved to remove.
  }
  return { ...DEFAULT_SYMBOL_LIMITS };
}

/**
 * Evaluation symbol for an engine score given from the side to move; the symbol is always from White's view,
 * so `whiteToMove` says who the score belongs to. Any mate is decisive. "∞" and "⇄" are never produced.
 */
export function symbolForScore(score: EngineScore, whiteToMove: boolean, limits: SymbolLimits = loadSymbolLimits()): EvalSymbol {
  const sign = whiteToMove ? 1 : -1;
  const value = score.type === 'mate' ? Math.sign(score.value) * 100_000 * sign : score.value * sign;
  const size = Math.abs(value);
  const white = value >= 0;
  if (size < limits.equal) return '=';
  if (size < limits.slight) return white ? '+=' : '=+';
  if (size < limits.clear) return white ? '+/-' : '-/+';
  return white ? '+-' : '-+';
}
