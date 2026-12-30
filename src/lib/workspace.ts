import { useCallback, useLayoutEffect, useRef, useState } from "react";

// Only explicit display preferences belong here. Never serialize page state,
// pending actions, forms, account data or market data on shutdown.
const prefix = "tm_workspace_v1.";

export function readWorkspace(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(prefix + key) ?? "null"); }
  catch { return null; }
}

export function saveWorkspace(key: string, value: unknown) {
  try { localStorage.setItem(prefix + key, JSON.stringify(value)); }
  catch { /* Storage unavailable. Keep the current view usable. */ }
}

// Persist on each committed change. WebView shutdown can skip unload handlers.
export function useWorkspaceState<T>(key: string, fallback: T, decode: (value: unknown) => T | undefined) {
  const [value, setValue] = useState<T>(() => decode(readWorkspace(key)) ?? fallback);
  const last = useRef(value);
  useLayoutEffect(() => {
    if (last.current === value) return;
    saveWorkspace(key, value);
    last.current = value;
  }, [key, value]);
  return [value, setValue] as const;
}

export function useWorkspaceFlag(key: string, fallback: boolean) {
  return useWorkspaceState(key, fallback, v => typeof v === "boolean" ? v : undefined);
}

export function useWorkspaceChoice<T extends string>(key: string, fallback: T, choices: readonly T[]) {
  return useWorkspaceState(key, fallback, v => choices.find(choice => choice === v));
}

// Attach after the scrollable contents exist. Clamping to the new viewport
// also handles missing rows or a window restored on a smaller monitor.
export function rememberScroll(element: HTMLElement, key: string) {
  const name = "scroll." + key;
  const position = readWorkspace(name);
  if (Array.isArray(position) && position.length === 2 && position.every(Number.isFinite)) {
    element.scrollLeft = position[0];
    element.scrollTop = position[1];
  }
  const save = () => saveWorkspace(name, [element.scrollLeft, element.scrollTop]);
  element.addEventListener("scroll", save, { passive: true });
  return () => element.removeEventListener("scroll", save);
}

export function useWorkspaceScroll(key: string, ready = true) {
  return useCallback((element: HTMLDivElement | null) => {
    if (element && ready) return rememberScroll(element, key);
  }, [key, ready]);
}

// Accept only known keys and values, so added controls keep their defaults.
export function useWorkspaceRecord<K extends string, V>(
  key: string, defaults: Record<K, V>, accept: (value: unknown) => boolean,
) {
  return useWorkspaceState(key, defaults, stored => {
    if (!stored || typeof stored !== "object") return;
    const result = { ...defaults };
    for (const k of Object.keys(defaults) as K[]) {
      const value = (stored as Record<K, unknown>)[k];
      if (accept(value)) result[k] = value as V;
    }
    return result;
  });
}
