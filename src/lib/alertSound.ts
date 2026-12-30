import { invoke } from "@tauri-apps/api/core";

export type AlertSound = "chime" | "beep" | "bell" | "pulse";

export const ALERT_SOUNDS: { id: AlertSound; label: string }[] = [
  { id: "chime", label: "Chime" },
  { id: "beep",  label: "Beep"  },
  { id: "bell",  label: "Bell"  },
  { id: "pulse", label: "Pulse" },
];

// The picker and the native notification use the same short PCM files.
export async function playAlertSound(sound = "chime") {
  const id = ALERT_SOUNDS.find(s => s.id === sound)?.id ?? "chime";
  let ctx: AudioContext | undefined;
  try {
    ctx = new AudioContext();
    const response = await fetch(`/alert-sounds/TradeMirror-${id}.wav`);
    const source = ctx.createBufferSource();
    source.buffer = await ctx.decodeAudioData(await response.arrayBuffer());
    source.connect(ctx.destination);
    source.onended = () => { void ctx?.close(); };
    source.start();
  } catch {
    void ctx?.close();
  }
}

type SoundAlert = { sound?: string; notifications: { mac?: boolean } };

// The native notification already carries its sound. Respect macOS sound
// settings, and retain the in-app fallback when notifications aren't allowed.
export async function playToastSound(alerts: SoundAlert[]) {
  const native = alerts.some(a => a.notifications.mac) &&
    await invoke<string>("mac_notification_access", { request: false }).catch(() => "unavailable") === "allowed";
  const first = alerts.find(a => !native || !a.notifications.mac);
  if (first) await playAlertSound(first.sound);
}
