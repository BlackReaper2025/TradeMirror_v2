import React, { useState, useRef, useEffect, useLayoutEffect, useCallback } from "react";
import { Bell, Plus, Trash2, Settings, X } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import "./AlertsPanel.css";
import { playAlertSound, ALERT_SOUNDS } from "../../lib/alertSound";
import { usesMacSystemAlerts } from "../../lib/deviceProfile";
import { decimalsForPair } from "../../lib/priceFormat";

export interface Alert {
  id: string;
  name: string;
  instrument: string;
  direction: "above" | "below" | "crosses" | "touches" | "rsi_macd_cross" | "rsi" | "sd_reversal";
  price: number;
  active: boolean;
  status: "watching" | "triggered" | "paused" | "deleted";
  sound?: string;
  level_key?: string;
  level_touch_count?: number;
  touch_approach?: string;
  level_sequence?: number;
  level_refresh_pending?: boolean;
  notifications: {
    in_app: boolean;
    telegram: boolean;
    mac?: boolean;
  };
  created_at_utc: string;
  triggered_at_utc: string | null;
  last_hit_price: number | null;
  // ISO close time of the reversal candle that qualified the alert — distinct
  // from triggered_at_utc, which is when the engine's poll loop noticed it
  // (can lag the actual candle close by up to the poll interval).
  sd_reversal_closed_at_utc?: string | null;
  rsiMacdConfig?: {
    directionBias: "bullish" | "bearish" | "both";
    timeframes: string[];
  };
  rsiConfig?: {
    condition: "cross_above_70" | "cross_below_30" | "hit_50";
    timeframes: string[];
  };
  sdReversalConfig?: {
    side: "bullish" | "bearish";
    tier: 1 | 2 | 3;
  };
}

const DIRECTION_LABEL: Record<string, string> = {
  above: "above",
  below: "below",
  crosses: "crosses",
  touches: "touches",
  rsi_macd_cross: "RSI×MACD",
  rsi: "RSI",
  sd_reversal: "S/D Reversal",
};

// Fixed reversal-candle-TF / zone-TF pairing per tier — mirrors the same
// three rows ported into TradeMirror_Alert_Test/price_alert.py's
// SD_REVERSAL_TIERS so the UI's description of what an alert watches always
// matches what the background engine actually evaluates.
const SD_REVERSAL_TIERS: Record<1 | 2 | 3, { reversalTf: string; zoneTf: string; zoneTfLabel: string }> = {
  1: { reversalTf: "1H",  zoneTf: "1D", zoneTfLabel: "Daily" },
  2: { reversalTf: "15M", zoneTf: "4H", zoneTfLabel: "4H" },
  3: { reversalTf: "5M",  zoneTf: "1H", zoneTfLabel: "1H" },
};

const RSI_CONDITION_LABEL: Record<string, string> = {
  cross_above_70: "Cross > 70",
  cross_below_30: "Cross < 30",
  hit_50: "Hit 50",
};

const ALL_TFS = ["1W", "1D", "4H", "1H", "15M", "5M", "1M"] as const;

const STATUS_COLORS: Record<Alert["status"], string> = {
  watching:  "#fbbf24",
  triggered: "var(--text-primary)",
  paused:    "var(--text-muted)",
  deleted:   "#f87171",
};

const inputStyle: React.CSSProperties = {
  fontSize: 11, padding: "3px 6px", borderRadius: 6, outline: "none",
  background: "rgba(255,255,255,0.06)", border: "1px solid var(--border-subtle)",
  color: "var(--text-primary)",
};

interface AlertsPanelProps {
  hasActiveAlerts: boolean;
  onCreate: (instrument: string) => void;
  onLevelsChanged: (levels: Alert[]) => void;
  onTest: (instrument: string) => void;
  onClose: () => void;
  children?: React.ReactNode;
  instrument: string;
  alerts: Alert[];
  onUpdate: (id: string, patch: Partial<Alert>) => void;
  onSave: () => void;
  dirtyAlertIds: Set<string>;
  onDelete: (id: string) => void;
}

