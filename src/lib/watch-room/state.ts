import { randomUUID } from 'crypto';

export const WATCH_ROOM_STATE_KEY = 'watch-room:state:v1';

type WatchRoomState = {
  revision: number;
  rooms: unknown[];
  lifecycle?: string;
  [key: string]: unknown;
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function createWatchRoomLifecycle(): string {
  return randomUUID();
}

export function isWatchRoomLifecycle(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

function parseWatchRoomState(value: unknown): WatchRoomState {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !Array.isArray((value as WatchRoomState).rooms) ||
    !Number.isSafeInteger((value as WatchRoomState).revision)
  )
    throw new Error('觀影室資料無效');
  const state = value as WatchRoomState;
  if (
    state.lifecycle !== undefined &&
    !isWatchRoomLifecycle(state.lifecycle)
  )
    throw new Error('觀影室資料無效');
  return state;
}

/** Lifecycle tokens are database concurrency state, not backup data. */
export function watchRoomStateForBackup(value: unknown): WatchRoomState {
  const state = { ...parseWatchRoomState(value) };
  delete state.lifecycle;
  return state;
}

/** Every restore starts a new lifecycle, even when the backup has no rooms. */
export function watchRoomStateForRestore(value?: unknown): WatchRoomState {
  const state =
    value === undefined
      ? { revision: 0, rooms: [] }
      : parseWatchRoomState(value);
  return { ...state, lifecycle: createWatchRoomLifecycle() };
}
