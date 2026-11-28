import { isTauri } from "@tauri-apps/api/core";
import { createApp } from "./app";
import { nativeBackend } from "./backend";
import "./style.css";

const root = document.querySelector<HTMLElement>("#app");
if (!root) throw new Error("Missing app root.");
const app = createApp(root, nativeBackend, isTauri());

// HTML5 drop events handle browser images and files. The native Tauri file
// handler is disabled in tauri.conf.json so WebView2 can deliver those events.
window.addEventListener("beforeunload", () => app.dispose());
