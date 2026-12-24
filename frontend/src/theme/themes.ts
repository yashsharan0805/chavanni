/** Light, dark, or whatever the computer or phone is set to. */
export type ThemeMode = "system" | "light" | "dark";
export type ResolvedMode = "light" | "dark";

/**
 * The built-in themes, in the order the picker shows them. Each id has a file of the same name in
 * src/styles/themes, which holds everything the theme looks like; this list holds only its name.
 */
export const THEMES = [
  { id: "passbook", name: "Passbook", description: "Paper and ink, serif titles" },
  { id: "graphite", name: "Graphite", description: "Plain greys and orange" },
  { id: "quartz", name: "Quartz", description: "Cold greys, blue lines" },
  { id: "glaze", name: "Glaze", description: "Black and white, glassy" },
  { id: "lime", name: "Lime", description: "Warm, round and bright" },
  { id: "sodium", name: "Sodium", description: "Sharp, mono, yellow" },
  { id: "contrast", name: "High contrast", description: "Strongest text and edges" },
] as const;

export type ThemeId = (typeof THEMES)[number]["id"];

export const DEFAULT_THEME: ThemeId = "passbook";

export const MODES: ReadonlyArray<{ value: ThemeMode; label: string }> = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export function themeName(id: ThemeId): string {
  return THEMES.find((t) => t.id === id)?.name ?? "Passbook";
}
