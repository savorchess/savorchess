import assert from 'node:assert/strict';
import { explorerUrl, lichessGameUrl, parseExplorer, resultShares, totalGames } from '../src/domain/opening-explorer.ts';

const fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const url = new URL(explorerUrl(fen));
assert.equal(url.origin + url.pathname, 'https://explorer.lichess.ovh/masters');
assert.equal(url.searchParams.get('fen'), fen);
assert.equal(lichessGameUrl('bjSF8DMw'), 'https://lichess.org/bjSF8DMw');

const parsed = parseExplorer({
  white: 3, draws: 4, black: 3, opening: { eco: 'B00', name: "King's Pawn Game" },
  moves: [{ san: 'c5', uci: 'c7c5', white: 2, draws: 2, black: 1, averageRating: 2396 }, { uci: 'x' }, { san: 'e5', white: 'x' }],
  topGames: [
    { id: 'bjSF8DMw', winner: null, white: { name: 'Nakamura, Hi', rating: 2816 }, black: { name: 'Carlsen, M.', rating: 2839 }, year: 2025 },
    { id: '../evil', winner: 'white', white: {}, black: {} },
  ],
});
assert.deepEqual(parsed.moves.map((move) => move.san), ['c5', 'e5']); // entries without a move are dropped
assert.equal(parsed.moves[1].white, 0);
assert.equal(parsed.topGames.length, 1); // ids that are not 8 letters/digits are dropped
assert.equal(parsed.topGames[0].white.rating, 2816);
assert.equal(parsed.opening.eco, 'B00');
assert.equal(totalGames(parsed), 10);
assert.equal(parseExplorer(null), undefined);
assert.equal(parseExplorer({ moves: 'x' }), undefined);

assert.deepEqual(resultShares({ white: 0, draws: 0, black: 0 }), [0, 0, 0]);
for (const entry of [{ white: 1, draws: 1, black: 1 }, { white: 431551, draws: 610338, black: 326236 }, { white: 7, draws: 0, black: 1 }]) {
  assert.equal(resultShares(entry).reduce((sum, share) => sum + share, 0), 100);
}
console.log('OK: opening explorer address, response checks and result shares.');
