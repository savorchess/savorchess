import {
  init,
  classModule,
  propsModule,
  styleModule,
  eventListenersModule,
  attributesModule,
  h,
  type VNode,
} from 'snabbdom';
import { isNormal, type Move, type Role } from 'chessops/types';
import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { makeUci, parseUci } from 'chessops/util';
import { deleteFromCursor, describeBlindSpot, tokenToRawString, validateCandidateLine } from '../domain/blind-calc';
import { gameTitle, loadSampleGames, MAX_STUDY_CHAPTERS, parsePgnFile, parseSinglePgn } from '../domain/pgn';
import { PgnEditor, type MoveDirection, type PgnPath } from '../domain/pgn-editor';
import { scoreGuessGame, GUESS_CATEGORIES, guessChoices, judgeGuess, linesNeedingEvaluation } from '../domain/guess-the-move';
import { fetchMasters, lichessGameUrl, resultShares, totalGames, type ExplorerFailure, type ExplorerResult } from '../domain/opening-explorer';
import { BOARD_THEMES, PIECE_SETS, applyAppearance, loadAppearance, saveAppearance, type Appearance } from './appearance';
import { lichessPgnUrl, MAX_LICHESS_PGN_CHARS, parseLichessStudyLink } from '../domain/lichess-link';
import { loadTutorialsPgn } from '../domain/tutorials';
import { isPencilComment, makeStudyPgn, positionNotes, type PencilMark } from '../domain/study-pgn';
import { NativeWsEngineAdapter, WasmEngineAdapter } from '../engine/adapters';
import { analyzeVariantLines, currentAnalysis, feedbackNotes, missingEvaluations, plysWithLines } from '../domain/variant-analysis';
import { loadSymbolLimits, resetSymbolLimits, saveSymbolLimits, type SymbolLimits } from '../engine/eval-symbols';
import { loadShowBoardMoves, saveShowBoardMoves } from '../engine/settings';
import { ENGINE_MOVE_MS_MAX, ENGINE_MOVE_MS_MIN, ENGINE_MOVE_MS_STEP, loadEngineMoveMs, saveEngineMoveMs } from '../engine/settings';
import type { EngineAdapter } from '../engine/types';
import {
  EVAL_SYMBOLS,
  type SorcererPhase,
  type CandidateLine,
  type EvalSymbol,
  type ParsedGame,
  type PlyAnalysis,
  type PliedPosition,
  type RawMoveToken,
  type StudyMethod,
  type StudySession,
} from '../domain/types';
import { fillSlots, formatPercent, language, msg, onLanguageChange } from '../i18n/index';
import { createEmptySession, loadImportedGames, loadSavedGame, loadSession, removeSavedSession, saveSession } from '../storage/local-store';
import { isPortalWorkspace } from '../storage/workspace';
import {
  chapterFileName, createChapterFile, filePickers, forgetChapterLocation, loadLocations, loadStudyCatalog,
  newChapter, newStudy, rememberLocation, saveStudyCatalog, writable, writeChapterFile,
  type Chapter, type ChapterFile, type ChapterFolder, type Study,
} from '../storage/chapters';
import { BoardController } from './board';
import { renderEvaluationSelect, renderMoveNumber, renderPgnRows } from './pgn-editor';

const patch = init([
  classModule,
  propsModule,
  styleModule,
  eventListenersModule,
  attributesModule,
]);

const portuguesePieceLetters: Record<string, string> = { C: 'N', D: 'Q', T: 'R' };
const SORCERER_MOVE_MS = 10_000;
// Lance do Mestre compares lines with the engine, which cannot rate 'unclear' or 'counterplay'.
const GUESS_EVAL_SYMBOLS = EVAL_SYMBOLS.map(({ symbol }) => symbol).filter((symbol) => symbol !== '∞' && symbol !== '⇄');

type EditorView = StudyMethod | 'original_pgn';
type PgnPopup = { kind: 'move'; path: PgnPath; x: number; y: number } | { kind: 'promotion'; moves: Move[]; play: (move: Move) => void };
type CatalogName = { kind: 'study' | 'chapter'; id: string; value: string };

interface AppState {
  games: ParsedGame[];
  currentGameId: string;
  currentPly: number;
  lastArrowPly: number;
  orientation: 'white' | 'black';
  session: StudySession;
  selectedLineId: string | null;
  lineCursor: number;
  advanceAfterEvaluation: boolean;
  pgnImportOpen: boolean;
  pgnDraft: string;
  pgnError: string | null;
  pgnImportNotice: string;
  gameSearch: string;
  gameSearchOpen: boolean;
  annotationTab: 'before' | 'after';
}

