// Every picture on the page, in reading order, scaled to one width and set in rows.
strata.command("grid", ({ pages: [page], center, options: { columns, gap } }) => {
  const images = [...page.images].sort((a, b) => a.y - b.y || a.x - b.x);
  if (!images.length) return { message: "There are no pictures on this page." };
  const margin = 40;
  const total = page.width === null ? 800 : page.width - 2 * margin;
  const w = (total - gap * (columns - 1)) / columns;
  const left = page.width === null ? center[0] - total / 2 : margin;
  let y = Math.max(page.width === null ? -Infinity : margin, Math.min(...images.map((i) => i.y)));
  const update = [];
  for (let i = 0; i < images.length; i += columns) {
    const row = images.slice(i, i + columns).map((p) => ({ id: p.id, w, h: (p.h * w) / p.w }));
    row.forEach((p, k) => update.push({ ...p, x: left + k * (w + gap), y }));
    y += Math.max(...row.map((p) => p.h)) + gap;
  }
  return { update, message: `Lined up ${images.length} picture${images.length === 1 ? "" : "s"}.` };
});
