import type { ThemeId } from "../theme/themes";
import type { Kit } from "./kit";

/*
 * Themes that come with their own components. Each is a separate download (code and stylesheet),
 * fetched the first time the theme is chosen, so the other themes never pay for it.
 */
const loaders: Partial<Record<ThemeId, () => Promise<{ kit: Kit }>>> = {
  glaze: () => import("./glaze/kit"),
  quartz: () => import("./quartz/kit"),
  sodium: () => import("./sodium/kit"),
  lime: () => import("./lime/kit"),
};

const loaded: Partial<Record<ThemeId, Kit>> = {};

export const needsKit = (theme: ThemeId) => theme in loaders && !loaded[theme];
export const kitFor = (theme: ThemeId): Kit | null => loaded[theme] ?? null;

const loading: Partial<Record<ThemeId, Promise<void>>> = {};

/*
 * Vite asks for a stylesheet only once. If that fails, the next try gets the theme's code without
 * its styles, so we remember the stylesheet and fetch it ourselves before trying again.
 */
const missingStyles: Partial<Record<ThemeId, string>> = {};

function fetchStyles(theme: ThemeId): Promise<void> {
  const href = missingStyles[theme];
  if (!href) return Promise.resolve();
  return new Promise((done, failed) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    link.onload = () => {
      delete missingStyles[theme];
      done();
    };
    link.onerror = () => {
      link.remove();
      failed(new Error(`Could not load ${href}`));
    };
    document.head.append(link);
  });
}

/** One download at a time per theme. A failed one is forgotten, so choosing the theme again retries. */
export function loadKit(theme: ThemeId): Promise<void> {
  const load = loaders[theme];
  if (!load || loaded[theme]) return Promise.resolve();
  return (loading[theme] ??= fetchStyles(theme)
    .then(load)
    .then((system) => {
      loaded[theme] = system.kit;
    })
    .catch((error: unknown) => {
      const href = /Unable to preload CSS for (\S+)/.exec(String(error))?.[1];
      if (href) missingStyles[theme] = href;
      throw error;
    })
    .finally(() => {
      delete loading[theme];
    }));
}
