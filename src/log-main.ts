import { isTauri } from "@tauri-apps/api/core";
import { createLogView } from "./log-view";
import { nativeLogBackend } from "./log-backend";
import "./log-style.css";

const root = document.querySelector<HTMLElement>("#app");
if (!root) throw new Error("Missing log root.");
const view = createLogView(root, nativeLogBackend, isTauri());
window.addEventListener("beforeunload", () => view.dispose());