// Keep both menus in the modal's interactive layer, outside the scrolling rows.
interface PopupProps {
  alert: Alert;
  anchor: HTMLButtonElement;
  onUpdate: AlertsPanelProps["onUpdate"];
  onClose: () => void;
}

function AlertMenu({ anchor, onClose, align, children }: Pick<PopupProps, "anchor" | "onClose"> & {
  align: "left" | "right"; children: React.ReactNode;
}) {
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const popup = menu.current;
    if (!popup) return;
    const position = () => {
      const r = anchor.getBoundingClientRect();
      const { width, height } = popup.getBoundingClientRect();
      const left = align === "left" ? r.left : r.right - width;
      const top = r.bottom + height + 12 <= innerHeight ? r.bottom + 4 : r.top - height - 4;
      popup.style.left = Math.max(8, Math.min(left, innerWidth - width - 8)) + "px";
      popup.style.top = Math.max(8, top) + "px";
    };
    const outside = (e: MouseEvent) => {
      if (!popup.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose();
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(popup);
    window.addEventListener("resize", position);
    document.addEventListener("mousedown", outside);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      document.removeEventListener("mousedown", outside);
    };
  }, [align, anchor, onClose]);

  return <div ref={menu} className="tm-alert-menu" data-align={align}>{children}</div>;
}

