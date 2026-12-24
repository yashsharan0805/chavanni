import { useSyncExternalStore } from "react";
import { kitFor, loadKit, needsKit } from "../systems";
import { takesTyping } from "../lib/keyboard";
import type { Kit } from "../systems/kit";
import { DEFAULT_THEME, THEMES, type ResolvedMode, type ThemeId, type ThemeMode } from "./themes";

/*
 * The chosen theme and mode, saved on this device and set on <html> as data-look and data-theme.
 * boot.js sets the same two attributes before the page paints; from then on this file owns them.
 */
const LOOK_KEY = "chavanni_look";
const MODE_KEY = "chavanni_theme";

export interface ThemeState {
  theme: ThemeId;
  mode: ThemeMode;
  /** What "system" means right now. */
  resolved: ResolvedMode;
  /** Changes whenever any colour does; charts redraw on it. */
  key: string;
  /** The theme's own components, for a theme that brings them; null when it uses ours. */
  kit: Kit | null;
  /** A theme that was asked for and couldn't be downloaded. The theme before it stays in use. */
  failed: ThemeId | null;
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage is full or blocked: the choice lasts until the page closes.
  }
}

const asTheme = (v: string | null): ThemeId => THEMES.find((t) => t.id === v)?.id ?? DEFAULT_THEME;
const asMode = (v: string | null): ThemeMode => (v === "light" || v === "dark" ? v : "system");
const darkQuery = () => window.matchMedia?.("(prefers-color-scheme: dark)");

let state: ThemeState | null = null;
let failed: ThemeId | null = null;
const listeners = new Set<() => void>();

function apply(theme: ThemeId, mode: ThemeMode, kit: Kit | null = kitFor(theme)) {
  const resolved: ResolvedMode = mode === "system" ? (darkQuery()?.matches ? "dark" : "light") : mode;
  const key = `${theme}-${resolved}`;
  if (state && state.mode === mode && state.key === key && state.kit === kit && state.failed === failed) return;
  const before = state?.kit;
  state = { theme, mode, resolved, key, kit, failed };

  // The page changes before React hears about it, so a chart that redraws reads the new colours.
  const root = document.documentElement;
  root.setAttribute("data-look", theme);
  root.setAttribute("data-theme", resolved);
  if (before && before !== kit) root.classList.remove(before.scope);
  if (kit) root.classList.add(kit.scope);
  // A phone's status bar and an installed app's title bar take the page's colour.
  const surface = getComputedStyle(root).getPropertyValue("--cv-surface").trim();
  if (surface) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", surface);

  listeners.forEach((tell) => tell());
}

function current(): ThemeState {
  if (!state) {
    const saved = asTheme(read(LOOK_KEY));
    apply(saved === failed ? DEFAULT_THEME : saved, asMode(read(MODE_KEY)));
  }
  return state!;
}

/*
 * Changing to or from a theme's own components rebuilds the controls on the page, which drops the
 * focus and can lose what someone is typing. That's fine when they pick a theme, but not when a
 * change arrives by itself, so those wait for the next visit if something was typed on this page.
 */
let typedOn: string | null = null;
const page = () => window.location.pathname + window.location.hash;
const noteTyping = () => {
  typedOn = page();
};
const inUse = () => typedOn === page() || takesTyping(document.activeElement);

/*
 * A theme with its own components waits for them, so the page never shows half of one. The last
 * choice wins if someone tries several quickly. If the download fails, the theme in use stays, and
 * `failed` lets the picker say so.
 */
let wanted: ThemeId | null = null;
let wantedMode: ThemeMode = "system";
function show(theme: ThemeId, mode: ThemeMode, onShown?: () => void) {
  wanted = theme;
  wantedMode = mode;
  const settle = (ok: boolean) => {
    if (wanted !== theme) return;
    failed = ok ? null : theme;
    if (ok) apply(theme, wantedMode);
    else apply(current().theme, wantedMode, current().kit);
    if (ok) onShown?.();
  };
  if (!needsKit(theme)) return settle(true);
  void loadKit(theme).then(
    () => settle(true),
    () => settle(false),
  );
}

/**
 * Fetches the saved theme's components. main.tsx waits for this before the first render, but not for
 * long: on a slow connection the page opens on our components and changes over when they arrive.
 * If they can't be fetched, the page uses the default theme. The saved choice is kept, so the next
 * visit tries again.
 */
export async function prepareTheme(): Promise<void> {
  const theme = asTheme(read(LOOK_KEY));
  const arrived = loadKit(theme).then(
    () => {
      if (state?.theme === theme && !inUse()) apply(theme, state.mode);
    },
    () => {
      // Someone may have picked another theme while this one was still on its way.
      if (state && state.theme !== theme) return;
      failed = theme;
      if (state) apply(DEFAULT_THEME, state.mode);
    },
  );
  await Promise.race([arrived, new Promise((done) => setTimeout(done, 1500))]);
}

async function reread() {
  // Fetched first, so what was typed or chosen meanwhile counts too.
  await loadKit(asTheme(read(LOOK_KEY))).catch(() => {});
  const theme = asTheme(read(LOOK_KEY));
  const mode = asMode(read(MODE_KEY));
  const { theme: shown, kit } = current();
  if (kitFor(theme) !== kit && inUse()) return apply(shown, mode, kit);
  show(theme, mode);
}
const systemChanged = () => apply(current().theme, current().mode, current().kit);
// Another tab changed it. A null key means the storage was cleared.
const otherTab = (e: StorageEvent) => {
  if (e.key === null || e.key === LOOK_KEY || e.key === MODE_KEY) void reread();
};

function subscribe(tell: () => void) {
  if (listeners.size === 0) {
    darkQuery()?.addEventListener("change", systemChanged);
    window.addEventListener("storage", otherTab);
    window.addEventListener("input", noteTyping, true);
  }
  listeners.add(tell);
  return () => {
    listeners.delete(tell);
    if (listeners.size === 0) {
      darkQuery()?.removeEventListener("change", systemChanged);
      window.removeEventListener("storage", otherTab);
      window.removeEventListener("input", noteTyping, true);
    }
  };
}

/** Saved once it's showing, so a theme that can't be downloaded doesn't replace the one that works. */
export function setTheme(theme: ThemeId) {
  show(theme, current().mode, () => save(LOOK_KEY, theme));
}

export function setThemeMode(mode: ThemeMode) {
  save(MODE_KEY, mode);
  wantedMode = mode;
  apply(current().theme, mode, current().kit);
}

/** The theme in use. Any component can call this; they all see the same one. */
export function useTheme(): ThemeState {
  return useSyncExternalStore(subscribe, current);
}

/** The theme's own components, or null. For code outside a component, read it at render time. */
export const currentKit = (): Kit | null => current().kit;
