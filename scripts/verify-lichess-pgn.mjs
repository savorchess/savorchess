import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { parsePgn, startingPosition } from 'chessops/pgn';
import { parseSan } from 'chessops/san';
import { makeUci } from 'chessops/util';

// Load the editor's TypeScript and Vite raw-PGN import under Node 22.15+.
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('.ts') && specifier.startsWith('.')) {
      const url = new URL(specifier, context.parentURL);
      if (url.search === '?raw') return { url: url.href, shortCircuit: true };
      return next(url.href + '.ts', context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    const file = new URL(url);
    if (file.search !== '?raw') return next(url, context);
    file.search = '';
    return { format: 'module', source: 'export default ' + JSON.stringify(readFileSync(file, 'utf8')), shortCircuit: true };
  },
});

const { parseSinglePgn, parsePgnFile } = await import('../src/domain/pgn.ts');
const { makeStudyPgn, readStudyPgn, readPgnGameNotes } = await import('../src/domain/study-pgn.ts');
const { createEmptySession } = await import('../src/storage/local-store.ts');
const { isLanguage, setLanguage } = await import('../src/i18n/index.ts');

function testStudy() {
  const opening = parseSinglePgn('1. e4 e5 2. Nf3 (2. Bc4 {Pressure on f7.}) Nc6 *');
  const master = createEmptySession(opening.id);
  master.entries[2] = {
    ply: 2, evaluated: false, freeNote: 'I want to develop a piece.',
    lines: [{ id: 'attempt', note: 'Revisit the knight move.', tokens: [{ kind: 'coord', from: 'b1', to: 'b5' }] }],
  };
  const ending = parseSinglePgn('[SetUp "1"]\n[FEN "8/8/8/8/3k4/8/5K2/8 b - - 0 37"]\n\n37... Ke4 (37... Kc4 $1 {The king approaches.}) 38. Ke2 *');
  const sorcerer = createEmptySession(ending.id);
  sorcerer.method = 'sorcerer';
  sorcerer.orientation = 'black';
  sorcerer.sorcerer.phase = 'second_pass';
  sorcerer.sorcerer.reflectionText = 'I compared the king routes.';
  sorcerer.sorcerer.secondPassPgn = ending.pgn;
  return [makeStudyPgn(opening, master, 'Development', 'SavorChess portability'),
    makeStudyPgn(ending, sorcerer, 'King endgame', 'SavorChess portability')].join('\n');
}

function comments(parts) {
  return (parts ?? []).join(' ').replace(/\[%(?:anno\s+[^\]]*|gamesavor-text)\]/g, '').replace(/\s+/g, ' ').trim();
}

function tree(node, position) {
  return node.children.map((child) => {
    const next = position.clone();
    const move = parseSan(next, child.data.san);
    assert.ok(move, 'Illegal move in tree: ' + child.data.san);
    next.play(move);
    return {
      move: makeUci(move), before: comments(child.data.startingComments), after: comments(child.data.comments),
      nags: [...(child.data.nags ?? [])].sort(), variations: tree(child, next),
    };
  });
}

function snapshot(game) {
  const position = startingPosition(game.headers).unwrap();
  return {
    study: game.headers.get('StudyName'), chapter: game.headers.get('ChapterName'), fen: game.headers.get('FEN'), setup: game.headers.get('SetUp'),
    orientation: game.headers.get('Orientation') ?? 'white', result: game.headers.get('Result'),
    initialNote: comments(game.comments), moves: tree(game.moves, position),
  };
}

