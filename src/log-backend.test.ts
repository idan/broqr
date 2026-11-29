import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { nativeLogBackend } from "./log-backend";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

it("uses only diagnostic commands and passes a precise incremental cursor", async () => {
  vi.mocked(invoke).mockResolvedValue(undefined);
  await nativeLogBackend.getLogs(0);
  expect(invoke).toHaveBeenLastCalledWith("get_logs", { afterId: 0, generation: null });
  await nativeLogBackend.getLogs(10, 2);
  expect(invoke).toHaveBeenLastCalledWith("get_logs", { afterId: 10, generation: 2 });
  await nativeLogBackend.copyLogs();
  expect(invoke).toHaveBeenLastCalledWith("copy_logs");
  await nativeLogBackend.clearLogs();
  expect(invoke).toHaveBeenLastCalledWith("clear_logs");
});
