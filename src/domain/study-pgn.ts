import { makeFen } from 'chessops/fen';
import { isChildNode, makePgn, parsePgn, startingPosition, type Game, type Node, type PgnNodeData } from 'chessops/pgn';
import { formatPercent, msg } from '../i18n/index';
import { describeBlindSpot, formatRawLine, tokenToRawString } from './blind-calc';
import { GUESS_CATEGORIES, type GuessReport } from './guess-the-move';
import { evaluationCodes } from './pgn-symbols';
import { currentAnalysis, feedbackNotes } from './variant-analysis';
import { EVAL_SYMBOLS, type CandidateLine, type ParsedGame, type PliedPosition, type StudySession } from './types';

const LEGACY_STUDY_TAG = '[%gamesavor-study 1 ';
const STUDY_FOOTER = '%GameSavor Study 2';
const ANALYSIS_SECTION = '%GameSavor Sorcerer Analysis';
const ORIGINAL_SECTION = '%GameSavor Original PGN';
const FOOTER_END = '%GameSavor End';
const FOOTER_PATTERN = new RegExp(
  `^${STUDY_FOOTER}\\r?\\n(?:(?:%[ +][^\\r\\n]*|${ANALYSIS_SECTION}|${ORIGINAL_SECTION})\\r?\\n)+${FOOTER_END}(?=\\r?$)`,
  'gm',
);
const TEXT_TAG = '[%gamesavor-text]';
const FINAL_NOTE_TAG = '[%gamesavor-pgn-final]';
export const PENCIL_TAGS = { green: '[%gamesavor-pencil]', red: '[%gamesavor-pencil-red]' } as const;
export type PencilMark = keyof typeof PENCIL_TAGS;

type GameNotes = Pick<StudySession, 'gameNoteBefore' | 'gameNoteAfter'>;
type StudyPgnData = Omit<StudySession, 'gameId'> & { sharedGameNotes?: true };
type CommentFields = Pick<PgnNodeData, 'comments' | 'startingComments'>;

