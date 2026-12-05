/**
 * Optional bridge between the SavorChess browser app and native Stockfish.
 * Connects the engine's standard streams to a loopback WebSocket.
 *
 * To use native Stockfish:
 *   1. Install the project dependencies with `npm ci`.
 *   2. Run: `STOCKFISH_PATH=/usr/games/stockfish node bridge/stockfish-bridge.mjs`
 */
import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, sep } from 'node:path';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.GAMESAVOR_BRIDGE_PORT || 8766);
const STOCKFISH_PATH =
  process.env.STOCKFISH_PATH || (process.platform === 'win32' ? 'stockfish.exe' : 'stockfish');
const allowedOrigins = new Set([
  'http://localhost:5173', 'http://127.0.0.1:5173',
  'http://localhost:4173', 'http://127.0.0.1:4173',
  ...(process.env.GAMESAVOR_ORIGINS?.split(',').map((origin) => origin.trim()) ?? []),
]);

const wss = new WebSocketServer({ host: '127.0.0.1', port: PORT });
console.log(`[GameSavor Bridge] Listening at ws://127.0.0.1:${PORT} -> ${STOCKFISH_PATH}`);

wss.on('connection', (ws, request) => {
  const origin = request.headers.origin;
  if (origin && !allowedOrigins.has(origin)) {
    ws.close(1008, 'Origin not allowed');
    return;
  }
  let engine;
  let picker;
  let selecting = false;
  const send = (line) => { if (ws.readyState === ws.OPEN) ws.send(line); };

  function startEngine(path, reportSelection = false) {
    engine = spawn(path, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    engine.stdout.on('data', (chunk) => send(chunk.toString('utf8')));
    engine.stderr.on('data', (chunk) => console.error(`[Stockfish stderr] ${chunk.toString('utf8')}`));
    engine.stdin.on('error', () => {});
    engine.once('spawn', () => { if (reportSelection) send('gamesavor selected\n'); });
    engine.once('error', () => {
      send('gamesavor error launchFailed\n');
      ws.close(1011);
    });
    engine.once('exit', () => { if (ws.readyState === ws.OPEN) ws.close(1011); });
  }

  function selectEngineFile() {
    if (!origin || !allowedOrigins.has(origin)) {
      send('gamesavor error originRequired\n');
      return;
    }
    selecting = true;
    const initialPath = isAbsolute(STOCKFISH_PATH) ? STOCKFISH_PATH : `${homedir()}${sep}`;
    picker = execFile('zenity', ['--file-selection', '--modal', '--title=SavorChess · Stockfish', `--filename=${initialPath}`],
      { timeout: 120_000 }, async (error, stdout, stderr) => {
        picker = undefined;
        if (ws.readyState !== ws.OPEN) return;
        try {
          if (error) {
            if (/open display|connect to (?:the )?(?:display|wayland)/i.test(stderr)) {
              send('gamesavor error pickerDisplayUnavailable\n');
            } else if (error.code === 1 && !stderr.trim()) {
              send('gamesavor cancelled\n');
            } else if (error.code === 'ENOENT') {
              send('gamesavor error pickerMissing\n');
            } else if (error.killed) {
              send('gamesavor error pickerTimedOut\n');
            } else {
              send('gamesavor error pickerFailed\n');
            }
            return;
          }
          const path = stdout.replace(/\r?\n$/, '');
          if (!isAbsolute(path) || !(await stat(path)).isFile()) throw new Error('Invalid file');
          await access(path, constants.X_OK);
          if (ws.readyState === ws.OPEN) startEngine(path, true);
        } catch {
          send('gamesavor error executableRequired\n');
        } finally {
          selecting = false;
        }
      });
  }

  ws.on('message', (msg) => {
    const cmd = msg.toString('utf8').trim();
    if (!cmd || selecting) return;
    if (cmd === 'gamesavor pick' && !engine) {
      selectEngineFile();
      return;
    }
    if (!engine) startEngine(STOCKFISH_PATH);
    engine.stdin.write(`${cmd}\n`);
  });

  ws.on('close', () => {
    picker?.kill();
    engine?.kill();
  });
});