function makeLine(): CandidateLine {
  return {
    id: `line-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    tokens: [],
    note: '',
  };
}

function renderPgnDownloadButton(label: string, download: () => void): VNode {
  return h('button.gs-icon-action', {
    attrs: { type: 'button', title: msg.pgn.download, 'aria-label': label },
    on: { click: download },
  }, [h('svg.gs-toolbar-icon', { attrs: { viewBox: '0 0 24 24', 'aria-hidden': 'true' } }, [
    h('path', { attrs: { d: 'M12 3v12m-4-4 4 4 4-4M4 17v3h16v-3' } }),
  ])]);
}

function renderDeleteButton(label: string, remove: () => void): VNode {
  return h('button.gs-icon-action.gs-delete-action', {
    attrs: { type: 'button', title: label, 'aria-label': label },
    on: { click: remove },
  }, [h('svg.gs-toolbar-icon', { attrs: { viewBox: '0 0 24 24', 'aria-hidden': 'true' } }, [
    h('path', { attrs: { d: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7' } }),
  ])]);
}

export function startApp(rootEl: HTMLElement, requestedStudyId?: string): void {
  const availableGames = [...loadImportedGames(), ...(isPortalWorkspace() ? [] : loadSampleGames().map(loadSavedGame))];
  let catalog = loadStudyCatalog(availableGames, requestedStudyId);
  const deleted = new Set(catalog.deletedGameIds);
  const games = availableGames.filter(({ id }) => !deleted.has(id));
  const initialId = activeChapter()?.gameId ?? '';
  const initialGame = games.find(({ id }) => id === initialId);
  const initialSession = initialGame ? loadSession(initialGame) : createEmptySession('');

  const initialPly = Math.min(initialSession.resumePly ?? 0, (initialGame?.positions.length ?? 1) - 1);
  const state: AppState = {
    games,
    currentGameId: initialId,
    currentPly: initialPly,
    lastArrowPly: initialPly,
    orientation: initialSession.orientation ?? initialGame?.orientation ?? 'white',
    session: initialSession,
    selectedLineId: null,
    lineCursor: 0,
    advanceAfterEvaluation: false,
    pgnImportOpen: false,
    pgnDraft: '',
    pgnError: null,
    pgnImportNotice: '',
    gameSearch: '',
    gameSearchOpen: false,
    annotationTab: 'before',
  };

  let vnode: VNode | Element = rootEl;
  let boardSizeObserver: ResizeObserver | undefined;
  const unsavedSessions = new Map<string, StudySession>();
  let pgnEditor: PgnEditor | undefined;
  let editingSorcererCopy = false;
  let memoryCorrection: { fen: string; uci: string } | undefined;
  let pgnPopup: PgnPopup | undefined;
  let pgnMoveError = '';
  let engineSettingsOpen = false;
  let engineMoveMs = loadEngineMoveMs();
  let symbolLimits = loadSymbolLimits();
  let symbolLimitsError = false;
  let showBoardMoves = loadShowBoardMoves();
  // Variations still without the user's evaluation, listed after pressing 'Analisar variantes'.
  let analysisMissing: { ply: number; line: CandidateLine }[] = [];
  let analysisDone = false;
  let analysisError = '';
  let guessReportOpen = true;
  let sorcererHelpOpen = false;
  let analysisRun: { controller: AbortController; completed: number; total: number } | undefined;
  let engine: EngineAdapter | undefined;
  let engineStatus: 'loading' | 'ready' | 'error' | undefined;
  let engineError = '';
  let masterAdvanceBlocked = false;
  // Set with masterAdvanceBlocked when the block comes from lines still without the user's evaluation.
  let evaluationRequired = false;
  let guessError = '';
  let guessRun: { controller: AbortController; completed: number; total: number } | undefined;
  let chapterMenuOpen = !activeChapter();
  let studyCreateOpen = false;
  let studyDraft = '';
  let appearance: Appearance = loadAppearance();
  applyAppearance(appearance);
  let appearanceMenuOpen = false;
  let explorerOpen = (() => { try { return localStorage.getItem('savorchess.explorer') !== 'off'; } catch { return true; } })();
  let explorer: { fen: string; result?: ExplorerResult; failure?: ExplorerFailure } | undefined;
  let explorerRequest: AbortController | undefined;
  let explorerTimer: number | undefined;
  let lichessLinkDraft = '';
  let lichessLoading = false;
  let catalogName: CatalogName | undefined;
  let chapterDraft = '';
  let defaultFolder: ChapterFolder | undefined;
  let chapterFileNotice = '';
  const chapterFiles = new Map<string, ChapterFile>();
  const pendingChapterWrites = new Map<string, number>();
  let chapterWrites = Promise.resolve();
  const firstPass = {
    deadline: 0,
    timer: undefined as number | undefined,
  };

  const board = new BoardController({
    onMoveInputChange: render,
    onBlindMove(from, to) {
      if (inSorcererPhase('memory_replay')) {
        playMemoryAttempt(from, to);
        return;
      }
      if (pgnEditor) {
        const moves = pgnEditor.movesBetween(from, to);
        if (!moves.length) return;
        if (moves.length === 1) {
          playPgnMove(moves[0]);
        } else {
          pgnMoveError = '';
          pgnPopup = { kind: 'promotion', moves, play: playPgnMove };
          render();
        }
        return;
      }
      if (editorView() !== 'guess_the_move') return;
      const lines = ensureCurrentLines();
      const path = selectedLinePath(lines);
      const line = path.at(-1);
      if (line?.suggestion) return; // SavorChess suggestions are read-only; pick one of your own lines to edit.
      const move: RawMoveToken = { kind: 'coord', from, to };
      const cursor = state.lineCursor;

      if (!line) {
        const firstLine = makeLine();
        firstLine.tokens.push(move);
        lines.push(firstLine);
        selectLine(firstLine, 1);
      } else if (cursor === line.tokens.length) {
        line.tokens.push(move);
        selectLine(line, cursor + 1);
      } else if (sameToken(line.tokens[cursor], move)) {
        selectLine(line, cursor + 1);
        render();
        return;
      } else {
        // A move in the shared prefix branches from the line that owns that prefix.
        const parent = [...path].reverse().find((ancestor) => (ancestor.branchOffset ?? 0) < cursor) ?? path[0];
        const variations = (parent.variations ??= []);
        const existing = variations.find((candidate) =>
          (candidate.branchOffset ?? 0) === cursor &&
          sameToken(candidate.tokens[cursor], move) &&
          line.tokens.slice(0, cursor).every((token, index) => sameToken(candidate.tokens[index], token)),
        );
        if (existing) {
          selectLine(existing, cursor + 1);
          render();
          return;
        }
        const branch = makeLine();
        branch.tokens = [...line.tokens.slice(0, cursor), move];
        branch.branchOffset = cursor;
        variations.push(branch);
        selectLine(branch, cursor + 1);
      }
      persist();
      render();
    },
  });

  function currentGame(): ParsedGame {
    return state.games.find((g) => g.id === state.currentGameId) || state.games[0];
  }

  function editorView(): EditorView {
    return pgnEditor && !editingSorcererCopy ? 'original_pgn' : state.session.method;
  }

  function currentPos() {
    const g = currentGame();
    return g.positions[Math.min(state.currentPly, g.positions.length - 1)];
  }

  function persist(): void {
    const game = currentGame();
    const wasSaved = !unsavedSessions.has(game.id);
    const saved = saveSession(game, state.session);
    if (saved) unsavedSessions.delete(game.id);
    else unsavedSessions.set(game.id, state.session);
    const chapter = activeChapter();
    if (chapter) scheduleChapterSave(chapter);
    if (wasSaved !== saved) render();
  }

  function activeStudy(): Study {
    return catalog.studies.find(({ id }) => id === catalog.activeStudyId) ?? catalog.studies[0];
  }

  function activeChapter(): Chapter | undefined {
    return activeStudy().chapters.find(({ id }) => id === catalog.activeId);
  }

  function findChapter(id: string): Chapter | undefined {
    for (const study of catalog.studies) {
      const chapter = study.chapters.find((item) => item.id === id);
      if (chapter) return chapter;
    }
  }

  function persistCatalog(next = catalog): boolean {
    if (saveStudyCatalog(next)) {
      catalog = next;
      return true;
    }
    chapterFileNotice = msg.study.cannotSaveInBrowser;
    return false;
  }

  function chapterPgn(chapter: Chapter): string {
    const id = chapter.gameId;
    const game = state.games.find((item) => item.id === id);
    if (!game) return '';
    const session = id === state.currentGameId ? state.session : unsavedSessions.get(id) ?? loadSession(game);
    const study = catalog.studies.find((item) => item.chapters.some(({ id }) => id === chapter.id));
    return makeStudyPgn(game, session, chapter.name, study?.name);
  }

  function queueChapterSave(chapter: Chapter, ask = false): Promise<void> {
    chapterWrites = chapterWrites.then(async () => {
      if (!findChapter(chapter.id)) return;
      let file = chapterFiles.get(chapter.id);
      if (!file) {
        if (!defaultFolder || !await writable(defaultFolder, ask)) {
          throw new Error(msg.files.chooseFolderFirst);
        }
        const current = findChapter(chapter.id);
        if (!current) return;
        file = await createChapterFile(defaultFolder, chapterFileName(current));
        if (!findChapter(chapter.id)) return;
        chapterFiles.set(chapter.id, file);
      }
      if (!await writable(file, ask)) throw new Error(msg.files.authorizeWrite);
      const latest = findChapter(chapter.id);
      if (!latest) return;
      await writeChapterFile(file, chapterPgn(latest));
      await rememberLocation(file, chapter.id);
      if (findChapter(chapter.id)) chapterFileNotice = msg.files.saved(file.name);
    }).catch((error: unknown) => {
      chapterFileNotice = error instanceof Error ? error.message : msg.files.saveFailed;
    }).then(render);
    return chapterWrites;
  }

  function scheduleChapterSave(chapter: Chapter): void {
    if (!defaultFolder && !chapterFiles.has(chapter.id)) return;
    const previous = pendingChapterWrites.get(chapter.id);
    if (previous !== undefined) window.clearTimeout(previous);
    pendingChapterWrites.set(chapter.id, window.setTimeout(() => {
      pendingChapterWrites.delete(chapter.id);
      void queueChapterSave(chapter);
    }, 350));
  }

  async function chooseDefaultFolder(): Promise<void> {
    try {
      if (!filePickers.showDirectoryPicker) return;
      const folder = await filePickers.showDirectoryPicker({ mode: 'readwrite' });
      defaultFolder = folder;
      await rememberLocation(folder);
      for (const chapter of catalog.studies.flatMap(({ chapters }) => chapters)) {
        if (!chapterFiles.has(chapter.id)) await queueChapterSave(chapter);
      }
      render();
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      chapterFileNotice = msg.files.folderFailed;
      render();
    }
  }

  async function saveChapterAs(chapter: Chapter): Promise<void> {
    try {
      if (!filePickers.showSaveFilePicker) {
        triggerPgnDownload(chapterPgn(chapter), chapterFileName(chapter));
        return;
      }
      const file = await filePickers.showSaveFilePicker({
        suggestedName: chapterFileName(chapter),
        startIn: defaultFolder,
        types: [{ description: msg.files.pgnType, accept: { 'application/x-chess-pgn': ['.pgn'] } }],
      });
      for (const [id, linked] of chapterFiles) {
        if (id !== chapter.id && await file.isSameEntry(linked)) {
          chapterFileNotice = msg.files.alreadyLinked;
          render();
          return;
        }
      }
      if (!findChapter(chapter.id)) return;
      chapterFiles.set(chapter.id, file);
      await queueChapterSave(chapter, true);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      chapterFileNotice = msg.files.chooseFailed;
      render();
    }
  }

  function selectChapter(chapter?: Chapter, { study = activeStudy(), keepMenuOpen = false, notice = '' } = {}): void {
    const activeId = chapter?.id ?? '';
    const studyChanged = catalog.activeStudyId !== study.id;
    const changed = studyChanged || catalog.activeId !== activeId;
    catalog = { ...catalog, activeStudyId: study.id, activeId };
    chapterMenuOpen = keepMenuOpen;
    catalogName = undefined;
    studyCreateOpen = false;
    studyDraft = '';
    if (studyChanged) {
      chapterDraft = '';
      state.pgnDraft = '';
      state.gameSearch = '';
    }
    state.pgnError = null;
    state.pgnImportNotice = notice;
    state.pgnImportOpen = false;
    if (changed) persistCatalog();
    if (state.currentGameId !== (chapter?.gameId ?? '')) selectGame(chapter?.gameId);
    else render();
  }

  function selectStudy(study: Study): void {
    if (study.id !== catalog.activeStudyId) selectChapter(study.chapters[0], { study, keepMenuOpen: true });
  }

  function submitStudy(): void {
    const study = newStudy(catalog.studies.length + 1, studyDraft);
    chapterFileNotice = '';
    if (persistCatalog({ ...catalog, studies: [...catalog.studies, study] })) {
      selectChapter(undefined, { study, keepMenuOpen: true });
    } else render();
  }

  function startCatalogRename(event: Event, kind: CatalogName['kind'], item: Study | Chapter): void {
    event.preventDefault();
    if (catalogName?.id === item.id && catalogName.kind === kind) return;
    catalogName = { kind, id: item.id, value: item.name };
    chapterFileNotice = '';
    render();
  }

  function finishCatalogRename(): void {
    const edited = catalogName;
    catalogName = undefined;
    render();
    if (edited) document.getElementById(`gs-name-${edited.kind}-${edited.id}`)?.focus();
  }

  function saveCatalogName(): void {
    const edited = catalogName;
    if (!edited) return;
    const name = edited.value.trim();
    if (!name) {
      chapterFileNotice = msg.catalog.enterName;
      render();
      return;
    }
    const studies = catalog.studies.map((study) => {
      if (edited.kind === 'study') return study.id === edited.id ? { ...study, name } : study;
      if (!study.chapters.some(({ id }) => id === edited.id)) return study;
      return { ...study, chapters: study.chapters.map((chapter) => chapter.id === edited.id ? { ...chapter, name } : chapter) };
    });
    if (persistCatalog({ ...catalog, studies })) {
      chapterFileNotice = '';
      const chapter = edited.kind === 'chapter' ? findChapter(edited.id) : undefined;
      if (chapter) scheduleChapterSave(chapter);
      if (edited.kind === 'study') {
        const renamed = studies.find((study) => study.id === edited.id);
        for (const item of renamed?.chapters ?? []) scheduleChapterSave(item);
      }
      finishCatalogRename();
    } else render();
  }

  function commitDeletion(next: typeof catalog, gameIds: string[]): boolean {
    const updated = { ...next, deletedGameIds: [...catalog.deletedGameIds, ...gameIds] };
    if (!saveStudyCatalog(updated)) {
      state.pgnImportNotice = msg.chapter.deletionNotSaved;
      render();
      return false;
    }
    catalog = updated;
    const removed = new Set(gameIds);
    state.games = state.games.filter(({ id }) => !removed.has(id));
    for (const id of removed) {
      unsavedSessions.delete(id);
      removeSavedSession(id);
    }
    return true;
  }

  function deleteChapter(chapter: Chapter): void {
    const study = catalog.studies.find((item) => item.chapters.includes(chapter));
    if (!study || !window.confirm(msg.chapter.confirmDelete(chapter.name))) return;
    const index = study.chapters.indexOf(chapter);
    const chapters = study.chapters.filter((item) => item !== chapter);
    const studies = catalog.studies.map((item) => item === study ? { ...study, chapters } : item);
    const deletingActive = catalog.activeId === chapter.id;
    const next = deletingActive ? chapters[index] ?? chapters[index - 1] : activeChapter();
    if (!commitDeletion({ ...catalog, activeId: next?.id ?? '', studies }, [chapter.gameId])) return;
    unlinkChapter(chapter);
    chapterFileNotice = msg.chapter.deleted;
    if (deletingActive) selectChapter(next, { keepMenuOpen: !next, notice: msg.chapter.deleted });
    else render();
  }

  function unlinkChapter(chapter: Chapter): void {
    if (catalogName?.kind === 'chapter' && catalogName.id === chapter.id) catalogName = undefined;
    const pending = pendingChapterWrites.get(chapter.id);
    if (pending !== undefined) window.clearTimeout(pending);
    pendingChapterWrites.delete(chapter.id);
    chapterFiles.delete(chapter.id);
    if (filePickers.showDirectoryPicker || filePickers.showSaveFilePicker) {
      chapterWrites = chapterWrites.then(async () => { await forgetChapterLocation(chapter.id); }).catch(() => {});
    }
  }

  function deleteStudy(study: Study): void {
    const index = catalog.studies.indexOf(study);
    if (index <= 0 || !window.confirm(msg.study.confirmDelete(study.name))) return;
    const studies = catalog.studies.filter((item) => item !== study);
    const deletingActive = catalog.activeStudyId === study.id;
    const next = deletingActive ? studies[index] ?? studies[index - 1] : activeStudy();
    const activeId = deletingActive ? next.chapters[0]?.id ?? '' : catalog.activeId;
    const gameIds = study.chapters.map((chapter) => chapter.gameId);
    if (!commitDeletion({ ...catalog, studies, activeStudyId: next.id, activeId }, gameIds)) return;
    for (const chapter of study.chapters) unlinkChapter(chapter);
    if (catalogName?.kind === 'study' && catalogName.id === study.id) catalogName = undefined;
    chapterFileNotice = msg.study.deleted;
    if (deletingActive) {
      state.gameSearch = '';
      state.pgnDraft = '';
      chapterDraft = '';
      selectChapter(next.chapters[0], { study: next, keepMenuOpen: true });
    }
    else render();
  }

  function syncPgnCursor(editor: PgnEditor): void {
    state.currentPly = editor.mainlinePly;
    if (editingSorcererCopy) state.session.sorcerer.secondPassPath = [...editor.path];
    pgnPopup = undefined;
    pgnMoveError = '';
    board.clearMoveInput();
  }

  function selectPgnPath(path: PgnPath): void {
    if (!pgnEditor) return;
    if (pgnEditor.select(path)) {
      syncPgnCursor(pgnEditor);
      if (editingSorcererCopy) persist();
    }
    else pgnMoveError = msg.pgn.unplayableMove;
    render();
  }

  function savePgnEdit(editor: PgnEditor): void {
    if (editingSorcererCopy) {
      state.session.sorcerer.secondPassPgn = editor.toPgn();
    } else {
      const index = state.games.findIndex((game) => game.id === state.currentGameId);
      const original = state.games[index];
      const updated = parseSinglePgn(editor.toPgn(), state.currentGameId);
      if (original.positions.length !== updated.positions.length ||
          original.positions.some((pos, ply) => pos.fen !== updated.positions[ply].fen || pos.uci !== updated.positions[ply].uci)) {
        guessRun?.controller.abort();
        delete state.session.guessReport;
        delete state.session.sorcerer.memoryReplay;
      }
      state.games[index] = updated;
    }
    persist();
    render();
  }

  function playPgnMove(move: Move): void {
    if (!pgnEditor) return;
    const added = pgnEditor.play(move);
    syncPgnCursor(pgnEditor);
    if (added) savePgnEdit(pgnEditor);
    else render();
  }

  function removePgnMove(path: PgnPath): void {
    if (!pgnEditor) return;
    if (editingSorcererCopy) {
      if (!pgnEditor.remove(path)) return;
      syncPgnCursor(pgnEditor);
      savePgnEdit(pgnEditor);
      return;
    }
    const mainline = path.every((index) => index === 0);
    const cutoff = path.length - 1;
    const { sorcerer } = state.session;
    const marks = sorcerer.markedPlies.filter((ply) => ply <= cutoff);
    const records = [state.session.entries, state.session.notebookNotes, sorcerer.notesByPly, sorcerer.improvementsByPly];
    const affected = records.flatMap((record) => Object.keys(record).map(Number).filter((ply) => ply > cutoff)
      .map((ply) => ({ record, ply })));
    const entry = state.session.entries[cutoff];
    if (mainline && (affected.length || entry?.guessMove || marks.length !== sorcerer.markedPlies.length) &&
        !window.confirm(msg.moves.confirmDeleteFromHere)) return;
    if (!pgnEditor.remove(path)) return;
    if (mainline) {
      for (const { record, ply } of affected) delete record[ply];
      if (entry) delete entry.guessMove;
      sorcerer.markedPlies = marks;
      state.lastArrowPly = Math.min(state.lastArrowPly, cutoff);
    }
    syncPgnCursor(pgnEditor);
    savePgnEdit(pgnEditor);
  }

  /** Backspace removes what the user entered; the moves of the game itself are never touched. */
  function deleteUserEntry(): boolean {
    if (inSorcererPhase('memory_replay')) {
      const attempts = state.session.sorcerer.memoryReplay;
      if (!attempts?.length) return false;
      attempts.pop();
      memoryCorrection = undefined;
      state.currentPly = attempts.length;
      board.clearMoveInput();
      persist();
      render();
      return true;
    }
    if (pgnEditor) {
      // The main line is the game; what the user enters lives in the variations.
      if (pgnEditor.path.every((index) => index === 0)) return false;
      removePgnMove(pgnEditor.path);
      return true;
    }
    const lines = linesAt(state.currentPly);
    const next = deleteFromCursor(lines, selectedLinePath(lines), state.lineCursor);
    if (!next) return false;
    if (next.line) selectLine(next.line, next.cursor);
    else {
      state.selectedLineId = null;
      board.clearMoveInput();
    }
    persist();
    render();
    return true;
  }

  function openPgnOptions(path: PgnPath, event: MouseEvent | KeyboardEvent): void {
    event.preventDefault();
    const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
    pgnPopup = {
      kind: 'move', path,
      x: 'clientX' in event && event.clientX ? event.clientX : bounds.left,
      y: 'clientY' in event && event.clientY ? event.clientY : bounds.bottom,
    };
    render();
  }

  function closePgnPopup(): void {
    pgnPopup = undefined;
    render();
  }

  async function loadEngine(mode: 'wasm' | 'native'): Promise<void> {
    if (guessRun) return;
    if (engine?.mode === mode && (engineStatus === 'loading' || (mode === 'wasm' && engineStatus === 'ready'))) return;
    engine?.dispose();
    const selected = mode === 'wasm' ? new WasmEngineAdapter() : new NativeWsEngineAdapter(undefined, true);
    engine = selected;
    engineStatus = 'loading';
    engineError = '';
    render();
    try {
      await selected.init();
      if (engine !== selected) return;
      engineStatus = 'ready';
    } catch (error) {
      if (engine !== selected) return;
      if (error instanceof DOMException && error.name === 'AbortError') {
        engine = undefined;
        engineStatus = undefined;
      } else {
        engineStatus = 'error';
        engineError = error instanceof Error ? error.message : msg.engine.loadFailed;
      }
    }
    render();
  }

  function unloadEngine(): void {
    if (guessRun) return;
    engine?.dispose();
    engine = undefined;
    engineStatus = undefined;
    engineError = '';
    render();
  }

  function triggerPgnDownload(pgn: string, name: string): void {
    const url = URL.createObjectURL(new Blob([pgn], { type: 'application/x-chess-pgn;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function addChapters(games: ParsedGame[], notices: string[], name = '', study = activeStudy()): void {
    const chapters = games.map((game) => newChapter(game, games.length === 1 ? name : ''));
    let unsaved = 0;
    for (const game of games) {
      const session = loadSession(game);
      if (!saveSession(game, session)) {
        unsavedSessions.set(game.id, session);
        unsaved++;
      }
    }
    if (unsaved) notices.push(msg.chapter.unsaved(unsaved));
    state.games.unshift(...games);
    const updatedStudy = { ...study, chapters: [...study.chapters, ...chapters] };
    catalog = {
      ...catalog,
      activeStudyId: study.id,
      studies: catalog.studies.some((item) => item.id === study.id)
        ? catalog.studies.map((item) => item.id === study.id ? updatedStudy : item)
        : [...catalog.studies, updatedStudy],
      activeId: chapters[0].id,
    };
    if (!persistCatalog()) notices.push(chapterFileNotice);
    chapterDraft = '';
    state.pgnDraft = '';
    state.gameSearch = '';
    selectChapter(chapters[0], { study: updatedStudy, notice: notices.join(' ') });
    for (const chapter of chapters) scheduleChapterSave(chapter);
  }

  async function readPgnFile(file: File): Promise<string> {
    const bytes = await file.arrayBuffer();
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return new TextDecoder('windows-1252').decode(bytes);
    }
  }

  async function importStudyFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const studyId = activeStudy().id;
    try {
      const text = await readPgnFile(file);
      if (!input.isConnected || activeStudy().id !== studyId || input.files?.[0] !== file) return;
      const { games, invalid, discarded } = parsePgnFile(text);
      if (discarded) throw new Error(msg.study.overLimit(MAX_STUDY_CHAPTERS));
      if (!games.length || invalid) throw new Error(msg.study.emptyOrInvalidFile);
      const name = studyDraft.trim() || games[0].studyName || file.name.replace(/\.pgn$/i, '');
      const study = newStudy(catalog.studies.length + 1, name);
      addChapters(games, [msg.study.imported(games.length)], '', study);
    } catch (error) {
      if (!input.isConnected) return;
      chapterFileNotice = error instanceof Error ? error.message : msg.study.openFailed;
      render();
    } finally {
      input.value = '';
    }
  }

  async function importLichessStudy(): Promise<void> {
    if (lichessLoading) return;
    const link = parseLichessStudyLink(lichessLinkDraft);
    if (!link) {
      chapterFileNotice = msg.study.lichessInvalidLink;
      render();
      return;
    }
    lichessLoading = true;
    chapterFileNotice = msg.study.lichessLoading;
    render();
    try {
      let response: Response;
      try {
        response = await fetch(lichessPgnUrl(link), { headers: { Accept: 'application/x-chess-pgn' }, credentials: 'omit' });
      } catch {
        throw new Error(msg.study.lichessFailed);
      }
      if (response.status === 404 || response.status === 403 || response.status === 401) throw new Error(msg.study.lichessNotFound);
      if (response.status === 429) throw new Error(msg.study.lichessRateLimited);
      if (!response.ok) throw new Error(msg.study.lichessFailed);
      const text = await response.text();
      if (text.length > MAX_LICHESS_PGN_CHARS) throw new Error(msg.study.lichessTooLarge);
      const { games, invalid, discarded } = parsePgnFile(text);
      if (discarded) throw new Error(msg.study.overLimit(MAX_STUDY_CHAPTERS));
      if (!games.length || invalid) throw new Error(msg.study.emptyOrInvalidFile);
      const name = studyDraft.trim() || games[0].studyName || games[0].event || msg.study.name;
      const study = newStudy(catalog.studies.length + 1, name);
      lichessLinkDraft = '';
      addChapters(games, [msg.study.imported(games.length)], '', study);
    } catch (error) {
      chapterFileNotice = error instanceof Error ? error.message : msg.study.openFailed;
      render();
    } finally {
      lichessLoading = false;
    }
  }

  let tutorialsLoading = false;

  async function addTutorials(): Promise<void> {
    if (tutorialsLoading) return;
    tutorialsLoading = true;
    try {
      const { games } = parsePgnFile(await loadTutorialsPgn(language));
      const study = newStudy(catalog.studies.length + 1, games[0].studyName);
      addChapters(games, [msg.study.imported(games.length)], '', study);
    } catch {
      chapterFileNotice = msg.study.openFailed;
      render();
    } finally {
      tutorialsLoading = false;
    }
  }

  function importPgn(pgn: string, emptyChapter = false): void {
    try {
      const capacity = MAX_STUDY_CHAPTERS - activeStudy().chapters.length;
      if (!capacity) throw new Error(msg.study.alreadyFull(MAX_STUDY_CHAPTERS));
      if (emptyChapter) {
        const name = chapterDraft.trim() || msg.chapter.numberedName(activeStudy().chapters.length + 1);
        addChapters([parseSinglePgn('*')], [msg.chapter.created], name);
        return;
      }
      const { games, discarded, invalid } = parsePgnFile(pgn, capacity);
      if (!games.length) throw new Error(msg.pgn.noValidGame);
      const notices = [msg.chapter.imported(games.length)];
      if (discarded) notices.push(msg.chapter.discarded(MAX_STUDY_CHAPTERS, discarded));
      if (invalid) notices.push(msg.chapter.invalidStart(invalid));
      addChapters(games, notices, chapterDraft);
    } catch (error) {
      state.pgnError = error instanceof Error ? error.message : msg.pgn.readFailed;
      render();
    }
  }

  function ensureCurrentLines(): CandidateLine[] {
    const ply = state.currentPly;
    const entry = (state.session.entries[ply] ??= {
      ply,
      lines: [],
      freeNote: '',
      evaluated: false,
    });
    return entry.lines;
  }

  function sameToken(left: RawMoveToken | undefined, right: RawMoveToken): boolean {
    return !!left && left.kind === right.kind && tokenToRawString(left) === tokenToRawString(right);
  }

  /** The analysis' better options as read-only lines under the user's line they came from (never saved). */
  function suggestionsOf(line: CandidateLine, ply = state.currentPly): CandidateLine[] {
    if (line.suggestion) return [];
    return (currentAnalysis(state.session, ply)?.better ?? []).flatMap((option, index) => option.lineId === line.id && option.tokens?.length ? [{
      id: `sc-${line.id}-${index}`,
      note: '',
      branchOffset: option.offset,
      tokens: [...line.tokens.slice(0, option.offset), ...option.tokens],
      suggestion: { opponent: option.opponent, gainPct: option.gainPct, symbol: option.symbol },
    }] : []);
  }

  function selectedLinePath(lines: CandidateLine[]): CandidateLine[] {
    if (!state.selectedLineId) return [];
    for (const line of lines) {
      if (line.id === state.selectedLineId) return [line];
      const nested = selectedLinePath([...(line.variations ?? []), ...suggestionsOf(line)]);
      if (nested.length) return [line, ...nested];
    }
    return [];
  }

  function linesAt(ply: number): CandidateLine[] {
    return editorView() === 'guess_the_move' ? state.session.entries[ply]?.lines ?? [] : [];
  }

  /** The user's suggestion at a position: the selected line's first move, else the first line's, else the saved one. */
  function guessTokenAt(ply: number): RawMoveToken | undefined {
    const entry = state.session.entries[ply];
    const selected = ply === state.currentPly ? selectedLinePath(entry?.lines ?? []).filter((line) => !line.suggestion).at(-1) : undefined;
    return selected?.tokens[0] ?? entry?.lines[0]?.tokens[0] ?? entry?.guessMove;
  }

  function selectLine(line: CandidateLine, cursor: number): void {
    state.selectedLineId = line.id;
    state.lineCursor = cursor;
    state.advanceAfterEvaluation = false;
    masterAdvanceBlocked = false;
    board.clearMoveInput();
  }

  async function settleGuessGame(): Promise<void> {
    const game = currentGame();
    if (guessRun || engineStatus === 'loading' || state.currentPly !== game.positions.length - 1) return;
    const choices = guessChoices(game, state.session.entries);
    if (!choices.length) return;
    const run = { controller: new AbortController(), completed: 0, total: choices.length };
    const { signal } = run.controller;
    guessRun = run;
    guessError = '';
    const temporaryEngine = engineStatus === 'ready' && engine ? undefined : new WasmEngineAdapter();
    const evaluator = temporaryEngine ?? engine!;
    render();
    try {
      const report = await scoreGuessGame(game, choices, evaluator, signal, (completed) => {
        run.completed = completed;
        render();
      });
      if (!signal.aborted) {
        state.session.guessReport = report;
        guessReportOpen = true;
        persist();
      }
    } catch (error) {
      if (!signal.aborted) guessError = error instanceof Error ? error.message : msg.guess.failed;
    } finally {
      temporaryEngine?.dispose();
      guessRun = undefined;
      render();
    }
  }

  function stopSorcerer(): void {
    if (firstPass.timer !== undefined) window.clearTimeout(firstPass.timer);
    firstPass.timer = undefined;
    firstPass.deadline = 0;
  }

  function inSorcererPhase(phase: SorcererPhase): boolean {
    return editorView() === 'sorcerer' && state.session.sorcerer.phase === phase;
  }

  function firstPassProgress(): NonNullable<StudySession['sorcerer']['firstPass']> {
    const sorcerer = state.session.sorcerer;
    const last = currentGame().positions.length - 1;
    const initialPly = sorcerer.phase === 'first_pass' ? 0 : last;
    const progress = (sorcerer.firstPass ??= { ply: initialPly, revealedPly: initialPly });
    progress.ply = Math.max(0, Math.min(progress.ply, last));
    progress.revealedPly = Math.max(progress.ply, Math.min(progress.revealedPly, last));
    return progress;
  }

  function revealSorcererMove(ply: number, autoplay: boolean): void {
    stopSorcerer();
    const progress = firstPassProgress();
    state.currentPly = ply;
    progress.ply = ply;
    progress.revealedPly = Math.max(progress.revealedPly, ply);
    if (autoplay && ply < currentGame().positions.length - 1) {
      firstPass.deadline = performance.now() + SORCERER_MOVE_MS;
      firstPass.timer = window.setTimeout(updateSorcerer, 1000);
    }
    persist();
    render();
  }

  function updateSorcerer(): void {
    if (!firstPass.deadline) return;
    const remaining = firstPass.deadline - performance.now();
    if (remaining > 0) {
      firstPass.timer = window.setTimeout(updateSorcerer, Math.min(1000, remaining));
      render();
    } else revealSorcererMove(state.currentPly + 1, true);
  }

  function readSorcererCopy(): PgnEditor | undefined {
    const pgn = state.session.sorcerer.secondPassPgn;
    if (pgn) {
      try { return new PgnEditor(pgn); } catch { /* A new copy can be created from the original game. */ }
    }
  }

  function openSorcererCopy(): void {
    const { sorcerer } = state.session;
    let editor = readSorcererCopy();
    const savedPath = editor ? sorcerer.secondPassPath : undefined;
    if (!editor) {
      editor = new PgnEditor(currentGame().pgn);
      editor.removeStudyComments();
      for (const ply of sorcerer.markedPlies) {
        if (ply > 0 && ply < currentGame().positions.length) editor.setPencilMark(Array(ply).fill(0), 'green');
      }
    }
    editor.initialComment = state.session.gameNoteBefore;
    editor.finalComment = state.session.gameNoteAfter;
    if (!savedPath || !editor.select(savedPath)) editor.selectFirstPencil();
    pgnEditor = editor;
    editingSorcererCopy = true;
    syncPgnCursor(editor);
    sorcerer.secondPassPgn = editor.toPgn();
  }

  function restoreSorcererPhase(): void {
    memoryCorrection = undefined;
    pgnEditor = undefined;
    pgnPopup = undefined;
    pgnMoveError = '';
    editingSorcererCopy = false;
    state.currentPly = firstPassProgress().ply;
    if (inSorcererPhase('memory_replay')) {
      state.currentPly = Math.min(state.session.sorcerer.memoryReplay?.length ?? 0, currentGame().positions.length - 1);
    }
    state.selectedLineId = null;
    state.advanceAfterEvaluation = false;
    board.clearMoveInput();
    if (inSorcererPhase('second_pass')) openSorcererCopy();
  }

  function playMemoryAttempt(from: string, to: string): void {
    const next = currentGame().positions[state.currentPly + 1];
    if (!next || memoryCorrection || state.currentPly < (state.session.sorcerer.memoryReplay?.length ?? 0)) return;
    const preview = validateCandidateLine(currentPos().fen, {
      id: 'memory', note: '', tokens: [{ kind: 'coord', from, to }],
    });
    const move = parseUci(preview.uciMoves[0] ?? '');
    if (move && isNormal(move) && move.promotion) {
      const roles: Role[] = ['queen', 'rook', 'bishop', 'knight'];
      pgnPopup = {
        kind: 'promotion', moves: roles.map((promotion) => ({ ...move, promotion })),
        play(chosen) {
          pgnPopup = undefined;
          const position = Chess.fromSetup(parseFen(currentPos().fen).unwrap()).unwrap();
          position.play(chosen);
          recordMemoryAttempt(makeUci(chosen), { fen: makeFen(position.toSetup()), uci: from + to });
        },
      };
      render();
      return;
    }
    recordMemoryAttempt(preview.uciMoves[0], { fen: preview.finalFen, uci: from + to });
  }

  function recordMemoryAttempt(uci?: string, attempt?: { fen: string; uci: string }): void {
    const next = currentGame().positions[state.currentPly + 1];
    if (!next || memoryCorrection || state.currentPly < (state.session.sorcerer.memoryReplay?.length ?? 0)) return;
    const correct = uci !== undefined && uci === next.uci;
    const results = state.session.sorcerer.memoryReplay ??= [];
    results.push(correct);
    state.currentPly++;
    board.clearMoveInput();
    if (!correct && attempt) {
      memoryCorrection = attempt;
      window.setTimeout(() => {
        if (memoryCorrection !== attempt) return;
        memoryCorrection = undefined;
        render();
      }, 850);
    }
    persist();
    render();
  }

  function selectSorcererPhase(phase: SorcererPhase): void {
    if (inSorcererPhase(phase)) return;
    firstPassProgress();
    stopSorcerer();
    state.session.sorcerer.phase = phase;
    restoreSorcererPhase();
    persist();
    render();
  }

  function toggleCopyPencil(path: PgnPath): void {
    if (!editingSorcererCopy || !pgnEditor || !path.length) return;
    const mark = pgnEditor.pencilMark(path);
    pgnEditor.setPencilMark(path, mark === 'green' ? 'red' : mark === 'red' ? undefined : 'green');
    savePgnEdit(pgnEditor);
  }

  function toggleSorcererPlayback(): void {
    if (firstPass.deadline) {
      stopSorcerer();
      render();
      return;
    }
    revealSorcererMove(Math.max(1, state.currentPly), true);
  }

  function replaySorcererFromStart(): void {
    state.session.sorcerer.firstPass = { ply: 0, revealedPly: 0 };
    revealSorcererMove(1, true);
  }

  function togglePencilMark(ply: number): void {
    if (!inSorcererPhase('first_pass') || ply <= 0 || ply !== state.currentPly) return;
    const { sorcerer } = state.session;
    const marks = sorcerer.markedPlies;
    const existing = marks.indexOf(ply);
    if (existing >= 0) marks.splice(existing, 1);
    else marks.push(ply);

    const editor = readSorcererCopy();
    const path = Array<number>(ply).fill(0);
    if (editor?.select(path) && editor.fen === currentGame().positions[ply].fen) {
      const mark = editor.pencilMark(path);
      if (existing < 0 && !mark) editor.setPencilMark(path, 'green');
      else if (existing >= 0 && mark === 'green') editor.setPencilMark(path, undefined);
      sorcerer.secondPassPgn = editor.toPgn();
    }
    persist();
    render();
  }

  function navigate(direction: MoveDirection): void {
    if (inSorcererPhase('memory_replay')) {
      if (memoryCorrection) return;
      const last = Math.min(state.session.sorcerer.memoryReplay?.length ?? 0, currentGame().positions.length - 1);
      const current = state.currentPly;
      state.currentPly = {
        start: 0, previous: Math.max(0, current - 1), next: Math.min(last, current + 1), end: last,
      }[direction];
      board.clearMoveInput();
      render();
      return;
    }
    if (inSorcererPhase('reflection')) return;
    if (inSorcererPhase('first_pass')) {
      const last = currentGame().positions.length - 1;
      const current = state.currentPly;
      if (direction === 'next' && current === last) selectSorcererPhase('memory_replay');
      else if (direction === 'next') revealSorcererMove(current + 1, Boolean(firstPass.deadline));
      else if (direction === 'previous') revealSorcererMove(Math.max(0, current - 1), current > 1 && Boolean(firstPass.deadline));
      else if (direction === 'start') revealSorcererMove(0, false);
      else revealSorcererMove(firstPassProgress().revealedPly, false);
      return;
    }
    if (pgnEditor) {
      pgnEditor.navigate(direction);
      syncPgnCursor(pgnEditor);
      if (editingSorcererCopy) persist();
      render();
      return;
    }
    const line = selectedLinePath(linesAt(state.currentPly)).at(-1);
    if (direction === 'next' && (state.advanceAfterEvaluation || (line && state.lineCursor === line.tokens.length))) {
      goToPly(state.currentPly + 1, { arrowStep: true });
      return;
    }

    const cursor = line ? state.lineCursor : state.currentPly;
    const last = line ? line.tokens.length : currentGame().positions.length - 1;
    const target = {
      start: 0,
      previous: Math.max(0, cursor - 1),
      next: Math.min(last, cursor + 1),
      end: last,
    }[direction];

    if (line) {
      selectLine(line, target);
      render();
    } else {
      goToPly(target, { arrowStep: direction === 'previous' || direction === 'next' });
    }
  }

  function goToPly(ply: number, { arrowStep = false, skip = false, selectVariation }: {
    arrowStep?: boolean;
    skip?: boolean;
    selectVariation?: () => void;
  } = {}): void {
    if (inSorcererPhase('reflection')) return;
    if (inSorcererPhase('first_pass')) {
      revealSorcererMove(Math.max(0, Math.min(ply, firstPassProgress().revealedPly)), false);
      return;
    }
    const g = currentGame();
    const view = editorView();
    const guessTheMove = view === 'guess_the_move';
    const limit = guessTheMove && !arrowStep ? state.lastArrowPly : g.positions.length - 1;
    const clamped = Math.max(0, Math.min(ply, limit));
    let reached = clamped;
    let recorded = false;
    let blockedByEvaluation = false;
    if (guessTheMove && !skip) {
      for (let step = state.currentPly; step < clamped; step++) {
        if (g.positions[step].turnAfter !== state.orientation) continue;
        const entry = state.session.entries[step];
        // A move different from the master's keeps the cursor on it until every line is evaluated.
        if (step === state.currentPly && entry && judgeGuess(g, step, guessTokenAt(step)) === 'different' &&
            linesNeedingEvaluation(g, step, entry.lines).length) {
          reached = step;
          blockedByEvaluation = true;
          break;
        }
        if (entry?.guessMove) continue;
        const chosen = step === state.currentPly ? selectedLinePath(entry?.lines ?? []).filter((line) => !line.suggestion).at(-1)?.tokens[0] : undefined;
        if (!entry || !chosen) {
          reached = step;
          break;
        }
        entry.guessMove = { ...chosen };
        recorded = true;
      }
    }
    masterAdvanceBlocked = reached < clamped;
    evaluationRequired = blockedByEvaluation;
    if (reached === state.currentPly && masterAdvanceBlocked) {
      render();
      return;
    }
    const resumeChanged = guessTheMove && reached !== state.currentPly;
    state.currentPly = reached;
    if (resumeChanged) state.session.resumePly = reached;
    if (guessTheMove && arrowStep) state.lastArrowPly = reached;
    state.selectedLineId = null;
    state.advanceAfterEvaluation = false;
    board.clearMoveInput();
    if (selectVariation && ply === reached) selectVariation();
    if (recorded) {
      guessRun?.controller.abort();
      delete state.session.guessReport;
      guessError = '';
    }
    if (recorded || resumeChanged) persist();
    render();
  }

  function selectGame(gameId = ''): void {
    memoryCorrection = undefined;
    guessRun?.controller.abort();
    analysisRun?.controller.abort();
    analysisMissing = [];
    analysisDone = false;
    masterAdvanceBlocked = false;
    guessError = '';
    stopSorcerer();
    state.currentGameId = gameId;
    state.session = gameId ? unsavedSessions.get(gameId) ?? loadSession(currentGame()) : createEmptySession('');
    state.currentPly = gameId ? Math.min(state.session.resumePly ?? 0, currentGame().positions.length - 1) : 0;
    state.lastArrowPly = state.currentPly;
    state.orientation = state.session.orientation ?? (gameId ? currentGame().orientation : undefined) ?? 'white';
    pgnEditor = undefined;
    editingSorcererCopy = false;
    pgnPopup = undefined;
    pgnMoveError = '';
    state.selectedLineId = null;
    state.advanceAfterEvaluation = false;
    board.clearMoveInput();
    if (gameId && state.session.method === 'sorcerer') restoreSorcererPhase();
    render();
  }

  function selectEditorView(view: EditorView): void {
    if (editorView() === view) return;
    stopSorcerer();
    sorcererHelpOpen = false;
    memoryCorrection = undefined;
    editingSorcererCopy = false;
    if (view === 'original_pgn') {
      pgnEditor = new PgnEditor(currentGame().pgn);
      pgnEditor.initialComment = state.session.gameNoteBefore;
      pgnEditor.finalComment = state.session.gameNoteAfter;
      pgnEditor.select(Array.from({ length: state.currentPly }, () => 0));
      syncPgnCursor(pgnEditor);
      render();
      return;
    }
    pgnEditor = undefined;
    pgnPopup = undefined;
    pgnMoveError = '';
    const changed = state.session.method !== view;
    state.session.method = view;
    if (view === 'sorcerer') restoreSorcererPhase();
    if (changed) persist();
    if (view === 'sorcerer') render();
    else goToPly(state.currentPly);
  }

  function closePgnImport(): void {
    state.pgnImportOpen = false;
    state.pgnError = null;
    render();
  }

  window.addEventListener('click', (event) => {
    const target = event.target;
    if (state.pgnImportOpen && target instanceof Element && !target.closest('.gs-pgn-import, .gs-pgn-import-toggle')) {
      closePgnImport();
    }
    if (appearanceMenuOpen && target instanceof Element && !target.closest('.gs-appearance')) {
      appearanceMenuOpen = false;
      render();
    }
  }, { capture: true });

  const heldSkipArrows = new Set<string>();
  window.addEventListener('keyup', (event) => { heldSkipArrows.delete(event.key); });
  window.addEventListener('blur', () => heldSkipArrows.clear());
  window.addEventListener('keydown', (event) => {
    // Releasing Ctrl first can make the browser keep repeating the arrow key alone.
    if (!event.ctrlKey && event.repeat && heldSkipArrows.has(event.key)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, { capture: true });

  // Global keyboard shortcuts (arrow keys and Space).
  window.addEventListener('keydown', (e) => {
    if (appearanceMenuOpen && e.key === 'Escape') {
      e.preventDefault();
      appearanceMenuOpen = false;
      render();
      document.querySelector<HTMLButtonElement>('.gs-appearance-toggle')?.focus();
      return;
    }
    if (state.pgnImportOpen && e.key === 'Escape') {
      e.preventDefault();
      closePgnImport();
      document.querySelector<HTMLButtonElement>('.gs-pgn-import-toggle')?.focus();
      return;
    }
    if (chapterMenuOpen && e.key === 'Escape') {
      e.preventDefault();
      chapterMenuOpen = false;
      catalogName = undefined;
      render();
      return;
    }
    if (!state.currentGameId) return;
    if (inSorcererPhase('reflection')) {
      if (e.key === 'Escape') {
        e.preventDefault();
        selectSorcererPhase('first_pass');
      }
      return;
    }
    if (pgnPopup) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closePgnPopup();
      }
      return;
    }
    if (sorcererHelpOpen && e.key === 'Escape') {
      e.preventDefault();
      sorcererHelpOpen = false;
      render();
      return;
    }
    if (engineSettingsOpen && e.key === 'Escape') {
      e.preventDefault();
      engineSettingsOpen = false;
      render();
      return;
    }
    const target = e.target as HTMLElement | null;
    const tag = target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable || e.altKey || e.metaKey) return;
    if (inSorcererPhase('memory_replay') && e.ctrlKey && e.key === 'ArrowRight') {
      e.preventDefault();
      heldSkipArrows.add(e.key);
      recordMemoryAttempt();
      return;
    }
    const space = e.key === ' ' || e.code === 'Space';
    if (e.ctrlKey) {
      const skipArrow = e.key === 'ArrowRight' || e.key === 'ArrowDown';
      if (editorView() === 'guess_the_move' && (space || skipArrow)) {
        e.preventDefault();
        if (skipArrow) heldSkipArrows.add(e.key);
        if ((skipArrow || !e.repeat) && state.currentPly < currentGame().positions.length - 1) {
          goToPly(state.currentPly + 1, { arrowStep: true, skip: true });
        }
      }
      return;
    }
    // Handled before the SELECT check: the focus stays on the evaluation box after choosing a symbol.
    if (e.key === 'Backspace' && !e.repeat && deleteUserEntry()) {
      e.preventDefault();
      return;
    }
    if (tag === 'SELECT') return;
    if (firstPass.deadline && e.key === 'Backspace') {
      e.preventDefault();
      stopSorcerer();
      render();
      return;
    }
    if (inSorcererPhase('first_pass') && space && state.currentPly > 0) {
      e.preventDefault();
      if (!e.repeat) togglePencilMark(state.currentPly);
      return;
    }
    if (editingSorcererCopy && pgnEditor?.path.length && pgnEditor.path.every((index) => index === 0) && space && tag !== 'BUTTON') {
      e.preventDefault();
      if (!e.repeat) toggleCopyPencil(pgnEditor.path);
      return;
    }
    if (space && tag === 'BUTTON') return;
    const directions: Partial<Record<string, MoveDirection>> = {
      ArrowLeft: 'previous', ArrowUp: 'previous', ArrowRight: 'next', ArrowDown: 'next',
      ' ': 'next', Home: 'start', End: 'end',
    };
    const direction = directions[space ? ' ' : e.key];
    if (!direction) return;
    e.preventDefault();
    navigate(direction);
  });

  function renderChapterAddButton(label: string): VNode {
    const full = activeStudy().chapters.length >= MAX_STUDY_CHAPTERS;
    return h('button.gs-icon-action.gs-text-action.gs-pgn-import-toggle', {
      attrs: {
        type: 'button', 'aria-expanded': String(state.pgnImportOpen),
        disabled: full, title: full ? msg.study.full(MAX_STUDY_CHAPTERS) : false,
      },
      on: { click: () => {
        state.pgnImportOpen = !state.pgnImportOpen;
        studyCreateOpen = false;
        state.pgnError = null;
        state.pgnImportNotice = '';
        render();
      } },
    }, [h('span', { attrs: { 'aria-hidden': 'true' } }, '+'), label]);
  }

  function renderChapterImport(study: Study): VNode {
    return h('div.gs-pgn-import', { key: study.id }, [
      h('input.gs-input', {
        attrs: { type: 'text', 'aria-label': msg.chapter.name, maxlength: 120 },
        props: { placeholder: msg.chapter.optionalName, value: chapterDraft },
        on: { input: (event: Event) => { chapterDraft = (event.target as HTMLInputElement).value; } },
        hook: { insert: ({ elm }) => (elm as HTMLInputElement).focus() },
      }),
      h('input.gs-input', {
        attrs: { type: 'file', accept: '.pgn,application/x-chess-pgn', 'aria-label': msg.pgn.openFile },
        on: { change: async (event: Event) => {
          const input = event.target as HTMLInputElement;
          const file = input.files?.[0];
          if (!file) return;
          const formOpen = () => input.isConnected && state.pgnImportOpen && activeStudy().id === study.id;
          try {
            const pgn = await readPgnFile(file);
            if (formOpen()) importPgn(pgn);
          } catch {
            if (!formOpen()) return;
            state.pgnError = msg.pgn.openFileFailed;
            render();
          } finally {
            input.value = '';
          }
        } },
      }),
      h('textarea.gs-textarea', {
        attrs: { 'aria-label': msg.pgn.textToImport },
        props: { placeholder: msg.pgn.pastePlaceholder, value: state.pgnDraft },
        on: { input: (event: Event) => { state.pgnDraft = (event.target as HTMLTextAreaElement).value; } },
      }),
      state.pgnError ? h('div.gs-diagnostic', { attrs: { role: 'status' } }, state.pgnError) : null,
      h('div.gs-pgn-import-actions', [
        h('button.gs-btn.primary.small', {
          attrs: { type: 'button' }, on: { click: () => importPgn(state.pgnDraft) },
        }, msg.pgn.import),
        h('button.gs-btn.small', {
          attrs: { type: 'button' }, on: { click: () => importPgn('*', true) },
        }, msg.chapter.createEmpty),
      ]),
    ]);
  }

  function renderChapterSelector(): VNode {
    const study = activeStudy();
    const chapter = activeChapter();
    const title = `${study.name} (${study.chapters.length}/${MAX_STUDY_CHAPTERS})`;
    const query = state.gameSearch.trim().toLocaleLowerCase();
    const byId = new Map(state.games.map((game) => [game.id, game]));
    return h('div.gs-card.gs-selector', [
      h('div.gs-selector-head', [
        study.chapters.length ? h('button.gs-icon-btn', {
          attrs: { type: 'button', title: msg.chapter.search, 'aria-label': msg.chapter.search },
          on: { click: () => {
            state.gameSearchOpen = !state.gameSearchOpen;
            if (!state.gameSearchOpen) state.gameSearch = '';
            render();
            if (state.gameSearchOpen) document.querySelector<HTMLInputElement>('.gs-game-search')?.focus();
          } },
        }, [h('svg.gs-toolbar-icon', { attrs: { viewBox: '0 0 24 24', 'aria-hidden': 'true' } }, [
          h('circle', { attrs: { cx: '10.8', cy: '10.8', r: '6.3' } }),
          h('path', { attrs: { d: 'm15.5 15.5 4.2 4.2' } }),
        ])]) : null,
        h('span.gs-chapter-title', { attrs: { title } }, title),
        h('button.gs-icon-btn.gs-chapter-toggle', {
          attrs: { type: 'button', title: msg.study.manage, 'aria-label': msg.study.manage, 'aria-expanded': String(chapterMenuOpen) },
          on: { click: () => { chapterMenuOpen = !chapterMenuOpen; catalogName = undefined; render(); } },
        }, [h('svg.gs-toolbar-icon', { attrs: { viewBox: '0 0 24 24', 'aria-hidden': 'true' } }, [
          h('path', { attrs: { d: 'M4 6h16M4 12h16M4 18h16' } }),
        ])]),
      ]),
      chapterMenuOpen ? renderStudyMenu(chapter) : null,
      h('div.gs-game-list-panel', [
        state.gameSearchOpen && study.chapters.length ? h('input.gs-input.gs-game-search', {
          attrs: { 'aria-label': msg.chapter.search },
          props: { placeholder: msg.chapter.searchPlaceholder, value: state.gameSearch },
          on: { input: (event: Event) => {
            state.gameSearch = (event.target as HTMLInputElement).value;
            render();
          } },
        }) : null,
        h('div.gs-game-list', [
          ...study.chapters.flatMap((item, index) => {
            const game = byId.get(item.gameId);
            if (!game || (query && ![item.name, game.white, game.black, game.date, game.site, game.event, gameTitle(game)]
              .some((value) => value.toLocaleLowerCase().includes(query)))) return [];
            const active = item.id === chapter?.id;
            return [renderCatalogRow('chapter', item, [
              h('span.gs-game-number', String(index + 1)),
              h('span.gs-game-label', item.name),
              h('span.gs-game-result', game.result),
            ], active, () => selectChapter(item), active ? [
              renderPgnDownloadButton(msg.study.downloadPgn(item.name), () => triggerPgnDownload(chapterPgn(item), chapterFileName(item))),
              renderDeleteButton(msg.chapter.delete(item.name), () => deleteChapter(item)),
            ] : [])];
          }),
          h('div.gs-game-list-actions', { key: 'pgn-import-action' }, [renderChapterAddButton(msg.chapter.add)]),
        ]),
        state.pgnImportOpen ? renderChapterImport(study) : null,
      ]),
      state.pgnImportNotice ? h('p.gs-muted', { attrs: { role: 'status' } }, state.pgnImportNotice) : null,
      unsavedSessions.has(state.currentGameId)
        ? h('p.gs-diagnostic', { attrs: { role: 'status' } }, msg.study.notSavedInBrowser)
        : null,
    ]);
  }

  function renderCatalogRow(
    kind: CatalogName['kind'],
    item: Study | Chapter,
    label: string | VNode[],
    active: boolean,
    select: () => void,
    actions: VNode[],
  ): VNode {
    const edit = catalogName?.id === item.id && catalogName.kind === kind ? catalogName : undefined;
    return h(kind === 'study' ? 'div.gs-study-row' : 'div.gs-game-row', {
      key: item.id,
      class: { active },
      on: {
        contextmenu: (event: MouseEvent) => startCatalogRename(event, kind, item),
        keydown: (event: KeyboardEvent) => {
          if (event.key === 'F2') startCatalogRename(event, kind, item);
          if (event.key === 'Escape' && edit) {
            event.preventDefault();
            event.stopPropagation();
            chapterFileNotice = '';
            finishCatalogRename();
          }
        },
      },
    }, [
      edit ? h('form.gs-catalog-rename', { on: { submit: (event: Event) => {
        event.preventDefault();
        saveCatalogName();
      } } }, [
        h('input.gs-input', {
          attrs: { type: 'text', 'aria-label': kind === 'study' ? msg.study.name : msg.chapter.name, maxlength: 120, required: true },
          props: { value: edit.value },
          on: { input: (event: Event) => { edit.value = (event.target as HTMLInputElement).value; } },
          hook: { insert: ({ elm }) => {
            const input = elm as HTMLInputElement;
            input.focus();
            input.select();
          } },
        }),
        h('button.gs-icon-action', {
          attrs: { type: 'submit', title: msg.catalog.saveName, 'aria-label': msg.catalog.saveName },
        }, '✓'),
      ]) : h(kind === 'study' ? 'button.gs-btn.small.gs-study-select' : 'button.gs-game-item', {
        class: { active },
        attrs: {
          id: `gs-name-${kind}-${item.id}`, type: 'button', 'aria-pressed': String(active),
          'aria-keyshortcuts': 'F2', title: msg.catalog.renameHint(item.name),
        },
        on: { click: select },
      }, label),
      ...actions,
    ]);
  }

  function renderStudyMenu(chapter?: Chapter): VNode {
    const currentStudy = activeStudy();
    const canSave = Boolean(chapter && (defaultFolder || chapterFiles.has(chapter.id)));
    return h('div.gs-chapter-menu', { attrs: { role: 'group', 'aria-label': msg.study.manage } }, [
      h('div.gs-study-list', catalog.studies.map((study, index) => renderCatalogRow(
        'study', study, `${study.name} (${study.chapters.length}/${MAX_STUDY_CHAPTERS})`,
        study.id === currentStudy.id, () => selectStudy(study), [
          ...(study.chapters.length ? [renderPgnDownloadButton(msg.study.downloadPgn(study.name), () => {
            const pgn = study.chapters.map((item) => chapterPgn(item).trimEnd()).join('\n\n');
            triggerPgnDownload(pgn + '\n', chapterFileName(study));
          })] : []),
          ...(index === 0 ? [] : [renderDeleteButton(msg.study.delete(study.name), () => deleteStudy(study))]),
        ],
      ))),
      h('div.gs-chapter-new', [
        h('button.gs-icon-action.gs-text-action', {
          attrs: { type: 'button', 'aria-expanded': String(studyCreateOpen) },
          on: { click: () => { studyCreateOpen = !studyCreateOpen; state.pgnImportOpen = false; render(); } },
        }, [h('span', { attrs: { 'aria-hidden': 'true' } }, '+'), msg.study.create]),
        renderChapterAddButton(msg.chapter.create),
      ]),
      studyCreateOpen ? h('form.gs-study-create', { on: { submit: (event: Event) => {
        event.preventDefault();
        submitStudy();
      } } }, [
        h('input.gs-input', {
          attrs: { type: 'text', 'aria-label': msg.study.name, maxlength: 120 },
          props: { placeholder: msg.study.name, value: studyDraft },
          on: { input: (event: Event) => { studyDraft = (event.target as HTMLInputElement).value; } },
        }),
        h('button.gs-icon-action', {
          attrs: { type: 'submit', title: msg.study.create, 'aria-label': msg.study.create },
        }, '✓'),
      ]) : null,
      studyCreateOpen ? h('label.gs-study-file', [
        msg.study.importFromPgn,
        h('input.gs-input', {
          attrs: { type: 'file', accept: '.pgn,application/x-chess-pgn', 'aria-label': msg.study.importFromPgn },
          on: { change: importStudyFile },
        }),
      ]) : null,
      studyCreateOpen ? h('form.gs-study-lichess', { on: { submit: (event: Event) => {
        event.preventDefault();
        void importLichessStudy();
      } } }, [
        h('label', [
          msg.study.importFromLichess,
          h('input.gs-input', {
            attrs: { type: 'url', 'aria-label': msg.study.importFromLichess, maxlength: 200, autocomplete: 'off', spellcheck: 'false' },
            props: { placeholder: msg.study.lichessPlaceholder, value: lichessLinkDraft },
            on: { input: (event: Event) => { lichessLinkDraft = (event.target as HTMLInputElement).value; } },
          }),
        ]),
        h('button.gs-btn.small', { attrs: { type: 'submit', disabled: lichessLoading } }, msg.study.lichessImport),
      ]) : null,
      h('button.gs-btn.small', {
        attrs: { type: 'button' }, on: { click: () => { void addTutorials(); } },
      }, msg.study.addTutorials),
      filePickers.showDirectoryPicker ? h('button.gs-btn.small', {
        attrs: { type: 'button' }, on: { click: () => { void chooseDefaultFolder(); } },
      }, defaultFolder ? msg.files.defaultFolder(defaultFolder.name) : msg.files.chooseDefaultFolder) : null,
      chapter && canSave ? h('button.gs-btn.small', {
        attrs: { type: 'button' }, on: { click: () => { void queueChapterSave(chapter, true); } },
      }, msg.files.saveChapter) : null,
      chapter && filePickers.showSaveFilePicker ? h('button.gs-btn.small', {
        attrs: { type: 'button' }, on: { click: () => { void saveChapterAs(chapter); } },
      }, msg.files.saveChapterAs) : null,
      chapterFileNotice ? h('small.gs-muted', { attrs: { role: 'status' } }, chapterFileNotice) : null,
    ]);
  }

  function chooseAppearance(next: Partial<Appearance>): void {
    appearance = { ...appearance, ...next };
    saveAppearance(appearance);
    render();
  }

  function renderAppearanceMenu(): VNode {
    const names = msg.appearance.names as Record<string, string>;
    return h('div.gs-appearance', [
      h('button.gs-appearance-toggle', {
        attrs: {
          type: 'button', title: msg.appearance.menu, 'aria-label': msg.appearance.menu,
          'aria-haspopup': 'true', 'aria-expanded': String(appearanceMenuOpen),
        },
        on: { click: () => { appearanceMenuOpen = !appearanceMenuOpen; render(); } },
      }, [h('svg.gs-toolbar-icon', { attrs: { viewBox: '0 0 24 24', 'aria-hidden': 'true' } }, [
        h('path', { attrs: { d: 'M4 6h16M4 12h16M4 18h16' } }),
      ])]),
      appearanceMenuOpen ? h('div.gs-appearance-menu', { attrs: { role: 'group', 'aria-label': msg.appearance.menu } }, [
        h('div.gs-appearance-title', msg.appearance.board),
        h('div.gs-appearance-options', BOARD_THEMES.map((theme) => h('button.gs-appearance-option', {
          key: `board-${theme}`,
          class: { selected: appearance.board === theme },
          attrs: { type: 'button', title: names[theme], 'aria-label': names[theme], 'aria-pressed': String(appearance.board === theme) },
          on: { click: () => chooseAppearance({ board: theme }) },
        }, [h('span.gs-board-swatch', { attrs: { 'data-swatch': theme } })]))),
        h('div.gs-appearance-title', msg.appearance.pieces),
        h('div.gs-appearance-options', PIECE_SETS.map((set) => h('button.gs-appearance-option', {
          key: `pieces-${set}`,
          class: { selected: appearance.pieces === set },
          attrs: { type: 'button', title: names[set], 'aria-label': names[set], 'aria-pressed': String(appearance.pieces === set) },
          on: { click: () => chooseAppearance({ pieces: set }) },
        }, [h('span.gs-piece-preview', { attrs: { 'data-set': set, 'data-piece': 'wN' } })]))),
      ]) : null,
    ]);
  }

  function renderLeftBoardPane(): VNode {
    const g = currentGame();
    const memory = inSorcererPhase('memory_replay');
    const attempts = state.session.sorcerer.memoryReplay ?? [];
    const correct = memory ? attempts[state.currentPly - 1] : undefined;
    let pos = pgnEditor ? { fen: pgnEditor.fen, uci: pgnEditor.uci } : currentPos();
    if (memoryCorrection) pos = memoryCorrection;
    const line = selectedLinePath(linesAt(state.currentPly)).at(-1);
    let alternativeMove = false;
    // Blind mode: the board stays at the game position unless the user chose to see their moves,
    // or is following a read-only SavorChess suggestion.
    if (line && state.lineCursor > 0 && (showBoardMoves || line.suggestion)) {
      const preview = validateCandidateLine(pos.fen, { ...line, tokens: line.tokens.slice(0, state.lineCursor) });
      pos = { fen: preview.finalFen, uci: preview.uciMoves.at(-1) ?? pos.uci };
      alternativeMove = preview.uciMoves.some((uci, index) => uci !== g.positions[state.currentPly + index + 1]?.uci);
    }
    const verdict = !pgnEditor && editorView() === 'guess_the_move' && g.positions[state.currentPly]?.turnAfter === state.orientation
      ? judgeGuess(g, state.currentPly, guessTokenAt(state.currentPly)) : 'none';
    const masterUci = g.positions[state.currentPly + 1]?.uci;
    const markedSquares = verdict === 'different' && masterUci ? [masterUci.slice(0, 2), masterUci.slice(2, 4)] : [];
    const topPlayer = state.orientation === 'white' ? g.black : g.white;
    const bottomPlayer = state.orientation === 'white' ? g.white : g.black;
    return h('main.gs-left-pane', [
      h('div.gs-card', [
        h('div.gs-board-stack', [
            h('div.gs-player-row', [h('div.gs-player-name', topPlayer), renderAppearanceMenu()]),
            h('div.gs-board-wrap', {
              class: {
                'gs-board-read-only': inSorcererPhase('first_pass') || inSorcererPhase('reflection'),
                'gs-board-alternative-move': alternativeMove,
                'gs-board-memory-error': correct === false,
              },
              hook: {
                insert(v) {
                  if (v.elm instanceof HTMLElement) {
                    const boardElement = v.elm;
                    board.mount(boardElement, pos.fen, state.orientation);
                    board.update({
                      fen: pos.fen,
                      orientation: state.orientation,
                      lastMoveUci: pos.uci,
                      animationMs: correct === false && !memoryCorrection ? 650 : 180,
                      markedSquares,
                    });
                    const shell = boardElement.closest<HTMLElement>('.gs-shell');
                    if (shell) {
                      const controls = shell.querySelector<HTMLElement>('.gs-board-controls');
                      const editor = shell.querySelector<HTMLElement>('.gs-editor-card');
                      const annotations = shell.querySelector<HTMLElement>('.gs-game-annotations');
                      const selector = shell.querySelector<HTMLElement>('.gs-selector');
                      const boardColumn = boardElement.closest<HTMLElement>('.gs-board-column');
                      const editorColumn = editor?.closest<HTMLElement>('.gs-right-pane');
                      const sidebar = annotations?.closest<HTMLElement>('.gs-study-sidebar');
                      const syncHeight = () => {
                        const boardBounds = boardElement.getBoundingClientRect();
                        const boardScroll = boardColumn?.scrollTop ?? 0;
                        const controlsBottom = (controls?.getBoundingClientRect().bottom ?? boardBounds.bottom) + boardScroll;
                        const editorBounds = editor?.getBoundingClientRect();
                        const annotationBounds = annotations?.getBoundingClientRect();
                        let height = controlsBottom - boardBounds.top - boardScroll;

                        if (editorBounds && annotationBounds && annotationBounds.right <= editorBounds.left) {
                          const annotationBottom = annotationBounds.bottom + (sidebar?.scrollTop ?? 0);
                          const editorTop = editorBounds.top + (editorColumn?.scrollTop ?? 0);
                          height = Math.max(controlsBottom, annotationBottom) - editorTop;
                        }

                        shell.style.setProperty('--gs-editor-height', `${height}px`);
                      };
                      syncHeight();
                      boardSizeObserver = new ResizeObserver(syncHeight);
                      boardSizeObserver.observe(boardElement, { box: 'border-box' });
                      if (controls) boardSizeObserver.observe(controls, { box: 'border-box' });
                      if (annotations) boardSizeObserver.observe(annotations, { box: 'border-box' });
                      if (selector) boardSizeObserver.observe(selector, { box: 'border-box' });
                    }
                  }
                },
                postpatch() {
                  board.update({
                    fen: pos.fen,
                    orientation: state.orientation,
                    lastMoveUci: pos.uci,
                    animationMs: correct === false && !memoryCorrection ? 650 : 180,
                    markedSquares,
                  });
                },
                destroy(v) {
                  boardSizeObserver?.disconnect();
                  boardSizeObserver = undefined;
                  if (v.elm instanceof HTMLElement) {
                    v.elm.closest<HTMLElement>('.gs-shell')?.style.removeProperty('--gs-editor-height');
                  }
                  board.destroy();
                },
              },
            }, inSorcererPhase('reflection') ? [renderReflection()] : []),
          ]),

        h('div.gs-board-footer', [
          h('div.gs-player-footer-box', [h('div.gs-player-name.gs-player-bottom', bottomPlayer)]),
          memory ? null : h('div.gs-controls-footer-box', [h('div.gs-board-controls', [
            h('button.gs-btn.small', { attrs: { title: msg.board.start }, on: { click: () => navigate('start') } }, '⏮'),
            h('button.gs-btn.small', { attrs: { title: msg.board.previous }, on: { click: () => navigate('previous') } }, '‹'),
            h('button.gs-btn.small', { attrs: { title: msg.board.next }, on: { click: () => navigate('next') } }, '›'),
            h('button.gs-btn.small', { attrs: { title: msg.board.end }, on: { click: () => navigate('end') } }, '⏭'),
            h(
              'button.gs-btn.small',
              {
                on: {
                  click: () => {
                    state.orientation = state.orientation === 'white' ? 'black' : 'white';
                    state.session.orientation = state.orientation;
                    persist();
                    masterAdvanceBlocked = false;
                    board.clearMoveInput();
                    render();
                  },
                },
              },
              '↻',
            ),
          ])]),
        ]),
        verdict === 'none' ? null : h('p.gs-guess-feedback', {
          class: { master: verdict === 'master', different: verdict === 'different' },
          attrs: { role: 'status' },
        }, verdict === 'master' ? msg.guessTheMove.sameAsMaster : msg.guessTheMove.differentFromMaster),
        memory ? h('p.gs-memory-score', { attrs: { role: 'status' } }, (() => {
          const points = attempts.filter(Boolean).length;
          const percentage = attempts.length ? points / attempts.length : 0;
          return msg.sorcerer.memoryScore(points, attempts.length, formatPercent(percentage), g.positions.length - 1);
        })()) : null,
      ]),
    ]);
  }

  function renderMoveTable(): VNode {
    const game = currentGame();
    if (pgnEditor) {
      const editor = pgnEditor;
      const rows = renderPgnRows(editor, selectPgnPath, openPgnOptions, editingSorcererCopy ? {
        renderPencil(path, current) {
          const mark = editor.pencilMark(path);
          const label = mark === 'green' ? msg.sorcerer.markRed : undefined;
          return current || mark ? renderPencilMark(mark, () => toggleCopyPencil(path), label) : undefined;
        },
        evaluateVariation(path, value) {
          if (editor.evaluate(path, value)) savePgnEdit(editor);
        },
      } : {
        notesAt(ply) {
          const pos = game.positions[ply];
          return pos ? positionNotes(state.session, pos) : [];
        },
      });
      return renderMoveList(rows, { 'data-pgn-path': pgnEditor.path.join('.') });
    }
    const sorcerer = editorView() === 'sorcerer';
    const lastPly = game.positions.length - 1;
    const visiblePly = sorcerer ? firstPassProgress().revealedPly : state.lastArrowPly;
    const rows: VNode[] = [];
    const activePath = selectedLinePath(linesAt(state.currentPly));

    function renderBranch(line: CandidateLine, siblings: CandidateLine[], pos: PliedPosition, nested = false): VNode[] {
      const offset = line.branchOffset ?? 0;
      const tokens = line.tokens.slice(offset);
      const selected = pos.ply === state.currentPly && line.id === state.selectedLineId;
      const children = [...(line.variations ?? []), ...suggestionsOf(line, pos.ply)];
      const branches = children.flatMap((child) => renderBranch(child, children, pos, true));
      if (!tokens.length && !selected) return branches;

      const editable = pos.ply === state.currentPly && !line.suggestion;
      const pathIndex = activePath.indexOf(line);
      const nextBranch = activePath[pathIndex + 1];
      const visibleCursor = editable && pathIndex >= 0 && (
        !nextBranch || state.lineCursor <= (nextBranch.branchOffset ?? 0)
      ) ? state.lineCursor : -1;
      const whiteStarts = pos.turnAfter === 'white';
      // After the initial position, pos.moveNumber is the number of the move just played.
      const nextMoveNumber = pos.moveNumber + (pos.ply > 0 && whiteStarts ? 1 : 0);
      const moveNumber = nextMoveNumber + Math.floor((offset + (whiteStarts ? 0 : 1)) / 2);
      const turn = (offset % 2 === 0) === whiteStarts ? 'white' : 'black';
      const displayTokens = tokens.map((token) => token.kind === 'coord' ? token : {
        ...token,
        text: token.text.replace(/^[CDT]|(?<==)[CDT]/g, (piece) => portuguesePieceLetters[piece]),
      });
      const moveNotation = displayTokens.flatMap((token, index) => {
        const tokenTurn = (index % 2 === 0) === (turn === 'white') ? 'white' : 'black';
        const number = moveNumber + Math.floor((index + (turn === 'white' ? 0 : 1)) / 2);
        const showNumber = tokenTurn === 'white' || index === 0;
        const notation = tokenToRawString(token);
        const content = showNumber
          ? [h('strong.gs-variation-number', `${number}${tokenTurn === 'white' ? '.' : '...'}`), ' ', notation]
          : [notation];
        const cursor = offset + index + 1;
        const move = h('button.gs-inline-moves.gs-figurine-notation', {
          class: { 'gs-variation-cursor': cursor === visibleCursor },
          attrs: { type: 'button', 'aria-current': cursor === visibleCursor ? 'step' : false },
          on: { click: () => goToPly(pos.ply, { selectVariation: () => selectLine(line, cursor) }) },
        }, content);
        return index === 0 ? [move] : [' ', move];
      });
      if (!tokens.length) moveNotation.push(h('span', '…'));

      const matchesMaster = judgeGuess(game, pos.ply, line.tokens[0]) === 'master';
      return [
        h(nested ? 'span.gs-inline-variation' : 'div.gs-inline-variation', {
          key: line.id,
          class: { selected, nested },
        }, [
          h('span.gs-inline-sequence', {
            class: { 'gs-variation-unevaluated': !line.evalSymbol && !matchesMaster && !line.suggestion, 'gs-variation-master': matchesMaster, 'gs-variation-suggestion': Boolean(line.suggestion) },
          }, [
            nested ? '(' : '',
            selected && state.lineCursor === 0 ? h('span.gs-variation-start', {
              attrs: { title: msg.moves.variationStart },
            }) : null,
            ...moveNotation,
            line.suggestion
              ? h('span.gs-suggestion-note', [` ${line.suggestion.symbol} · ${msg.analysis.suggestionTag(line.suggestion.opponent, line.suggestion.gainPct)}`])
              : matchesMaster
              ? h('span.gs-master-tick', { attrs: { role: 'img', 'aria-label': msg.guessTheMove.sameAsMasterTick } }, '✓')
              : editable
              ? renderEvaluationSelect(line.evalSymbol, nested ? msg.moves.subvariationEvaluation : msg.moves.variationEvaluation,
                  (value) => {
                    line.evalSymbol = value;
                    state.advanceAfterEvaluation = Boolean(value);
                    persist();
                    render();
                  },
                  (event) => {
                    if (event.altKey || event.ctrlKey || event.metaKey) return;
                    const { key } = event;
                    if (key === 'ArrowRight') {
                      event.preventDefault();
                      goToPly(pos.ply + 1, { arrowStep: true });
                    } else if (['ArrowLeft', 'Home', 'End', 'PageUp', 'PageDown'].includes(key) ||
                               (key.length === 1 && key !== ' ')) {
                      event.preventDefault();
                    }
                  },
                  GUESS_EVAL_SYMBOLS)
              : line.evalSymbol ? h('span.gs-inline-evaluation', line.evalSymbol) : null,
            nested ? ')' : '',
          ]),
          ...renderLineFeedback(pos.ply, line),
          editable && selected ? h('span.gs-inline-actions', [
            tokens.length ? h('button.gs-btn.small', {
              attrs: { title: msg.moves.undo, 'aria-label': msg.moves.undo },
              on: { click: () => {
                line.tokens.pop();
                selectLine(line, Math.min(state.lineCursor, line.tokens.length));
                persist();
                render();
              } },
            }, '⌫') : null,
            h('button.gs-btn.small', {
              attrs: { title: msg.moves.removeVariation, 'aria-label': msg.moves.removeVariation },
              on: { click: () => {
                siblings.splice(siblings.indexOf(line), 1);
                state.selectedLineId = null;
                board.clearMoveInput();
                persist();
                render();
              } },
            }, '×'),
          ]) : null,
          ...branches,
        ]),
      ];
    }

    function variantsAt(pos: PliedPosition): VNode[] {
      const lines = linesAt(pos.ply);
      return lines.flatMap((line) => renderBranch(line, lines, pos));
    }

    function moveCell(pos?: PliedPosition): VNode {
      if (!pos) return h('span.gs-move-placeholder', '…');
      const current = pos.ply === state.currentPly && !state.selectedLineId;
      const marked = state.session.sorcerer.markedPlies.includes(pos.ply);
      const move = h('button.gs-game-move', {
        class: { current, marked: !sorcerer && marked },
        attrs: { type: 'button' },
        on: { click: () => goToPly(pos.ply) },
      }, [h('span.gs-figurine-notation', pos.san ?? ''), !sorcerer && marked ? ' ★' : '']);
      if (!sorcerer) return move;

      const ticking = current && firstPass.deadline > 0;
      const seconds = ticking ? Math.max(0, Math.ceil((firstPass.deadline - performance.now()) / 1000)) : 0;
      return h('div.gs-sorcerer-move', { class: { current } }, [
        move,
        current ? renderPencilMark(marked ? 'green' : undefined, () => togglePencilMark(pos.ply)) : marked ? renderPencilMark('green') : null,
        ticking ? h('span.gs-sorcerer-timer', {
          attrs: { role: 'timer', 'aria-label': msg.sorcerer.secondsLeft(seconds) },
        }, String(seconds)) : null,
      ]);
    }

    function moveRow(white?: PliedPosition, black?: PliedPosition): VNode {
      const pos = white ?? black;
      const initial = !pos || pos.ply === 1;
      return h('div.gs-game-move-row', { key: `move-${pos?.ply ?? 1}` }, [
        renderMoveNumber(pos?.moveNumber ?? game.positions[0].moveNumber, initial ? () => goToPly(0) : undefined),
        ...(pos ? [moveCell(white), moveCell(black)] : []),
      ]);
    }

    const blocked = !sorcerer && masterAdvanceBlocked && state.currentPly < lastPly;
    const blockedHint = (ply: number): VNode[] => blocked && ply === state.currentPly
      ? [h('p.gs-guess-hint', { attrs: { role: 'status' } }, evaluationRequired
        ? [msg.guessTheMove.evaluateToContinue]
        : [...fillSlots(msg.guessTheMove.blockedHint, { arrow: h('strong', 'Ctrl+→'), space: h('strong', msg.guessTheMove.skipSpaceKey) })])] : [];
    if (visiblePly === 0) rows.push(moveRow(), ...blockedHint(0));
    rows.push(...variantsAt(game.positions[0]));
    for (let ply = 1; ply <= visiblePly; ply++) {
      const pos = game.positions[ply];
      const variants = variantsAt(pos);
      if (pos.turnAfter === 'white') {
        rows.push(moveRow(undefined, pos), ...blockedHint(ply), ...variants);
        continue;
      }

      const next = ply < visiblePly ? game.positions[ply + 1] : undefined;
      const reply = next?.turnAfter === 'white' ? next : undefined;
      if (variants.length || !reply || (blocked && ply === state.currentPly)) {
        rows.push(moveRow(pos), ...blockedHint(ply), ...variants);
      } else {
        rows.push(moveRow(pos, reply), ...blockedHint(reply.ply), ...variantsAt(reply));
        ply++;
      }
    }

    return renderMoveList([
      ...rows,
      sorcerer || visiblePly < lastPly ? h('ul.gs-hidden-moves.gs-muted.gs-move-hints', sorcerer ? [
        h('li', fillSlots(msg.sorcerer.markHint, { key: h('kbd.gs-skip-shortcut', msg.sorcerer.spaceKey) })),
        h('li', fillSlots(msg.sorcerer.arrowsHint, { key: h('kbd.gs-skip-shortcut', msg.sorcerer.arrowKeys) })),
        h('li', msg.sorcerer.keepPace),
        h('li', msg.sorcerer.keepMoments),
      ] : [
        h('li', msg.guessTheMove.suggestYourSide),
        h('li', msg.guessTheMove.flipToSwitch),
        h('li', msg.guessTheMove.useArrows),
        h('li', fillSlots(msg.guessTheMove.skipHint, {
          key: h('kbd.gs-skip-shortcut', { attrs: { 'aria-label': msg.guessTheMove.skipKeyLabel } }, [
            'Ctrl +', h('span.gs-skip-arrow', { attrs: { 'aria-hidden': 'true' } }, '→'),
          ]),
        })),
        h('li', msg.guessTheMove.evaluationOptional),
      ]) : null,
    ], { 'data-ply': state.currentPly, 'data-line': state.selectedLineId ?? '', 'data-cursor': state.lineCursor, 'data-blocked': String(blocked) });
  }

  function renderPencilMark(mark: PencilMark | undefined, toggle?: () => void, action?: string): VNode {
    const pencil = h('svg.gs-toolbar-icon', { attrs: { viewBox: '0 0 24 24', 'aria-hidden': 'true' } }, [
      h('path', { attrs: { 'stroke-linejoin': 'round', d: 'M4 20l1-5L16.5 3.5a2.8 2.8 0 0 1 4 4L9 19l-5 1ZM14.5 5.5l4 4' } }),
    ]);
    if (!toggle) return h('span.gs-sorcerer-pencil.marked', { attrs: { role: 'img', 'aria-label': msg.sorcerer.marked } }, [pencil]);
    const label = action ?? (mark === 'red' ? msg.sorcerer.removeRedMark : mark ? msg.sorcerer.removeMark : msg.sorcerer.mark);
    return h('button.gs-icon-btn.gs-sorcerer-pencil', {
      class: { marked: Boolean(mark), reinforced: mark === 'red' },
      attrs: { type: 'button', title: label, 'aria-label': label, 'aria-pressed': String(Boolean(mark)), 'aria-keyshortcuts': 'Space' },
      on: { click: toggle },
    }, [pencil]);
  }

  function renderReflection(): VNode {
    const title = msg.sorcerer.reflectionTitle;
    return h('section.gs-sorcerer-reflection', {
      attrs: { 'aria-label': title },
      hook: { insert: (node) => (node.elm as HTMLElement).querySelector('textarea')?.focus() },
    }, [
      h('header.gs-sorcerer-reflection-head', [h('h2', title)]),
      h('textarea.gs-textarea.gs-sorcerer-reflection-note', {
        attrs: { 'aria-label': msg.sorcerer.reflectionLabel },
        props: { value: state.session.sorcerer.reflectionText },
        on: { input: (event: Event) => {
          state.session.sorcerer.reflectionText = (event.target as HTMLTextAreaElement).value;
          persist();
        } },
      }),
    ]);
  }

  function renderMarkedMoves(editor: PgnEditor): VNode | null {
    const marks: { depth: number; label: string }[] = [];
    let depth = 0;
    for (const node of editor.game.moves.mainlineNodes()) {
      const ply = editor.startingPly + depth++;
      if (node.data.comments?.some(isPencilComment)) {
        marks.push({ depth, label: `${Math.floor(ply / 2) + 1}${ply % 2 ? '...' : '.'}${node.data.san}` });
      }
    }
    if (!marks.length) return null;
    const active = editor.path.every((index) => index === 0) ? editor.path.length : 0;
    const value = marks.some((mark) => mark.depth === active) ? String(active) : '';
    return h('label.gs-marked-moves', [
      msg.sorcerer.markedMoves,
      h('select.gs-input', {
        on: { change: (event: Event) => {
          const depth = Number((event.target as HTMLSelectElement).value);
          if (depth) selectPgnPath(Array(depth).fill(0));
        } },
      }, [
        h('option', { attrs: { value: '', disabled: true }, props: { selected: !value } }, msg.sorcerer.chooseMove),
        ...marks.map((mark) => h('option', {
          key: mark.depth, attrs: { value: String(mark.depth) }, props: { selected: value === String(mark.depth) },
        }, mark.label)),
      ]),
    ]);
  }

  function renderSorcererControls(): VNode {
    const { phase } = state.session.sorcerer;
    const stages: { phase: SorcererPhase; label: string }[] = [
      { phase: 'first_pass', label: msg.sorcerer.firstPass },
      { phase: 'memory_replay', label: msg.sorcerer.memory },
      { phase: 'reflection', label: msg.sorcerer.reflection },
      { phase: 'second_pass', label: msg.sorcerer.secondPass },
    ];
    const last = currentGame().positions.length - 1;
    const playing = Boolean(firstPass.deadline);
    const finished = state.currentPly === last;
    return h('div.gs-sorcerer-controls', [
      h('div.gs-row', { attrs: { role: 'group', 'aria-label': msg.sorcerer.stages } }, [...stages.map((stage) => h('button.gs-btn.small', {
        class: { active: phase === stage.phase },
        attrs: { type: 'button', 'aria-pressed': String(phase === stage.phase) },
        on: { click: () => selectSorcererPhase(stage.phase) },
      }, stage.label)), h('button.gs-btn.small.gs-help-btn', {
        class: { active: sorcererHelpOpen },
        attrs: { type: 'button', title: msg.sorcerer.help, 'aria-label': msg.sorcerer.help, 'aria-expanded': String(sorcererHelpOpen) },
        on: { click: () => { sorcererHelpOpen = !sorcererHelpOpen; render(); } },
      }, '?')]),
      sorcererHelpOpen ? h('div.gs-sorcerer-help', { attrs: { role: 'region', 'aria-label': msg.sorcerer.help } }, [
        h('p', msg.sorcerer.helpIntro),
        h('ol', msg.sorcerer.helpSteps.map((step) => h('li', step))),
        h('p.gs-muted', msg.sorcerer.helpClose),
      ]) : null,
      phase === 'second_pass' && pgnEditor ? renderMarkedMoves(pgnEditor) : null,
      phase === 'first_pass' && last > 0 ? h('div.gs-row.gs-sorcerer-playback', [
        h('button.gs-btn.small', {
          attrs: { type: 'button' },
          on: { click: () => { if (finished) navigate('next'); else toggleSorcererPlayback(); } },
        }, finished ? msg.sorcerer.finishFirstPass : playing ? msg.sorcerer.pause : msg.sorcerer.play),
        state.currentPly > 0 ? h('button.gs-btn.small', {
          attrs: { type: 'button' },
          on: { click: replaySorcererFromStart },
        }, msg.sorcerer.replay) : null,
      ]) : null,
    ]);
  }

  function renderMemoryReplay(): VNode {
    const game = currentGame();
    const attempts = state.session.sorcerer.memoryReplay ?? [];
    const finished = attempts.length >= game.positions.length - 1 && !memoryCorrection;
    const revealed = memoryCorrection ? attempts.length - 1 : attempts.length;
    const rows: VNode[] = [];
    const cell = (pos?: PliedPosition): VNode => {
      if (!pos) return h('span.gs-move-placeholder', '…');
      const correct = attempts[pos.ply - 1];
      return h('span.gs-memory-move', { class: { 'gs-memory-correct': correct, 'gs-memory-error': !correct } }, [
        h('span.gs-figurine-notation', pos.san ?? ''), correct ? ' ✓' : ' ✗',
      ]);
    };
    for (let ply = 1; ply <= revealed && ply < game.positions.length; ply++) {
      const pos = game.positions[ply];
      const white = pos.turnAfter === 'black' ? pos : undefined;
      const next = white && ply < revealed ? game.positions[ply + 1] : undefined;
      const black = white ? next : pos;
      rows.push(h('div.gs-game-move-row', { key: ply }, [
        renderMoveNumber(pos.moveNumber), cell(white), cell(black),
      ]));
      if (next) ply++;
    }
    const showLatestAttempt = (node: VNode): void => {
      if (node.elm instanceof HTMLElement) node.elm.scrollTop = node.elm.scrollHeight;
    };
    return h('div.gs-game-move-table.gs-memory-replay', {
      hook: { insert: showLatestAttempt, postpatch: (_previous, node) => showLatestAttempt(node) },
    }, [
      h('p', msg.sorcerer.memoryIntro),
      h('p', fillSlots(msg.sorcerer.memoryInstructions, {
        key: h('kbd.gs-skip-shortcut', ['Ctrl +', h('span.gs-skip-arrow', '→')]),
      })),
      ...rows,
      memoryCorrection ? h('p.gs-memory-error', { attrs: { role: 'status' } }, msg.sorcerer.differentMove) : null,
      finished ? h('button.gs-btn.small.primary', {
        attrs: { type: 'button' },
        on: { click: () => selectSorcererPhase('reflection') },
      }, msg.sorcerer.goToReflection) : null,
    ]);
  }

  function renderMoveList(rows: (VNode | null)[], attrs: Record<string, string | number>): VNode {
    const revealActiveRow = (vnode: VNode): void => {
      if (!(vnode.elm instanceof HTMLElement)) return;
      const table = vnode.elm;
      const row = table.querySelector('.gs-guess-hint, .gs-variation-cursor') ??
        table.querySelector('.gs-inline-variation.selected, .gs-game-move.current');
      if (!row) {
        if (attrs['data-pgn-path'] === '' || attrs['data-ply'] === 0) table.scrollTop = 0;
        return;
      }
      const bounds = table.getBoundingClientRect();
      const rowBounds = row.getBoundingClientRect();
      if (rowBounds.top < bounds.top) table.scrollTop += rowBounds.top - bounds.top;
      else if (rowBounds.bottom > bounds.bottom) table.scrollTop += rowBounds.bottom - bounds.bottom;
    };

    return h('div.gs-game-move-table', {
      attrs,
      hook: {
        insert: revealActiveRow,
        postpatch: (previous, next) => {
          if (Object.entries(attrs).some(([key, value]) => previous.data?.attrs?.[key] !== value)) revealActiveRow(next);
        },
      },
    }, rows);
  }

  function renderPgnPopup(popup: PgnPopup): VNode {
    const promotion = popup.kind === 'promotion';
    const title = promotion ? msg.moves.promotePawn : msg.moves.evaluation;
    const evaluate = (symbol?: EvalSymbol): void => {
      if (popup.kind !== 'move' || !pgnEditor?.evaluate(popup.path, symbol)) return;
      pgnPopup = undefined;
      savePgnEdit(pgnEditor);
    };
    const items = popup.kind === 'promotion'
      ? popup.moves.map((move) => h('button.gs-btn.small', {
        attrs: { type: 'button' },
        on: { click: () => popup.play(move) },
      }, isNormal(move) && move.promotion ? msg.pieces[move.promotion] : msg.moves.promote))
      : [
        h('div.gs-pgn-evaluations', EVAL_SYMBOLS.map(({ symbol, label }) => h('button.gs-btn.small', {
          attrs: { type: 'button', title: label, 'aria-label': label },
          on: { click: () => evaluate(symbol) },
        }, symbol))),
        h('button.gs-btn.small', { attrs: { type: 'button' }, on: { click: () => evaluate() } }, msg.moves.removeEvaluation),
        h('button.gs-btn.small', {
          attrs: { type: 'button' }, on: { click: () => selectPgnPath(popup.path.slice(0, -1)) },
        }, msg.moves.insertAlternative),
        h('button.gs-btn.small.gs-pgn-delete', {
          attrs: { type: 'button' }, on: { click: () => removePgnMove(popup.path) },
        }, msg.moves.deleteFromHere),
      ];
    return h('div.gs-pgn-overlay', { on: { click: closePgnPopup } }, [
      h('div.gs-pgn-popup', {
        attrs: { role: 'dialog', 'aria-label': title, 'aria-modal': 'true' },
        class: { 'gs-pgn-promotion': promotion },
        style: popup.kind === 'move' ? { left: `${popup.x}px`, top: `${popup.y}px` } : {},
        on: { click: (event: MouseEvent) => event.stopPropagation() },
        hook: {
          insert(node) {
            const menu = node.elm as HTMLElement;
            if (popup.kind === 'move') {
              const { width, height } = menu.getBoundingClientRect();
              menu.style.left = `${Math.max(4, Math.min(popup.x, window.innerWidth - width - 4))}px`;
              menu.style.top = `${Math.max(4, Math.min(popup.y, window.innerHeight - height - 4))}px`;
            }
            menu.querySelector('button')?.focus();
          },
        },
      }, [h('strong', title), ...items]),
    ]);
  }

  function renderPgnComments(editor: PgnEditor): VNode {
    function field(before: boolean, label: string): VNode {
      return h('label.gs-pgn-comment-field', [
        h('span.gs-note-label', label),
        h('textarea.gs-textarea', {
          // The browser retains the input and cursor while PGN normalizes the annotation.
          props: { defaultValue: editor.comment(before) },
          on: { input: (event: Event) => {
            editor.setComment((event.target as HTMLTextAreaElement).value, before);
            savePgnEdit(editor);
          } },
        }),
      ]);
    }

    return h('div.gs-position-note-compact', {
      key: `${state.currentGameId}:${editorView()}:${editor.path.join('.')}`,
    }, [
      editor.canCommentBefore ? field(true, msg.notes.beforeVariation) : null,
      field(false, msg.notes.moveComment),
    ]);
  }

  function renderEngineSettings(): VNode[] {
    const modes = [
      { id: 'wasm', label: msg.engine.browser },
      { id: 'native', label: msg.engine.chooseFile },
    ] as const;
    return [
      h('button.gs-icon-btn.gs-engine-toggle', {
        class: { active: engineStatus === 'ready' },
        attrs: { type: 'button', title: msg.engine.title, 'aria-label': msg.engine.title, 'aria-expanded': String(engineSettingsOpen) },
        on: { click: () => { engineSettingsOpen = !engineSettingsOpen; render(); } },
      }, [h('svg.gs-toolbar-icon', { attrs: { viewBox: '0 0 24 24', 'aria-hidden': 'true' } }, [
        h('path', { attrs: { 'stroke-linejoin': 'round', d: 'M9.5 3h5l.8 2.5 2.4 1.4 2.6-.5 2.5 4.3-1.8 2v2.6l1.8 2-2.5 4.3-2.6-.5-2.4 1.4-.8 2.5h-5l-.8-2.5-2.4-1.4-2.6.5-2.5-4.3 1.8-2v-2.6l-1.8-2 2.5-4.3 2.6.5 2.4-1.4z', transform: 'translate(2 0) scale(.83)' } }),
        h('circle', { attrs: { cx: 12, cy: 11.6, r: 3 } }),
      ])]),
      ...(engineSettingsOpen ? [h('div.gs-engine-settings', { attrs: { role: 'group', 'aria-label': msg.engine.choose } }, [
        ...modes.map(({ id, label }) => h('button.gs-btn.small', {
          class: { active: engine?.mode === id && engineStatus === 'ready' },
          attrs: { type: 'button', disabled: Boolean(guessRun), 'aria-pressed': String(engine?.mode === id && engineStatus === 'ready') },
          on: { click: () => { void loadEngine(id); } },
        }, label)),
        engine?.mode === 'native' && engineStatus === 'loading' ? h('small.gs-muted', msg.engine.pickInDialog) : null,
        engineStatus ? h('small', {
          attrs: { role: 'status' },
          class: { 'gs-muted': engineStatus !== 'error' },
        }, engineStatus === 'loading' ? (engine?.mode === 'wasm' ? msg.engine.loadingWasm : msg.engine.loading) : engineStatus === 'ready' ? msg.engine.inUse(engine?.label ?? msg.engine.title) : engineError) : null,
        h('label.gs-engine-time', [
          h('span', msg.engine.moveTime(engineMoveMs)),
          h('input', {
            attrs: { type: 'range', min: String(ENGINE_MOVE_MS_MIN), max: String(ENGINE_MOVE_MS_MAX), step: String(ENGINE_MOVE_MS_STEP), disabled: Boolean(guessRun) },
            props: { value: String(engineMoveMs) },
            on: { input: (event: Event) => { engineMoveMs = saveEngineMoveMs(Number((event.target as HTMLInputElement).value)); render(); } },
          }),
        ]),
        h('label.gs-board-moves', [
          h('input', {
            attrs: { type: 'checkbox' },
            props: { checked: showBoardMoves },
            on: { change: (event: Event) => { showBoardMoves = saveShowBoardMoves((event.target as HTMLInputElement).checked); render(); } },
          }),
          h('span', msg.engine.showBoardMoves),
        ]),
        renderSymbolLimits(),
        engine ? h('button.gs-btn.small', { attrs: { type: 'button', disabled: Boolean(guessRun) }, on: { click: unloadEngine } }, msg.engine.unload) : null,
      ])] : []),
    ];
  }

  function renderSymbolLimits(): VNode {
    const fields: { key: keyof SymbolLimits; label: string }[] = [
      { key: 'equal', label: msg.engine.limitEqual },
      { key: 'slight', label: msg.engine.limitSlight },
      { key: 'clear', label: msg.engine.limitClear },
    ];
    return h('fieldset.gs-symbol-limits', [
      h('legend', msg.engine.symbolLimits),
      ...fields.map(({ key, label }) => h('label', [
        h('span', label),
        h('input', {
          attrs: { type: 'number', min: '0.05', max: '20', step: '0.05', 'aria-invalid': String(symbolLimitsError) },
          props: { value: (symbolLimits[key] / 100).toFixed(2) },
          on: {
            change: (event: Event) => {
              const next = { ...symbolLimits, [key]: Math.round(Number((event.target as HTMLInputElement).value) * 100) };
              symbolLimitsError = !saveSymbolLimits(next);
              if (!symbolLimitsError) symbolLimits = next;
              render();
            },
          },
        }),
      ])),
      symbolLimitsError ? h('small', { attrs: { role: 'alert' } }, msg.engine.limitsInvalid) : null,
      h('button.gs-btn.small', {
        attrs: { type: 'button' },
        on: { click: () => { symbolLimits = resetSymbolLimits(); symbolLimitsError = false; render(); } },
      }, msg.engine.limitsRestore),
    ]);
  }

  async function analyzeVariants(): Promise<void> {
    const game = currentGame();
    if (analysisRun || engineStatus === 'loading') return;
    analysisMissing = missingEvaluations(game, state.session);
    analysisDone = false;
    analysisError = '';
    if (analysisMissing.length) {
      render();
      return;
    }
    const run = { controller: new AbortController(), completed: 0, total: 0 };
    analysisRun = run;
    const temporaryEngine = engineStatus === 'ready' && engine ? undefined : new WasmEngineAdapter();
    const evaluator = temporaryEngine ?? engine!;
    render();
    try {
      const result = await analyzeVariantLines(game, state.session, evaluator, symbolLimits, engineMoveMs, run.controller.signal,
        (completed, total) => { run.completed = completed; run.total = total; render(); });
      if (!run.controller.signal.aborted) {
        state.session.variantAnalysis = result;
        analysisDone = true;
        persist();
      }
    } catch (error) {
      if (!run.controller.signal.aborted) analysisError = error instanceof Error ? error.message : msg.guess.failed;
    } finally {
      temporaryEngine?.dispose();
      analysisRun = undefined;
      render();
    }
  }

  function renderVariantAnalysis(): VNode | null {
    const game = currentGame();
    if (state.currentPly < game.positions.length - 1 || !plysWithLines(game, state.session).length) return null;
    const label = (ply: number) => {
      const pos = game.positions[ply];
      const moveNumber = pos.moveNumber + (ply > 0 && pos.turnAfter === 'white' ? 1 : 0);
      return msg.analysis.positionLabel(moveNumber, pos.turnAfter === 'white' ? msg.sides.white : msg.sides.black);
    };
    return h('div.gs-guess-status.gs-variant-analysis', [
      analysisRun
        ? h('span', { attrs: { role: 'status' } }, msg.analysis.progress(analysisRun.completed, analysisRun.total))
        : h('button.gs-btn.small.primary', {
          attrs: { type: 'button', disabled: engineStatus === 'loading' },
          on: { click: () => { void analyzeVariants(); } },
        }, msg.analysis.button),
      analysisRun ? h('button.gs-btn.small', { attrs: { type: 'button' }, on: { click: () => { analysisRun?.controller.abort(); } } }, msg.guess.cancel) : null,
      analysisError ? h('span', { attrs: { role: 'alert' } }, analysisError) : null,
      analysisMissing.length ? h('div', { attrs: { role: 'alert' } }, [
        h('p', msg.analysis.missingTitle),
        h('ul', analysisMissing.map(({ ply, line }) => h('li', { key: line.id }, [
          `${label(ply)}: ${line.tokens.map(tokenToRawString).join(' ')}`,
        ]))),
      ]) : analysisDone ? h('p', { attrs: { role: 'status' } }, msg.analysis.done) : null,
    ]);
  }

  function renderLineFeedback(ply: number, line: CandidateLine): VNode[] {
    const analysis = currentAnalysis(state.session, ply);
    const feedback = analysis?.lines.find((item) => item.lineId === line.id);
    if (!analysis || !feedback) return [];
    return feedbackNotes({ ...analysis, lines: [feedback], better: [] }, false).map((text) => h('span.gs-savorchess-comment', { key: `${line.id}-fb` }, [' ', text]));
  }

  function renderGuessStatus(): VNode | null {
    const analysis = renderVariantAnalysis();
    const score = renderGuessScore();
    if (!analysis) return score;
    return h('div', [score, analysis]);
  }

  function renderGuessScore(): VNode | null {
    const game = currentGame();
    if (state.currentPly < game.positions.length - 1) return null;

    if (!guessChoices(game, state.session.entries).length) return null;
    const run = guessRun;
    const report = state.session.guessReport;
    if (run) return h('div.gs-guess-status', [
      h('span', { attrs: { role: 'status' } }, run.controller.signal.aborted
        ? msg.guess.cancelling : msg.guess.progress(run.completed, run.total)),
      h('button.gs-btn.small', {
        attrs: { type: 'button', disabled: run.controller.signal.aborted },
        on: { click: () => { run.controller.abort(); render(); } },
      }, msg.guess.cancel),
    ]);
    if (!report) return h('div.gs-guess-status', [
      h('button.gs-btn.small.primary', {
        attrs: { type: 'button', disabled: engineStatus === 'loading' },
        on: { click: () => { void settleGuessGame(); } },
      }, msg.guess.score),
      guessError ? h('span', { attrs: { role: 'alert' } }, guessError) : null,
    ]);

    const relative = report.masterPoints ? formatPercent(report.points / report.masterPoints) : undefined;
    const pointsByCategory = new Map<keyof typeof report.counts, number>();
    for (const { category, points } of report.moves) {
      pointsByCategory.set(category, (pointsByCategory.get(category) ?? 0) + points);
    }
    const referenceRow = (label: string, value: string | number): VNode => h('tr', [
      h('th', { attrs: { scope: 'row', colspan: 2 } }, label),
      h('td', String(value)),
    ]);
    return h('div.gs-guess-status.gs-guess-report', [h('div.gs-guess-report-box', [
      h('div.gs-guess-report-head', [
        h('strong', msg.guess.reportSummary(report.points, report.masterPoints, relative ?? msg.guess.nothingToScore)),
        h('button.gs-btn.small', {
          attrs: { type: 'button', 'aria-expanded': String(guessReportOpen) },
          on: { click: () => { guessReportOpen = !guessReportOpen; render(); } },
        }, guessReportOpen ? msg.guess.collapse : msg.guess.expand),
      ]),
      ...(guessReportOpen ? [h('div.gs-guess-report-body', [
      h('table.gs-guess-score-table', { attrs: { 'aria-label': msg.guess.table } }, [
        h('thead', [h('tr', [
          h('th', { attrs: { scope: 'col' } }, msg.guess.category),
          h('th', { attrs: { scope: 'col' } }, msg.guess.moveCount),
          h('th', { attrs: { scope: 'col' } }, msg.guess.points),
        ])]),
        h('tbody', Object.entries(GUESS_CATEGORIES).map(([key, { label, mark }]) => {
          const category = key as keyof typeof report.counts;
          if (category === 'illegal' && report.counts.illegal === 0) return null;
          return h('tr', { key: category }, [
            h('th', { attrs: { scope: 'row' } }, mark ? [h('strong.gs-guess-mark', `${mark} `), label] : label),
            h('td', String(report.counts[category])),
            h('td', String(pointsByCategory.get(category) ?? 0)),
          ]);
        })),
        h('tfoot', [
          h('tr.gs-guess-total', [
            h('th', { attrs: { scope: 'row' } }, msg.guess.total),
            h('td', String(report.moves.length)),
            h('td', String(report.points)),
          ]),
          referenceRow(msg.guess.reference, report.masterPoints),
          referenceRow(msg.guess.performance, relative ?? msg.guess.nothingToScore),
          report.engineName ? referenceRow(msg.guess.engineUsed, report.engineName) : null,
        ]),
      ]),
      h('details', [
        h('summary', msg.guess.moveByMove),
        h('ol.gs-guess-moves', report.moves.map((move) => {
          const pos = game.positions[move.ply + 1];
          const { label, mark } = GUESS_CATEGORIES[move.category];
          const number = pos ? `${pos.moveNumber}${pos.turnAfter === 'black' ? '.' : '…'}` : '';
          return h('li', { key: move.ply }, [
            `${number} ${move.chosen} `, mark ? h('strong.gs-guess-mark', mark) : null,
            h('span.gs-muted', msg.guess.moveSummary(move.master, label, move.points)),
            move.blindSpot && move.category === 'illegal' ? h('small', describeBlindSpot(move.blindSpot)) : null,
          ]);
        })),
      ]),
    ])] : [])])]);
  }

  function renderRightColumn(): VNode {
    const view = editorView();
    const guessTheMove = view === 'guess_the_move';
    const sorcerer = view === 'sorcerer';
    const originalPgn = view === 'original_pgn';
    return h('section.gs-right-pane', [
      h('div.gs-editor-card', [
        h('div.gs-editor-head', [
          h('div.gs-editor-tools', { attrs: { role: 'group', 'aria-label': msg.views.group } }, [
            h('button.gs-icon-btn.gs-sorcerer-toggle', {
              class: { active: sorcerer },
              attrs: {
                type: 'button', title: msg.views.sorcerer,
                'aria-label': msg.views.sorcerer, 'aria-pressed': String(sorcerer),
              },
              on: { click: () => selectEditorView('sorcerer') },
            }, msg.views.sorcerer),
            h('button.gs-icon-btn.gs-target-toggle', {
              class: { active: guessTheMove },
              attrs: {
                type: 'button',
                title: msg.views.guessTheMove,
                'aria-label': msg.views.guessTheMove,
                'aria-pressed': String(guessTheMove),
              },
              on: { click: () => selectEditorView('guess_the_move') },
            }, msg.views.guessTheMove),
            h('button.gs-icon-btn.gs-original-pgn-toggle', {
              class: { active: originalPgn },
              attrs: { type: 'button', title: msg.pgn.openNotation, 'aria-label': 'PGN', 'aria-pressed': String(originalPgn) },
              on: { click: () => selectEditorView('original_pgn') },
            }, 'PGN'),
          ]),
          ...renderEngineSettings(),
        ]),
        sorcerer ? renderSorcererControls() : null,
        pgnMoveError ? h('p.gs-pgn-move-error', { attrs: { role: 'status' } }, pgnMoveError) : null,
        inSorcererPhase('reflection') ? null : inSorcererPhase('memory_replay') ? renderMemoryReplay() : renderMoveTable(),
        guessTheMove ? renderGuessStatus() : null,
      ]),
      renderExplorer(),
    ]);
  }

  /** Loads the masters data for the position on the board; quick moves through the game wait 250 ms. */
  function ensureExplorer(fen: string): void {
    if (explorer?.fen === fen) return;
    explorerRequest?.abort();
    window.clearTimeout(explorerTimer);
    explorer = { fen };
    const request = new AbortController();
    explorerRequest = request;
    explorerTimer = window.setTimeout(() => {
      fetchMasters(fen, request.signal).then((result) => {
        if (explorerRequest === request) { explorer = { fen, result }; render(); }
      }, (error: unknown) => {
        if (request.signal.aborted || explorerRequest !== request) return;
        explorer = { fen, failure: error === 'rate-limited' ? 'rate-limited' : 'unavailable' };
        render();
      });
    }, 250);
  }

  function playExplorerMove(san: string): void {
    const move = pgnEditor?.moveFromSan(san);
    if (move) playPgnMove(move);
  }

  function toggleExplorer(): void {
    explorerOpen = !explorerOpen;
    try { localStorage.setItem('savorchess.explorer', explorerOpen ? 'on' : 'off'); } catch { /* The choice still applies until the page closes. */ }
    if (!explorerOpen) { explorerRequest?.abort(); window.clearTimeout(explorerTimer); explorer = undefined; }
    render();
  }

  function renderExplorer(): VNode | null {
    if (!pgnEditor || editorView() !== 'original_pgn') return null;
    const text = msg.explorer;
    const toggle = h('div.gs-explorer-tools', [
      h('button.gs-icon-btn.gs-explorer-toggle', {
        class: { active: explorerOpen },
        attrs: { type: 'button', title: text.toggle, 'aria-label': text.toggle, 'aria-pressed': String(explorerOpen) },
        on: { click: toggleExplorer },
      }, [h('svg.gs-toolbar-icon', { attrs: { viewBox: '0 0 24 24', 'aria-hidden': 'true' } }, [
        h('path', { attrs: { 'stroke-linejoin': 'round', d: 'M12 6.5C10 5 7 4.5 3.5 5v13c3.5-.5 6.5 0 8.5 1.5 2-1.5 5-2 8.5-1.5V5C17 4.5 14 5 12 6.5ZM12 6.5v13' } }),
      ])]),
    ]);
    if (!explorerOpen) return h('div.gs-explorer-wrap', [toggle]);
    const fen = pgnEditor.fen;
    ensureExplorer(fen);
    const data = explorer?.fen === fen ? explorer : undefined;
    const result = data?.result;
    const number = (value: number) => value.toLocaleString(msg.locale);
    const bar = (entry: { white: number; draws: number; black: number }) => {
      const shares = resultShares(entry);
      return h('span.gs-explorer-bar', { attrs: { title: `${shares[0]}% / ${shares[1]}% / ${shares[2]}%` } },
        (['white', 'draws', 'black'] as const).map((kind, i) => h(`span.${kind}`, { style: { width: `${shares[i]}%` } }, shares[i] >= 12 ? `${shares[i]}%` : '')));
    };
    let body: Array<VNode | null>;
    if (data?.failure) {
      body = [h('p.gs-explorer-status', { attrs: { role: 'status' } }, data.failure === 'rate-limited' ? text.rateLimited : text.unavailable)];
    } else if (!result) {
      body = [h('p.gs-explorer-status', { attrs: { role: 'status' } }, text.loading)];
    } else if (!result.moves.length && !totalGames(result)) {
      body = [h('p.gs-explorer-status', { attrs: { role: 'status' } }, text.noGames)];
    } else {
      body = [
        h('table.gs-explorer-moves', [
          h('thead', h('tr', [h('th', text.move), h('th.num', text.games), h('th', text.results)])),
          h('tbody', [
            ...result.moves.map((move) => h('tr.gs-explorer-move', {
              key: move.san,
              attrs: { tabindex: '0', role: 'button', 'aria-label': `${move.san}, ${number(totalGames(move))} ${text.games}` },
              on: {
                click: () => playExplorerMove(move.san),
                keydown: (event: KeyboardEvent) => {
                  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); playExplorerMove(move.san); }
                },
              },
            }, [h('td.san', move.san), h('td.num', number(totalGames(move))), h('td', bar(move))])),
            h('tr.gs-explorer-total', [h('td.san', 'Σ'), h('td.num', number(totalGames(result))), h('td', bar(result))]),
          ]),
        ]),
        result.topGames.length ? h('div.gs-explorer-games', [
          h('h3', text.topGames),
          h('table', h('tbody', result.topGames.map((game) => h('tr', { key: game.id }, [
            h('td.names', h('a', { attrs: { href: lichessGameUrl(game.id), target: '_blank', rel: 'noopener noreferrer' } }, [
              h('span', `${game.white.name}${game.white.rating ? ` (${game.white.rating})` : ''}`),
              h('span.vs', ' – '),
              h('span', `${game.black.name}${game.black.rating ? ` (${game.black.rating})` : ''}`),
            ])),
            h('td.result', game.winner === 'white' ? '1-0' : game.winner === 'black' ? '0-1' : '½-½'),
            h('td.year', game.year ? String(game.year) : ''),
          ])))),
        ]) : null,
      ];
    }
    return h('div.gs-explorer-wrap', [toggle, h('section.gs-explorer', { attrs: { 'aria-label': text.title } }, [
      h('div.gs-explorer-head', [
        h('strong', text.title),
        result?.opening ? h('span.gs-explorer-opening', `${result.opening.eco} ${result.opening.name}`) : null,
      ]),
      ...body,
    ])]);
  }

  function renderGameAnnotations(): VNode {
    const editor = pgnEditor;
    const before = state.annotationTab === 'before';
    const tabs = [
      { id: 'before', label: msg.notes.initialTab },
      { id: 'after', label: msg.notes.finalTab },
    ] as const;
    const studyField = before ? 'gameNoteBefore' : 'gameNoteAfter';
    const pgnField = before ? 'initialComment' : 'finalComment';
    return h('div.gs-game-annotations', [
      h('div.gs-game-list-panel.gs-annotation-panel', [
        h('div.gs-tabs', tabs.map(({ id, label }) => h('button.gs-btn.small', {
          class: { active: state.annotationTab === id },
          attrs: { type: 'button' },
          on: { click: () => { state.annotationTab = id; render(); } },
        }, label))),
        h('textarea.gs-textarea.gs-sidebar-note', {
          props: {
            placeholder: before ? msg.notes.initialPlaceholder : msg.notes.finalPlaceholder,
            value: state.session[studyField],
          },
          on: { input: (event: Event) => {
            const value = (event.target as HTMLTextAreaElement).value;
            state.session[studyField] = value;
            if (editor) editor[pgnField] = value;
            persist();
            if (editor) render();
          } },
        }),
      ]),
    ]);
  }

  function render(): void {
    const nextVnode = h('div.gs-shell.gs-layout-1', [
      h('aside.gs-study-sidebar', [
        renderChapterSelector(),
        state.currentGameId ? renderGameAnnotations() : null,
      ]),
      state.currentGameId ? h('div.gs-board-column', [
        renderLeftBoardPane(),
        inSorcererPhase('reflection') || inSorcererPhase('memory_replay') ? null : pgnEditor ? (pgnEditor.path.length ? renderPgnComments(pgnEditor) : null) : h('div.gs-position-note-compact', [
          h('textarea.gs-textarea', {
            props: { placeholder: msg.notes.positionPlaceholder, value: state.session.notebookNotes[state.currentPly] || '' },
            on: { input: (e: Event) => { state.session.notebookNotes[state.currentPly] = (e.target as HTMLTextAreaElement).value; persist(); } },
          }),
        ]),
      ]) : null,
      state.currentGameId ? renderRightColumn() : null,
      pgnPopup ? renderPgnPopup(pgnPopup) : null,
    ]);
    vnode = patch(vnode, nextVnode);
  }

  // Existing notices would otherwise stay in the previous language.
  onLanguageChange(() => {
    chapterFileNotice = '';
    state.pgnImportNotice = '';
    state.pgnError = null;
    pgnMoveError = '';
    guessError = '';
    if (engineStatus === 'error') unloadEngine();
    else render();
  });

  if (!isPortalWorkspace()) persistCatalog();
  if (state.currentGameId && state.session.method === 'sorcerer') restoreSorcererPhase();
  if (filePickers.showDirectoryPicker || filePickers.showSaveFilePicker) {
    void loadLocations().then(({ folder, files }) => {
      defaultFolder ??= folder;
      files.forEach((file, id) => {
        if (findChapter(id) && !chapterFiles.has(id)) chapterFiles.set(id, file);
      });
      render();
    }).catch(() => {});
  }
  render();
}
