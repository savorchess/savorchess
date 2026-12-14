import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parsePgn, PgnParser, startingPosition } from 'chessops/pgn';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const MAX_PGN = 2 * 1024 * 1024;
const MAX_BODY = 16 * 1024 * 1024;
const MAX_CHAPTER_BODY = 6 * MAX_PGN + 1024;
const MAX_STUDIES = 128;
const MAX_CHAPTERS = 1024;
const revision = (value) => typeof value === 'string' && /^\d{1,18}$/.test(value);
const id = (value) => typeof value === 'string' && UUID.test(value);
const name = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 120 && !value.includes('\0');
const game = (pgn) => {
  if (typeof pgn !== 'string' || !pgn.trim() || pgn.includes('\0') || Buffer.byteLength(pgn) > MAX_PGN) return false;
  let count = 0;
  let valid = true;
  new PgnParser((parsed, error) => {
    count++;
    valid &&= !error && count === 1 && startingPosition(parsed.headers).isOk;
  }, undefined, 3_000_000).parse(pgn);
  return valid && count === 1;
};

function validCatalog(data) {
  if (!revision(data?.revision) || !Array.isArray(data.studies) || data.studies.length > MAX_STUDIES) return false;
  if (data.deleted !== undefined && (!Array.isArray(data.deleted) || data.deleted.length > MAX_CHAPTERS ||
    data.deleted.some((chapter) => !id(chapter?.id) || !revision(chapter.revision)))) return false;
  const studies = new Set();
  const chapters = new Set();
  for (const study of data.studies) {
    if (!id(study?.id) || studies.has(study.id) || !name(study.name) ||
      !Array.isArray(study.chapters) || study.chapters.length > 64) return false;
    studies.add(study.id);
    for (const chapter of study.chapters) {
      if (chapters.size >= MAX_CHAPTERS || !id(chapter?.id) || chapters.has(chapter.id) || !name(chapter.name) ||
        (chapter.pgn !== undefined && !game(chapter.pgn))) return false;
      chapters.add(chapter.id);
    }
  }
  return true;
}

export async function saveWelcomeGift(store, account, language) {
  const english = language === 'en';
  const title = english ? 'A gift from SavorChess' : 'Um presente do SavorChess';
  const filename = english ? 'tutorial_EN.pgn' : 'tutorial_PT.pgn';
  const collection = await readFile(new URL(`./gift/${filename}`, import.meta.url), 'utf8');
  const chapters = collection.trim().split(/(?=^\[Event ")/m).map((text) => {
    const pgn = text.trim();
    const [chapter] = parsePgn(pgn);
    return { id: randomUUID(), name: chapter?.headers.get('ChapterName'), pgn };
  });
  const gift = { id: randomUUID(), name: title, chapters };
  if (chapters.length !== 25 || !validCatalog({ revision: '0', studies: [gift] })) {
    throw new Error('Invalid welcome gift PGN.');
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const { revision, studies } = await store.catalog(account);
    const existing = studies.find((study) => study.name === title && study.chapters.length);
    if (existing) return { status: 200, studyId: existing.id };

    const [first] = studies;
    const placeholder = studies.length === 1 && !first.chapters.length &&
      (first.name === 'Study 1' || first.name === 'Estudo 1');
    const data = { revision, studies: placeholder ? [gift] : [...studies, gift] };
    if (!validCatalog(data)) return { status: 413 };
    const { status } = await store.saveCatalog(account, data);
    if (status !== 409) return { status, studyId: gift.id };
  }
  return { status: 409 };
}

async function readJson(req, limit) {
  const chunks = [];
  let size = 0;
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) return { status: 415 };
  if (Number(req.headers['content-length']) > limit) return { status: 413 };
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) return { status: 413 };
    chunks.push(chunk);
  }
  try { return { data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }; } catch { return { status: 400 }; }
}

function json(res, status, body = null) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

export function createLibraryRoutes({ origin, sessionFor, store }) {
  const host = new URL(origin).host;
  const activeWrites = new Set();
  return async (req, res, path) => {
    if (path !== '/api/library' && !path.startsWith('/api/library/')) return false;
    res.setHeader('Cache-Control', 'no-store');
    if (req.headers.host !== host || (req.method === 'PUT' && req.headers.origin !== origin)) {
      json(res, 403);
      return true;
    }
    const account = await sessionFor(req);
    if (!account) { json(res, 401); return true; }
    if (req.headers['x-savor-account'] !== account.id) { json(res, 403); return true; }
    const catalog = path === '/api/library';
    const chapterId = path.slice('/api/library/chapters/'.length);
    if (!catalog && (!path.startsWith('/api/library/chapters/') || !id(chapterId))) {
      json(res, 404);
    } else if (req.method === 'GET') {
      const body = catalog ? await store.catalog(account.id) : await store.chapter(account.id, chapterId);
      json(res, body ? 200 : 404, body);
    } else if (req.method === 'PUT') {
      if (activeWrites.has(account.id) || activeWrites.size >= 8) {
        if (!req.readableEnded) res.setHeader('Connection', 'close');
        res.setHeader('Retry-After', '1');
        json(res, 429);
        return true;
      }
      activeWrites.add(account.id);
      try {
        const { data, status } = await readJson(req, catalog ? MAX_BODY : MAX_CHAPTER_BODY);
        if (status) {
          if (!req.readableEnded) res.setHeader('Connection', 'close');
          json(res, status);
        } else if (catalog ? !validCatalog(data) : !(revision(data?.revision) && game(data.pgn))) json(res, 400);
        else {
          const result = catalog ? await store.saveCatalog(account.id, data) : await store.saveChapter(account.id, chapterId, data);
          json(res, result.status, result.body);
        }
      } finally {
        activeWrites.delete(account.id);
      }
    } else {
      res.setHeader('Allow', 'GET, PUT');
      json(res, 405);
    }
    return true;
  };
}

/** Inbox of administrator messages: GET lists the latest 50 with the unread count; POST marks all read. */
export function createMessageRoutes({ origin, sessionFor, store }) {
  const host = new URL(origin).host;
  return async (req, res, path) => {
    if (path !== '/api/messages' && path !== '/api/messages/read') return false;
    res.setHeader('Cache-Control', 'no-store');
    if (req.headers.host !== host || (req.method === 'POST' && req.headers.origin !== origin)) {
      json(res, 403);
      return true;
    }
    const account = await sessionFor(req);
    if (!account) { json(res, 401); return true; }
    if (path === '/api/messages' && req.method === 'GET') json(res, 200, await store.messages(account.id));
    else if (path === '/api/messages/read' && req.method === 'POST') {
      await store.markMessagesRead(account.id);
      res.writeHead(204).end();
    } else {
      res.setHeader('Allow', path === '/api/messages' ? 'GET' : 'POST');
      json(res, 405);
    }
    return true;
  };
}
