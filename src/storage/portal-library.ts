import type { Study, StudyCatalog } from './chapters';

const CATALOG = 'gamesavor:chapters';
const PGN = 'gamesavor:pgn:';
const ROOT = '/api/library';
const chapterUrl = (id: string) => `${ROOT}/chapters/${id}`;

type Manifest = { id: string; name: string; chapters: { id: string; name: string }[] }[];
type PortalStatus = 'saved' | 'pending' | 'offline' | 'busy' | 'conflict' | 'invalid';
type Baseline = { revision: string; studies: Manifest; chapters: Record<string, string> };
type Draft = { baseline: Baseline; values: [string, string][]; dirty: string[] };

class LibraryError extends Error {
  readonly status: number;
  constructor(status: number) {
    super('Library unavailable');
    this.status = status;
  }
}

async function request<T>(account: string, url: string, data?: unknown): Promise<T> {
  const headers = { 'X-Savor-Account': account };
  const response = await fetch(url, {
    cache: 'no-store', signal: AbortSignal.timeout(20_000), headers,
    ...(data === undefined ? {} : {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    }),
  });
  if (!response.ok) throw new LibraryError(response.status);
  return response.json() as Promise<T>;
}

function manifest(studies: Study[]): Manifest {
  return studies.map(({ id, name, chapters }) => ({ id, name, chapters: chapters.map(({ id, name }) => ({ id, name })) }));
}

export class PortalLibrary {
  private readonly account: string;
  private readonly draftKey: string;
  private values: Map<string, string>;
  private dirty: Set<string>;
  private baseline: Baseline;
  private timer?: number;
  private flushing = false;
  private status: PortalStatus = 'saved';
  private notice?: (status: PortalStatus) => void;

  private constructor(account: string, draftKey: string, draft: Draft) {
    this.account = account;
    this.draftKey = draftKey;
    this.values = new Map(draft.values);
    this.dirty = new Set(draft.dirty);
    this.baseline = draft.baseline;
    window.addEventListener('online', () => this.retry());
    if (this.dirty.size) this.schedule();
  }

  static async open(account: string): Promise<PortalLibrary> {
    const key = `savorchess:draft:${account}`;
    let draftKey = '';
    try {
      const tab = sessionStorage.getItem(key) ?? crypto.randomUUID();
      sessionStorage.setItem(key, tab);
      draftKey = `${key}:${tab}`;
      const saved = localStorage.getItem(draftKey);
      if (saved) return new PortalLibrary(account, draftKey, JSON.parse(saved) as Draft);
    } catch { /* Keep the portal cache in memory. */ }

    const { revision, studies } = await request<{ revision: string; studies: Manifest }>(account, ROOT);
    const chapters = studies.flatMap((study) => study.chapters);
    const baseline: Baseline = { revision, studies, chapters: {} };
    const values: Draft['values'] = [];
    for (let offset = 0; offset < chapters.length; offset += 8) {
      await Promise.all(chapters.slice(offset, offset + 8).map(async ({ id }) => {
        const remote = await request<{ pgn: string; revision: string }>(account, chapterUrl(id));
        baseline.chapters[id] = remote.revision;
        values.push([PGN + id, remote.pgn]);
      }));
    }
    const catalog: StudyCatalog = {
      activeStudyId: studies[0]?.id ?? '',
      activeId: studies[0]?.chapters[0]?.id ?? '',
      deletedGameIds: [],
      studies: studies.map(({ id, name, chapters }) => ({
        id, name, chapters: chapters.map((chapter) => ({ ...chapter, gameId: chapter.id })),
      })),
    };
    values.push([CATALOG, JSON.stringify(catalog)]);
    baseline.studies = manifest(catalog.studies);
    return new PortalLibrary(account, draftKey, { baseline, values, dirty: [] });
  }

  get length(): number { return this.values.size; }
  key(index: number): string | null { return [...this.values.keys()][index] ?? null; }
  getItem(key: string): string | null { return this.values.get(key) ?? null; }

  setItem(key: string, value: string): void {
    if (this.values.get(key) === value) return;
    this.values.set(key, value);
    if (key === CATALOG && !this.catalogChanged()) {
      this.dirty.delete(key);
      this.saveDraft();
      return;
    }
    this.dirty.add(key);
    this.saveDraft();
    this.schedule();
  }

