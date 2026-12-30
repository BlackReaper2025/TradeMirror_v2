import { invoke, isTauri } from "@tauri-apps/api/core";

export type DeviceId = "DESKTOP" | "MACBOOK";
export interface DeviceProfile {
  device: DeviceId;
  source: string;
}

export function browserDevice(platform: string): DeviceId {
  return /mac/i.test(platform) ? "MACBOOK" : "DESKTOP";
}

export function isDeviceId(value: unknown): value is DeviceId {
  return value === "DESKTOP" || value === "MACBOOK";
}

/** Native startup resolves the machine-local override once. Browser preview
 * has no filesystem access and uses its platform as the default. Viewport
 * resizing changes CSS layout, never the selected machine identity. */
export async function initializeDeviceProfile(): Promise<DeviceProfile> {
  let profile: DeviceProfile = { device: browserDevice(navigator.platform), source: "browser-default" };
  if (isTauri()) {
    try {
      const native = await invoke<DeviceProfile>("get_device_profile");
      if (!isDeviceId(native.device)) throw new Error("Invalid device profile");
      profile = native;
    } catch {
      profile.source = "native-unavailable";
      console.warn("[device] Native profile unavailable; using platform default.");
    }
  }
  document.documentElement.dataset.device = profile.device;
  console.info(`[device] ${profile.device} (${profile.source})`);
  return profile;
}

export function isMacbookProfile(): boolean {
  return document.documentElement.dataset.device === "MACBOOK";
}

// A Windows layout override alone cannot provide macOS notifications.
export function usesMacSystemAlerts(): boolean {
  return isTauri() && isMacbookProfile() && browserDevice(navigator.platform) === "MACBOOK";
}

/** Keep fixed, portaled chart menus within the current viewport. On DESKTOP
 * return the original coordinates unchanged. CSS clamps remain responsive
 * while an open menu survives a window resize. */
export function viewportPopoverStyle(pos: { top: number; left: number }, width: number): React.CSSProperties {
  if (!isMacbookProfile()) return { top: pos.top, left: pos.left };
  const top = `clamp(8px, ${pos.top}px, calc(100dvh - 220px))`;
  return {
    top,
    left: `clamp(8px, ${pos.left}px, calc(100vw - ${width + 8}px))`,
    width,
    maxWidth: "calc(100vw - 16px)",
    maxHeight: `calc(100dvh - ${top} - 8px)`,
    overflowY: "auto",
  };
}
