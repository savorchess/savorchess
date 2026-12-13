import { Chessground } from '@lichess-org/chessground';
import type { Api as CgApi } from '@lichess-org/chessground/api';
import type { Key } from '@lichess-org/chessground/types';
import type { Side } from '../domain/types';

export interface BoardControllerOptions {
  onBlindMove: (from: string, to: string) => void;
  onMoveInputChange: () => void;
}

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'];

/**
 * Chessground wrapper with a transparent overlay for the frozen board.
 * The overlay accepts clicks or drags from source to destination while
 * keeping pieces in place and withholding legality hints.
 */
export class BoardController {
  private cg: CgApi | null = null;
  private host: HTMLElement | null = null;
  private overlayEl: HTMLDivElement | null = null;
  private orientation: Side = 'white';
  private selectedOrigin: string | null = null;
  private dragOrigin: string | null = null;

  constructor(private readonly opts: BoardControllerOptions) {}

  mount(container: HTMLElement, fen: string, orientation: Side): void {
    if (this.cg) return;
    this.orientation = orientation;

    const cgHost = document.createElement('div');
    cgHost.className = 'gs-cg-host';
    container.appendChild(cgHost);
    this.host = cgHost;

    this.cg = Chessground(cgHost, {
      fen,
      orientation,
      viewOnly: true,
      coordinates: true,
      animation: { enabled: true, duration: 180 },
      highlight: { lastMove: true, check: true },
    });

    const overlay = document.createElement('div');
    overlay.className = 'gs-frozen-overlay';
    overlay.addEventListener('pointerdown', (e) => this.handlePointerDown(e));
    overlay.addEventListener('pointerup', (e) => this.handlePointerUp(e));
    overlay.addEventListener('pointercancel', (e) => {
      if (!e.isPrimary) return;
      this.clearMoveInput();
      this.opts.onMoveInputChange();
    });
    container.appendChild(overlay);
    this.overlayEl = overlay;
    this.syncOverlayVisual();
  }

  update(params: {
    fen: string;
    orientation: Side;
    lastMoveUci?: string;
    animationMs?: number;
    markedSquares?: string[];
  }): void {
    this.orientation = params.orientation;

    if (this.cg) {
      const lastMove: Key[] | undefined =
        params.lastMoveUci && params.lastMoveUci.length >= 4
          ? [params.lastMoveUci.slice(0, 2) as Key, params.lastMoveUci.slice(2, 4) as Key]
          : undefined;

      this.cg.set({
        fen: params.fen,
        orientation: params.orientation,
        lastMove,
        animation: { duration: params.animationMs ?? 180 },
        viewOnly: true,
      });
    }

    this.syncMarkedSquares(params.markedSquares ?? []);
    this.syncOverlayVisual();
  }

  /** Paints the background of the given squares under the pieces (used for the master's move). */
  private syncMarkedSquares(squares: string[]): void {
    const boardEl = this.host?.querySelector('cg-board');
    if (!boardEl) return;
    boardEl.querySelectorAll(':scope > .gs-marked-square').forEach((el) => el.remove());
    for (const square of squares) {
      const file = square.charCodeAt(0) - 97;
      const rank = Number(square[1]) - 1;
      if (file < 0 || file > 7 || !(rank >= 0 && rank <= 7)) continue;
      const mark = document.createElement('div');
      mark.className = 'gs-marked-square';
      const column = this.orientation === 'white' ? file : 7 - file;
      const row = this.orientation === 'white' ? 7 - rank : rank;
      mark.style.cssText = `left:${column * 12.5}%;top:${row * 12.5}%`;
      boardEl.insertBefore(mark, boardEl.firstChild);
    }
  }

  private squareFromEvent(e: PointerEvent): string | null {
    if (!this.overlayEl) return null;
    const rect = this.overlayEl.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (x < 0 || y < 0 || x >= rect.width || y >= rect.height) return null;

    const col = Math.min(7, Math.max(0, Math.floor((x / rect.width) * 8)));
    const row = Math.min(7, Math.max(0, Math.floor((y / rect.height) * 8)));

    const file = this.orientation === 'white' ? FILES[col] : FILES[7 - col];
    const rank = this.orientation === 'white' ? RANKS[row] : RANKS[7 - row];
    return `${file}${rank}`;
  }

  private handlePointerDown(e: PointerEvent): void {
    if (!e.isPrimary || e.button !== 0) return;
    const sq = this.squareFromEvent(e);
    if (!sq) return;
    const wasPending = this.hasMoveInput();
    this.dragOrigin = sq;
    this.overlayEl?.setPointerCapture(e.pointerId);
    if (!wasPending) this.opts.onMoveInputChange();
  }

  private handlePointerUp(e: PointerEvent): void {
    if (!e.isPrimary || e.button !== 0 || !this.dragOrigin) return;
    const sq = this.squareFromEvent(e);
    const downSq = this.dragOrigin;
    this.dragOrigin = null;
    if (!sq) {
      this.opts.onMoveInputChange();
      return;
    }

    // Case 1: Drag between squares without moving the displayed piece.
    if (downSq && downSq !== sq) {
      this.selectedOrigin = null;
      this.syncOverlayVisual();
      this.opts.onBlindMove(downSq, sq);
      return;
    }

    // Case 2: Click the source square, then the destination.
    if (!this.selectedOrigin) {
      this.selectedOrigin = sq;
      this.syncOverlayVisual();
    } else if (this.selectedOrigin === sq) {
      this.selectedOrigin = null;
      this.syncOverlayVisual();
      this.opts.onMoveInputChange();
    } else {
      const from = this.selectedOrigin;
      this.selectedOrigin = null;
      this.syncOverlayVisual();
      this.opts.onBlindMove(from, sq);
    }
  }

  private syncOverlayVisual(): void {
    if (!this.overlayEl) return;
    this.overlayEl.innerHTML = '';

    if (this.selectedOrigin) {
      const fileIdx = FILES.indexOf(this.selectedOrigin[0]);
      const rankIdx = RANKS.indexOf(this.selectedOrigin[1]);
      if (fileIdx >= 0 && rankIdx >= 0) {
        const col = this.orientation === 'white' ? fileIdx : 7 - fileIdx;
        const row = this.orientation === 'white' ? rankIdx : 7 - rankIdx;
        const marker = document.createElement('div');
        marker.className = 'gs-origin-marker';
        marker.style.left = `${col * 12.5}%`;
        marker.style.top = `${row * 12.5}%`;
        this.overlayEl.appendChild(marker);
      }
    }
  }

  hasMoveInput(): boolean {
    return this.selectedOrigin !== null || this.dragOrigin !== null;
  }

  clearMoveInput(): void {
    this.selectedOrigin = null;
    this.dragOrigin = null;
    this.syncOverlayVisual();
  }

  destroy(): void {
    this.cg?.destroy();
    this.cg = null;
    this.host = null;
    this.overlayEl = null;
  }
}
