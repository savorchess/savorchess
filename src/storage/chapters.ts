import { msg } from '../i18n/index';
import { gameTitle, MAX_STUDY_CHAPTERS } from '../domain/pgn';
import type { ParsedGame } from '../domain/types';
import { isPortalWorkspace, studyStorage, workspaceFileKey, workspaceKey } from './workspace';

const CHAPTERS_KEY = 'gamesavor:chapters';
const LOCATIONS_STORE = 'locations';
const DEFAULT_FOLDER_ID = 'default-folder';

export interface Chapter {
  id: string;
  name: string;
  gameId: string;
}

export interface Study {
  id: string;
  name: string;
  chapters: Chapter[];
}

export interface StudyCatalog {
  activeStudyId: string;
  activeId: string;
  studies: Study[];
  deletedGameIds: string[];
}

type StoredChapter = Omit<Chapter, 'gameId'> & { gameId?: string; gameIds?: string[] };
type StoredStudy = Omit<Study, 'chapters'> & { chapters: StoredChapter[] };

export function newChapter(game: ParsedGame, name = ''): Chapter {
  return { id: isPortalWorkspace() ? crypto.randomUUID() : `chapter:${game.id}`, name: name.trim() || game.chapterName || gameTitle(game), gameId: game.id };
}

export function newStudy(number: number, name = ''): Study {
  return { id: isPortalWorkspace() ? crypto.randomUUID() : `study-${Date.now()}-${Math.random().toString(36).slice(2)}`, name: name.trim() || msg.study.defaultName(number), chapters: [] };
}

export function loadStudyCatalog(games: ParsedGame[], requestedStudyId?: string): StudyCatalog {
  let saved: Partial<Omit<StudyCatalog, 'studies'>> & { studies?: StoredStudy[]; chapters?: StoredChapter[] } = {};
  try { saved = JSON.parse(studyStorage().getItem(workspaceKey(CHAPTERS_KEY)) ?? '{}') ?? {}; } catch { /* Start with the available games. */ }
  const studies: Study[] = [];
  const deletedGameIds = Array.isArray(saved.deletedGameIds)
    ? saved.deletedGameIds.filter((id) => typeof id === 'string') : [];
  const deleted = new Set(deletedGameIds);
  const remaining = new Map(games.filter(({ id }) => !deleted.has(id)).map((game) => [game.id, game]));
  const chapterIds = new Set<string>();
  const studyIds = new Set<string>();
  const savedStudies = Array.isArray(saved.studies) ? saved.studies : [
    { ...newStudy(1), chapters: Array.isArray(saved.chapters) ? saved.chapters : [] },
  ];
  let selectedId = saved.activeId;
  for (const study of savedStudies) {
    if (!study || typeof study.id !== 'string' || typeof study.name !== 'string' ||
        !Array.isArray(study.chapters) || studyIds.has(study.id)) continue;
    studyIds.add(study.id);
    let group: Study = { id: study.id, name: study.name, chapters: [] };
    studies.push(group);
    let volume = 1;
    for (const chapter of study.chapters) {
      if (!chapter || typeof chapter.id !== 'string' || typeof chapter.name !== 'string' ||
          chapterIds.has(chapter.id)) continue;
      chapterIds.add(chapter.id);
      const gameIds = typeof chapter.gameId === 'string' ? [chapter.gameId]
        : Array.isArray(chapter.gameIds) ? chapter.gameIds : [];
      for (const id of gameIds) {
        const game = remaining.get(id);
        if (!game) continue;
        remaining.delete(id);
        if (group.chapters.length === MAX_STUDY_CHAPTERS) {
          group = newStudy(studies.length + 1, `${study.name} · Volume ${++volume}`);
          studies.push(group);
        }
        const entry = typeof chapter.gameId === 'string'
          ? { id: chapter.id, name: chapter.name, gameId: id }
          : newChapter(game, gameIds.length === 1 ? chapter.name : '');
        if (selectedId === chapter.id) selectedId = entry.id;
        group.chapters.push(entry);
      }
    }
  }
  if (!studies.length) studies.push(newStudy(1));
  let studyIndex = 0;
  for (const game of remaining.values()) {
    while (studies[studyIndex]?.chapters.length === MAX_STUDY_CHAPTERS) studyIndex++;
    let study = studies[studyIndex];
    if (!study) {
      study = newStudy(studyIndex + 1);
      studies.push(study);
    }
    study.chapters.push(newChapter(game));
  }
  const requestedStudy = studies.find(({ id }) => id === requestedStudyId);
  const activeStudy = requestedStudy ?? studies.find((study) => study.chapters.some(({ id }) => id === selectedId)) ??
    studies.find(({ id }) => id === saved.activeStudyId) ?? studies[0];
  if (requestedStudy) selectedId = undefined;
  const activeId = activeStudy.chapters.find(({ id }) => id === selectedId)?.id ?? activeStudy.chapters[0]?.id ?? '';
  return { studies, deletedGameIds, activeStudyId: activeStudy.id, activeId };
}

