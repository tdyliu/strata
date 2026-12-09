/** Wrapping typed text into lines; shared by the screen, SVG and PDF so all three break the same way. */
import type { TextStyle } from "../doc/items";
import { FONT_FAMILIES, GENERIC } from "./fonts";

export const LINE_HEIGHT = 1.3;

export function cssFont(s: TextStyle): string {
  return `${s.italic ? "italic" : "normal"} ${s.bold ? 700 : 400} ${s.size}px "${FONT_FAMILIES[s.font]}", ${GENERIC[s.font]}`;
}

/** Greedy wrap on spaces; a word wider than `width` breaks between characters; "\n" starts a new line. */
export function layoutText(text: string, style: TextStyle, width: number, measure: (s: string) => number): { lines: string[]; height: number } {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(" ")) {
      const next = line ? `${line} ${word}` : word;
      if (measure(next) <= width || !line) {
        line = next;
      } else {
        lines.push(line);
        line = word;
      }
      while (measure(line) > width && line.length > 1) {
        let n = line.length - 1;
        while (n > 1 && measure(line.slice(0, n)) > width) n--;
        lines.push(line.slice(0, n));
        line = line.slice(n);
      }
    }
    lines.push(line);
  }
  return { lines, height: lines.length * LINE_HEIGHT * style.size };
}
