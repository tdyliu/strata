/**
 * Applies the chosen theme: `data-theme` and `data-shade` on <html>, and every token as a CSS
 * variable. app.html sets the first two before anything paints, so dark users never see a light flash.
 */
import { ACCENTS, LIGHT, parseColor, shade, withAccent, type TokenSet } from "./tokens";

export type ThemeChoice = "light" | "dark" | "system";

/** The theme in effect: `dark` is resolved (System follows the OS live). */
export const theme = $state<{ dark: boolean; tokens: TokenSet }>({ dark: false, tokens: LIGHT });

type ThemePrefs = { theme: ThemeChoice; darkShade: string; accent?: string };
let current: ThemePrefs = { theme: "system", darkShade: "dark" };
/** The system's accent for light and dark themes, once read; null where there is none. */
export const systemAccent = $state<{ light: string | null; dark: string | null }>({ light: null, dark: null });
let asked = false;

/** Reads the wallpaper colour (Android 12+) or the Windows accent colour, then re-applies the theme. */
async function readSystemAccent() {
  asked = true;
  let light = "", dark = "";
  const bridge = (globalThis as { StrataIntent?: { accent?: () => string } }).StrataIntent;
  if (bridge?.accent) [light, dark] = bridge.accent().split("|");
  else if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      light = dark = await invoke<string>("system_accent");
    } catch {
      // Not available here.
    }
  }
  systemAccent.light = light || null;
  systemAccent.dark = dark || light || null;
  if (systemAccent.light) applyTheme(current);
}

function accentHex(id: string | undefined, dark: boolean): string | null {
  if (!id || id === "teal") return null;
  if (id === "system") return dark ? systemAccent.dark : systemAccent.light;
  return ACCENTS.find(([a]) => a === id)?.[2] ?? null;
}
let media: MediaQueryList | null = null;
const listeners = new Set<() => void>();

/** Called after the resolved theme or shade changes (the renderer redraws pages). */
export function onThemeChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function systemDark(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
}

export function applyTheme(p: ThemePrefs) {
  current = { theme: p.theme, darkShade: p.darkShade, accent: p.accent };
  if (!asked) void readSystemAccent(); // also fills the System swatch in Settings
  if (!media && typeof matchMedia === "function") {
    media = matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", () => current.theme === "system" && applyTheme(current));
  }
  const dark = p.theme === "dark" || (p.theme === "system" && systemDark());
  const tokens = withAccent(dark ? shade(p.darkShade) : LIGHT, accentHex(p.accent, dark), dark);
  const changed = dark !== theme.dark || tokens.strata !== theme.tokens.strata || tokens.paper !== theme.tokens.paper;
  theme.dark = dark;
  theme.tokens = tokens;
  if (typeof document !== "undefined") {
    const html = document.documentElement;
    html.dataset.theme = dark ? "dark" : "light";
    html.dataset.shade = dark ? p.darkShade : "light";
    html.style.colorScheme = dark ? "dark" : "light";
    for (const [k, v] of Object.entries(tokens)) html.style.setProperty(`--${k}`, v);
    const [r, g, b] = parseColor(tokens.strata);
    html.style.setProperty("--strata-rgb", `${r} ${g} ${b}`);
    html.style.background = tokens.paper;
  }
  void nativeTheme(p.theme === "system" ? null : dark ? "dark" : "light");
  if (changed) for (const fn of listeners) fn();
}

/** Desktop title bar follows the app theme (null = the OS's). Android and the browser ignore it. */
async function nativeTheme(t: "dark" | "light" | null) {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setTheme(t);
  } catch {
    // Android has no window theme; the system bars follow the OS.
  }
}
