import { parseSinglePgn } from '../domain/pgn';
import { makeStudyPgn, mergeGameNotes, readPgnGameNotes, readStudyPgn } from '../domain/study-pgn';
import type { ParsedGame, StudySession } from '../domain/types';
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

