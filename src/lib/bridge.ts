import { invoke } from "@tauri-apps/api/core";

export class RuntimeUnavailableError extends Error {
  constructor(message = "Epilod Party desktop features require the Windows Tauri runtime.") {
    super(message);
    this.name = "RuntimeUnavailableError";
  }
}

export function isDesktop(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  const w = window as unknown as Record<string, unknown>;
  return Boolean(w.__TAURI_INTERNALS__ || w.__TAURI__);
}

export async function safeInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isDesktop()) {
    throw new RuntimeUnavailableError();
  }
  return invoke<T>(command, args);
}

/**
 * Reads plain text from the OS clipboard via Tauri's native Win32 command on desktop
 * so WebView2 never displays a browser-style "http://tauri.localhost wants to..." prompt.
 */
export async function readClipboardText(): Promise<string> {
  if (isDesktop()) {
    try {
      return await invoke<string>("read_clipboard_text");
    } catch {
      return "";
    }
  }
  if (typeof navigator !== "undefined" && navigator.clipboard?.readText) {
    return navigator.clipboard.readText().catch(() => "");
  }
  return "";
}
