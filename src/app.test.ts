import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app";
import type { Backend, DiscoveredPrinter, LabelPreview, PrinterCheck, Settings } from "./backend";

const preview: LabelPreview = {
  id: 42, name: "return-code.png", previewUrl: "data:image/png;base64,AA==",
  layout: {
    sourceWidth: 800, sourceHeight: 1000, widthDots: 696, heightDots: 870, rotated: false,
    artworkWidthMm: 58.928, artworkLengthMm: 73.66, labelLengthMm: 79.5867,
  },
};
const discovered: DiscoveredPrinter = {
  id: "brw123.local.", name: "Brother QL-810W", address: "192.168.1.50", hostname: "brw123.local.",
};

function mockBackend(settings: Settings = { printerAddress: "192.168.1.50" }): Backend {
  return {
    loadSettings: vi.fn().mockResolvedValue(settings),
    saveSettings: vi.fn().mockResolvedValue(undefined),
    discoverPrinters: vi.fn().mockResolvedValue([discovered]),
    testPrinter: vi.fn().mockImplementation(async (address: string) => ({ address })),
    chooseImage: vi.fn().mockResolvedValue("/tmp/qr.png"),
    loadImage: vi.fn().mockResolvedValue(preview),
    loadImageBytes: vi.fn().mockResolvedValue(preview),
    loadBrowserImage: vi.fn().mockResolvedValue(preview),
    pasteImage: vi.fn().mockResolvedValue(preview),
    printImage: vi.fn().mockResolvedValue({ confirmed: false, bytesSent: 123, message: "Sent; no status." }),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe("minimal desktop UI", () => {
  let root: HTMLElement;
  let backend: Backend;
  let app: ReturnType<typeof createApp>;
  const button = (id: string) => root.querySelector<HTMLButtonElement>(`#${id}`)!;
  const input = () => root.querySelector<HTMLInputElement>("#printer-address")!;
  const status = () => root.querySelector("#status-text")!.textContent;
  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  const enter = (value: string) => {
    input().value = value;
    input().dispatchEvent(new Event("input", { bubbles: true }));
  };
  const configure = () => {
    if (button("configure-button").textContent === "Configure") button("configure-button").click();
  };
  const done = () => {
    if (button("configure-button").textContent === "Done") button("configure-button").click();
  };
  const restart = async (replacement: Backend, desktop = true) => {
    app.dispose(); backend = replacement; app = createApp(root, backend, desktop); await app.ready;
  };
  function drop(data: Record<string, string> = {}, files: File[] = []) {
    const transfer = {
      files, types: [...Object.keys(data), ...(files.length ? ["Files"] : [])],
      getData: (type: string) => data[type] ?? "", dropEffect: "none",
    } as unknown as DataTransfer;
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: transfer });
    root.dispatchEvent(event);
    return event;
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    root = document.createElement("div"); document.body.append(root);
    backend = mockBackend(); app = createApp(root, backend, true); await app.ready;
  });
  afterEach(() => {
    app.dispose(); root.remove(); vi.useRealTimers();
  });

  it("shows only status/configure and a clickable drop target on the main screen", () => {
    expect(status()).toBe("192.168.1.50 · Connected");
    expect(button("configure-button").textContent).toBe("Configure");
    expect(button("choose-target").disabled).toBe(false);
    expect(root.querySelector("h1,h2,h3,footer")).toBeNull();
    expect(root.querySelector("#empty-state")!.textContent).toContain("Drop or paste an image");
    expect(root.querySelector("#empty-state")!.textContent).toContain("Click to choose");
    expect(backend.printImage).not.toHaveBeenCalled();
  });

  it("opens configuration automatically on first run, without unsolicited discovery", async () => {
    await restart(mockBackend({ printerAddress: "" }));
    expect(button("configure-button").textContent).toBe("Done");
    expect(root.querySelector<HTMLElement>("#config-screen")!.hidden).toBe(false);
    expect(backend.testPrinter).not.toHaveBeenCalled();
    expect(backend.discoverPrinters).not.toHaveBeenCalled();
    done();
    expect(button("choose-target").disabled).toBe(true);
    expect(root.querySelector("#drop-zone")!.getAttribute("aria-disabled")).toBe("true");
  });

  it("automatically checks a saved printer and refreshes its current address", async () => {
    const next = mockBackend({ printerAddress: "192.168.1.50", printerName: "QL-810W", printerHostname: "brw123.local." });
    vi.mocked(next.testPrinter).mockResolvedValue({ address: "192.168.1.75" });
    await restart(next);
    expect(backend.testPrinter).toHaveBeenCalledExactlyOnceWith("192.168.1.50", "brw123.local.");
    expect(status()).toBe("QL-810W · Connected");
    expect(backend.saveSettings).toHaveBeenCalledWith({
      printerAddress: "192.168.1.75", printerName: "QL-810W", printerHostname: "brw123.local.",
    });
  });

  it("debounces valid partial and completed IP addresses for one second after typing stops", async () => {
    configure(); vi.mocked(backend.testPrinter).mockClear(); vi.mocked(backend.saveSettings).mockClear();
    enter("192.168.1.1");
    await vi.advanceTimersByTimeAsync(800);
    expect(backend.testPrinter).not.toHaveBeenCalled();
    enter("192.168.1.123");
    await vi.advanceTimersByTimeAsync(999);
    expect(backend.testPrinter).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(backend.testPrinter).toHaveBeenCalledExactlyOnceWith("192.168.1.123", undefined);
    expect(status()).toBe("192.168.1.123 · Connected");
    expect(backend.saveSettings).toHaveBeenCalledExactlyOnceWith({
      printerAddress: "192.168.1.123", printerName: "", printerHostname: "",
    });
    expect(button("configure-button").textContent).toBe("Done");
  });

  it("invalidates the active connection immediately during manual editing", () => {
    configure(); enter("192.168.1.");
    expect(status()).toBe("Not connected");
    done();
    expect(button("choose-target").disabled).toBe(true);
  });

  it("does not test invalid or empty input", async () => {
    configure(); vi.mocked(backend.testPrinter).mockClear();
    enter("not an ip"); await vi.advanceTimersByTimeAsync(1000);
    expect(root.querySelector("#config-message")!.textContent).toBe("Enter a valid IP address");
    enter(""); await vi.advanceTimersByTimeAsync(1000);
    expect(backend.testPrinter).not.toHaveBeenCalled();
  });

  it("discovers printers and tests a selection immediately without a debounce or Save click", async () => {
    configure(); button("find-button").click(); await flush();
    expect(backend.discoverPrinters).toHaveBeenCalledTimes(1);
    vi.mocked(backend.testPrinter).mockClear();
    root.querySelector<HTMLButtonElement>(".printer")!.click(); await flush();
    expect(backend.testPrinter).toHaveBeenCalledExactlyOnceWith(discovered.address, discovered.hostname);
    expect(status()).toBe("Brother QL-810W · Connected");
    expect(input().value).toBe(discovered.address);
    expect(button("configure-button").textContent).toBe("Done");
  });

  it("reports an empty discovery result without adding headings or explanatory sections", async () => {
    configure(); vi.mocked(backend.discoverPrinters).mockResolvedValue([]);
    button("find-button").click(); await flush();
    expect(root.querySelector("#discovery-message")!.textContent).toBe("No printers found");
  });

  it("ignores an older successful connection result after a newer manual address", async () => {
    configure();
    const old = deferred<PrinterCheck>();
    vi.mocked(backend.testPrinter).mockImplementation((address) =>
      address === "192.168.1.1" ? old.promise : Promise.resolve({ address }));
    vi.mocked(backend.saveSettings).mockClear();
    enter("192.168.1.1"); await vi.advanceTimersByTimeAsync(1000);
    enter("192.168.1.123"); await vi.advanceTimersByTimeAsync(1000);
    old.resolve({ address: "192.168.1.1" }); await flush();
    expect(status()).toBe("192.168.1.123 · Connected");
    expect(backend.saveSettings).toHaveBeenCalledTimes(1);
    expect(input().value).toBe("192.168.1.123");
  });

  it("ignores stale errors after a newer discovered selection", async () => {
    configure(); const old = deferred<PrinterCheck>();
    vi.mocked(backend.testPrinter).mockImplementation((address) =>
      address === "192.168.1.1" ? old.promise : Promise.resolve({ address }));
    enter("192.168.1.1"); await vi.advanceTimersByTimeAsync(1000);
    button("find-button").click(); await flush();
    root.querySelector<HTMLButtonElement>(".printer")!.click(); await flush();
    old.reject("offline"); await flush();
    expect(status()).toBe("Brother QL-810W · Connected");
  });

  it("serializes saves so an older pending write cannot replace the newest printer", async () => {
    configure(); const oldWrite = deferred<void>();
    vi.mocked(backend.saveSettings).mockClear();
    vi.mocked(backend.saveSettings).mockImplementation((settings) =>
      settings.printerAddress === "192.168.1.1" ? oldWrite.promise : Promise.resolve());
    enter("192.168.1.1"); await vi.advanceTimersByTimeAsync(1000);
    enter("192.168.1.123"); await vi.advanceTimersByTimeAsync(1000);
    expect(backend.saveSettings).toHaveBeenCalledTimes(1);
    oldWrite.resolve(); await flush();
    expect(vi.mocked(backend.saveSettings).mock.calls.at(-1)?.[0].printerAddress).toBe("192.168.1.123");
    expect(status()).toBe("192.168.1.123 · Connected");
  });

  it("disables drop, choose, paste, and print when no active printer is reachable", async () => {
    const next = mockBackend(); vi.mocked(next.testPrinter).mockRejectedValue("offline");
    await restart(next);
    expect(status()).toBe("Printer unavailable");
    button("choose-target").click();
    drop({ "text/uri-list": "https://example.test/qr.png" });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "v", ctrlKey: true }));
    await app.receivePaths(["image.png"]); await flush();
    expect(backend.chooseImage).not.toHaveBeenCalled();
    expect(backend.loadBrowserImage).not.toHaveBeenCalled();
    expect(backend.loadImage).not.toHaveBeenCalled();
    expect(backend.pasteImage).not.toHaveBeenCalled();
    expect(backend.printImage).not.toHaveBeenCalled();
  });

  it("background checks disable an offline printer, then allow reconnection", async () => {
    vi.mocked(backend.testPrinter).mockRejectedValueOnce("offline");
    await vi.advanceTimersByTimeAsync(15000);
    expect(status()).toBe("Printer unavailable");
    expect(button("choose-target").disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(15000);
    expect(status()).toContain("Connected");
    expect(button("choose-target").disabled).toBe(false);
  });

  it("loads by clicking anywhere in the target, then waits for a deliberate Print click", async () => {
    root.querySelector<HTMLElement>(".qr-decoration")!.click(); await flush();
    expect(backend.chooseImage).toHaveBeenCalledTimes(1);
    expect(backend.loadImage).toHaveBeenCalledWith("/tmp/qr.png");
    expect(root.querySelector("img")!.getAttribute("src")).toBe(preview.previewUrl);
    expect(button("print-button").hidden).toBe(false);
    expect(backend.printImage).not.toHaveBeenCalled();
    button("print-button").click(); await flush();
    expect(backend.printImage).toHaveBeenCalledExactlyOnceWith(42, "192.168.1.50");
    expect(backend.chooseImage).toHaveBeenCalledTimes(1);
    expect(status()).toBe("Sent to printer");
    await vi.advanceTimersByTimeAsync(3500);
    expect(status()).toBe("192.168.1.50 · Connected");
  });

  it("clears the loaded image and restores the empty state without changing the printer", async () => {
    expect(button("clear-button").hidden).toBe(true);
    await app.receivePaths(["qr.png"]);
    expect(button("clear-button").hidden).toBe(false);
    expect(button("clear-button").disabled).toBe(false);
    vi.mocked(backend.saveSettings).mockClear();
    button("clear-button").click();
    expect(root.querySelector<HTMLElement>("#empty-state")!.hidden).toBe(false);
    expect(root.querySelector<HTMLImageElement>("#label-preview")!.hidden).toBe(true);
    expect(root.querySelector("img")!.hasAttribute("src")).toBe(false);
    expect(button("print-button").hidden).toBe(true);
    expect(button("clear-button").hidden).toBe(true);
    expect(root.querySelector<HTMLElement>("#image-actions")!.hidden).toBe(true);
    expect(root.querySelector("#drop-zone")!.classList.contains("has-image")).toBe(false);
    expect(status()).toBe("192.168.1.50 · Connected");
    expect(document.activeElement).toBe(button("choose-target"));
    expect(backend.chooseImage).not.toHaveBeenCalled();
    expect(backend.saveSettings).not.toHaveBeenCalled();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true }));
    await flush();
    expect(backend.printImage).not.toHaveBeenCalled();
    expect(status()).toBe("192.168.1.50 · Connected");
  });

  it("allows loading and printing a new image after Clear", async () => {
    await app.receivePaths(["old.png"]);
    button("clear-button").click();
    vi.mocked(backend.loadImage).mockResolvedValue({ ...preview, id: 99 });
    button("choose-target").click(); await flush();
    button("print-button").click(); await flush();
    expect(backend.printImage).toHaveBeenCalledExactlyOnceWith(99, "192.168.1.50");
    expect(button("clear-button").hidden).toBe(true);
    expect(root.querySelector<HTMLElement>("#empty-state")!.hidden).toBe(false);
    expect(status()).toBe("Sent to printer");
  });

  it("disables Clear during image loading and printing", async () => {
    await app.receivePaths(["old.png"]);
    const loading = deferred<LabelPreview>();
    vi.mocked(backend.loadImage).mockReturnValue(loading.promise);
    const pending = app.receivePaths(["new.png"]);
    expect(button("clear-button").disabled).toBe(true);
    button("clear-button").click();
    loading.resolve({ ...preview, id: 99 }); await pending;
    const job = deferred<{ confirmed: boolean; bytesSent: number; message: string }>();
    vi.mocked(backend.printImage).mockReturnValue(job.promise);
    button("print-button").click();
    expect(button("clear-button").disabled).toBe(true);
    button("clear-button").click();
    job.resolve({ confirmed: false, bytesSent: 123, message: "Sent" }); await flush();
    expect(root.querySelector<HTMLElement>("#empty-state")!.hidden).toBe(false);
    expect(backend.printImage).toHaveBeenCalledExactlyOnceWith(99, "192.168.1.50");
  });

  it("prevents duplicate jobs and background checks while printing", async () => {
    await app.receivePaths(["qr.png"]);
    const job = deferred<{ confirmed: boolean; bytesSent: number; message: string }>();
    vi.mocked(backend.printImage).mockReturnValue(job.promise);
    vi.mocked(backend.testPrinter).mockClear();
    button("print-button").click(); button("print-button").click();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true }));
    await vi.advanceTimersByTimeAsync(15000);
    expect(backend.printImage).toHaveBeenCalledTimes(1);
    expect(backend.testPrinter).not.toHaveBeenCalled();
    expect(status()).toBe("Sending…");
    expect(button("configure-button").disabled).toBe(true);
    job.resolve({ confirmed: false, bytesSent: 1, message: "Sent" }); await flush();
  });

  it("blocks preview clicks, keyboard shortcuts, paste, Clear, and drops for the entire print", async () => {
    await app.receivePaths(["qr.png"]);
    const job = deferred<{ confirmed: boolean; bytesSent: number; message: string }>();
    vi.mocked(backend.printImage).mockReturnValue(job.promise);
    vi.mocked(backend.loadImage).mockClear();
    button("print-button").click();
    const zone = root.querySelector("#drop-zone")!;
    expect(zone.getAttribute("aria-disabled")).toBe("true");
    expect(zone.getAttribute("aria-busy")).toBe("true");
    expect(zone.classList.contains("printing")).toBe(true);
    const overlay = root.querySelector<HTMLElement>("#printing-overlay")!;
    expect(overlay.hidden).toBe(false);
    expect(overlay.getAttribute("role")).toBe("progressbar");
    expect(overlay.hasAttribute("aria-valuenow")).toBe(false);
    expect(button("choose-target").disabled).toBe(true);
    expect(button("clear-button").disabled).toBe(true);
    expect(button("print-button").disabled).toBe(true);
    button("choose-target").click(); button("clear-button").click();
    for (const key of ["o", "v", "Enter"]) {
      document.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true }));
    }
    document.dispatchEvent(new Event("paste", { bubbles: true, cancelable: true }));
    drop({ "text/uri-list": "https://example.test/qr.png" });
    await app.receivePaths(["replacement.png"]); await flush();
    expect(backend.chooseImage).not.toHaveBeenCalled();
    expect(backend.loadImage).not.toHaveBeenCalled();
    expect(backend.pasteImage).not.toHaveBeenCalled();
    expect(backend.loadBrowserImage).not.toHaveBeenCalled();
    expect(backend.printImage).toHaveBeenCalledTimes(1);
    job.resolve({ confirmed: false, bytesSent: 123, message: "Sent" }); await flush();
    expect(zone.getAttribute("aria-busy")).toBe("false");
    expect(zone.classList.contains("printing")).toBe(false);
    expect(overlay.hidden).toBe(true);
    expect(root.querySelector<HTMLElement>("#empty-state")!.hidden).toBe(false);
    expect(root.querySelector("img")!.hasAttribute("src")).toBe(false);
    expect(button("print-button").hidden).toBe(true);
    expect(button("clear-button").hidden).toBe(true);
    expect(button("choose-target").disabled).toBe(false);
    expect(document.activeElement).toBe(button("choose-target"));
  });

  it("returns to empty after confirmed completion too, and can accept the next label", async () => {
    vi.mocked(backend.printImage).mockResolvedValue({ confirmed: true, bytesSent: 123, message: "Printed" });
    await app.receivePaths(["first.png"]);
    button("print-button").click(); await flush();
    expect(root.querySelector<HTMLElement>("#empty-state")!.hidden).toBe(false);
    vi.mocked(backend.loadImage).mockResolvedValue({ ...preview, id: 99 });
    await app.receivePaths(["second.png"]);
    button("print-button").click(); await flush();
    expect(vi.mocked(backend.printImage).mock.calls).toEqual([
      [42, "192.168.1.50"], [99, "192.168.1.50"],
    ]);
  });

  it("shows print errors without retrying", async () => {
    await app.receivePaths(["qr.png"]);
    vi.mocked(backend.printImage).mockRejectedValue("Printer: cover is open.");
    button("print-button").click(); await flush();
    expect(status()).toContain("cover is open");
    expect(backend.printImage).toHaveBeenCalledTimes(1);
    expect(root.querySelector<HTMLElement>("#empty-state")!.hidden).toBe(true);
    expect(root.querySelector("img")!.getAttribute("src")).toBe(preview.previewUrl);
    expect(root.querySelector<HTMLElement>("#printing-overlay")!.hidden).toBe(true);
    expect(root.querySelector("#drop-zone")!.getAttribute("aria-busy")).toBe("false");
    expect(button("print-button").disabled).toBe(false);
    expect(button("clear-button").disabled).toBe(false);
  });

  it("accepts browser image drops without navigating or automatically printing", async () => {
    const event = drop({
      "text/html": '<a href="https://example.test/return"><img src="https://cdn.example.test/qr.png"></a>',
      "text/uri-list": "https://example.test/return",
    });
    await flush();
    expect(event.defaultPrevented).toBe(true);
    expect(backend.loadBrowserImage).toHaveBeenCalledExactlyOnceWith("https://cdn.example.test/qr.png");
    expect(backend.printImage).not.toHaveBeenCalled();
  });

  it("accepts embedded image data and saved file bytes", async () => {
    drop({ "text/html": '<img src="data:image/png;base64,AA==">' }); await flush();
    expect(backend.loadBrowserImage).toHaveBeenCalledWith("data:image/png;base64,AA==");
    const file = new File([new Uint8Array([1, 2, 3])], "qr.png", { type: "image/png" });
    Object.defineProperty(file, "arrayBuffer", { value: async () => new Uint8Array([1, 2, 3]).buffer });
    drop({}, [file]); await flush();
    expect(backend.loadImageBytes).toHaveBeenCalledExactlyOnceWith(new Uint8Array([1, 2, 3]), "qr.png");
  });

  it("pastes outside input fields but preserves normal text paste in configuration", async () => {
    configure();
    input().dispatchEvent(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, bubbles: true }));
    expect(backend.pasteImage).not.toHaveBeenCalled();
    done();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "v", ctrlKey: true })); await flush();
    expect(backend.pasteImage).toHaveBeenCalledTimes(1);
    expect(backend.printImage).not.toHaveBeenCalled();
  });

  it("keeps an existing preview when a browser download fails", async () => {
    await app.receivePaths(["qr.png"]);
    vi.mocked(backend.loadBrowserImage).mockRejectedValue("Use Copy Image → Paste image.");
    drop({ "text/uri-list": "https://example.test/private.png" }); await flush();
    expect(status()).toContain("Paste image");
    expect(root.querySelector("img")!.getAttribute("src")).toBe(preview.previewUrl);
  });

  it("never substitutes clipboard data for a private blob drag", async () => {
    drop({ "text/uri-list": "blob:https://example.test/private" }); await flush();
    expect(status()).toContain("Paste image");
    expect(backend.loadBrowserImage).not.toHaveBeenCalled();
    expect(backend.pasteImage).not.toHaveBeenCalled();
  });

  it("rejects multiple dropped images and blocks overlapping loads", async () => {
    await app.receivePaths(["one.png", "two.png"]);
    expect(status()).toContain("one image at a time");
    const image = deferred<LabelPreview>();
    vi.mocked(backend.loadBrowserImage).mockReturnValue(image.promise);
    drop({ "text/uri-list": "https://example.test/one.png" });
    drop({ "text/uri-list": "https://example.test/two.png" });
    expect(backend.loadBrowserImage).toHaveBeenCalledTimes(1);
    image.resolve(preview); await flush();
  });

  it("disposes debounce, poll, and late connection results cleanly", async () => {
    configure(); vi.mocked(backend.testPrinter).mockClear();
    enter("192.168.1.1"); app.dispose();
    await vi.advanceTimersByTimeAsync(20000);
    expect(backend.testPrinter).not.toHaveBeenCalled();
  });

  it("does not call native features in browser-preview mode", async () => {
    await restart(mockBackend(), false);
    button("find-button").click(); done();
    drop({ "text/uri-list": "https://example.test/qr.png" });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "v", ctrlKey: true }));
    await flush();
    expect(status()).toBe("Desktop app required");
    expect(backend.loadSettings).not.toHaveBeenCalled();
    expect(backend.discoverPrinters).not.toHaveBeenCalled();
    expect(backend.loadBrowserImage).not.toHaveBeenCalled();
    expect(backend.pasteImage).not.toHaveBeenCalled();
  });
});
