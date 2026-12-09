/** Board colors and piece sets, chosen in the board menu and kept in this browser. */
export const BOARD_THEMES = ['brown', 'blue', 'green', 'ic', 'purple', 'blue2', 'blue3', 'grey', 'olive', 'pink'] as const;
export const PIECE_SETS = ['cburnett', 'merida', 'alpha', 'companion', 'staunty', 'maestro', 'kosal', 'mpchess', 'spatial'] as const;

export type BoardTheme = typeof BOARD_THEMES[number];
export type PieceSet = typeof PIECE_SETS[number];
export interface Appearance { board: BoardTheme; pieces: PieceSet }

export const DEFAULT_APPEARANCE: Appearance = { board: 'brown', pieces: 'cburnett' };
const STORAGE_KEY = 'savorchess.appearance';

export function loadAppearance(): Appearance {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<Appearance> | null;
    return {
      board: BOARD_THEMES.find((theme) => theme === saved?.board) ?? DEFAULT_APPEARANCE.board,
      pieces: PIECE_SETS.find((set) => set === saved?.pieces) ?? DEFAULT_APPEARANCE.pieces,
    };
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

export function applyAppearance(appearance: Appearance): void {
  document.documentElement.dataset.board = appearance.board;
  document.documentElement.dataset.pieces = appearance.pieces;
}

export function saveAppearance(appearance: Appearance): void {
  applyAppearance(appearance);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(appearance));
  } catch {
    // The choice still applies until the page is closed.
  }
}
