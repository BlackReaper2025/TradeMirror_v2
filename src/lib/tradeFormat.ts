// ─── Shared Trade Log display formatters ──────────────────────────────────────
// TradeTable.tsx and TradeLogPreview.tsx each redefined their own copy of a
// handful of these. Only the two below turned out to be genuinely identical
// (byte-for-byte, same input shape) once compared — fmtPrice and fmtDate in
// each file differ in real, deliberate ways (null → "—" vs null → falsy for
// conditional rendering; ISO-timestamp input vs bare-date-string input that
// needs a "T00:00:00" appended to avoid a UTC-midnight timezone shift), so
// those stayed local rather than risk changing behavior to force a merge.

import { zonedWallTimeToUtcMs, STORAGE_ZONE } from "./timezone";

/**
 * "2:30 PM" / "14:30" depending on hour12 — always shown in TradeMirror's
 * storage zone (America/New_York), regardless of the device's own local
 * timezone. `iso` is a naive wall-clock string already in that zone, so this
 * round-trips it through a real UTC instant only to normalize odd inputs —
 * the explicit `timeZone` below is what actually pins the displayed hour,
 * without it this would silently render in whatever zone the OS is set to.
 */
export function formatTradeTime(iso: string, hour12: boolean): string {
  // A timestamp carrying an explicit zone marker ("Z" or a +HH:MM/-HH:MM
  // offset) is NOT naive America/New_York wall-clock — it's a genuine
  // UTC/offset instant (a legacy pre-storage-zone-fix row, or any row that
  // hasn't gone through a re-sync repair pass). The naive hand-split below
  // would otherwise silently misread a "...Z" string's hour/minute as if
  // already NY time; only take that path when there's no zone marker to misread.
  const hasExplicitZoneMarker = /Z$|[+-]\d{2}:\d{2}$/.test(iso);
  if (!hasExplicitZoneMarker) {
    const [datePart, timePart] = iso.split("T");
    const [y, mo, d] = (datePart ?? "").split("-").map(Number);
    const [h, mi]    = (timePart ?? "").split(":").map(Number);
    if (![y, mo, d, h, mi].some((n) => Number.isNaN(n))) {
      const utcMs = zonedWallTimeToUtcMs(y, mo, d, h, mi, STORAGE_ZONE);
      return new Date(utcMs).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12, timeZone: STORAGE_ZONE });
    }
  }
  return new Date(iso).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12, timeZone: STORAGE_ZONE });
}

/** "+$1,234.56" / "-$1,234.56" / "—" for null. */
export function formatSignedDollar(n: number | null | undefined): string {
  if (n == null) return "—";
  const abs = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n >= 0 ? `+$${abs}` : `-$${abs}`;
}
