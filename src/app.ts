import type { Backend, DiscoveredPrinter, LabelPreview, Settings } from "./backend";
import { validAddress } from "./address";
import { canDrop, captureDrop, MAX_FILE_BYTES } from "./drop";

const qrIcon = `<svg viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
  <path fill-rule="evenodd" d="M2 2h12v12H2zm3 3v6h6V5zM18 2h12v12H18zm3 3v6h6V5zM2 18h12v12H2zm3 3v6h6v-6z"/>
  <path d="M7 7h2v2H7zM23 7h2v2h-2zM7 23h2v2H7zM18 18h4v4h-4zM26 18h4v4h-4zM22 22h4v4h-4zM18 26h4v4h-4zM26 26h4v4h-4z"/>
</svg>`;

type Candidate = { address: string; name: string; hostname: string };
type Phase = "offline" | "checking" | "connected" | "unavailable";

export function createApp(root: HTMLElement, backend: Backend, desktop: boolean) {
  root.innerHTML = `
    <main class="app">
      <div class="statusbar">
        <div id="status" role="status" aria-live="polite" data-tone="offline">
          <span class="status-dot" aria-hidden="true"></span><span id="status-text">Not connected</span>
        </div>
        <button id="configure-button" type="button">Configure</button>
      </div>
      <div id="config-screen" class="config-screen" hidden>
        <button id="find-button" type="button">Find printers</button>
        <div id="printer-list" class="printer-list" role="group" aria-label="Discovered printers"></div>
        <p id="discovery-message" class="hint" role="status" hidden></p>
        <input id="printer-address" type="text" placeholder="Printer IP address" aria-label="Printer IP address" autocomplete="off" autocapitalize="off" spellcheck="false" />
        <p id="config-message" class="hint" role="status" hidden></p>
      </div>
      <div id="drop-zone" class="drop-zone" aria-disabled="true">
        <button id="choose-target" class="choose-target" type="button" aria-label="Choose an image">
          <span id="empty-state" class="empty-state">
            <span class="qr-decoration">${qrIcon}</span>
            <span class="drop-instruction">Drop or paste an image</span>
            <span class="choose-instruction">Click to choose</span>
          </span>
          <img id="label-preview" alt="Image preview" draggable="false" hidden />
        </button>
        <div id="image-actions" class="image-actions" hidden>
          <button id="print-button" class="print-button" type="button" hidden>Print</button>
          <button id="clear-button" class="clear-button" type="button" hidden>Clear</button>
        </div>
        <div id="drop-overlay" class="drop-overlay" aria-hidden="true" hidden></div>
        <div id="printing-overlay" class="printing-overlay" role="progressbar" aria-label="Sending label to printer" hidden>
          <span class="print-scanline" aria-hidden="true"></span>
        </div>
      </div>
    </main>
  `;

  const el = <T extends HTMLElement = HTMLElement>(id: string): T => root.querySelector<T>(`#${id}`)!;
  const input = el<HTMLInputElement>("printer-address");
  const configButton = el<HTMLButtonElement>("configure-button");
  const chooseButton = el<HTMLButtonElement>("choose-target");
  const printButton = el<HTMLButtonElement>("print-button");
  const clearButton = el<HTMLButtonElement>("clear-button");
  const findButton = el<HTMLButtonElement>("find-button");
  const cleanups: Array<() => void> = [];
  let label: LabelPreview | null = null;
  let configuration = true;
  let starting = desktop;
  let phase: Phase = "offline";
  let active: Candidate | null = null;
  let candidate: Candidate | null = null;
  let draftAddress = "";
  let revision = 0;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let operation: string | null = null;
  let notice = "";
  let configMessage = "";
  let discoveryMessage = "";
  let discovering = false;
  let printers: DiscoveredPrinter[] = [];
  let dragDepth = 0;
  let disposed = false;
  let checking = false;
  let saveQueue = Promise.resolve();

  function listen(target: EventTarget, name: string, handler: EventListener) {
    target.addEventListener(name, handler);
    cleanups.push(() => target.removeEventListener(name, handler));
  }

  function showNotice(message: string, temporary = false) {
    clearTimeout(noticeTimer);
    notice = message;
    if (temporary) noticeTimer = setTimeout(() => { notice = ""; render(); }, 3500);
  }

  function enabled() {
    return desktop && !starting && !configuration && phase === "connected" && active !== null && !operation;
  }

  function setDropActive(value: boolean) {
    const show = value && enabled();
    el("drop-overlay").hidden = !show;
    el("drop-zone").classList.toggle("dragging", show);
  }

  function renderPrinters() {
    el("printer-list").replaceChildren(...printers.map((printer) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "printer";
      button.disabled = !desktop || !!operation;
      const selected = candidate?.address === printer.address
        || !!candidate?.hostname && candidate.hostname === printer.hostname;
      button.setAttribute("aria-pressed", String(selected));
      const mark = document.createElement("span");
      mark.className = "selection-mark";
      mark.textContent = selected ? "●" : "○";
      const name = document.createElement("span");
      name.className = "printer-name";
      name.textContent = printer.name;
      const address = document.createElement("span");
      address.className = "printer-ip";
      address.textContent = printer.address;
      button.append(mark, name, address);
      button.addEventListener("click", () => { void select({
        address: printer.address, name: printer.name, hostname: printer.hostname,
      }); });
      return button;
    }));
  }

  function updateScanBounds() {
    if (disposed || operation !== "Sending…" || !label) return;
    const zone = el("drop-zone");
    const image = el<HTMLImageElement>("label-preview").getBoundingClientRect();
    const bounds = zone.getBoundingClientRect();
    const overlay = el("printing-overlay");
    overlay.style.left = `${image.left - bounds.left - zone.clientLeft}px`;
    overlay.style.top = `${image.top - bounds.top - zone.clientTop}px`;
    overlay.style.width = `${image.width}px`;
    overlay.style.height = `${image.height}px`;
  }

  function render() {
    if (disposed) return;
    const connection = phase === "connected" && active
      ? `${active.name || active.address} · Connected`
      : phase === "checking" || starting ? "Connecting…"
      : phase === "unavailable" ? "Printer unavailable" : "Not connected";
    el("status-text").textContent = !desktop ? "Desktop app required" : operation || notice || connection;
    el("status").dataset.tone = operation || phase === "checking" || starting
      ? "working" : notice ? "notice" : phase;
    el("status").title = phase === "connected" ? "Printing endpoint reachable" : "";
    configButton.textContent = configuration ? "Done" : "Configure";
    configButton.disabled = starting || !!operation;
    el("config-screen").hidden = !configuration;
    el("drop-zone").hidden = configuration;
    el("drop-zone").setAttribute("aria-disabled", String(!enabled()));
    const printing = operation === "Sending…";
    el("drop-zone").setAttribute("aria-busy", String(printing));
    el("drop-zone").classList.toggle("printing", printing);
    el("printing-overlay").hidden = !printing || !label;
    chooseButton.disabled = !enabled();
    printButton.disabled = !enabled() || !label;
    printButton.hidden = !label;
    clearButton.disabled = !enabled() || !label;
    clearButton.hidden = !label;
    el("image-actions").hidden = !label;
    findButton.disabled = !desktop || starting || discovering || !!operation;
    findButton.textContent = discovering ? "Searching…" : "Find printers";
    input.disabled = !desktop || starting || !!operation;
    if (input.value !== draftAddress) input.value = draftAddress;
    el("config-message").textContent = configMessage;
    el("config-message").hidden = !configMessage;
    el("discovery-message").textContent = discoveryMessage;
    el("discovery-message").hidden = !discoveryMessage;
    el("empty-state").hidden = !!label;
    const image = el<HTMLImageElement>("label-preview");
    image.hidden = !label;
    if (label && image.getAttribute("src") !== label.previewUrl) image.src = label.previewUrl;
    if (!label) image.removeAttribute("src");
    el("drop-zone").classList.toggle("has-image", !!label);
    updateScanBounds();
    if (!enabled()) setDropActive(false);
    renderPrinters();
  }

  function persist(printer: Candidate, token: number) {
    // Serialize writes so an older in-flight save cannot finish after a newer
    // save and leave the wrong printer on disk.
    saveQueue = saveQueue.then(async () => {
      if (disposed || token !== revision) return;
      const settings: Settings = {
        printerAddress: printer.address, printerName: printer.name, printerHostname: printer.hostname,
      };
      try { await backend.saveSettings(settings); }
      catch {
        if (!disposed && token === revision) { configMessage = "Could not save printer"; render(); }
      }
    });
    return saveQueue;
  }

  async function check(next: Candidate, token: number, background = false) {
    if (!desktop || disposed || token !== revision) return;
    checking = true;
    if (!background || !active) phase = "checking";
    render();
    try {
      const result = await backend.testPrinter(next.address, next.hostname || undefined);
      if (disposed || token !== revision) return;
      const connected = { ...next, address: result.address };
      const changed = !active || active.address !== connected.address;
      active = connected;
      candidate = connected;
      draftAddress = connected.address;
      phase = "connected";
      configMessage = "";
      if (!background || changed) await persist(connected, token);
    } catch {
      if (disposed || token !== revision) return;
      active = null;
      phase = "unavailable";
    } finally {
      if (!disposed && token === revision) { checking = false; render(); }
    }
  }

  function invalidate() {
    clearTimeout(debounce);
    debounce = undefined;
    revision += 1;
    checking = false;
    notice = "";
    configMessage = "";
    active = null;
    candidate = null;
    phase = "offline";
    return revision;
  }

  function select(next: Candidate) {
    if (!desktop || starting || operation) return Promise.resolve();
    const token = invalidate();
    draftAddress = next.address;
    candidate = next;
    return check(next, token);
  }

  async function discover() {
    if (!desktop || starting || discovering || operation) return;
    discovering = true;
    discoveryMessage = "";
    printers = [];
    render();
    try {
      const results = await backend.discoverPrinters();
      if (disposed) return;
      printers = results;
      if (!results.length) discoveryMessage = "No printers found";
    } catch (error) {
      if (!disposed) discoveryMessage = error instanceof Error ? error.message : String(error);
    } finally {
      if (!disposed) { discovering = false; render(); }
    }
  }

  async function perform(message: string, action: () => Promise<void>) {
    if (!enabled()) return;
    operation = message;
    showNotice("");
    dragDepth = 0;
    setDropActive(false);
    render();
    try { await action(); }
    catch (error) { showNotice(error instanceof Error ? error.message : String(error)); }
    finally { operation = null; render(); }
  }

  const accept = (preview: LabelPreview) => { label = preview; };
  const choose = () => perform("Loading…", async () => {
    const path = await backend.chooseImage();
    if (path) accept(await backend.loadImage(path));
  });
  const paste = () => perform("Loading…", async () => accept(await backend.pasteImage()));
  const print = async () => {
    if (!label) return;
    await perform("Sending…", async () => {
      if (!label || !active) return;
      await backend.printImage(label.id, active.address);
      if (disposed) return;
      label = null;
      showNotice("Sent to printer", true);
    });
    if (!disposed && !label && enabled()) chooseButton.focus();
  };
  const receiveDrop = (transfer: DataTransfer | null) => perform("Loading…", async () => {
    const source = captureDrop(transfer);
    if (source.kind === "file") {
      const bytes = new Uint8Array(await source.file.arrayBuffer());
      if (bytes.byteLength > MAX_FILE_BYTES) throw new Error("The image is too large. The limit is 32 MiB.");
      accept(await backend.loadImageBytes(bytes, source.file.name));
    } else accept(await backend.loadBrowserImage(source.url));
  });

  listen(configButton, "click", () => {
    configuration = !configuration;
    showNotice("");
    render();
    if (configuration) input.focus();
  });
  listen(findButton, "click", () => { void discover(); });
  listen(input, "input", () => {
    const token = invalidate();
    draftAddress = input.value;
    render();
    debounce = setTimeout(() => {
      debounce = undefined;
      if (disposed || token !== revision) return;
      const address = draftAddress.trim();
      if (!address) return;
      if (!validAddress(address)) {
        configMessage = "Enter a valid IP address";
        render();
        return;
      }
      candidate = { address, name: "", hostname: "" };
      void check(candidate, token);
    }, 1000);
  });
  listen(input, "keydown", (event) => {
    if ((event as KeyboardEvent).key === "Enter") event.preventDefault();
  });
  listen(el("label-preview"), "load", updateScanBounds);
  listen(window, "resize", updateScanBounds);
  listen(chooseButton, "click", () => { void choose(); });
  listen(printButton, "click", () => { void print(); });
  listen(clearButton, "click", () => {
    if (!enabled() || !label) return;
    label = null;
    showNotice("");
    render();
    chooseButton.focus();
  });

  const editing = (target: EventTarget | null) => target instanceof HTMLElement
    && (target.matches("input, textarea") || target.isContentEditable);
  listen(document, "keydown", (event) => {
    const key = event as KeyboardEvent;
    if (!(key.ctrlKey || key.metaKey) || key.altKey || key.repeat || editing(key.target)) return;
    if (key.key.toLowerCase() === "o") { key.preventDefault(); void choose(); }
    else if (key.key.toLowerCase() === "v") { key.preventDefault(); void paste(); }
    else if (key.key === "Enter") { key.preventDefault(); void print(); }
  });
  listen(document, "paste", (event) => {
    if (editing(event.target)) return;
    event.preventDefault();
    void paste();
  });
  listen(document, "dragenter", (event) => {
    event.preventDefault();
    if (enabled() && canDrop((event as DragEvent).dataTransfer)) {
      dragDepth += 1; setDropActive(true);
    }
  });
  listen(document, "dragover", (event) => {
    event.preventDefault();
    const transfer = (event as DragEvent).dataTransfer;
    const allowed = enabled() && canDrop(transfer);
    if (transfer) transfer.dropEffect = allowed ? "copy" : "none";
    setDropActive(allowed);
  });
  listen(document, "dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) setDropActive(false);
  });
  listen(document, "drop", (event) => {
    event.preventDefault(); dragDepth = 0; setDropActive(false);
    void receiveDrop((event as DragEvent).dataTransfer);
  });

  const poll = setInterval(() => {
    if (disposed || starting || operation || checking || debounce || !candidate) return;
    void check(candidate, revision, true);
  }, 15000);

  render();
  const ready = (async () => {
    if (!desktop) return;
    const token = revision;
    try {
      const saved = await backend.loadSettings();
      if (disposed || token !== revision) return;
      starting = false;
      if (saved.printerAddress && validAddress(saved.printerAddress)) {
        configuration = false;
        candidate = { address: saved.printerAddress, name: saved.printerName || "", hostname: saved.printerHostname || "" };
        draftAddress = candidate.address;
        await check(candidate, token);
      }
    } catch {
      if (!disposed && token === revision) { configuration = true; configMessage = "Could not read saved printer"; }
    } finally { starting = false; render(); }
  })();

  return {
    ready,
    setDropActive,
    receiveDrop,
    receivePaths(paths: string[]) {
      return perform("Loading…", async () => {
        if (paths.length !== 1) throw new Error("Drop one image at a time.");
        accept(await backend.loadImage(paths[0]));
      });
    },
    dispose() {
      disposed = true;
      revision += 1;
      clearTimeout(debounce);
      clearTimeout(noticeTimer);
      clearInterval(poll);
      cleanups.forEach((remove) => remove());
    },
  };
}
