export interface CinemaTicketMemory {
  id: string;
  sessionKey?: string;
  title: string;
  rating: number;
  hearted: boolean;
  companions: string[];
  watchedAtMs: number;
  roomCode?: string | null;
}

const STORAGE_KEY = "ep.cinemaTickets.v1";
const MAX_TICKETS = 100;

export function loadCinemaTickets(): CinemaTicketMemory[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCinemaTicket(
  ticket: Omit<CinemaTicketMemory, "id" | "watchedAtMs">,
): CinemaTicketMemory {
  const existing = loadCinemaTickets();
  const prevIdx = ticket.sessionKey
    ? existing.findIndex((t) => t.sessionKey === ticket.sessionKey)
    : -1;
  const entry: CinemaTicketMemory = {
    ...ticket,
    id: prevIdx >= 0 ? existing[prevIdx].id : `tkt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    watchedAtMs: Date.now(),
  };
  try {
    const filtered = prevIdx >= 0 ? existing.filter((_, i) => i !== prevIdx) : existing;
    const next = [entry, ...filtered].slice(0, MAX_TICKETS);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
  return entry;
}

export function removeCinemaTicketBySessionKey(sessionKey: string): void {
  if (!sessionKey) return;
  try {
    const existing = loadCinemaTickets();
    const filtered = existing.filter((t) => t.sessionKey !== sessionKey);
    if (filtered.length !== existing.length) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(filtered));
    }
  } catch {
    // Ignore storage errors
  }
}

export function getTicketsWithFriend(friendUsername: string): CinemaTicketMemory[] {
  const target = friendUsername.trim().toLowerCase();
  if (!target) return [];
  return loadCinemaTickets().filter((t) =>
    t.companions.some((c) => c.trim().toLowerCase() === target),
  );
}