function SettingsPopup({ alert, anchor, onUpdate, onClose, enableMac, telegramEnabled }: PopupProps & {
  telegramEnabled: boolean;
  enableMac?: () => void;
}) {
  const nativeAlertsOnly = usesMacSystemAlerts();
  return (
    <AlertMenu anchor={anchor} onClose={onClose} align="right">
      {/* RSI/MACD Cross config */}
      {alert.direction === "rsi_macd_cross" && alert.rsiMacdConfig && (
        <>
          <span style={{ fontSize: 9, fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.08em" }}>
            Direction
          </span>
          <div style={{ display: "flex", gap: 4 }}>
            {(["bullish", "bearish", "both"] as const).map(b => {
              const sel = alert.rsiMacdConfig!.directionBias === b;
              return (
                <button
                  key={b}
                  onClick={() => onUpdate(alert.id, { rsiMacdConfig: { ...alert.rsiMacdConfig!, directionBias: b } })}
                  style={{
                    flex: 1, fontSize: 10, padding: "4px 0", borderRadius: 6, fontWeight: 600,
                    cursor: "pointer", textTransform: "capitalize",
                    background: sel
                      ? b === "bullish" ? "rgba(74,222,128,0.18)" : b === "bearish" ? "rgba(248,113,113,0.18)" : "var(--accent-dim)"
                      : "rgba(255,255,255,0.04)",
                    border: sel
                      ? b === "bullish" ? "1px solid rgba(74,222,128,0.45)" : b === "bearish" ? "1px solid rgba(248,113,113,0.45)" : "1px solid var(--accent-border)"
                      : "1px solid var(--border-subtle)",
                    color: sel
                      ? b === "bullish" ? "#4ade80" : b === "bearish" ? "#f87171" : "var(--text-primary)"
                      : "var(--text-muted)",
                  }}
                >
                  {b}
                </button>
              );
            })}
          </div>

          <span style={{ fontSize: 9, fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.08em" }}>
            Timeframes
          </span>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 4 }}>
            {ALL_TFS.map(tf => {
              const sel = alert.rsiMacdConfig!.timeframes.includes(tf);
              return (
                <button
                  key={tf}
                  onClick={() => {
                    const tfs = sel
                      ? alert.rsiMacdConfig!.timeframes.filter(t => t !== tf)
                      : [...alert.rsiMacdConfig!.timeframes, tf];
                    if (tfs.length === 0) return; // require at least one
                    onUpdate(alert.id, { rsiMacdConfig: { ...alert.rsiMacdConfig!, timeframes: tfs } });
                  }}
                  style={{
                    fontSize: 10, padding: "4px 0", borderRadius: 6, fontWeight: 600,
                    cursor: "pointer", textAlign: "center",
                    background: sel ? "var(--accent-dim)" : "rgba(255,255,255,0.04)",
                    border: `1px solid ${sel ? "var(--accent-border)" : "var(--border-subtle)"}`,
                    color: sel ? "var(--text-primary)" : "var(--text-muted)",
                  }}
                >
                  {tf}
                </button>
              );
            })}
          </div>

          <div style={{ height: 1, background: "rgba(255,255,255,0.07)", margin: "0 -2px" }} />
        </>
      )}

      {/* RSI config */}
      {alert.direction === "rsi" && alert.rsiConfig && (
        <>
          <span style={{ fontSize: 9, fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.08em" }}>
            Condition
          </span>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {(["cross_above_70", "cross_below_30", "hit_50"] as const).map(c => {
              const sel = alert.rsiConfig!.condition === c;
              const color = c === "cross_above_70" ? "248,113,113" : c === "cross_below_30" ? "74,222,128" : "167,139,250";
              return (
                <button
                  key={c}
                  onClick={() => onUpdate(alert.id, { rsiConfig: { ...alert.rsiConfig!, condition: c } })}
                  style={{
                    fontSize: 10, padding: "5px 8px", borderRadius: 6, fontWeight: 600, cursor: "pointer",
                    background: sel ? `rgba(${color},0.18)` : "rgba(255,255,255,0.04)",
                    border: `1px solid ${sel ? `rgba(${color},0.45)` : "var(--border-subtle)"}`,
                    color: sel ? `rgb(${color})` : "var(--text-muted)",
                    textAlign: "left",
                  }}
                >
                  {RSI_CONDITION_LABEL[c]}
                </button>
              );
            })}
          </div>

          <span style={{ fontSize: 9, fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.08em" }}>
            Timeframes
          </span>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 4 }}>
            {ALL_TFS.map(tf => {
              const sel = alert.rsiConfig!.timeframes.includes(tf);
              return (
                <button
                  key={tf}
                  onClick={() => {
                    const tfs = sel
                      ? alert.rsiConfig!.timeframes.filter(t => t !== tf)
                      : [...alert.rsiConfig!.timeframes, tf];
                    if (tfs.length === 0) return;
                    onUpdate(alert.id, { rsiConfig: { ...alert.rsiConfig!, timeframes: tfs } });
                  }}
                  style={{
                    fontSize: 10, padding: "4px 0", borderRadius: 6, fontWeight: 600,
                    cursor: "pointer", textAlign: "center",
                    background: sel ? "var(--accent-dim)" : "rgba(255,255,255,0.04)",
                    border: `1px solid ${sel ? "var(--accent-border)" : "var(--border-subtle)"}`,
                    color: sel ? "var(--text-primary)" : "var(--text-muted)",
                  }}
                >
                  {tf}
                </button>
              );
            })}
          </div>

          <div style={{ height: 1, background: "rgba(255,255,255,0.07)", margin: "0 -2px" }} />
        </>
      )}

      {/* Supply/Demand Reversal config */}
      {alert.direction === "sd_reversal" && alert.sdReversalConfig && (
        <>
          <span style={{ fontSize: 9, fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.08em" }}>
            Side
          </span>
          <div style={{ display: "flex", gap: 4 }}>
            {(["bullish", "bearish"] as const).map(s => {
              const sel = alert.sdReversalConfig!.side === s;
              const color = s === "bullish" ? "74,222,128" : "248,113,113";
              return (
                <button
                  key={s}
                  onClick={() => onUpdate(alert.id, { sdReversalConfig: { ...alert.sdReversalConfig!, side: s } })}
                  style={{
                    flex: 1, fontSize: 10, padding: "4px 0", borderRadius: 6, fontWeight: 600,
                    cursor: "pointer", textTransform: "capitalize",
                    background: sel ? `rgba(${color},0.18)` : "rgba(255,255,255,0.04)",
                    border: `1px solid ${sel ? `rgba(${color},0.45)` : "var(--border-subtle)"}`,
                    color: sel ? `rgb(${color})` : "var(--text-muted)",
                  }}
                >
                  {s}
                </button>
              );
            })}
          </div>

          <span style={{ fontSize: 9, fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.08em" }}>
            Timeframe pair
          </span>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {([1, 2, 3] as const).map(t => {
              const sel = alert.sdReversalConfig!.tier === t;
              const info = SD_REVERSAL_TIERS[t];
              const zoneKind = alert.sdReversalConfig!.side === "bullish" ? "Demand" : "Supply";
              return (
                <button
                  key={t}
                  onClick={() => onUpdate(alert.id, { sdReversalConfig: { ...alert.sdReversalConfig!, tier: t } })}
                  style={{
                    fontSize: 10, padding: "5px 8px", borderRadius: 6, fontWeight: 600, cursor: "pointer",
                    background: sel ? "var(--accent-dim)" : "rgba(255,255,255,0.04)",
                    border: `1px solid ${sel ? "var(--accent-border)" : "var(--border-subtle)"}`,
                    color: sel ? "var(--text-primary)" : "var(--text-muted)",
                    textAlign: "left",
                  }}
                >
                  {info.reversalTf} reversal → {info.zoneTfLabel} {zoneKind}
                </button>
              );
            })}
          </div>

          <div style={{ height: 1, background: "rgba(255,255,255,0.07)", margin: "0 -2px" }} />
        </>
      )}

      {/* Notifications */}
      <span style={{ fontSize: 9, fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.08em" }}>
        Notifications
      </span>

      {(["in_app", "telegram", "mac"] as const).map(key => {
        if (key === "in_app" && nativeAlertsOnly) return null;
        if (key === "mac" && !enableMac) return null;
        // Older alerts only have an in_app preference. Mirror the companion
        // until the user explicitly chooses a Mac setting.
        const enabled = key === "mac" && nativeAlertsOnly
          ? alert.notifications.mac ?? alert.notifications.in_app
          : !!alert.notifications[key];
        return (
          <button key={key} className="tm-alert-route" type="button" aria-pressed={enabled}
            onClick={() => {
              if (key === "mac" && !enabled) enableMac?.();
              onUpdate(alert.id, { notifications: { ...alert.notifications, [key]: !enabled } });
            }}>
            <span>{{ in_app: "In-app", telegram: "Telegram", mac: "Mac" }[key]}</span>
            <span>{!enabled ? "OFF" : key === "telegram" && !telegramEnabled ? "ON · PAUSED" : "ON"}</span>
          </button>
        );
      })}

      {/* Divider */}
      <div style={{ height: 1, background: "rgba(255,255,255,0.07)", margin: "0 -2px" }} />

      {/* Sound */}
      <span style={{ fontSize: 9, fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.08em" }}>
        Sound
      </span>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5 }}>
        {ALERT_SOUNDS.map(s => {
          const selected = (alert.sound ?? "chime") === s.id;
          return (
            <button
              key={s.id}
              onClick={() => {
                onUpdate(alert.id, { sound: s.id });
                playAlertSound(s.id);
              }}
              style={{
                fontSize: 10, padding: "5px 0", borderRadius: 6, fontWeight: 600,
                background: selected ? "var(--accent-dim)" : "rgba(255,255,255,0.04)",
                border: `1px solid ${selected ? "var(--accent-border)" : "var(--border-subtle)"}`,
                color: selected ? "var(--text-primary)" : "var(--text-muted)",
                cursor: "pointer", textAlign: "center",
              }}
            >
              {s.label}
            </button>
          );
        })}
      </div>
    </AlertMenu>
  );
}

function DirectionPopup({ alert, anchor, onUpdate, onClose }: PopupProps) {
  return (
    <AlertMenu anchor={anchor} onClose={onClose} align="left">
      {(["above", "below", "crosses", "touches", "rsi_macd_cross", "rsi", "sd_reversal"] as const).map(dir => (
        <label key={dir} style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", padding: "2px 0" }}>
          <input
            type="radio"
            name={`dir-portal-${alert.id}`}
            value={dir}
            checked={alert.direction === dir}
            onChange={() => {
              if (dir === "rsi_macd_cross") {
                onUpdate(alert.id, {
                  direction: dir,
                  rsiMacdConfig: alert.rsiMacdConfig ?? { directionBias: "both", timeframes: ["1D"] },
                });
              } else if (dir === "rsi") {
                onUpdate(alert.id, {
                  direction: dir,
                  rsiConfig: alert.rsiConfig ?? { condition: "cross_above_70", timeframes: ["1D"] },
                });
              } else if (dir === "sd_reversal") {
                onUpdate(alert.id, {
                  direction: dir,
                  sdReversalConfig: alert.sdReversalConfig ?? { side: "bullish", tier: 1 },
                });
              } else {
                onUpdate(alert.id, { direction: dir });
              }
              onClose();
            }}
            style={{ accentColor: "var(--accent)", width: 10, height: 10, cursor: "pointer" }}
          />
          <span style={{ fontSize: 10, color: alert.direction === dir ? "var(--text-primary)" : "var(--text-muted)", fontWeight: alert.direction === dir ? 600 : 400 }}>
            {dir === "rsi_macd_cross" ? "RSI/MACD Cross" : dir === "rsi" ? "RSI" : dir === "sd_reversal" ? "Supply/Demand Reversal" : dir}
          </span>
        </label>
      ))}
    </AlertMenu>
  );
}

type MacAccess = "unsupported" | "unavailable" | "prompt" | "allowed" | "denied";

function useMacNotifications() {
  const [access, setAccess] = useState<MacAccess>();
  const [requesting, setRequesting] = useState(false);
  const pending = useRef(false);
  const refresh = useCallback(async (request = false) => {
    if (pending.current) return;
    if (request) {
      pending.current = true;
      setRequesting(true);
    }
    try {
      const status = await invoke<MacAccess>("mac_notification_access", { request });
      if (request || !pending.current) setAccess(status);
    } catch {
      setAccess("unavailable");
    } finally {
      if (request) {
        pending.current = false;
        setRequesting(false);
      }
    }
  }, []);

  useEffect(() => {
    const check = () => { void refresh(); };
    check();
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [refresh]);

  const enable = () => {
    if (!access || access === "prompt" || access === "unavailable") void refresh(true);
  };
  return { access, requesting, enable };
}

// ─── Main panel ───────────────────────────────────────────────────────────────

export function AlertsPanel({ instrument, hasActiveAlerts, alerts, onUpdate, onSave, dirtyAlertIds, onDelete,
  onCreate, onLevelsChanged, onTest, onClose, children }: AlertsPanelProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pair = instrument.replace("_", "/");
  useLayoutEffect(() => {
    dialog.current?.showModal();
    dialog.current?.querySelector("h2")?.focus();
  }, []);
  const visible = alerts.filter(a => a.instrument === instrument && a.status !== "deleted");
  const [menu, setMenu] = useState<{ id: string; kind: "direction" | "settings"; anchor: HTMLButtonElement } | null>(null);
  const menuAlert = menu && visible.find(alert => alert.id === menu.id);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [draftPrices, setDraftPrices] = useState<Record<string, string>>({});

  const mac = useMacNotifications();
  const showMac = !!mac.access && mac.access !== "unsupported";
  const [activating, setActivating] = useState(false);
  const [levelError, setLevelError] = useState("");
  const [settingsError, setSettingsError] = useState("");
  const [telegramEnabled, setTelegramEnabled] = useState(false);
  const [telegramBusy, setTelegramBusy] = useState(true);
  const [telegramError, setTelegramError] = useState("");
  useEffect(() => {
    let current = true;
    invoke<boolean>("telegram_alerts_enabled")
      .then(enabled => { if (current) setTelegramEnabled(enabled); })
      .catch(error => { if (current) setTelegramError(String(error)); })
      .finally(() => { if (current) setTelegramBusy(false); });
    return () => { current = false; };
  }, []);

  async function toggleTelegram() {
    const enabled = !telegramEnabled;
    setTelegramBusy(true);
    try {
      await invoke("set_telegram_alerts_enabled", { enabled });
      setTelegramEnabled(enabled);
      setTelegramError("");
    } catch (error) {
      setTelegramError(String(error));
    } finally {
      setTelegramBusy(false);
    }
  }

  const presets = visible.filter(a => a.level_key && a.direction === "touches" &&
    (a.status === "watching" || a.status === "paused"));
  const haveAll = new Set(presets.map(a => a.level_key)).size === 4;
  const allWatching = haveAll && presets.every(a => a.active && a.status === "watching");
  const refreshing = presets.some(a => a.active && a.level_refresh_pending);

  async function changeLevels(enabled: boolean, id: string | null = null) {
    setActivating(true);
    setLevelError("");
    try {
      const levels = enabled && !id && !haveAll
        ? await invoke<Alert[]>("activate_level_alerts", { instrument })
        : await invoke<Alert[]>("set_level_alerts_active", { instrument, id, enabled });
      onLevelsChanged(levels);
      if (enabled && levels.some(a => a.notifications.mac)) mac.enable();
    } catch (error) {
      setLevelError(String(error));
    } finally {
      setActivating(false);
    }
  }

  function commitPrice(id: string, raw: string) {
    const val = parseFloat(raw);
    if (!isNaN(val)) onUpdate(id, { price: val });
    setDraftPrices(d => { const n = { ...d }; delete n[id]; return n; });
  }

  return (
    <dialog className="tm-alerts-dialog" data-active={hasActiveAlerts} ref={dialog} aria-label={`Alerts for ${pair}`}
      onClose={onClose}
      onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key !== "Escape") return;
        e.preventDefault();
        if (menu) {
          menu.anchor.focus();
          closeMenu();
        } else e.currentTarget.close();
      }}>
      <header>
        <Bell size={16} aria-hidden />
        <h2 tabIndex={-1}>Alerts</h2>
        <span>{pair}</span>
        <button type="button" disabled={telegramBusy} onClick={() => onTest(instrument)}>Test</button>
        <button type="button" className="tm-telegram-switch" role="switch"
          aria-label="Telegram for all alerts and tests" aria-checked={telegramEnabled}
          title="Telegram for all instruments and Test. Individual alert choices are preserved."
          disabled={telegramBusy} onClick={toggleTelegram}>
          <i aria-hidden /> Telegram {telegramBusy ? "…" : telegramEnabled ? "On" : "Off"}
        </button>
        <button type="button" className="tm-alert-add" onClick={() => onCreate(instrument)}>
          <Plus size={13} aria-hidden /> Add Alert
        </button>
        <button type="button" aria-label="Close alerts" onClick={() => dialog.current?.close()}>
          <X size={15} aria-hidden />
        </button>
      </header>
      <section className="tm-alert-levels" aria-label="Price level alerts">
        <div className="tm-alert-level-row">
          <div>
            <strong>Price touches</strong>
            <div>Yesterday High · Yesterday Low · Last Week High · Last Week Low</div>
          </div>
          <button type="button" className="tm-alert-activate" disabled={activating} onClick={() => changeLevels(!allWatching)}>
            <Bell size={13} aria-hidden />{activating ? "Updating…" : allWatching ? "Turn all off" : "Activate all four"}
          </button>
        </div>
        <div className="tm-alert-level-row">
          <span>Every new touch · Resets at 6 PM ET</span>
          {showMac && (
            <span className="tm-mac-notifications">
              {mac.access === "prompt" ? (
                <button type="button" disabled={mac.requesting} onClick={mac.enable}>
                  {mac.requesting ? "Waiting for permission…" : "Enable Mac notifications"}
                </button>
              ) : (
                <>
                  <span>{mac.access === "allowed" ? "Mac notifications on" :
                    mac.access === "denied" ? "Mac notifications off" : "Mac notifications unavailable"}</span>
                  <button type="button" onClick={() => {
                    setSettingsError("");
                    invoke("open_notification_settings").catch(() =>
                      setSettingsError("Open System Settings → Notifications → TradeMirror."));
                  }}>Notification Settings</button>
                </>
              )}
              <button type="button" aria-haspopup="dialog" onClick={() => {
                setSettingsError("");
                invoke("open_alert_sound_settings").catch(() =>
                  setSettingsError("Couldn’t open Mac alert sounds. Try reopening TradeMirror."));
              }}>Mac Sound…</button>
            </span>
          )}
        </div>
        {telegramError && <span role="alert">{telegramError}</span>}
        {settingsError && <span role="alert">{settingsError}</span>}
        {levelError ? <span role="alert">{levelError}</span> :
          refreshing ? <span role="alert">Waiting for updated levels. Retrying automatically.</span> :
          allWatching && <span role="status">All four levels are being watched for {pair}.</span>}
      </section>
      <div className="tm-alert-list" onScroll={closeMenu}>
        {visible.length === 0 && <p>No alerts for {pair}</p>}
        {visible.map((alert, i) => {
          const isOpen = menu?.id === alert.id && menu.kind === "settings";
          const isDirOpen = menu?.id === alert.id && menu.kind === "direction";
          const dirty = dirtyAlertIds.has(alert.id);
          const preset = presets.includes(alert);
          const touches = alert.level_touch_count ?? 0;

          return (
            <div
              key={alert.id}
              style={{
                display: "flex", alignItems: "center", gap: 6,
                padding: "5px 8px", borderRadius: 8,
                background: "rgba(255,255,255,0.04)", border: "1px solid var(--border-subtle)",
              }}
            >
              {/* Number */}
              <span style={{ fontSize: 10, fontWeight: 700, color: "var(--text-muted)", flexShrink: 0, minWidth: 14, textAlign: "right" }}>
                {i + 1}
              </span>

              {/* Name */}
              <input
                type="text"
                value={alert.name}
                onChange={e => onUpdate(alert.id, { name: e.target.value })}
                style={{ ...inputStyle, width: 120, minWidth: 0, fontWeight: 600 }}
              />

              {/* Direction */}
              <button type="button" aria-expanded={isDirOpen} disabled={preset}
                title={preset ? "Automatic high/low level" : undefined}
                onClick={e => setMenu(isDirOpen ? null : { id: alert.id, kind: "direction", anchor: e.currentTarget })}
                style={{
                  fontSize: 10, fontWeight: 600, padding: "3px 8px", borderRadius: 6,
                  background: isDirOpen ? "var(--accent-dim)" : "var(--bg-panel-alt)",
                  border: `1px solid ${isDirOpen ? "var(--accent-border)" : "var(--border-medium)"}`,
                  color: isDirOpen ? "var(--text-primary)" : "var(--text-secondary)",
                  cursor: preset ? "default" : "pointer", flexShrink: 0, userSelect: "none",
                  display: "flex", alignItems: "center",
                }}
              >
                {DIRECTION_LABEL[alert.direction] ?? alert.direction}
              </button>

              {/* Price (price alerts only) */}
              {alert.direction === "rsi_macd_cross" ? (
                <span style={{ fontSize: 10, color: "var(--text-muted)", flexShrink: 0 }}>
                  {alert.rsiMacdConfig ? alert.rsiMacdConfig.directionBias : "configure →"}
                </span>
              ) : alert.direction === "rsi" ? (
                <span style={{ fontSize: 10, color: "var(--text-muted)", flexShrink: 0 }}>
                  {alert.rsiConfig ? RSI_CONDITION_LABEL[alert.rsiConfig.condition] : "configure →"}
                </span>
              ) : alert.direction === "sd_reversal" ? (
                <span style={{ fontSize: 10, color: "var(--text-muted)", flexShrink: 0, textTransform: "capitalize" }}>
                  {alert.sdReversalConfig
                    ? `${alert.sdReversalConfig.side} · ${SD_REVERSAL_TIERS[alert.sdReversalConfig.tier].reversalTf}→${SD_REVERSAL_TIERS[alert.sdReversalConfig.tier].zoneTfLabel}`
                    : "configure →"}
                </span>
              ) : (
                <input
                  type="text"
                  inputMode="decimal" readOnly={preset}
                  title={preset ? "Level price updates daily at 6 PM New York time" : undefined}
                  value={draftPrices[alert.id] ?? (alert.direction === "touches" ? String(alert.price) :
                    alert.price.toFixed(decimalsForPair(alert.instrument.replace("_", "/"), alert.price)))}
                  onChange={e => setDraftPrices(d => ({ ...d, [alert.id]: e.target.value }))}
                  onBlur={e => { if (!preset) commitPrice(alert.id, e.target.value); }}
                  onKeyDown={e => { if (!preset && e.key === "Enter") { commitPrice(alert.id, (e.target as HTMLInputElement).value); (e.target as HTMLInputElement).blur(); } }}
                  style={{ ...inputStyle, width: 76 }}
                />
              )}

              <span style={{ flex: 1 }} />
              {preset && (
                <span className="tm-touch-count">{touches} {touches === 1 ? "touch" : "touches"}</span>
              )}

              {/* Settings button */}
              <button
                onClick={e => setMenu(isOpen ? null : { id: alert.id, kind: "settings", anchor: e.currentTarget })}
                title="Alert settings" aria-expanded={isOpen}
                style={{
                  padding: "3px 6px", borderRadius: 6, flexShrink: 0,
                  background: isOpen ? "var(--accent-dim)" : "var(--bg-panel-alt)",
                  border: `1px solid ${isOpen ? "var(--accent-border)" : "var(--border-medium)"}`,
                  color: isOpen ? "var(--text-primary)" : "var(--text-secondary)",
                  cursor: "pointer", display: "flex", alignItems: "center",
                }}
              >
                <Settings size={11} />
              </button>

              {/* Delete */}
              <button
                aria-label="Delete alert" onClick={() => onDelete(alert.id)}
                style={{
                  padding: "3px 6px", borderRadius: 6,
                  background: "rgba(248,113,113,0.08)", border: "1px solid rgba(248,113,113,0.20)",
                  color: "#f87171", cursor: "pointer", flexShrink: 0,
                  display: "flex", alignItems: "center",
                }}
              >
                <Trash2 size={11} />
              </button>

              {/* Save — lit up while this alert has local edits not yet
                  written to alerts.json (see dirtyAlertIds upstream); greyed
                  and inert once there's nothing new to persist. */}
              <button
                onClick={() => dirty && onSave()}
                disabled={!dirty}
                title={dirty ? "Save changes to this alert" : "No unsaved changes"}
                style={{
                  fontSize: 9, fontWeight: 700, letterSpacing: "0.04em",
                  padding: "3px 8px", borderRadius: 6, flexShrink: 0,
                  background: dirty ? "rgba(74,222,128,0.14)" : "rgba(255,255,255,0.03)",
                  border: `1px solid ${dirty ? "rgba(74,222,128,0.40)" : "var(--border-subtle)"}`,
                  color: dirty ? "#4ade80" : "var(--text-muted)",
                  cursor: dirty ? "pointer" : "not-allowed",
                  opacity: dirty ? 1 : 0.5,
                }}
              >
                SAVE
              </button>

              {/* Status */}
              {preset ? (
                <button type="button" className="tm-alert-route tm-level-switch" role="switch"
                  aria-label={alert.level_key + " alerts"} aria-checked={alert.active}
                  disabled={activating} onClick={() => changeLevels(!alert.active, alert.id)}>
                  {alert.active ? "On" : "Off"}
                </button>
              ) : <span
                title={
                  alert.direction === "sd_reversal" && alert.sd_reversal_closed_at_utc
                    ? `Reversal candle closed ${new Date(alert.sd_reversal_closed_at_utc).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} ET`
                    : undefined
                }
                style={{ fontSize: 10, fontWeight: 600, color: STATUS_COLORS[alert.status], flexShrink: 0, minWidth: 52, textAlign: "center" }}
              >
                {alert.status}
              </span>}
            </div>
          );
        })}
      </div>
      {menu && menuAlert && (menu.kind === "direction"
        ? <DirectionPopup alert={menuAlert} anchor={menu.anchor} onUpdate={onUpdate} onClose={closeMenu} />
        : <SettingsPopup alert={menuAlert} anchor={menu.anchor} onUpdate={onUpdate} onClose={closeMenu}
            telegramEnabled={telegramEnabled} enableMac={showMac ? mac.enable : undefined} />
      )}
      {children}
    </dialog>
  );
}
