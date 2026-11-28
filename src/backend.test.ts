import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { nativeBackend } from "./backend";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

describe("native image imports", () => {
  it("transfers file bytes as a binary IPC body, not a JSON number array", async () => {
    const preview = { id: 7, name: "Dropped image" };
    vi.mocked(invoke).mockResolvedValue(preview);
    const bytes = new Uint8Array([1, 2, 3]);
    const result = await nativeBackend.loadImageBytes(bytes, "qr.png");
    expect(invoke).toHaveBeenCalledExactlyOnceWith("load_image_bytes", bytes);
    expect(result.name).toBe("qr.png");
    expect(preview.name).toBe("Dropped image");
  });

  it("uses Rust to fetch browser images, without webview CORS or browser cookies", async () => {
    vi.mocked(invoke).mockResolvedValue({ id: 8 });
    await nativeBackend.loadBrowserImage("https://example.test/qr.png");
    expect(invoke).toHaveBeenCalledExactlyOnceWith("load_browser_image", { source: "https://example.test/qr.png" });
  });
});