function verifyImport(pgn) {
  const originals = parsePgn(pgn);
  const { games, invalid, discarded } = parsePgnFile(pgn);
  assert.ok(games.length);
  assert.equal(invalid, 0);
  assert.equal(discarded, 0);
  assert.equal(games.length, originals.length);
  for (const [i, game] of games.entries()) {
    const session = { ...createEmptySession(game.id), ...readPgnGameNotes(game.pgn), ...readStudyPgn(game.pgn) };
    const exported = makeStudyPgn(game, session, game.chapterName, game.studyName);
    const [copy] = parsePgn(exported);
    // Recognize the analysis heading in older Portuguese exports.
    const textualSorcerer = session.sorcerer.secondPassPgn &&
      originals[i].moves.end().data?.comments?.some((note) => note.includes('Análise da segunda passada do Lance do Mago\n'));
    if (textualSorcerer) {
      const migrated = parseSinglePgn(exported);
      assert.deepEqual(readStudyPgn(migrated.pgn), readStudyPgn(game.pgn));
      const [reexported] = parsePgn(makeStudyPgn(migrated, session, game.chapterName, game.studyName));
      assert.deepEqual(snapshot(reexported), snapshot(copy));
    } else {
      assert.deepEqual(snapshot(copy), snapshot(originals[i]));
    }
  }
  return originals.map(snapshot);
}

function compareReturn(input, returned) {
  const expected = parsePgn(testStudy()).map(snapshot);
  const expectedNames = expected.map(({ chapter }) => chapter);
  const importedNames = returned.map(({ chapter }) => chapter);
  let matches = true;
  const difference = (message) => {
    console.log(message);
    matches = false;
  };

  for (const name of new Set(returned.map(({ study }) => study))) {
    if (name !== expected[0].study) difference(`Study name: “${expected[0].study}” → “${name ?? ''}”.`);
  }
  for (const chapter of returned.filter((item) => !expectedNames.includes(item.chapter))) {
    difference(`Additional chapter: “${chapter.chapter}” (${chapter.moves.length ? 'with moves' : 'without moves'}).`);
  }
  const common = importedNames.filter((name) => expectedNames.includes(name));
  if (!isDeepStrictEqual(common, expectedNames.filter((name) => common.includes(name)))) {
    difference('The test chapters have changed in number or order.');
  }
  for (const { study, chapter, ...fields } of expected) {
    const candidate = returned.find((item) => item.chapter === chapter);
    if (!candidate) {
      difference(`Missing chapter: “${chapter}”.`);
      continue;
    }
    const changed = Object.keys(fields).filter((key) => !isDeepStrictEqual(candidate[key], fields[key]));
    if (changed.length) {
      difference(`“${chapter}” differs in: ${changed.join(', ')}.`);
      for (const field of changed) console.dir({ field, expected: fields[field], received: candidate[field] }, { depth: null });
    } else {
      console.log(`“${chapter}”: moves and comments preserved.`);
    }
  }
  const chapters = parsePgnFile(input).games.filter((game) => expectedNames.includes(game.chapterName));
  const resumable = chapters.filter((game) => readStudyPgn(game.pgn)).length;
  console.log(`Test chapters with resumable study data: ${resumable}/${chapters.length}.`);
  return matches;
}

const [command, path, locale = 'en'] = process.argv.slice(2);
const aliases = new Map([['gerar', 'generate'], ['conferir-importacao', 'check-import'], ['conferir-retorno', 'check-round-trip']]);
const action = aliases.get(command) ?? command;
if (!isLanguage(locale)) {
  console.error('Expected a supported locale (en or pt).');
  process.exit(2);
}
await setLanguage(locale, { remember: false });
if (action === 'generate' && path) {
  const pgn = testStudy();
  verifyImport(pgn);
  writeFileSync(path, pgn, { flag: 'wx' });
  console.log('Created two-chapter PGN:', path);
} else if (['check-round-trip', 'check-import'].includes(action) && path) {
  const input = readFileSync(path, 'utf8');
  const snapshots = verifyImport(input);
  if (action === 'check-round-trip' && !compareReturn(input, snapshots)) process.exitCode = 1;
  console.log('Chapters checked:', snapshots.length);
} else {
  console.error('Usage: node --experimental-strip-types scripts/verify-lichess-pgn.mjs generate|check-import|check-round-trip file.pgn [en|pt]');
  process.exitCode = 2;
}
