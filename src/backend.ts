import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

export interface Settings {
  printerAddress: string;
  printerName?: string;
  printerHostname?: string;
}

export interface LabelLayout {
  sourceWidth: number;
  sourceHeight: number;
  widthDots: number;
  heightDots: number;
  rotated: boolean;
  artworkWidthMm: number;
  artworkLengthMm: number;
  labelLengthMm: number;
}

export interface LabelPreview {
  id: number;
  name: string;
  layout: LabelLayout;
  previewUrl: string;
}

export interface PrinterCheck {
  address: string;
}

export interface DiscoveredPrinter {
  id: string;
  name: string;
  address: string;
  hostname: string;
}

export interface PrintOutcome {
  confirmed: boolean;
  bytesSent: number;
  message: string;
}

export interface Backend {
  loadSettings(): Promise<Settings>;
  saveSettings(settings: Settings): Promise<void>;
  chooseImage(): Promise<string | null>;
  loadImage(path: string): Promise<LabelPreview>;
  loadImageBytes(bytes: Uint8Array, name: string): Promise<LabelPreview>;
  loadBrowserImage(source: string): Promise<LabelPreview>;
  pasteImage(): Promise<LabelPreview>;
  discoverPrinters(): Promise<DiscoveredPrinter[]>;
  testPrinter(address: string, hostname?: string): Promise<PrinterCheck>;
  printImage(id: number, address: string): Promise<PrintOutcome>;
}

export const nativeBackend: Backend = {
  loadSettings: () => invoke("load_settings"),
  saveSettings: (settings) => invoke("save_settings", { settings }),
  chooseImage: async () => {
    const path = await open({
      multiple: false,
      directory: false,
      title: "Choose an image to print",
      filters: [{
        name: "Images",
        extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif", "tif", "tiff"],
      }],
    });
    return typeof path === "string" ? path : null;
  },
  loadImage: (path) => invoke("load_image", { path }),
  loadImageBytes: async (bytes, name) => {
    const preview = await invoke<LabelPreview>("load_image_bytes", bytes);
    return { ...preview, name }; // Display-only filename; cached print pixels are unchanged.
  },
  loadBrowserImage: (source) => invoke("load_browser_image", { source }),
  pasteImage: () => invoke("paste_image"),
  discoverPrinters: () => invoke("discover_printers"),
  testPrinter: (address, hostname) => invoke("test_printer", { address, hostname: hostname || null }),
  printImage: (id, address) => invoke("print_image", { id, address }),
};
