import { msg } from '../i18n/index';
import { parseUciBestMove, parseUciInfoLine } from './uci-parser';
import type {
  EngineAdapter,
  EngineEvalRequest,
  EngineEvalResult,
  EngineLineEval,
} from './types';

async function readEngineName(
  sendAndWait: (command: string, predicate: (line: string) => boolean, timeoutMs?: number) => Promise<string>,
  timeoutMs?: number,
): Promise<string | undefined> {
  let name: string | undefined;
  await sendAndWait('uci', (line) => {
    const reportedName = /^id\s+name\s+(.+)$/.exec(line)?.[1].trim();
    if (reportedName) name = reportedName;
    return line === 'uciok';
  }, timeoutMs);
  return name;
}

/**
 * The first reply of the browser engine includes downloading its 1.8 MB WebAssembly file. From far away
 * (Brazil to the server in Finland) that takes about 12 s, so the usual 10 s limit was not enough.
 */
const WASM_DOWNLOAD_TIMEOUT_MS = 120_000;

/**
 * Native Stockfish adapter using a local WebSocket bridge (ws://127.0.0.1:8766).
 * The bridge reads and writes the engine's standard streams.
 */
export class NativeWsEngineAdapter implements EngineAdapter {
  readonly mode = 'native' as const;
  private engineName?: string;
  get label(): string { return this.engineName ?? msg.engine.nativeName; }
  private ws: WebSocket | null = null;
  private listeners: ((line: string) => void)[] = [];
  private pending = new Set<(error: Error) => void>();
  private initializing: Promise<void> | null = null;

  constructor(private readonly url = 'ws://127.0.0.1:8766', private readonly pickFile = false) {}

  async init(): Promise<void> {
    if (this.initializing) return this.initializing;
    const initialization = this.initialize();
    this.initializing = initialization;
    try {
      await initialization;
    } catch (error) {
      if (this.initializing === initialization) this.dispose();
      throw error;
    }
  }

  private async initialize(): Promise<void> {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    const connectionFailed = () => {
      if (this.ws === ws) this.disconnect(new Error(msg.engine.bridgeUnreachable));
    };
    ws.onerror = connectionFailed;
    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      if (event.code === 1008) {
        this.disconnect(new Error(msg.engine.bridgeRefused));
      } else {
        connectionFailed();
      }
    };
    let buffer = '';
    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      buffer += String(event.data);
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (line) this.listeners.forEach((fn) => fn(line));
      }
    };
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        clearTimeout(timer);
        this.pending.delete(onError);
        reject(error);
      };
      const timer = setTimeout(connectionFailed, 10_000);
      this.pending.add(onError);
      ws.onopen = () => {
        clearTimeout(timer);
        this.pending.delete(onError);
        resolve();
      };
    });

    if (this.pickFile) {
      const selection = await this.sendAndWait('gamesavor pick', (line) =>
        line.startsWith('gamesavor ') || /^unknown command/i.test(line), 125_000);
      if (selection === 'gamesavor cancelled') throw new DOMException(msg.engine.selectionCancelled, 'AbortError');
      if (/^unknown command/i.test(selection)) throw new Error(msg.engine.restartBridge);
      if (selection !== 'gamesavor selected') {
        const error = selection.replace(/^gamesavor error /, '');
        const errors = msg.engine.bridgeErrors;
        throw new Error(Object.hasOwn(errors, error) ? errors[error as keyof typeof errors] : error);
      }
    }
    const name = await readEngineName(this.sendAndWait.bind(this));
    await this.sendAndWait('isready', (l) => l === 'readyok');
    this.engineName = name;
  }

  private send(cmd: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error(msg.engine.bridgeDisconnected);
    }
    this.ws.send(cmd);
  }

  private sendAndWait(cmd: string, predicate: (line: string) => boolean, timeoutMs = 10_000): Promise<string> {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        this.listeners = this.listeners.filter((fn) => fn !== handler);
        this.pending.delete(onError);
      };
      const onError = (error: Error) => { cleanup(); reject(error); };
      const handler = (line: string) => {
        if (predicate(line)) {
          cleanup();
          resolve(line);
        }
      };
      const timer = setTimeout(() => {
        this.disconnect(new Error(msg.engine.nativeTimeout));
      }, timeoutMs);
      this.pending.add(onError);
      this.listeners.push(handler);
      try {
        this.send(cmd);
      } catch (error) {
        this.disconnect(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async evaluate(req: EngineEvalRequest): Promise<EngineEvalResult> {
    await this.init();
    const multipv = req.multipv ?? 3;
    this.send(`setoption name MultiPV value ${multipv}`);
    await this.sendAndWait('isready', (l) => l === 'readyok');
    this.send(`position fen ${req.fen}`);

    const linesByPv = new Map<number, EngineLineEval>();
    const infoHandler = (line: string) => {
      const parsed = parseUciInfoLine(line);
      if (parsed) linesByPv.set(parsed.multipv, parsed);
    };
    this.listeners.push(infoHandler);

    const goParts = ['go'];
    if (req.depth) goParts.push(`depth ${req.depth}`);
    else goParts.push(`movetime ${req.movetimeMs ?? 1200}`);
    if (req.searchMoves?.length) goParts.push(`searchmoves ${req.searchMoves.join(' ')}`);

    let bestLine: string;
    try {
      bestLine = await this.sendAndWait(goParts.join(' '), (l) => l.startsWith('bestmove '), req.depth ? 60000 : (req.movetimeMs ?? 1200) + 10000);
    } finally {
      this.listeners = this.listeners.filter((fn) => fn !== infoHandler);
    }

    return {
      fen: req.fen,
      bestMove: parseUciBestMove(bestLine),
      lines: Array.from(linesByPv.values()).sort((a, b) => a.multipv - b.multipv),
    };
  }

  stop(): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send('stop');
    }
  }

  dispose(): void {
    this.disconnect(new Error(msg.engine.nativeClosed));
  }

  private disconnect(error: Error): void {
    const ws = this.ws;
    this.ws = null;
    this.initializing = null;
    for (const reject of [...this.pending]) reject(error);
    this.listeners = [];
    ws?.close();
  }
}

