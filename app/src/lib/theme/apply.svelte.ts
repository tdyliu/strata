/**
 * Applies the chosen theme: `data-theme` and `data-shade` on <html>, and every token as a CSS
 * variable. app.html sets the first two before anything paints, so dark users never see a light flash.
 */
import { LIGHT, parseColor, shade, type TokenSet } from "./tokens";

export type ThemeChoice = "light" | "dark" | "system";

/** The theme in effect: `dark` is resolved (System follows the OS live). */
export const theme = $state<{ dark: boolean; tokens: TokenSet }>({ dark: false, tokens: LIGHT });

let current: { theme: ThemeChoice; darkShade: string } = { theme: "system", darkShade: "dark" };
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

export function applyTheme(p: { theme: ThemeChoice; darkShade: string }) {
  current = { theme: p.theme, darkShade: p.darkShade };
  if (!media && typeof matchMedia === "function") {
    media = matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", () => current.theme === "system" && applyTheme(current));
  }
  const dark = p.theme === "dark" || (p.theme === "system" && systemDark());
  const tokens = dark ? shade(p.darkShade) : LIGHT;
  const changed = dark !== theme.dark || tokens !== theme.tokens;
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
