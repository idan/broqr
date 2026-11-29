import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogView } from "./log-view";
import type { LogBackend, LogSnapshot } from "./log-backend";

function snapshot(messages: string[], options: Partial<LogSnapshot> = {}): LogSnapshot {
  return {
    generation: 1, lastId: messages.length, dropped: 0, reset: true,
    context: ["BroQR 0.2.2", "OS: macOS 26.7.3; architecture: aarch64"],
    entries: messages.map((message, i) => ({
      id: i + 1, timestamp: "2026-01-01T00:00:00Z", level: "INFO", target: "network", message,
    })),
    ...options,
  };
}

describe("Log window", () => {
  let root: HTMLElement;
  let backend: LogBackend;
  let view: ReturnType<typeof createLogView>;
  const text = () => root.querySelector<HTMLTextAreaElement>("#log-text")!.value;
  const button = (id: string) => root.querySelector<HTMLButtonElement>(`#${id}`)!;
  const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

  beforeEach(async () => {
    vi.useFakeTimers();
    root = document.createElement("div"); document.body.append(root);
    backend = {
      getLogs: vi.fn().mockResolvedValue(snapshot(["TCP failed: os_error=65, No route to host"])),
      copyLogs: vi.fn().mockResolvedValue(undefined),
      clearLogs: vi.fn().mockResolvedValue(undefined),
    };
    view = createLogView(root, backend, true);
    await view.ready;
  });
  afterEach(() => { view.dispose(); root.remove(); vi.useRealTimers(); });

  it("shows timestamped entries and OS context as selectable, readonly text", () => {
    expect(text()).toContain("OS: macOS 26.7.3");
    expect(text()).toContain("[2026-01-01T00:00:00Z] INFO network: TCP failed");
    expect(root.querySelector<HTMLTextAreaElement>("#log-text")!.readOnly).toBe(true);
  });

  it("requests incremental updates instead of refetching the complete history", async () => {
    vi.mocked(backend.getLogs).mockResolvedValue(snapshot(["TCP connected"], {
      reset: false, lastId: 2, entries: [{ id: 2, timestamp: "now", level: "INFO", target: "network", message: "TCP connected" }],
    }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(backend.getLogs).toHaveBeenLastCalledWith(1, 1);
    expect(text()).toContain("TCP failed");
    expect(text()).toContain("TCP connected");
  });

  it("resets visible history when the backend clears or rolls over its buffer", async () => {
    vi.mocked(backend.getLogs).mockResolvedValue(snapshot(["fresh"], { generation: 2, dropped: 10 }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(text()).toContain("fresh");
    expect(text()).toContain("10 older entries omitted");
    expect(text()).not.toContain("TCP failed");
  });

  it("copies logs only on an explicit click", async () => {
    expect(backend.copyLogs).not.toHaveBeenCalled();
    button("copy-log").click(); await flush();
    expect(backend.copyLogs).toHaveBeenCalledTimes(1);
    expect(root.querySelector("#log-status")!.textContent).toBe("Copied");
  });

  it("clears entries without clearing the retained OS context", async () => {
    vi.mocked(backend.getLogs).mockResolvedValue(snapshot([], { generation: 2, lastId: 1 }));
    button("clear-log").click(); await flush();
    expect(backend.clearLogs).toHaveBeenCalledTimes(1);
    expect(text()).not.toContain("TCP failed");
    expect(text()).toContain("macOS 26.7.3");
  });

  it("does not resurrect an old snapshot that completes after Clear", async () => {
    let complete!: (result: LogSnapshot) => void;
    vi.mocked(backend.getLogs).mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }));
    await vi.advanceTimersByTimeAsync(1000);
    button("clear-log").click(); await flush();
    complete(snapshot(["stale"])); await flush();
    expect(text()).not.toContain("stale");
    expect(text()).not.toContain("TCP failed");
    vi.mocked(backend.getLogs).mockResolvedValue(snapshot(["new"], { generation: 2 }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(text()).toContain("new");
  });

  it("renders entries literally without executing or inserting markup", async () => {
    vi.mocked(backend.getLogs).mockResolvedValue(snapshot(['<img src=x onerror="alert(1)">']));
    await vi.advanceTimersByTimeAsync(1000);
    expect(text()).toContain('<img src=x onerror="alert(1)">');
    expect(root.querySelector("img")).toBeNull();
  });

  it("does not allow dragged URLs or files to navigate away from the log", () => {
    const event = new Event("drop", { bubbles: true, cancelable: true });
    root.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("stops polling when closed and does not invoke native features in browser mode", async () => {
    view.dispose();
    vi.mocked(backend.getLogs).mockClear();
    await vi.advanceTimersByTimeAsync(2000);
    expect(backend.getLogs).not.toHaveBeenCalled();
    view = createLogView(root, backend, false); await view.ready;
    button("copy-log").click(); button("clear-log").click();
    expect(backend.getLogs).not.toHaveBeenCalled();
    expect(backend.copyLogs).not.toHaveBeenCalled();
    expect(button("copy-log").disabled).toBe(true);
  });
});
