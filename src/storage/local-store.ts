import { describeBlindSpot, formatRawLine, formatSanLine } from '../domain/blind-calc';
import { gameTitle, parseSinglePgn } from '../domain/pgn';
import { makeStudyPgn, mergeGameNotes, readPgnGameNotes, readStudyPgn } from '../domain/study-pgn';
import type { ParsedGame, StudySession } from '../domain/types';
import { msg } from '../i18n/index';
import { isPortalWorkspace, studyStorage, workspaceKey } from './workspace';

const PGN_PREFIX = 'gamesavor:pgn:';
const LEGACY_PREFIX = 'gamesavor:session:';

export function createEmptySession(gameId: string): StudySession {
  return {
    gameId,
    method: 'guess_the_move',
    entries: {},
    sorcerer: {
      phase: 'first_pass',
      markedPlies: [],
      reflectionText: '',
      notesByPly: {},
      improvementsByPly: {},
    },
    notebookNotes: {},
    gameNoteBefore: '',
    gameNoteAfter: '',
    oneSentenceSummary: '',
    updatedAt: new Date().toISOString(),
  };
}

export function loadImportedGames(): ParsedGame[] {
  const games: ParsedGame[] = [];
  const prefix = workspaceKey(PGN_PREFIX);
  try {
    for (let i = 0; i < studyStorage().length; i++) {
      const key = studyStorage().key(i);
      if (!key?.startsWith(isPortalWorkspace() ? prefix : `${prefix}pgn-`)) continue;
      const pgn = studyStorage().getItem(key);
      if (!pgn) continue;
      try {
        games.push(parseSinglePgn(pgn, key.slice(prefix.length)));
      } catch {
        // Skip unreadable games and continue loading the rest.
      }
    }
  } catch {
    // Browser storage may be unavailable.
  }
  return games.sort((a, b) => b.id.localeCompare(a.id));
}

export function loadSavedGame(game: ParsedGame): ParsedGame {
  try {
    const pgn = studyStorage().getItem(workspaceKey(PGN_PREFIX + game.id));
    if (pgn) return parseSinglePgn(pgn, game.id);
  } catch {
    // The reference game is still available if its local copy fails to load.
  }
  return game;
}

function openTutorial(game: ParsedGame, session: StudySession): StudySession {
  const tutorial = /^Tutorial ([123]) ·/.exec(game.chapterName ?? '')?.[1];
  if (!tutorial || !/^\[Annotator "SavorChess · tutorial"\]\r?$/m.test(game.pgn)) return session;

  session.method = tutorial === '1' ? 'guess_the_move' : 'sorcerer';
  const { sorcerer } = session;
  if (tutorial === '3' && sorcerer.phase === 'first_pass' && !sorcerer.firstPass && !sorcerer.markedPlies.length) {
    // Older copies start in the default mode and have not reached Kasparov's exercise.
    sorcerer.phase = 'second_pass';
    sorcerer.markedPlies = [47]; // 24.Rxd4
  }
  return session;
}

export function loadSession(game: ParsedGame): StudySession {
  let legacy: string | null = null;
  try {
    const savedPgn = studyStorage().getItem(workspaceKey(PGN_PREFIX + game.id));
    const study = savedPgn && savedPgn.trim() !== game.pgn && readStudyPgn(savedPgn);
    if (study) return openTutorial(game, { ...study, gameId: game.id });
    legacy = studyStorage().getItem(workspaceKey(LEGACY_PREFIX + game.id));
  } catch {
    // The open PGN may contain the study even when local storage is unavailable.
  }
  const imported = readStudyPgn(game.pgn);
  if (imported) return openTutorial(game, { ...imported, gameId: game.id });

  const defaults = createEmptySession(game.id);
  const pgnNotes = readPgnGameNotes(game.pgn);
  if (legacy) {
    try {
      const legacyData = { ...defaults, ...JSON.parse(legacy), gameId: game.id } as StudySession;
      const session = { ...legacyData, ...mergeGameNotes(legacyData, pgnNotes) };
      saveSession(game, session);
      return openTutorial(game, session);
    } catch {
      // If a legacy session is unreadable, the PGN annotations can still be opened.
    }
  }
  return openTutorial(game, { ...defaults, ...pgnNotes });
}

