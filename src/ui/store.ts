import type { Level } from '../game/config';
import type { Controls } from '../game/input';

export interface Settings { minutes: number; level: Level; controls: Controls; shuffle: boolean; night: boolean; quality: number; muted: boolean }
export interface Entry { name: string; score: number; time: number; at: number }

const read = <T>(k: string, d: T): T => { try { return { ...(d as any), ...JSON.parse(localStorage.getItem(k) ?? 'null') }; } catch { return d; } };
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window: play on without saving */ } };

/** quality -1 means "measure this machine and decide". */
export const loadSettings = () => read<Settings>('matsya.settings', { minutes: 5, level: 'normal', controls: 'auto', shuffle: false, night: false, quality: -1, muted: false });
export const saveSettings = (s: Settings) => write('matsya.settings', s);

/** Every dive length and level has its own board. Normal keeps the name the board had before there were levels. */
type Board = Pick<Settings, 'minutes' | 'level'>;
const memory: Record<string, Entry[]> = {};
const id = (b: Board) => `matsya.board.${b.minutes}${b.level === 'normal' ? '' : `.${b.level}`}`;
export function loadBoard(b: Board): Entry[] {
  const k = id(b);
  if (memory[k]) return memory[k];
  try { const v = JSON.parse(localStorage.getItem(k) ?? '[]'); memory[k] = Array.isArray(v) ? v : []; } catch { memory[k] = []; }
  return memory[k];
}
export function saveEntry(b: Board, e: Entry) {
  const rows = [...loadBoard(b), e].sort((a, c) => c.score - a.score || a.time - c.time).slice(0, 10);
  memory[id(b)] = rows; write(id(b), rows);
}
export function clearBoards() {
  for (const minutes of [3, 5, 10, 20]) for (const level of ['easy', 'normal', 'hard'] as Level[]) { const k = id({ minutes, level }); memory[k] = []; write(k, []); }
}
