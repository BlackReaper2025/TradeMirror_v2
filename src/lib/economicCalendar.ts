export interface EconomicEvent {
  title: string;
  country: string;
  date: string;
  impact: string;
  forecast: string;
  previous: string;
  actual?: string;
}

export type CalendarStatus = "loading" | "ready" | "unavailable" | "rateLimited";

const POLL_MS = 5 * 60_000;
const FIRST_RETRY_MS = 15_000;

interface CalendarSync {
  readCache: () => Promise<string>;
  fetchEvents: () => Promise<EconomicEvent[]>;
  onEvents: (events: EconomicEvent[], source: "cache" | "live") => void;
  onStatus: (status: CalendarStatus) => void;
}

// Both reads start immediately. Disk can seed the display, but a slow read
// must never replace a live response (even an intentionally empty week).
export function startCalendarSync({ readCache, fetchEvents, onEvents, onStatus }: CalendarSync) {
  let stopped = false;
  let receivedLive = false;
  let retryMs = FIRST_RETRY_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;

  void readCache().then(content => {
    if (stopped || receivedLive) return;
    const items = JSON.parse(content);
    if (Array.isArray(items) && items.every(ev =>
      typeof ev?.title === "string" && typeof ev.country === "string" &&
      typeof ev.impact === "string" && Number.isFinite(Date.parse(ev.date)) &&
      typeof ev.forecast === "string" && typeof ev.previous === "string" &&
      (ev.actual == null || typeof ev.actual === "string")
    )) onEvents(items, "cache");
  }).catch(() => {}); // Missing or unreadable on first launch.

  // One timer for both retries and normal polls. A slow request cannot overlap
  // the next poll or leave a second retry chain running after unmount.
  async function refresh() {
    let delay = POLL_MS;
    try {
      const events = await fetchEvents();
      if (stopped) return;
      receivedLive = true;
      retryMs = FIRST_RETRY_MS;
      onEvents(events, "live");
      onStatus("ready");
    } catch (err) {
      if (stopped) return;
      const limited = String(err).includes("HTTP 429");
      onStatus(limited ? "rateLimited" : "unavailable");
      delay = limited ? POLL_MS : retryMs;
      retryMs = Math.min(delay * 2, POLL_MS);
    }
    if (!stopped) timer = setTimeout(refresh, delay);
  }

  void refresh();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