export function saveSession(game: ParsedGame, session: StudySession): boolean {
  try {
    session.updatedAt = new Date().toISOString();
    studyStorage().setItem(workspaceKey(PGN_PREFIX + game.id), makeStudyPgn(game, session));
    return true;
  } catch {
    return false;
  }
}

export function removeSavedSession(gameId: string): void {
  try {
    studyStorage().removeItem(workspaceKey(PGN_PREFIX + gameId));
    studyStorage().removeItem(workspaceKey(LEGACY_PREFIX + gameId));
  } catch {
    // The catalog already omits the removed game.
  }
}

export function exportSessionToMarkdown(game: ParsedGame, session: StudySession): string {
  const report = msg.markdown;
  const lines: string[] = [
    report.title(gameTitle(game)),
    '',
    report.event(game.event, game.date),
    report.result(game.result),
    report.method(session.method === 'guess_the_move'),
    report.updated(session.updatedAt),
    '',
  ];

  if (session.oneSentenceSummary.trim()) {
    lines.push(report.summary, '', session.oneSentenceSummary.trim(), '');
  }

  const evaluatedEntries = Object.values(session.entries)
    .filter((e) => e.evaluated && e.score)
    .sort((a, b) => a.ply - b.ply);

  if (evaluatedEntries.length) {
    const totalPts = evaluatedEntries.reduce((acc, e) => acc + (e.score?.points ?? 0), 0);
    const maxPts = evaluatedEntries.reduce((acc, e) => acc + (e.score?.maxPoints ?? 10), 0);
    const totalBlindSpots = evaluatedEntries.reduce(
      (acc, e) => acc + (e.score?.blindSpotCount ?? 0),
      0,
    );

    lines.push(
      report.guess,
      '',
      report.score(totalPts, maxPts),
      report.blindSpots(totalBlindSpots),
      '',
    );

    for (const entry of evaluatedEntries) {
      const pos = game.positions[entry.ply];
      const sc = entry.score!;
      const move = `${pos.moveNumber}${pos.turnAfter === 'black' ? '...' : '.'}`;
      lines.push(report.move(move, sc.masterSan, sc.points, sc.maxPoints));
      lines.push(report.verdict(sc.verdict));
      entry.lines.forEach((cand, idx) => {
        const res = sc.lineResults[idx];
        const raw = formatRawLine(cand.tokens, pos.moveNumber, pos.turnAfter);
        const evalTag = cand.evalSymbol ? ` \`${cand.evalSymbol}\`` : '';
        if (res?.valid) {
          const san = formatSanLine(res.sanMoves, pos.moveNumber, pos.turnAfter);
          lines.push(report.validLine(idx + 1, `${san}${evalTag}`));
        } else if (res?.blindSpot) {
          lines.push(report.lineBlindSpot(idx + 1, `\`${raw}\`${evalTag}`, describeBlindSpot(res.blindSpot)));
        }
      });
      if (entry.freeNote.trim()) {
        lines.push(report.note(entry.freeNote.trim()));
      }
      lines.push('');
    }
  }

  if (session.sorcerer.reflectionText.trim() || session.sorcerer.markedPlies.length) {
    lines.push(report.sorcerer, '');
    if (session.sorcerer.reflectionText.trim()) {
      lines.push(report.memory, session.sorcerer.reflectionText.trim(), '');
    }
    if (session.sorcerer.markedPlies.length) {
      lines.push(report.marks);
      for (const ply of [...session.sorcerer.markedPlies].sort((a, b) => a - b)) {
        const p = game.positions[ply];
        const note = session.sorcerer.notesByPly[ply] || '';
        lines.push(`- **${p.moveNumber}${p.turnAfter === 'white' ? '...' : '.'}${p.san || ''}**${note ? `: ${note}` : ''}`);
      }
      lines.push('');
    }
  }

  const extraNotes = Object.entries(session.notebookNotes)
    .filter(([, text]) => text.trim().length > 0)
    .sort(([a], [b]) => Number(a) - Number(b));

  if (extraNotes.length) {
    lines.push(report.notebook, '');
    for (const [plyStr, text] of extraNotes) {
      const p = game.positions[Number(plyStr)];
      lines.push(report.notebookMove(p.moveNumber, p.san ?? '', text.trim()));
    }
    lines.push('');
  }

  return lines.join('\n');
}
