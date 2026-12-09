/** The built-in object kinds: text box, image, sticky note. */
import type { ImageItem, StickyItem, TextItem, TextStyle } from "../doc/items";
import { registerItemKind } from "./kinds";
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
});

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
    if (s.open) paintText(ctx, s.text, { ...s.style, align: "left", font: "sans", bold: false, italic: false }, STICKY_PAD, STICKY_PAD, w - 2 * STICKY_PAD);
  },
});
