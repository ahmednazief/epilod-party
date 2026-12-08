const BIDI_AND_CONTROL_RE = /[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

export function stripUnsafeUnicode(input: string): string {
  return input.replace(BIDI_AND_CONTROL_RE, "");
}

export function sanitizeUsernameDraft(raw: string): string {
  const clean = stripUnsafeUnicode(raw).replace(/^\s+/, "");
  if (!clean) {
    return "";
  }
  return Array.from(clean).slice(0, 32).join("");
}

export function sanitizeUsername(raw: string): string {
  const clean = stripUnsafeUnicode(raw).trim();
  if (!clean) {
    return "";
  }
  return Array.from(clean).slice(0, 32).join("");
}

export function resolveDisplayNameLabel(username: string, fallback = "Set name"): string {
  return sanitizeUsername(username) || fallback;
}

export function sanitizeRoomCodeInput(raw: string, literalRoom = false): string {
  const clean = stripUnsafeUnicode(raw).trim();
  if (literalRoom) {
    return Array.from(clean).slice(0, 64).join("");
  }
  return clean.toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 24);
}

export function sanitizeCustomServerEndpoint(raw: string): string {
  const clean = stripUnsafeUnicode(raw).trim();
  const wsMatch = /^(wss?):\/\//i.exec(clean);
  if (wsMatch) {
    const scheme = wsMatch[1].toLowerCase();
    const rest = clean.slice(wsMatch[0].length).split(/[/?#]/)[0] ?? "";
    if (!rest) return "";
    return `${scheme}://${rest}`.slice(0, 128);
  }
  const httpsMatch = /^https:\/\//i.exec(clean);
  if (httpsMatch) {
    const rest = clean.slice(httpsMatch[0].length).split(/[/?#]/)[0] ?? "";
    if (rest.toLowerCase().endsWith(".workers.dev")) {
      return `wss://${rest}`.slice(0, 128);
    }
  }
  const stripped = clean.replace(/^(syncplay|https?):\/\//i, "");
  const hostPort = stripped.split(/[/?#]/)[0] ?? "";
  return hostPort.slice(0, 128);
}

export interface EndpointValidation {
  ok: boolean;
  endpoint?: string;
  reason?: string;
}

export function validateServerEndpointInput(raw: string): EndpointValidation {
  const clean = sanitizeCustomServerEndpoint(raw);
  if (!clean) {
    return { ok: false, reason: "Server address cannot be empty." };
  }

  const wsMatch = /^(wss?):\/\/(.+)$/i.exec(clean);
  if (wsMatch) {
    const scheme = wsMatch[1].toLowerCase();
    const rest = wsMatch[2].replace(/\/+$/, "");
    if (!rest || /\s/.test(rest) || rest.includes("@")) {
      return { ok: false, reason: "Server hostname contains invalid characters." };
    }
    const lastColon = rest.lastIndexOf(":");
    let host = rest;
    let portSuffix = "";
    if (lastColon > 0) {
      host = rest.slice(0, lastColon);
      const portStr = rest.slice(lastColon + 1);
      if (!/^\d+$/.test(portStr)) {
        return { ok: false, reason: "Server port must be a valid number (1–65535)." };
      }
      const port = Number.parseInt(portStr, 10);
      if (port < 1 || port > 65535) {
        return { ok: false, reason: "Server port must be between 1 and 65535." };
      }
      portSuffix = `:${port}`;
    }
    if (!host || !/^[A-Za-z0-9.-]+$/.test(host) || host.startsWith(".") || host.endsWith(".")) {
      return { ok: false, reason: "Server hostname contains invalid characters." };
    }
    if (scheme === "ws" && host.toLowerCase() !== "localhost" && host !== "127.0.0.1") {
      return { ok: false, reason: "Cloud endpoints must use wss:// (TLS)." };
    }
    return { ok: true, endpoint: `${scheme}://${host}${portSuffix}` };
  }

  const lastColon = clean.lastIndexOf(":");
  let host = clean;
  let port = 8999;

  if (lastColon > 0 && !clean.endsWith("]")) {
    host = clean.slice(0, lastColon);
    const portStr = clean.slice(lastColon + 1);
    if (!/^\d+$/.test(portStr)) {
      return { ok: false, reason: "Server port must be a valid number (1–65535)." };
    }
    port = Number.parseInt(portStr, 10);
    if (port < 1 || port > 65535) {
      return { ok: false, reason: "Server port must be between 1 and 65535." };
    }
  }

  host = host.replace(/^\[|\]$/g, "");
  if (!host || /[\s@/\\?#]/.test(host)) {
    return { ok: false, reason: "Server hostname contains invalid characters." };
  }

  const formattedHost = host.includes(":") ? `[${host}]` : host;
  const normalized =
    lastColon > 0 && !clean.endsWith("]") ? `${formattedHost}:${port}` : `${formattedHost}:8999`;
  return { ok: true, endpoint: normalized };
}
