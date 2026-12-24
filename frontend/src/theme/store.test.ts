import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Kit } from "../systems/kit";

/* Quartz brings its own controls; here its files arrive, or fail, when the test says so. */
const quartz = { scope: "quartz" } as Kit;
let loaded = false;
let arrive: () => void = () => {};
let fail: () => void = () => {};

vi.mock("../systems", () => ({
  needsKit: (theme: string) => theme === "quartz" && !loaded,
  kitFor: (theme: string) => (theme === "quartz" && loaded ? quartz : null),
  loadKit: (theme: string) =>
    theme !== "quartz" || loaded
      ? Promise.resolve()
      : new Promise<void>((done, failed) => {
          arrive = () => {
            loaded = true;
            done();
          };
          fail = () => failed(new Error("offline"));
        }),
}));

const root = document.documentElement;
const settled = () => new Promise((done) => setTimeout(done, 0));

/** A page load: the store starts again from what was saved, with a component on the page using it. */
async function open() {
  vi.resetModules();
  const store = await import("./store");
  const { renderHook } = await import("@testing-library/react");
  return { ...store, use: () => renderHook(() => store.useTheme()).result };
}

function typeInto(value: string): HTMLInputElement {
  const input = document.body.appendChild(document.createElement("input"));
  input.focus();
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return input;
}

function fromAnotherTab(theme: string) {
  localStorage.setItem("chavanni_look", theme);
  window.dispatchEvent(new StorageEvent("storage", { key: "chavanni_look" }));
}

describe("theme store", () => {
  beforeEach(() => {
    loaded = false;
    localStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it("starts with Passbook when nothing, or a theme that no longer exists, was saved", async () => {
    localStorage.setItem("chavanni_look", "gone");
    const { prepareTheme, use } = await open();
    await prepareTheme();
    expect(use().current).toMatchObject({ theme: "passbook", kit: null, failed: null });
  });

  it("saves a theme only once its controls have arrived", async () => {
    const { setTheme, use } = await open();
    const theme = use();
    setTheme("quartz");
    expect(theme.current.theme).toBe("passbook");
    expect(localStorage.getItem("chavanni_look")).toBeNull();
    arrive();
    await vi.waitFor(() => expect(theme.current).toMatchObject({ theme: "quartz", kit: quartz }));
    expect(localStorage.getItem("chavanni_look")).toBe("quartz");
    expect(root.dataset.look).toBe("quartz");
  });

  it("keeps the theme in use and names the one that could not be loaded", async () => {
    const { setTheme, use } = await open();
    const theme = use();
    setTheme("graphite");
    setTheme("quartz");
    fail();
    await vi.waitFor(() => expect(theme.current).toMatchObject({ theme: "graphite", failed: "quartz" }));
    expect(localStorage.getItem("chavanni_look")).toBe("graphite");
  });

  describe("when the saved theme's controls arrive after the page has opened", () => {
    async function openSlowly() {
      vi.useFakeTimers();
      localStorage.setItem("chavanni_look", "quartz");
      const store = await open();
      const ready = store.prepareTheme();
      await vi.advanceTimersByTimeAsync(1500);
      await ready;
      vi.useRealTimers();
      return { theme: store.use(), setThemeMode: store.setThemeMode };
    }

    it("changes over on a page nobody is using", async () => {
      const { theme } = await openSlowly();
      expect(theme.current.kit).toBeNull();
      arrive();
      await vi.waitFor(() => expect(theme.current.kit).toBe(quartz));
    });

    it("leaves the controls alone once something was typed, even after leaving the field", async () => {
      const { theme, setThemeMode } = await openSlowly();
      typeInto("12").blur();
      arrive();
      await settled();
      expect(theme.current.kit).toBeNull();
      // Nor does light or dark, chosen here or in another tab, bring them in through the back door.
      localStorage.setItem("chavanni_theme", "dark");
      window.dispatchEvent(new StorageEvent("storage", { key: "chavanni_theme" }));
      await vi.waitFor(() => expect(theme.current.mode).toBe("dark"));
      expect(theme.current.kit).toBeNull();
      setThemeMode("light");
      await vi.waitFor(() => expect(theme.current).toMatchObject({ mode: "light", kit: null }));
    });
  });

  it("follows another tab, unless that would rebuild a form someone is filling in", async () => {
    loaded = true;
    const { use } = await open();
    const theme = use();
    fromAnotherTab("quartz");
    await vi.waitFor(() => expect(theme.current.theme).toBe("quartz"));

    const input = typeInto("12");
    fromAnotherTab("graphite");
    await settled();
    expect(theme.current.theme).toBe("quartz");
    expect(document.activeElement).toBe(input);
  });

  it("follows another tab while typing when both themes use the same controls", async () => {
    const { use } = await open();
    const theme = use();
    typeInto("12");
    fromAnotherTab("graphite");
    await vi.waitFor(() => expect(theme.current.theme).toBe("graphite"));
  });
});