export function* splitPgnStudySections(pgn: string): Iterable<{ moves: string; footer?: string }> {
  let offset = 0;
  for (const footer of pgn.matchAll(FOOTER_PATTERN)) {
    yield { moves: pgn.slice(offset, footer.index), footer: footer[0] };
    offset = footer.index + footer[0].length;
  }
  yield { moves: pgn.slice(offset) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRawMove(value: unknown): boolean {
  return isRecord(value) && (
    (value.kind === 'coord' && typeof value.from === 'string' && typeof value.to === 'string') ||
    (value.kind === 'san' && typeof value.text === 'string')
  );
}

function isLine(value: unknown): value is CandidateLine {
  return isRecord(value) && typeof value.id === 'string' && typeof value.note === 'string' &&
    (value.evalSymbol === undefined || EVAL_SYMBOLS.some(({ symbol }) => symbol === value.evalSymbol)) &&
    (value.branchOffset === undefined || (Number.isSafeInteger(value.branchOffset) && Number(value.branchOffset) >= 0)) &&
    Array.isArray(value.tokens) && value.tokens.every(isRawMove) &&
    (value.variations === undefined || (Array.isArray(value.variations) && value.variations.every(isLine)));
}

function isPlyMap(value: unknown, isValue: (item: unknown) => boolean): boolean {
  return isRecord(value) && Object.entries(value).every(([ply, item]) => /^\d+$/.test(ply) && isValue(item));
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNonNegativeInteger(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isGuessReport(value: unknown): value is GuessReport {
  if (!isRecord(value) || !isRecord(value.counts)) return false;
  const counts = value.counts;
  return Number.isSafeInteger(value.points) && isNonNegativeInteger(value.masterPoints) &&
    (value.engineName === undefined || isString(value.engineName)) &&
    Object.keys(GUESS_CATEGORIES).every((key) => isNonNegativeInteger(counts[key])) &&
    Array.isArray(value.moves) && value.moves.every((move) => isRecord(move) &&
      isNonNegativeInteger(move.ply) && isString(move.master) && isString(move.chosen) &&
      isString(move.category) && Object.hasOwn(GUESS_CATEGORIES, move.category) &&
      Number.isSafeInteger(move.points) && (move.blindSpot === undefined || (isRecord(move.blindSpot) && isString(move.blindSpot.type) && isString(move.blindSpot.rawToken))));
}

function isStudyData(value: unknown): value is StudyPgnData {
  if (!isRecord(value) || !isRecord(value.sorcerer)) return false;
  const { sorcerer } = value;
  return (value.method === 'guess_the_move' || value.method === 'sorcerer') &&
    (value.guessReport === undefined || isGuessReport(value.guessReport)) &&
    (value.resumePly === undefined || isNonNegativeInteger(value.resumePly)) &&
    (value.orientation === undefined || value.orientation === 'white' || value.orientation === 'black') &&
    [value.gameNoteBefore, value.gameNoteAfter, value.oneSentenceSummary, value.updatedAt, sorcerer.reflectionText].every(isString) &&
    isPlyMap(value.notebookNotes, isString) &&
    (value.variantAnalysis === undefined || isPlyMap(value.variantAnalysis, (item) => isRecord(item) && isString(item.signature) &&
      Array.isArray(item.lines) && Array.isArray(item.better))) &&
    isPlyMap(value.entries, (entry) => isRecord(entry) && Number.isSafeInteger(entry.ply) &&
      typeof entry.freeNote === 'string' && typeof entry.evaluated === 'boolean' &&
      (entry.guessMove === undefined || isRawMove(entry.guessMove)) &&
      Array.isArray(entry.lines) && entry.lines.every(isLine)) &&
    ['first_pass', 'memory_replay', 'reflection', 'second_pass'].some((phase) => phase === sorcerer.phase) &&
    (sorcerer.memoryReplay === undefined || (Array.isArray(sorcerer.memoryReplay) &&
      sorcerer.memoryReplay.every((correct) => typeof correct === 'boolean'))) &&
    (sorcerer.firstPass === undefined || (isRecord(sorcerer.firstPass) &&
      isNonNegativeInteger(sorcerer.firstPass.ply) && isNonNegativeInteger(sorcerer.firstPass.revealedPly))) &&
    (sorcerer.secondPassPgn === undefined || typeof sorcerer.secondPassPgn === 'string') &&
    (sorcerer.secondPassPath === undefined || (Array.isArray(sorcerer.secondPassPath) && sorcerer.secondPassPath.every(isNonNegativeInteger))) &&
    Array.isArray(sorcerer.markedPlies) && sorcerer.markedPlies.every(Number.isSafeInteger) &&
    isPlyMap(sorcerer.notesByPly, isString) &&
    isPlyMap(sorcerer.improvementsByPly, (lines) => Array.isArray(lines) && lines.every(isLine));
}

export function readStudyPgn(pgn: string): Omit<StudySession, 'gameId'> | undefined {
  const games = parsePgn(pgn);
  const game = games[0];
  if (games.length === 1) {
    const study = readStudyFooter(pgn);
    if (study) return study;
  }

  const comment = game?.comments?.map((text) => text.trim()).find((text) => text.startsWith(LEGACY_STUDY_TAG));
  if (!game || !comment?.endsWith(']')) return;
  try {
    const bytes = Uint8Array.from(atob(comment.slice(LEGACY_STUDY_TAG.length, -1).replace(/\s/g, '')), (byte) => byte.charCodeAt(0));
    const study: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (isStudyData(study)) {
      const { sharedGameNotes, ...data } = study;
      return sharedGameNotes === true ? data : { ...data, ...mergeGameNotes(data, gameNotes(game)) };
    }
  } catch {
    // An external comment may contain incomplete metadata or use another format.
  }
}

function readFooterSection(lines: string[]): string | undefined {
  const text: string[] = [];
  for (const line of lines) {
    if (line.startsWith('% ')) text.push(line.slice(2));
    else if (line.startsWith('%+') && text.length) text[text.length - 1] += line.slice(2);
    else return;
  }
  return text.join('\n');
}

function readStudyFooter(pgn: string): Omit<StudySession, 'gameId'> | undefined {
  const lines = pgn.trimEnd().split(/\r?\n/);
  const start = lines.lastIndexOf(STUDY_FOOTER);
  if (start < 0 || lines.at(-1) !== FOOTER_END) return;

  const analysis = lines.indexOf(ANALYSIS_SECTION, start + 1);
  const json = readFooterSection(lines.slice(start + 1, analysis < 0 ? -1 : analysis));
  if (!json) return;
  try {
    const study: unknown = JSON.parse(json);
    if (!isStudyData(study)) return;
    if (analysis >= 0) {
      const original = lines.indexOf(ORIGINAL_SECTION, analysis + 1);
      const secondPassPgn = readFooterSection(lines.slice(analysis + 1, original < 0 ? -1 : original));
      if (secondPassPgn === undefined) return;
      study.sorcerer.secondPassPgn = secondPassPgn;
    }
    const { sharedGameNotes: _, ...data } = study;
    return data;
  } catch {
    // The footer may have been truncated when the game was copied.
  }
}

function writeFooterSection(text: string): string[] {
  // PGN readers skip lines beginning with %. A %+ line continues the previous content line.
  return text.split(/\r?\n/).flatMap((line) => (line.match(/[\s\S]{1,76}/gu) ?? [''])
    .map((part, index) => `${index ? '%+' : '% '}${part}`));
}

export function readOriginalPgn(pgn: string): string | undefined {
  const lines = pgn.trimEnd().split(/\r?\n/);
  const start = lines.lastIndexOf(STUDY_FOOTER);
  const original = lines.lastIndexOf(ORIGINAL_SECTION);
  if (start < 0 || original <= start || lines.at(-1) !== FOOTER_END) return;
  return readFooterSection(lines.slice(original + 1, -1));
}

function writeStudyFooter(session: StudySession, original?: string): string {
  const { secondPassPgn, ...sorcerer } = session.sorcerer;
  const study = JSON.stringify({ ...session, gameId: undefined, sorcerer }, null, 2);
  return [
    STUDY_FOOTER,
    ...writeFooterSection(study),
    ...(secondPassPgn === undefined ? [] : [ANALYSIS_SECTION, ...writeFooterSection(secondPassPgn)]),
    ...(original === undefined ? [] : [ORIGINAL_SECTION, ...writeFooterSection(original.trimEnd())]),
    FOOTER_END,
  ].join('\n');
}

export function isStudyComment(comment: string): boolean {
  const text = comment.trimStart();
  return text.startsWith(LEGACY_STUDY_TAG) || text.startsWith(TEXT_TAG);
}

// Some editors keep readable comments and discard PGN extension lines.
export function preservePortableComments(game: Game<PgnNodeData>): void {
  if (game.comments?.some((comment) => comment.trimStart().startsWith(LEGACY_STUDY_TAG))) return;
  const asText = (comment: string) => comment.trimStart().startsWith(TEXT_TAG)
    ? comment.trimStart().slice(TEXT_TAG.length).trim() : comment;
  game.comments = game.comments?.map(asText);
  const pending = [...game.moves.children];
  while (pending.length) {
    const node = pending.pop()!;
    node.data.comments = node.data.comments?.map(asText);
    node.data.startingComments = node.data.startingComments?.map(asText);
    pending.push(...node.children);
  }
}

export function isPencilComment(comment: string): boolean {
  const tag = comment.trim();
  return tag === PENCIL_TAGS.green || tag === PENCIL_TAGS.red;
}

function isFinalNote(comment: string): boolean {
  return comment.trimStart().startsWith(FINAL_NOTE_TAG);
}

export function nativeComment(comments?: string[]): string {
  return (comments ?? []).filter((text) => !isStudyComment(text) && !isFinalNote(text) && !isPencilComment(text))
    .map((text) => text.trim()).filter(Boolean).join('\n\n');
}

export function replaceNativeComment(owner: CommentFields, field: keyof CommentFields, text: string): void {
  const otherComments = (owner[field] ?? []).filter((comment) =>
    isStudyComment(comment) || isFinalNote(comment) || isPencilComment(comment));
  owner[field] = text.trim() ? [...otherComments, text.replaceAll('}', '｝')] : otherComments;
}

export function finalCommentOwner(game: Game<PgnNodeData>): CommentFields {
  const end = game.moves.end();
  return isChildNode(end) ? end.data : game;
}

export function finalNote(comments?: string[]): string {
  const text = comments?.find(isFinalNote);
  return text?.trimStart().slice(FINAL_NOTE_TAG.length).trim() ?? '';
}

export function withFinalNote(comments: string[] | undefined, text: string): string[] {
  const otherComments = (comments ?? []).filter((comment) => !isFinalNote(comment));
  return text.trim() ? [...otherComments, `${FINAL_NOTE_TAG}\n${text.replaceAll('}', '｝')}`] : otherComments;
}

function gameNotes(game?: Game<PgnNodeData>): GameNotes {
  return {
    gameNoteBefore: nativeComment(game?.comments),
    gameNoteAfter: game ? finalNote(finalCommentOwner(game).comments) : '',
  };
}

export function readPgnGameNotes(pgn: string): GameNotes {
  return gameNotes(parsePgn(pgn)[0]);
}

export function mergeGameNotes(study: GameNotes, pgn: GameNotes): GameNotes {
  function merge(original: string, saved: string): string {
    if (!original.trim()) return saved;
    if (!saved.trim() || original.trim() === saved.trim()) return original;
    return `${original.trimEnd()}\n\n${saved.trimStart()}`;
  }

  return {
    gameNoteBefore: merge(pgn.gameNoteBefore, study.gameNoteBefore),
    gameNoteAfter: merge(pgn.gameNoteAfter, study.gameNoteAfter),
  };
}

function comparableText(text: string): string {
  return text.replaceAll('}', '｝').replace(/\s+/g, ' ').trim();
}

function notesAsComment(notes: string[]): string[] {
  return notes.length ? [`${TEXT_TAG}\n${notes.join('\n\n').replaceAll('}', '｝')}`] : [];
}

function describeLines(lines: CandidateLine[], pos: PliedPosition, indent = ''): string[] {
  const moveNumber = pos.moveNumber + (pos.ply > 0 && pos.turnAfter === 'white' ? 1 : 0);
  return lines.flatMap((line) => {
    const moves = formatRawLine(line.tokens, moveNumber, pos.turnAfter);
    const text = [moves, line.evalSymbol, line.note].filter(Boolean).join(' ');
    return [
      ...(text ? [`${indent}• ${text}`] : []),
      ...describeLines(line.variations ?? [], pos, `${indent}  `),
    ];
  });
}

export function positionNotes(session: StudySession, pos: PliedPosition): string[] {
  const { ply } = pos;
  const entry = session.entries[ply];
  const variants = describeLines(entry?.lines ?? [], pos);
  const improvements = describeLines(session.sorcerer.improvementsByPly[ply] ?? [], pos);
  return [
    session.notebookNotes[ply],
    entry?.freeNote,
    entry?.score && `${entry.score.verdict} · ${entry.score.points}/${entry.score.maxPoints} pts`,
    ...(Array.isArray(entry?.score?.lineResults) ? entry.score.lineResults.flatMap((result) =>
      result?.blindSpot ? [`${result.blindSpot.rawToken} · ${describeBlindSpot(result.blindSpot)}`] : []) : []),
    entry?.guessMove ? msg.pgnNotes.guessSuggestion(tokenToRawString(entry.guessMove)) : '',
    variants.length ? `${msg.pgnNotes.calculatedVariations}\n${variants.join('\n')}` : '',
    ...feedbackNotes(currentAnalysis(session, ply) ?? { signature: '', lines: [], better: [] }),
    session.sorcerer.markedPlies.includes(ply) ? msg.pgnNotes.pencilMark : '',
    session.sorcerer.notesByPly[ply],
    improvements.length ? `${msg.pgnNotes.sorcererVariations}\n${improvements.join('\n')}` : '',
  ].filter((note): note is string => Boolean(note?.trim()));
}

function reportSummary(report: GuessReport): string {
  const rows = Object.entries(GUESS_CATEGORIES).map(([key, { label, mark }]) => {
    const category = key as keyof GuessReport['counts'];
    const points = report.moves.reduce((sum, move) => sum + (move.category === category ? move.points : 0), 0);
    return `${mark ? mark + ' ' : ''}${label} · ${msg.pgnNotes.moveCount(report.counts[category])} · ${points} pts`;
  });
  const relative = report.masterPoints ? formatPercent(report.points / report.masterPoints) : msg.guess.nothingToScore;
  return [
    msg.pgnNotes.reportTitle, ...rows,
    msg.pgnNotes.reportTotal(report.points, report.masterPoints, relative),
    report.engineName && `Engine: ${report.engineName}`,
  ].filter(Boolean).join('\n');
}

export function samePgnStart(first: Game<PgnNodeData>, second: Game<PgnNodeData>): boolean {
  const a = startingPosition(first.headers);
  const b = startingPosition(second.headers);
  return a.isOk && b.isOk && a.value.rules === b.value.rules &&
    makeFen(a.value.toSetup()) === makeFen(b.value.toSetup());
}

function mergeSorcererMoves(source: Node<PgnNodeData>, analysis: Node<PgnNodeData>): void {
  const pending = [{ source, analysis }];
  while (pending.length) {
    const { source, analysis } = pending.pop()!;
    for (const variation of analysis.children) {
      const move = source.children.find(({ data }) => data.san === variation.data.san);
      if (!move) {
        source.children.push(variation);
        continue;
      }
      for (const field of ['comments', 'startingComments'] as const) {
        const notes = variation.data[field]?.filter((note) => !isStudyComment(note) && !isFinalNote(note));
        if (notes?.length) move.data[field] = [...new Set([...(move.data[field] ?? []), ...notes])];
      }
      const nags = variation.data.nags;
      if (nags?.length) {
        const replacesEvaluation = nags.some((code) => evaluationCodes.has(code));
        const originalNags = (move.data.nags ?? []).filter((code) => !replacesEvaluation || !evaluationCodes.has(code));
        move.data.nags = [...new Set([...originalNags, ...nags])];
      }
      pending.push({ source: move, analysis: variation });
    }
  }
}

export function makeStudyPgn(game: ParsedGame, session: StudySession, chapterName?: string, studyName?: string): string {
  const source = parsePgn(game.pgn)[0];
  if (!source) throw new Error(msg.pgnNotes.unavailable);
  if (studyName) source.headers.set('StudyName', studyName);
  if (session.orientation || chapterName) source.headers.set('Orientation', session.orientation ?? game.orientation ?? 'white');
  if (chapterName) source.headers.set('ChapterName', chapterName);

  const mainline: Node<PgnNodeData>[] = [source.moves, ...source.moves.mainlineNodes()];

  const report = session.guessReport;
  const scored = new Map(report?.moves.map((move) => [move.ply, move]));

  mainline.forEach((node, ply) => {
    const pos = game.positions[ply];
    const notes = pos ? positionNotes(session, pos) : [];
    const move = scored.get(ply);
    if (move) {
      const { mark, label } = GUESS_CATEGORIES[move.category];
      notes.push([msg.pgnNotes.scoredMove(move.chosen, move.master),
        mark, label, `${move.points} pts`, move.blindSpot && describeBlindSpot(move.blindSpot)].filter(Boolean).join(' · '));
    }
    if (ply === mainline.length - 1) {
      if (report) notes.push(reportSummary(report));
      const { sorcerer } = session;
      if (session.method === 'sorcerer' || sorcerer.firstPass || sorcerer.secondPassPgn) {
        notes.push(msg.pgnNotes.sorcererStage(msg.pgnNotes.phases[sorcerer.phase]));
      }
      if (sorcerer.memoryReplay?.length) {
        const correct = sorcerer.memoryReplay.filter(Boolean).length;
        notes.push(msg.pgnNotes.memoryReplay(correct, sorcerer.memoryReplay.length));
      }
      if (session.sorcerer.reflectionText.trim()) notes.push(`${msg.pgnNotes.sorcererReflection}\n${session.sorcerer.reflectionText}`);
      if (session.oneSentenceSummary.trim()) notes.push(`${msg.pgnNotes.summary}\n${session.oneSentenceSummary}`);
    }
    const annotated = isChildNode(node) ? node.data : source;
    const comments = (annotated.comments ?? []).filter((comment) => !isStudyComment(comment));
    // Skip notes already present in a game comment. The initial note is written below.
    const written = new Set((ply ? comments : [session.gameNoteBefore, ...session.gameNoteBefore.split('\n\n')]).map(comparableText));
    annotated.comments = [...comments, ...notesAsComment(notes.filter((note) => !written.has(comparableText(note))))];
  });
  if (nativeComment(source.comments) !== session.gameNoteBefore.trim()) {
    replaceNativeComment(source, 'comments', session.gameNoteBefore);
  }
  const end = finalCommentOwner(source);
  end.comments = withFinalNote(end.comments, session.gameNoteAfter);
  const original = makePgn(source);
  const analysis = session.sorcerer.secondPassPgn && parsePgn(session.sorcerer.secondPassPgn)[0];
  if (analysis && samePgnStart(source, analysis)) mergeSorcererMoves(source.moves, analysis.moves);
  const portable = analysis ? makePgn(source) : original;
  return `${portable}\n${writeStudyFooter(session, portable === original ? undefined : original)}\n`;
}
