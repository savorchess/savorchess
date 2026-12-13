/** Time the engine may spend on each position, chosen in the engine menu and kept in this browser. */
export const ENGINE_MOVE_MS_MIN = 250;
export const ENGINE_MOVE_MS_MAX = 10_000;
export const ENGINE_MOVE_MS_STEP = 250;
const STORAGE_KEY = 'savorchess.engineMoveMs';

export function clampEngineMoveMs(value: number): number {
  if (!Number.isFinite(value)) return ENGINE_MOVE_MS_MIN;
  const stepped = Math.round(value / ENGINE_MOVE_MS_STEP) * ENGINE_MOVE_MS_STEP;
  return Math.max(ENGINE_MOVE_MS_MIN, Math.min(ENGINE_MOVE_MS_MAX, stepped));
}

export function loadEngineMoveMs(): number {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === null ? ENGINE_MOVE_MS_MIN : clampEngineMoveMs(Number(saved));
  } catch {
    return ENGINE_MOVE_MS_MIN;
  }
}

export function saveEngineMoveMs(value: number): number {
  const clamped = clampEngineMoveMs(value);
  try {
    localStorage.setItem(STORAGE_KEY, String(clamped));
  } catch {
    // The choice still applies until the page closes.
  }
  return clamped;
}
