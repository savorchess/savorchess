/// <reference types="vite/client" />

import { msg } from '../i18n/index';
import { makePgn, parsePgn, startingPosition, type Game, type PgnNodeData } from 'chessops/pgn';
import { makeFen } from 'chessops/fen';
import { parseSan, makeSan } from 'chessops/san';
import { makeUci } from 'chessops/util';
import type { ParsedGame, PliedPosition } from './types';
import { preservePortableComments, readOriginalPgn, samePgnStart, splitPgnStudySections } from './study-pgn';
import kasparovWorldChampionships from '../data/kasparov-world-championships.pgn?raw';

export const MAX_STUDY_CHAPTERS = 64;
const newPgnId = () => `pgn-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export function parseSinglePgn(pgnText: string, customId?: string): ParsedGame {
  const game = parsePgn(pgnText.trim())[0];
  if (!game) throw new Error(msg.pgn.noValidGame);
  return parseGame(game, pgnText, customId ?? newPgnId());
}

export function parsePgnFile(text: string, limit = MAX_STUDY_CHAPTERS): { games: ParsedGame[]; discarded: number; invalid: number } {
  const capacity = Math.max(0, Math.min(limit, MAX_STUDY_CHAPTERS));
  const games: ParsedGame[] = [];
  const batch = newPgnId();
  let discarded = 0;
  let invalid = 0;
  for (const { moves, footer } of splitPgnStudySections(text)) {
    const section = parsePgn(moves.trim());
    section.forEach((game, index) => {
      if (games.length >= capacity) {
        discarded++;
        return;
      }
      const id = `${batch}-${String(MAX_STUDY_CHAPTERS - games.length).padStart(2, '0')}`;
      const gameFooter = index === section.length - 1 ? footer : undefined;
      if (!gameFooter) preservePortableComments(game);
      const body = makePgn(game);
      const pgn = gameFooter ? `${body}\n${gameFooter}` : body;
      try {
        games.push(parseGame(game, pgn, id));
      } catch {
        invalid++;
      }
    });
  }
  return { games, discarded, invalid };
}

function parseGame(game: Game<PgnNodeData>, pgnText: string, id: string): ParsedGame {
  // The PGN body is portable. Each SavorChess mode restores its own move tree.
  const original = readOriginalPgn(pgnText);
  if (original) {
    const restored = parsePgn(original)[0];
    const footer = [...splitPgnStudySections(pgnText)].find(({ footer }) => footer)?.footer;
    if (footer && restored && samePgnStart(game, restored)) {
      game = { ...restored, headers: game.headers };
      pgnText = `${makePgn(game)}\n${footer}`;
    }
  }

  const headers = game.headers;
  const posResult = startingPosition(headers);
  if (posResult.isErr) {
    throw new Error(msg.pgn.invalidStart(posResult.error.message));
  }

  const pos = posResult.value;
  const positions: PliedPosition[] = [
    {
      ply: 0,
      moveNumber: pos.fullmoves,
      turnAfter: pos.turn,
      fen: makeFen(pos.toSetup()),
    },
  ];

  let ply = 0;
  for (const node of game.moves.mainline()) {
    const move = parseSan(pos, node.san);
    if (!move) {
      break;
    }
    const cleanSan = makeSan(pos, move);
    const uci = makeUci(move);
    const moveNumber = pos.fullmoves;
    pos.play(move);
    ply += 1;

    positions.push({
      ply,
      moveNumber,
      turnAfter: pos.turn,
      fen: makeFen(pos.toSetup()),
      san: cleanSan,
      uci,
      comment: node.comments?.join(' ').trim() || undefined,
    });
  }

  const white = headers.get('White') || '';
  const black = headers.get('Black') || '';
  const event = headers.get('Event') || '';
  const date = headers.get('Date') || '????';
  const result = headers.get('Result') || '*';
  const roundTag = headers.get('Round');
  const round = roundTag === '?' ? undefined : roundTag;

  return {
    id,
    studyName: headers.get('StudyName')?.trim() || undefined,
    orientation: headers.get('Orientation')?.toLowerCase() === 'black' ? 'black' : 'white',
    chapterName: headers.get('ChapterName')?.trim() || undefined,
    white,
    black,
    event,
    site: headers.get('Site') || '',
    date,
    result,
    round,
    pgn: pgnText.trim(),
    positions,
  };
}

/** Build the title on demand using the active language. */
export function gameTitle({ white, black, date, round }: ParsedGame): string {
  const year = date.slice(0, 4);
  return `${white || msg.sides.white} × ${black || msg.sides.black}${year && year !== '????' ? ` (${year})` : ''}${round ? ` · ${msg.pgn.round(round)}` : ''}`;
}

export const SAMPLE_GAMES_PGN: { id: string; pgn: string }[] = [
  {
    id: 'morphy-opera-1858',
    pgn: `[Event "Paris Opera"]
