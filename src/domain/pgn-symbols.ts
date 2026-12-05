import type { EvalSymbol } from './types';

export const evaluationNags: Record<EvalSymbol, number> = {
  '=': 10, '∞': 13, '+=': 14, '=+': 15, '+/-': 16, '-/+': 17, '+-': 18, '-+': 19, '⇄': 132,
};
export const evaluationCodes = new Set([...Object.values(evaluationNags), 133]);
const nagSymbols = new Map<number, string>([
  [1, '!'], [2, '?'], [3, '!!'], [4, '??'], [5, '!?'], [6, '?!'], [133, '⇄'],
  ...Object.entries(evaluationNags).map(([symbol, code]): [number, string] => [code, symbol]),
]);

export function pgnNagSymbol(nag: number): string {
  return nagSymbols.get(nag) ?? `$${nag}`;
}

export function pgnEvaluationSymbol(nag: number): EvalSymbol | undefined {
  return evaluationCodes.has(nag) ? pgnNagSymbol(nag) as EvalSymbol : undefined;
}