export function saveStudyCatalog(catalog: StudyCatalog): boolean {
  try {
    studyStorage().setItem(workspaceKey(CHAPTERS_KEY), JSON.stringify(catalog));
    return true;
  } catch {
    return false;
  }
}

type PermissionHandle = {
  queryPermission?(options: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission?(options: { mode: 'readwrite' }): Promise<PermissionState>;
};
type ChapterFile = FileSystemFileHandle & PermissionHandle;
type ChapterFolder = FileSystemDirectoryHandle & PermissionHandle;
interface StoredLocation { id: string; handle: ChapterFile | ChapterFolder }

export const filePickers = window as Window & {
  showDirectoryPicker?(options: { mode: 'readwrite' }): Promise<ChapterFolder>;
  showSaveFilePicker?(options: {
    suggestedName: string;
    startIn?: ChapterFolder;
    types: { description: string; accept: Record<string, string[]> }[];
  }): Promise<ChapterFile>;
};

function locations<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(workspaceFileKey('gamesavor-files'), 1);
    open.onupgradeneeded = () => open.result.createObjectStore(LOCATIONS_STORE, { keyPath: 'id' });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const transaction = db.transaction(LOCATIONS_STORE, mode);
        const request = use(transaction.objectStore(LOCATIONS_STORE));
        transaction.oncomplete = () => { db.close(); resolve(request.result); };
        transaction.onabort = () => { db.close(); reject(transaction.error); };
      } catch (error) {
        db.close();
        reject(error);
      }
    };
  });
}

export async function loadLocations(): Promise<{ folder?: ChapterFolder; files: Map<string, ChapterFile> }> {
  const saved = await locations<StoredLocation[]>('readonly', (store) => store.getAll());
  const folder = saved.find(({ id, handle }) => id === DEFAULT_FOLDER_ID && handle.kind === 'directory')?.handle as ChapterFolder | undefined;
  const files = new Map<string, ChapterFile>();
  for (const { id, handle } of saved) if (handle.kind === 'file') files.set(id, handle);
  return { folder, files };
}

export function rememberLocation(handle: ChapterFolder | ChapterFile, id = DEFAULT_FOLDER_ID): Promise<IDBValidKey> {
  return locations('readwrite', (store) => store.put({ id, handle }));
}

export function forgetChapterLocation(id: string): Promise<undefined> {
  return locations('readwrite', (store) => store.delete(id));
}

export function chapterFileName({ name }: Pick<Chapter, 'name'>): string {
  return `${name.replace(/[<>:"/\\|?*]/g, '-').trim().slice(0, 120) || msg.chapter.fallbackName}.pgn`;
}

export async function writable(handle: PermissionHandle, ask = false): Promise<boolean> {
  if (!handle.queryPermission) return true;
  const options = { mode: 'readwrite' } as const;
  if (await handle.queryPermission(options) === 'granted') return true;
  return ask && await handle.requestPermission?.(options) === 'granted';
}

export async function createChapterFile(folder: ChapterFolder, name: string): Promise<ChapterFile> {
  const stem = name.slice(0, -4);
  for (let copy = 1; ; copy++) {
    const candidate = copy === 1 ? name : `${stem} (${copy}).pgn`;
    try {
      await folder.getFileHandle(candidate);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'TypeMismatchError') continue;
      if (!(error instanceof DOMException) || error.name !== 'NotFoundError') throw error;
      return folder.getFileHandle(candidate, { create: true });
    }
  }
}

export async function writeChapterFile(file: ChapterFile, pgn: string): Promise<void> {
  const stream = await file.createWritable();
  try {
    await stream.write(pgn);
    await stream.close();
  } catch (error) {
    await stream.abort().catch(() => {});
    throw error;
  }
}

export type { ChapterFile, ChapterFolder };