[Site "Paris FRA"]
[Date "1858.11.02"]
[White "Paul Morphy"]
[Black "Duke Karl / Count Isouard"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7
8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7
14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0`,
  },
  {
    id: 'byrne-fischer-1956',
    pgn: `[Event "Rosenwald Memorial"]
[Site "New York, NY USA"]
[Date "1956.10.17"]
[White "Donald Byrne"]
[Black "Robert James Fischer"]
[Result "0-1"]

1. Nf3 Nf6 2. c4 g6 3. Nc3 Bg7 4. d4 O-O 5. Bf4 d5 6. Qb3 dxc4 7. Qxc4 c6
8. e4 Nbd7 9. Rd1 Nb6 10. Qc5 Bg4 11. Bg5 Na4 12. Qa3 Nxc3 13. bxc3 Nxe4
14. Bxe7 Qb6 15. Bc4 Nxc3 16. Bc5 Rfe8+ 17. Kf1 Be6 18. Bxb6 Bxc4+ 19. Kg1 Ne2+
20. Kf1 Nxd4+ 21. Kg1 Ne2+ 22. Kf1 Nc3+ 23. Kg1 axb6 24. Qb4 Ra4 25. Qxb6 Nxd1
26. h3 Rxa2 27. Kh2 Nxf2 28. Re1 Rxe1 29. Qd8+ Bf8 30. Nxe1 Bd5 31. Nf3 Ne4
32. Qb8 b5 33. h4 h5 34. Ne5 Kg7 35. Kg1 Bc5+ 36. Kf1 Ng3+ 37. Ke1 Bb4+
38. Kd1 Bb3+ 39. Kc1 Ne2+ 40. Kb1 Nc3+ 41. Kc1 Rc2# 0-1`,
  },
  {
    id: 'kasparov-topalov-1999',
    pgn: `[Event "Hoogovens"]
[Site "Wijk aan Zee NED"]
[Date "1999.01.20"]
[White "Garry Kasparov"]
[Black "Veselin Topalov"]
[Result "1-0"]

1. e4 d6 2. d4 Nf6 3. Nc3 g6 4. Be3 Bg7 5. Qd2 c6 6. f3 b5 7. Nge2 Nbd7
8. Bh6 Bxh6 9. Qxh6 Bb7 10. a3 e5 11. O-O-O Qe7 12. Kb1 a6 13. Nc1 O-O-O
14. Nb3 exd4 15. Rxd4 c5 16. Rd1 Nb6 17. g3 Kb8 18. Na5 Ba8 19. Bh3 d5
20. Qf4+ Ka7 21. Rhe1 d4 22. Nd5 Nbxd5 23. exd5 Qd6 24. Rxd4 cxd4 25. Re7+ Kb6
26. Qxd4+ Kxa5 27. b4+ Ka4 28. Qc3 Qxd5 29. Ra7 Bb7 30. Rxb7 Qc4 31. Qxf6 Kxa3
32. Qxa6+ Kxb4 33. c3+ Kxc3 34. Qa1+ Kd2 35. Qb2+ Kd1 36. Bf1 Rd2 37. Rd7 Rxd7
38. Bxc4 bxc4 39. Qxh8 Rd3 40. Qa8 c3 41. Qa4+ Ke1 42. f4 f5 43. Kc1 Rd2 44. Qa7 1-0`,
  },
];

export function loadSampleGames(): ParsedGame[] {
  // Reference PGNs open in sessions separate from existing studies.
  const classics = SAMPLE_GAMES_PGN.map(({ id, pgn }) => parseSinglePgn(pgn, `${id}-original`));
  // Source: WorldChamp1985.pgn and WorldChamp1986.pgn from the WCC collection.
  const worldChampionships = kasparovWorldChampionships.trim().split(/\n\s*\n(?=\[Event )/).map((pgn) => {
    const game = parseSinglePgn(pgn);
    return { ...game, id: `kasparov-wcc-${game.date.slice(0, 4)}-r${game.round}` };
  });
  return [...classics, ...worldChampionships];
}
