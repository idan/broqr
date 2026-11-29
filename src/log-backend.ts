import { invoke } from "@tauri-apps/api/core";

export interface LogEntry {
  id: number;
  timestamp: string;
  level: string;
  target: string;
  message: string;
}
export interface LogSnapshot {
  generation: number;
  lastId: number;
  dropped: number;
  reset: boolean;
  context: string[];
  entries: LogEntry[];
}
export interface LogBackend {
  getLogs(afterId: number, generation?: number): Promise<LogSnapshot>;
  copyLogs(): Promise<void>;
  clearLogs(): Promise<void>;
}
export const nativeLogBackend: LogBackend = {
  getLogs: (afterId, generation) => invoke("get_logs", { afterId, generation: generation ?? null }),
  copyLogs: () => invoke("copy_logs"),
  clearLogs: () => invoke("clear_logs"),
};
