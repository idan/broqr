import { describe, expect, it } from "vitest";
import { canDrop, captureDrop, MAX_FILE_BYTES } from "./drop";

function transfer(data: Record<string, string | undefined> = {}, files: File[] = []): DataTransfer {
  return {
    files, types: [...Object.keys(data), ...(files.length ? ["Files"] : [])],
    getData: (type: string) => data[type] ?? "",
  } as unknown as DataTransfer;
}

describe("browser drag data", () => {
  it("prefers the image src over a surrounding link's URL", () => {
    const dropped = captureDrop(transfer({
      "text/html": '<a href="https://example.test/return"><img src="https://cdn.example.test/qr.png?token=1&amp;x=2"></a>',
      "text/uri-list": "https://example.test/return",
    }));
    expect(dropped).toEqual({ kind: "url", url: "https://cdn.example.test/qr.png?token=1&x=2" });
  });

  it("accepts Chrome/Edge URI lists, Firefox URL+title, and plain image URLs", () => {
    for (const data of [
      { "text/uri-list": "# image\r\nhttps://example.test/qr.png\r\n" },
      { "text/x-moz-url": "https://example.test/qr.png\nQR image title" },
      { "text/plain": "https://example.test/qr.png" },
    ]) expect(captureDrop(transfer(data))).toEqual({ kind: "url", url: "https://example.test/qr.png" });
  });

  it("accepts embedded image data and resolves relative sources with a supplied base", () => {
    expect(captureDrop(transfer({ "text/html": '<img src="data:image/png;base64,AA==">' })))
      .toEqual({ kind: "url", url: "data:image/png;base64,AA==" });
    expect(captureDrop(transfer({
      "text/html": '<img src="/qr.png">',
      "text/uri-list": "https://example.test/return",
    }))).toEqual({ kind: "url", url: "https://example.test/qr.png" });
  });

  it("prefers provided file bytes, even for a browser-private blob URL", () => {
    const file = new File(["pixels"], "qr.png", { type: "image/png" });
    expect(captureDrop(transfer({ "text/uri-list": "blob:https://example.test/qr" }, [file])))
      .toEqual({ kind: "file", file });
  });

  it("uses the URL when a browser offers only a zero-sized virtual file", () => {
    const file = new File([], "qr.png", { type: "image/png" });
    expect(captureDrop(transfer({ "text/uri-list": "https://example.test/qr.png" }, [file])))
      .toEqual({ kind: "url", url: "https://example.test/qr.png" });
  });

  it("does not insert or execute dropped HTML", () => {
    const before = document.body.innerHTML;
    expect(captureDrop(transfer({
      "text/html": '<script>throw Error("executed")</script><iframe src="https://example.test"></iframe><img src="https://example.test/qr.png" onload="alert(1)">',
    }))).toEqual({ kind: "url", url: "https://example.test/qr.png" });
    expect(document.body.innerHTML).toBe(before);
  });

  it("rejects ambiguous multiple images and URLs", () => {
    for (const data of [
      { "text/html": '<img src="https://example.test/1.png"><img src="https://example.test/2.png">' },
      { "text/uri-list": "https://example.test/1.png\nhttps://example.test/2.png" },
    ]) expect(() => captureDrop(transfer(data))).toThrow("one image at a time");
    expect(() => captureDrop(transfer({}, [new File(["1"], "1.png"), new File(["2"], "2.png")])))
      .toThrow("one image at a time");
  });

  it("rejects unsupported and private sources with a useful paste fallback", () => {
    for (const url of ["javascript:alert(1)", "file:///secret.png", "data:text/html,bad", "blob:https://example.test/private", "https://user:password@example.test/qr"]) {
      expect(() => captureDrop(transfer({ "text/uri-list": url }))).toThrow();
    }
    expect(() => captureDrop(transfer({ "text/uri-list": "blob:https://example.test/private" })))
      .toThrow("Paste image");
    expect(() => captureDrop(null)).toThrow("No image");
  });

  it("rejects oversized files before reading bytes and recognizes protected-mode drag types", () => {
    const file = { size: MAX_FILE_BYTES + 1, name: "large.png" } as File;
    expect(() => captureDrop(transfer({}, [file]))).toThrow("32 MiB");
    expect(canDrop(transfer({ "text/html": "" }))).toBe(true);
    expect(canDrop(transfer({}, [file]))).toBe(true);
    expect(canDrop(null)).toBe(false);
  });
});
