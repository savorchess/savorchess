import { open } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createAuthRoutes } from './auth.mjs';
import { createLibraryRoutes, createMessageRoutes, saveWelcomeGift } from './library.mjs';

const files = new Map([
  ['/landing/', '../landing/index.html'],
  ['/privacidade/', '../landing/privacidade.html'],
  ['/vincular/vincular.js', './vincular.js'],
  ['/landing/main.js', '../landing/main.js'],
  ['/landing/styles.css', '../landing/styles.css'],
  ['/landing/assets/icon.png', '../landing/assets/icon.png'],
  ['/stockfish-19-lite-single.js', '../dist/stockfish-19-lite-single.js'],
  ['/stockfish-19-lite-single.wasm', '../dist/stockfish-19-lite-single.wasm'],
]);
const contentTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.png': 'image/png',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml',
};

async function serveFile(req, res, file, publicAsset = false) {
  const handle = await open(new URL(file, import.meta.url));
  try {
    const { size, mtimeMs } = await handle.stat();
    if (publicAsset) {
      const etag = `W/"${size.toString(16)}-${mtimeMs.toString(16)}"`;
      res.setHeader('ETag', etag);
      // The onboarding script changes with the app; make browsers check it every time (cheap, it has an ETag).
      // The engine files carry their version in the name and weigh 1.8 MB over a long distance: keep them a week.
      const longLived = /\/stockfish-[\w.-]+\.(js|wasm)$/.test(file);
      res.setHeader('Cache-Control', file === './vincular.js' ? 'no-cache' : `public, max-age=${longLived ? 604800 : 3600}`);
      if (req.headers['if-none-match']?.split(',').some((tag) => ['*', etag, etag.slice(2)].includes(tag.trim()))) {
        res.writeHead(304).end();
        return;
      }
    }
    res.writeHead(200, { 'Content-Type': contentTypes[extname(file)] ?? 'application/octet-stream', 'Content-Length': size });
    if (req.method === 'HEAD') res.end();
    else await pipeline(handle.createReadStream({ autoClose: false }), res);
  } finally {
    await handle.close();
  }
}

export function createPortalServer(origin, { authStore, libraryStore, allowLocal = false, google } = {}) {
  if (!origin) throw new Error('Set SAVORCHESS_ORIGIN to the public HTTPS origin of the portal.');
  const auth = createAuthRoutes({ origin, allowLocal, store: authStore, google });
  const library = libraryStore && createLibraryRoutes({ origin, sessionFor: auth.sessionFor, store: libraryStore });
  const messages = libraryStore && createMessageRoutes({ origin, sessionFor: auth.sessionFor, store: libraryStore });
  return createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com", "connect-src 'self' https://lichess.org https://explorer.lichess.ovh", "img-src 'self' data: blob:", "object-src 'none'",
      "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'",
    ].join('; '));
    try {
      const { pathname } = new URL(req.url, origin);
      if (await auth(req, res, () => serveFile(req, res, '../dist/index.html'))) return;
      if (library && await library(req, res, pathname)) return;
      if (messages && await messages(req, res, pathname)) return;
      if (libraryStore && req.method === 'POST' && /^\/presente\/(pt|en)$/.test(pathname)) {
        res.setHeader('Cache-Control', 'no-store');
        if (req.headers.origin !== origin || req.headers.host !== new URL(origin).host) {
          res.writeHead(403).end();
          return;
        }
        const account = await auth.sessionFor(req);
        if (!account) res.writeHead(303, { Location: '/landing/' }).end();
        else {
          const language = pathname.slice(-2);
          const { status, studyId } = await saveWelcomeGift(libraryStore, account.id, language);
          if (status === 200) {
            const query = new URLSearchParams({ 'gift-language': language, 'gift-study': studyId });
            res.writeHead(303, { Location: `/portal/?${query}` }).end();
          } else res.writeHead(status).end('Abra a tela do presente e tente novamente. / Open the gift screen and try again.');
        }
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' }).end();
        return;
      }
      if (libraryStore && pathname === '/presente/') {
        res.setHeader('Cache-Control', 'no-store');
        const account = await auth.sessionFor(req);
        if (!account) res.writeHead(303, { Location: '/landing/' }).end();
        else if ((await libraryStore.catalog(account.id)).studies.some(({ chapters }) => chapters.length)) {
          res.writeHead(303, { Location: '/portal/' }).end();
        } else await serveFile(req, res, './gift.html');
        return;
      }
      if (pathname === '/vincular/') {
        res.setHeader('Cache-Control', 'no-store');
        if (!await auth.sessionFor(req)) res.writeHead(303, { Location: '/landing/' }).end();
        else await serveFile(req, res, './vincular.html');
        return;
      }
      if (pathname === '/' || pathname === '/index.html' || pathname === '/landing' || pathname === '/landing/index.html') {
        res.writeHead(303, { Location: '/landing/' }).end();
        return;
      }
      const asset = /^\/assets\/[\w-][\w.-]*\.(?:js|css|woff2|png|svg)$/.test(pathname);
      const file = files.get(pathname) ?? (asset ? `../dist${pathname}` : undefined);
      if (!file) res.writeHead(404).end();
      else await serveFile(req, res, file, pathname !== '/landing/');
    } catch (error) {
      const missing = error.code === 'ENOENT';
      if (res.headersSent) res.destroy();
      else res.writeHead(missing ? 404 : 503).end(missing ? 'Arquivo indisponível. / File unavailable.' : 'Erro no portal. / Portal error.');
    }
  });
}
