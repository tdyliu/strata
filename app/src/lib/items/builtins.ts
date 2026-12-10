/** The built-in object kinds: text box, image, sticky note. */
import type { ImageItem, StickyItem, TextItem, TextStyle } from "../doc/items";
import { registerItemKind, type SvgEnv } from "./kinds";
import { FONT_FAMILIES, GENERIC } from "./fonts";
import { LINE_HEIGHT, cssFont, layoutText } from "./textlayout";

export const STICKY_COLORS = ["#FFE58A", "#FFB8C9", "#A8D8FF", "#B9F0B0"];
/** A folded sticky's icon, world units. */
export const STICKY_ICON = 28;
/** Padding inside an open sticky. */
export const STICKY_PAD = 12;

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Draws wrapped text into a box of `width`, from `top`. */
export function paintText(ctx: Ctx, text: string, style: TextStyle, left: number, top: number, width: number) {
  ctx.font = cssFont(style);
  ctx.fillStyle = style.color;
  ctx.textBaseline = "alphabetic";
  const { lines } = layoutText(text, style, width, (s) => ctx.measureText(s).width);
  const lh = LINE_HEIGHT * style.size;
  lines.forEach((line, i) => {
    const w = ctx.measureText(line).width;
    const x = style.align === "center" ? left + (width - w) / 2 : style.align === "right" ? left + width - w : left;
    // Baseline sits 0.8 of the font size into the first line's box, centred in the 1.3 line height.
    ctx.fillText(line, x, top + i * lh + (lh - style.size) / 2 + style.size * 0.8);
  });
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const r2 = (v: number) => +v.toFixed(2);

/** Wrapped text as one <text> with a <tspan> per line, laid out as paintText does. */
export function svgText(text: string, style: TextStyle, left: number, top: number, width: number, env: SvgEnv): string {
  const { lines } = layoutText(text, style, width, (s) => env.measure(s, style));
  if (!lines.some((l) => l)) return "";
  const lh = LINE_HEIGHT * style.size;
  const [anchor, x] = style.align === "center" ? ["middle", left + width / 2] : style.align === "right" ? ["end", left + width] : ["start", left];
  const spans = lines.map((line, i) => `<tspan x="${r2(x)}" y="${r2(top + i * lh + (lh - style.size) / 2 + style.size * 0.8)}">${esc(line)}</tspan>`).join("");
  const font = `'${FONT_FAMILIES[style.font]}', ${GENERIC[style.font]}`;
  return `<text font-family="${font}" font-size="${r2(style.size)}" fill="${esc(style.color)}"${style.bold ? ` font-weight="700"` : ""}${style.italic ? ` font-style="italic"` : ""} text-anchor="${anchor}" xml:space="preserve">${spans}</text>`;
}

registerItemKind({
  kind: "text",
  label: "Text box",
  onLayer: true,
  editable: true,
  measure(it, ctx) {
    const t = it as TextItem;
    ctx.font = cssFont(t.style);
    return [t.w, layoutText(t.text, t.style, t.w, (s) => ctx.measureText(s).width).height];
  },
  paint(it, ctx) {
    const t = it as TextItem;
    paintText(ctx, t.text, t.style, 0, 0, t.w);
  },
  svg(it, env) {
    const t = it as TextItem;
    return svgText(t.text, t.style, 0, 0, t.w, env);
  },
  async pdf(it, env) {
    const t = it as TextItem;
    // Text the bundled family can't show (CJK, emoji) goes in as a picture.
    if (!(await env.covers(t.style.font, t.text))) return null;
    const { font, bold, italic } = t.style;
    const lines = layoutText(t.text, t.style, t.w, (s) => env.measure(s, t.style)).lines;
    return { kind: "text", lines, style: t.style, fontKey: `${font}:${bold}:${italic}`, font: await env.font(font, bold, italic) };
  },
});

registerItemKind({
  kind: "image",
  label: "Image",
  onLayer: true,
  editable: false,
  async paint(it, ctx, env) {
    const im = it as ImageItem;
    const bmp = await env.bitmap(`assets/${im.asset}.${im.ext}`);
    if (!bmp) return;
    const [cx, cy, cw, ch] = im.crop ?? [0, 0, 1, 1];
    ctx.drawImage(bmp, cx * bmp.width, cy * bmp.height, cw * bmp.width, ch * bmp.height, 0, 0, im.w, im.h);
  },
  svg(it, env) {
    const im = it as ImageItem;
    const href = env.href(`assets/${im.asset}.${im.ext}`);
    if (!href) return "";
    const [cx, cy, cw, ch] = im.crop ?? [0, 0, 1, 1];
    const W = im.w / cw, H = im.h / ch;
    return `<svg width="${r2(im.w)}" height="${r2(im.h)}" overflow="hidden"><image href="${href}" x="${r2(-cx * W)}" y="${r2(-cy * H)}" width="${r2(W)}" height="${r2(H)}" preserveAspectRatio="none"/></svg>`;
  },
  async pdf(it) {
    const im = it as ImageItem;
    return { kind: "image", asset: im.asset, ext: im.ext, crop: im.crop };
  },
});

/** Sticky text is always the plain sans, left-aligned; only size and colour vary. */
const stickyStyle = (s: StickyItem): TextStyle => ({ ...s.style, align: "left", font: "sans", bold: false, italic: false });

registerItemKind({
  kind: "sticky",
  label: "Sticky note",
  onLayer: false,
  editable: true,
  shown: (it) => ((it as StickyItem).open ? [it.w, it.h] : [STICKY_ICON, STICKY_ICON]),
  paint(it, ctx) {
    const s = it as StickyItem;
    const [w, h] = s.open ? [s.w, s.h] : [STICKY_ICON, STICKY_ICON];
    const fold = Math.min(w, h) * (s.open ? 0.12 : 0.3);
    ctx.fillStyle = s.color;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(w, 0);
    ctx.lineTo(w, h - fold);
    ctx.lineTo(w - fold, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "rgba(0,0,0,0.12)";
    ctx.beginPath();
    ctx.moveTo(w, h - fold);
    ctx.lineTo(w - fold, h - fold);
    ctx.lineTo(w - fold, h);
    ctx.closePath();
    ctx.fill();
    if (s.open) paintText(ctx, s.text, stickyStyle(s), STICKY_PAD, STICKY_PAD, w - 2 * STICKY_PAD);
  },
  svg(it, env) {
    const s = it as StickyItem;
    const [w, h] = s.open ? [s.w, s.h] : [STICKY_ICON, STICKY_ICON];
    const f = Math.min(w, h) * (s.open ? 0.12 : 0.3);
    const paper = `<path d="M0 0H${r2(w)}V${r2(h - f)}L${r2(w - f)} ${r2(h)}H0Z" fill="${esc(s.color)}"/>`;
    const curl = `<path d="M${r2(w)} ${r2(h - f)}H${r2(w - f)}V${r2(h)}Z" fill="#000" fill-opacity="0.12"/>`;
    return paper + curl + (s.open ? svgText(s.text, stickyStyle(s), STICKY_PAD, STICKY_PAD, w - 2 * STICKY_PAD, env) : "");
  },
});