  removeItem(key: string): void {
    this.values.delete(key);
    this.dirty.delete(key);
    this.saveDraft();
  }

  onStatus(notice: (status: PortalStatus) => void): void {
    this.notice = notice;
    notice(this.status);
  }

  retry(): void {
    if (this.status !== 'conflict' && this.dirty.size) this.schedule();
  }

  openServerVersion(): void {
    if (this.draftKey) {
      try { localStorage.removeItem(this.draftKey); } catch { /* The draft remains in memory. */ }
    }
    location.reload();
  }

  private show(status: PortalStatus): void {
    this.status = status;
    this.notice?.(status);
  }

  private catalog(): StudyCatalog {
    return JSON.parse(this.values.get(CATALOG) ?? '{"studies":[]}') as StudyCatalog;
  }

  private catalogChanged(): boolean {
    return JSON.stringify(manifest(this.catalog().studies)) !== JSON.stringify(this.baseline.studies);
  }

  private saveDraft(): void {
    if (!this.draftKey) return;
    try {
      if (this.dirty.size || this.flushing) {
        const draft: Draft = { baseline: this.baseline, values: [...this.values], dirty: [...this.dirty] };
        localStorage.setItem(this.draftKey, JSON.stringify(draft));
      } else localStorage.removeItem(this.draftKey);
    } catch { /* O rascunho permanece nesta aba. */ }
  }

  private schedule(): void {
    if (this.status === 'conflict' || this.flushing) return;
    this.show('pending');
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => { void this.flush(); }, 400);
  }

  private async flush(): Promise<void> {
    if (this.flushing || this.status === 'conflict') return;
    if (!this.dirty.size) {
      this.show('saved');
      return;
    }
    this.flushing = true;
    try {
      const current = this.catalog().studies;
      if (this.catalogChanged()) {
        const newChapterValues = new Map<string, string>();
        const studies = current.map(({ id, name, chapters }) => ({
          id, name, chapters: chapters.map((chapter) => {
            if (this.baseline.chapters[chapter.id]) return { id: chapter.id, name: chapter.name };
            const key = PGN + chapter.gameId;
            const pgn = this.values.get(key);
            if (!pgn) throw new Error('No chapter data to save');
            newChapterValues.set(key, pgn);
            return { id: chapter.id, name: chapter.name, pgn };
          }),
        }));
        const retained = new Set(studies.flatMap((study) => study.chapters.map(({ id }) => id)));
        const deleted = Object.entries(this.baseline.chapters)
          .filter(([id]) => !retained.has(id))
          .map(([id, revision]) => ({ id, revision }));
        const { revision } = await request<{ revision: string }>(this.account, ROOT, {
          revision: this.baseline.revision, studies, deleted,
        });
        this.baseline.revision = revision;
        this.baseline.studies = manifest(current);
        this.baseline.chapters = Object.fromEntries(studies.flatMap(({ chapters }) =>
          chapters.map(({ id }) => [id, this.baseline.chapters[id] ?? '1'])));
        for (const [key, value] of newChapterValues) if (this.values.get(key) === value) this.dirty.delete(key);
        if (this.catalogChanged()) this.dirty.add(CATALOG);
        else this.dirty.delete(CATALOG);
        this.saveDraft();
      }

      for (const { id, gameId } of current.flatMap(({ chapters }) => chapters)) {
        const key = PGN + gameId;
        const pgn = this.values.get(key);
        if (!this.dirty.has(key) || !pgn) continue;
        const { revision } = await request<{ revision: string }>(this.account, chapterUrl(id), { pgn, revision: this.baseline.chapters[id] });
        this.baseline.chapters[id] = revision;
        if (this.values.get(key) === pgn) this.dirty.delete(key);
        this.saveDraft();
      }
      this.show(this.dirty.size ? 'pending' : 'saved');
    } catch (error) {
      this.show(error instanceof LibraryError && error.status === 429 ? 'busy' :
        error instanceof LibraryError && [404, 409].includes(error.status) ? 'conflict' :
        error instanceof LibraryError && [400, 413, 415].includes(error.status) ? 'invalid' : 'offline');
    } finally {
      this.flushing = false;
      this.saveDraft();
      if (this.status === 'pending' && this.dirty.size) this.schedule();
    }
  }
}
