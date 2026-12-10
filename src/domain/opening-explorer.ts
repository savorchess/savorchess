/** Lichess masters opening explorer: request address, response checks and a small cache. */
export interface ExplorerMove {
  san: string;
  white: number;
  draws: number;
  black: number;
  averageRating?: number;
}

export interface ExplorerPlayer { name: string; rating?: number }

export interface ExplorerGame {
  id: string;
  white: ExplorerPlayer;
  black: ExplorerPlayer;
  winner: 'white' | 'black' | null;
  year?: number;
}

export interface ExplorerResult {
  white: number;
  draws: number;
  black: number;
  opening?: { eco: string; name: string };
  moves: ExplorerMove[];
  topGames: ExplorerGame[];
}

export type ExplorerFailure = 'rate-limited' | 'unavailable';

export function explorerUrl(fen: string): string {
  return `https://explorer.lichess.ovh/masters?${new URLSearchParams({ fen, moves: '12', topGames: '15' })}`;
}

export function lichessGameUrl(id: string): string {
  return `https://lichess.org/${id}`;
}

const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0);
const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
const record = (value: unknown): Record<string, unknown> | undefined => (
  typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
);

function player(value: unknown): ExplorerPlayer {
  const data = record(value);
  const rating = data?.rating;
  return { name: text(data?.name) ?? '?', rating: typeof rating === 'number' ? rating : undefined };
}

/** Keeps only the fields the panel shows, so a malformed answer cannot break the page. */
export function parseExplorer(json: unknown): ExplorerResult | undefined {
  const data = record(json);
  if (!data || !Array.isArray(data.moves)) return undefined;
  const moves = data.moves.flatMap((item): ExplorerMove[] => {
    const move = record(item);
    const san = text(move?.san);
    if (!move || !san) return [];
    const rating = move.averageRating;
    return [{ san, white: count(move.white), draws: count(move.draws), black: count(move.black), averageRating: typeof rating === 'number' ? rating : undefined }];
  });
  const topGames = (Array.isArray(data.topGames) ? data.topGames : []).flatMap((item): ExplorerGame[] => {
    const game = record(item);
    const id = text(game?.id);
    if (!game || !id || !/^[A-Za-z0-9]{8}$/.test(id)) return [];
    const winner = game.winner === 'white' || game.winner === 'black' ? game.winner : null;
    return [{ id, white: player(game.white), black: player(game.black), winner, year: typeof game.year === 'number' ? game.year : undefined }];
  });
  const opening = record(data.opening);
  const eco = text(opening?.eco);
  const name = text(opening?.name);
  return {
    white: count(data.white), draws: count(data.draws), black: count(data.black),
    opening: eco && name ? { eco, name } : undefined,
    moves, topGames,
  };
}

export function totalGames(entry: { white: number; draws: number; black: number }): number {
  return entry.white + entry.draws + entry.black;
}

/** Result shares in percent (largest remainder method), so they always add up to 100. */
export function resultShares(entry: { white: number; draws: number; black: number }): [number, number, number] {
  const total = totalGames(entry);
  if (!total) return [0, 0, 0];
  const exact = [entry.white, entry.draws, entry.black].map((value) => value / total * 100);
  const shares = exact.map(Math.floor);
  let left = 100 - shares.reduce((sum, share) => sum + share, 0);
  const order = [0, 1, 2].sort((a, b) => (exact[b] - shares[b]) - (exact[a] - shares[a]));
  for (const index of order) {
    if (left <= 0) break;
    shares[index] += 1;
    left -= 1;
  }
  return shares as [number, number, number];
}

const cache = new Map<string, ExplorerResult>();
const CACHE_LIMIT = 200;

/** Asks the explorer about a position. Repeated positions are answered from memory. */
export async function fetchMasters(fen: string, signal: AbortSignal): Promise<ExplorerResult> {
  const cached = cache.get(fen);
  if (cached) return cached;
  let response: Response;
  try {
    response = await fetch(explorerUrl(fen), { credentials: 'omit', signal, headers: { Accept: 'application/json' } });
  } catch (error) {
    if (signal.aborted) throw error;
    throw 'unavailable' satisfies ExplorerFailure;
  }
  if (response.status === 429) throw 'rate-limited' satisfies ExplorerFailure;
  if (!response.ok) throw 'unavailable' satisfies ExplorerFailure;
  const result = parseExplorer(await response.json().catch(() => undefined));
  if (!result) throw 'unavailable' satisfies ExplorerFailure;
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
  cache.set(fen, result);
  return result;
}
