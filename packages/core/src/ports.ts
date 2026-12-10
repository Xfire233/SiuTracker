import type { AppState } from './types';

export interface StoragePort {
  load(): Promise<AppState | null>;
  save(state: AppState): Promise<void>;
}

export interface ClockPort {
  nowIso(): string;
  todayYmd(): string;
  nowLocalIso(): string;
}

export type IdGenerator = () => string;
