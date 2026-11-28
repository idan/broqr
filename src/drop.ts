/** Capture drag data synchronously: browsers clear DataTransfer after drop returns. */
export type DroppedImage =
  | { kind: "file"; file: File }
  | { kind: "url"; url: string };

export const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_TEXT_LENGTH = 48 * 1024 * 1024;

function text(transfer: DataTransfer, type: string): string {
  const value = transfer.getData(type).trim();
  if (value.length > MAX_TEXT_LENGTH) throw new Error("The dropped image reference is too large.");
  return value;
}

function urlList(value: string): string | undefined {
  const lines = value.split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  if (lines.length > 1) throw new Error("Drop one image at a time.");
  return lines[0];
}

function validateUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new Error("The browser did not supply a usable image URL. Use Copy Image, then Paste image."); }
  if (url.protocol === "blob:") {
    throw new Error("Only your browser can read this private blob URL. Use Copy Image, then Paste image.");
  }
  if (!["https:", "http:", "data:"].includes(url.protocol)) {
    throw new Error("Drop an image file or an HTTP(S) image, or use Copy Image → Paste image.");
  }
  if (url.username || url.password) throw new Error("Image URLs containing login credentials are not accepted.");
  if (url.protocol === "data:" && !/^data:image\//i.test(value)) {
    throw new Error("The dropped data is not an image.");
  }
  // Keep the original string: signed image URLs must not have their query rewritten.
  return value;
}

export function canDrop(transfer: DataTransfer | null): boolean {
  return transfer !== null && Array.from(transfer.types).some((type) =>
    ["Files", "text/html", "text/uri-list", "text/x-moz-url", "text/plain"].includes(type));
}

export function captureDrop(transfer: DataTransfer | null): DroppedImage {
  if (!transfer) throw new Error("No image was supplied by the drag. Use Choose image or Paste image.");
  const files = Array.from(transfer.files);
  if (files.length > 1) throw new Error("Drop one image at a time.");
  const file = files[0];
  if (file && file.size > MAX_FILE_BYTES) throw new Error("The image is too large. The limit is 32 MiB.");
  if (file && file.size > 0) return { kind: "file", file };

  // A template's content is inert. Never insert dropped HTML into the live DOM,
  // run its scripts, or fetch its images from the webview.
  const html = text(transfer, "text/html");
  if (html) {
    const template = document.createElement("template");
    template.innerHTML = html;
    const images = template.content.querySelectorAll("img[src]");
    if (images.length > 1) throw new Error("Drop one image at a time.");
    if (images.length === 1) {
      const source = images[0].getAttribute("src")?.trim();
      if (source) {
        let absolute = source;
        if (!/^[a-z][a-z0-9+.-]*:/i.test(source)) {
          const base = urlList(text(transfer, "text/uri-list"))
            ?? text(transfer, "text/x-moz-url").split(/\r?\n/)[0];
          if (!base) throw new Error("The browser supplied a relative image URL. Use Copy Image, then Paste image.");
          try { absolute = new URL(source, base).href; }
          catch { throw new Error("The browser did not supply a usable image URL. Use Copy Image, then Paste image."); }
        }
        return { kind: "url", url: validateUrl(absolute) };
      }
    }
  }

  // Firefox supplies URL + title in text/x-moz-url. URI lists can include comments.
  const url = urlList(text(transfer, "text/uri-list"))
    ?? (text(transfer, "text/x-moz-url").split(/\r?\n/)[0]
      || urlList(text(transfer, "text/plain")));
  if (url) return { kind: "url", url: validateUrl(url) };
  if (file) return { kind: "file", file }; // Empty file: Rust will report a decode error.
  throw new Error("Drop an image file or drag the image itself from your browser. You can also use Copy Image → Paste image.");
}
