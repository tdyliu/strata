/**
 * The three bundled families (IBM Plex Sans, Serif, Mono; OFL, in static/fonts). Text boxes name them
 * as "Strata Sans/Serif/Mono" so a system font of the same name can't stand in; other scripts fall
 * back to the system font on screen, and to a picture in PDFs (see `covers`).
 */
import type { TextStyle } from "../doc/items";

export type Font = TextStyle["font"];

export const FONT_FAMILIES: Record<Font, string> = { sans: "Strata Sans", serif: "Strata Serif", mono: "Strata Mono" };
export const GENERIC: Record<Font, string> = { sans: "sans-serif", serif: "serif", mono: "monospace" };
const FILE: Record<Font, string> = { sans: "IBMPlexSans", serif: "IBMPlexSerif", mono: "IBMPlexMono" };

const fileName = (font: Font, bold: boolean, italic: boolean) =>
  `/fonts/${FILE[font]}-${bold ? (italic ? "BoldItalic" : "Bold") : italic ? "Italic" : "Regular"}.woff2`;

let ready: Promise<void> | null = null;

/** Loads every bundled face once; text painting and exports wait for it. */
export function fontsReady(): Promise<void> {
  if (typeof document === "undefined" || typeof FontFace === "undefined") return Promise.resolve();
  ready ??= Promise.all(
    (Object.keys(FILE) as Font[]).flatMap((font) =>
      [false, true].flatMap((bold) =>
        [false, true].map(async (italic) => {
          const face = new FontFace(FONT_FAMILIES[font], `url(${fileName(font, bold, italic)})`, {
            weight: bold ? "700" : "400",
            style: italic ? "italic" : "normal",
          });
          document.fonts.add(await face.load());
        }),
      ),
    ),
  ).then(() => undefined);
  return ready;
}

const bytes = new Map<string, Promise<Uint8Array>>();

/** The face's file for PDF embedding: WOFF 1, since pdf-lib's subsetter mangles WOFF2 glyphs. */
export const pdfFontFile = (font: Font, bold: boolean, italic: boolean) => fileName(font, bold, italic).replace("/fonts/", "/fonts/pdf/").replace(/\.woff2$/, ".woff");

export function fontBytes(font: Font, bold: boolean, italic: boolean): Promise<Uint8Array> {
  const name = pdfFontFile(font, bold, italic);
  let p = bytes.get(name);
  if (!p) {
    p = fetch(name).then(async (r) => new Uint8Array(await r.arrayBuffer()));
    bytes.set(name, p);
  }
  return p;
}

const sets = new Map<Font, Promise<Set<number>>>();

/** Whether the bundled family has a glyph for every character (whitespace aside). */
export async function covers(font: Font, text: string, load = fontBytes): Promise<boolean> {
  let p = sets.get(font);
  if (!p) {
    p = Promise.all([import("@pdf-lib/fontkit"), load(font, false, false)]).then(([fk, b]) => {
      const f = (fk.default as unknown as { create(b: Uint8Array): { characterSet: number[] } }).create(b);
      return new Set(f.characterSet);
    });
    sets.set(font, p);
  }
  const set = await p;
  for (const ch of text) if (!/\s/.test(ch) && !set.has(ch.codePointAt(0)!)) return false;
  return true;
}