/**
 * Stockfish WASM adapter using a Web Worker.
 * Vite serves the worker and the WASM build from public/.
 */
export class WasmEngineAdapter implements EngineAdapter {
  readonly mode = 'wasm' as const;
  private engineName?: string;
  get label(): string { return this.engineName ?? 'Stockfish WASM'; }
  private worker: Worker | null = null;
  private listeners: ((line: string) => void)[] = [];
  private pending = new Set<(error: Error) => void>();
  private initializing: Promise<void> | null = null;

  constructor(private readonly workerUrl = '/stockfish-19-lite-single.js') {}

  async init(): Promise<void> {
    if (this.initializing) return this.initializing;
    this.initializing = this.initialize().catch((error) => {
      this.dispose();
      throw error;
    });
    return this.initializing;
  }

  private async initialize(): Promise<void> {
    this.worker = new Worker(this.workerUrl);
    this.worker.onerror = (event) => {
      event.preventDefault();
      this.fail(new Error(
        msg.engine.wasmLoadFailed,
      ));
    };
    this.worker.onmessageerror = () => {
      this.fail(new Error(msg.engine.wasmCommunication));
    };
    this.worker.onmessage = (ev) => {
      const text = String(ev.data);
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (line) this.listeners.forEach((fn) => fn(line));
      }
    };
    const name = await readEngineName(this.sendAndWait.bind(this), WASM_DOWNLOAD_TIMEOUT_MS);
    await this.sendAndWait('isready', (l) => l === 'readyok');
    this.engineName = name;
  }

  private fail(error: Error): void {
    for (const reject of [...this.pending]) reject(error);
    this.worker?.terminate();
    this.worker = null;
    this.initializing = null;
  }

  private sendAndWait(cmd: string, predicate: (line: string) => boolean, timeoutMs = 10000): Promise<string> {
    return new Promise((resolve, reject) => {
      if (!this.worker) {
        reject(new Error(msg.engine.workerNotReady));
        return;
      }
      const cleanup = () => {
        clearTimeout(timer);
        this.listeners = this.listeners.filter((fn) => fn !== handler);
        this.pending.delete(onError);
      };
      const onError = (error: Error) => {
        cleanup();
        reject(error);
      };
      const handler = (line: string) => {
        if (predicate(line)) {
          cleanup();
          resolve(line);
        }
      };
      const timer = setTimeout(() => {
        this.fail(new Error(msg.engine.wasmTimeout));
      }, timeoutMs);
      this.pending.add(onError);
      this.listeners.push(handler);
      try {
        this.worker.postMessage(cmd);
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async evaluate(req: EngineEvalRequest): Promise<EngineEvalResult> {
    await this.init();
    const multipv = req.multipv ?? 3;
    this.worker!.postMessage(`setoption name MultiPV value ${multipv}`);
    await this.sendAndWait('isready', (l) => l === 'readyok');
    this.worker!.postMessage(`position fen ${req.fen}`);

    const linesByPv = new Map<number, EngineLineEval>();
    const infoHandler = (line: string) => {
      const parsed = parseUciInfoLine(line);
      if (parsed) linesByPv.set(parsed.multipv, parsed);
    };
    this.listeners.push(infoHandler);

    const goParts = ['go'];
    if (req.depth) goParts.push(`depth ${req.depth}`);
    else goParts.push(`movetime ${req.movetimeMs ?? 1200}`);
    if (req.searchMoves?.length) goParts.push(`searchmoves ${req.searchMoves.join(' ')}`);

    let bestLine: string;
    try {
      bestLine = await this.sendAndWait(
        goParts.join(' '),
        (l) => l.startsWith('bestmove '),
        req.depth ? 60000 : (req.movetimeMs ?? 1200) + 10000,
      );
    } finally {
      this.listeners = this.listeners.filter((fn) => fn !== infoHandler);
    }

    return {
      fen: req.fen,
      bestMove: parseUciBestMove(bestLine),
      lines: Array.from(linesByPv.values()).sort((a, b) => a.multipv - b.multipv),
    };
  }

  stop(): void {
    this.worker?.postMessage('stop');
  }

  dispose(): void {
    this.fail(new Error(msg.engine.wasmClosed));
    this.listeners = [];
  }
}
