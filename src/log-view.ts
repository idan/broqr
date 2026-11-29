import type { LogBackend, LogEntry, LogSnapshot } from "./log-backend";

const MAX_ENTRIES = 500;

export function createLogView(root: HTMLElement, backend: LogBackend, desktop: boolean) {
  root.innerHTML = `
    <main class="log-view">
      <div class="log-toolbar">
        <span id="log-status" role="status" aria-live="polite">Session log</span>
        <button id="copy-log" type="button">Copy</button>
        <button id="clear-log" type="button">Clear</button>
      </div>
      <textarea id="log-text" readonly aria-label="Diagnostic log" spellcheck="false"></textarea>
      <p class="log-hint">Includes local network addresses and device names. Review before sharing.</p>
    </main>
  `;
  const field = root.querySelector<HTMLTextAreaElement>("#log-text")!;
  const status = root.querySelector<HTMLElement>("#log-status")!;
  const copy = root.querySelector<HTMLButtonElement>("#copy-log")!;
  const clear = root.querySelector<HTMLButtonElement>("#clear-log")!;
  let entries: LogEntry[] = [];
  let context: string[] = [];
  let dropped = 0;
  let generation: number | undefined;
  let afterId = 0;
  let disposed = false;
  let reading = false;
  let acting = false;
  let readRevision = 0;

  function render(snapshot: LogSnapshot) {
    if (snapshot.reset) entries = [];
    entries.push(...snapshot.entries);
    entries = entries.slice(-MAX_ENTRIES);
    context = snapshot.context;
    dropped = snapshot.dropped;
    generation = snapshot.generation;
    afterId = snapshot.lastId;
    const lines = [...context, ""];
    if (dropped) lines.push(`${dropped} older entries omitted`);
    lines.push(...entries.map((entry) => `[${entry.timestamp}] ${entry.level} ${entry.target}: ${entry.message}`));
    const text = lines.join("\n");
    if (field.value !== text) {
      const atBottom = field.scrollHeight - field.scrollTop - field.clientHeight < 30;
      const top = field.scrollTop;
      const start = field.selectionStart;
      const end = field.selectionEnd;
      field.value = text;
      field.setSelectionRange(Math.min(start, text.length), Math.min(end, text.length));
      field.scrollTop = atBottom ? field.scrollHeight : top;
    }
  }

  async function read() {
    if (!desktop || disposed || reading) return;
    reading = true;
    const token = readRevision;
    try {
      const snapshot = await backend.getLogs(afterId, generation);
      if (!disposed && token === readRevision) render(snapshot);
    } catch (error) {
      if (!disposed && token === readRevision) status.textContent = `Could not read log: ${error instanceof Error ? error.message : String(error)}`;
    } finally { reading = false; }
  }

  async function action(kind: "copy" | "clear") {
    if (!desktop || disposed || acting) return;
    acting = true;
    copy.disabled = clear.disabled = true;
    try {
      if (kind === "copy") {
        await backend.copyLogs();
        if (!disposed) status.textContent = "Copied";
      } else {
        await backend.clearLogs();
        // Invalidate an older snapshot already in flight, then fetch from the
        // new generation. Its response must not resurrect cleared entries.
        readRevision += 1;
        entries = [];
        dropped = 0;
        field.value = [...context, ""].join("\n");
        generation = undefined;
        afterId = 0;
        await read();
        if (!disposed) status.textContent = "Session log";
      }
    } catch (error) {
      if (!disposed) status.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      acting = false;
      if (!disposed) copy.disabled = clear.disabled = false;
    }
  }

  const copyClick = () => { void action("copy"); };
  const clearClick = () => { void action("clear"); };
  copy.addEventListener("click", copyClick);
  clear.addEventListener("click", clearClick);
  const preventDrop = (event: Event) => event.preventDefault();
  document.addEventListener("dragover", preventDrop);
  document.addEventListener("drop", preventDrop);
  copy.disabled = clear.disabled = !desktop;
  if (!desktop) status.textContent = "Open the desktop app to view its log";
  const ready = read();
  const poll = setInterval(() => { if (!acting) void read(); }, 1000);
  return {
    ready,
    dispose() {
      disposed = true;
      clearInterval(poll);
      copy.removeEventListener("click", copyClick);
      clear.removeEventListener("click", clearClick);
      document.removeEventListener("dragover", preventDrop);
      document.removeEventListener("drop", preventDrop);
    },
  };
}
