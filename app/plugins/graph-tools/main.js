const line = (x1, y1, x2, y2, color, size) => ({
  points: [[x1, y1, 1], [(x1 + x2) / 2, (y1 + y2) / 2, 1], [x2, y2, 1]],
  color,
  size,
});

// Axes from -5 to 5 around the middle of the screen, one unit every 40.
strata.command("axes", ({ center: [cx, cy], color }) => {
  const unit = 40;
  const reach = unit * 5.5;
  const strokes = [line(cx - reach, cy, cx + reach, cy, color, 2), line(cx, cy + reach, cx, cy - reach, color, 2)];
  const texts = [];
  for (let n = -5; n <= 5; n++) {
    if (n === 0) continue;
    const d = n * unit;
    strokes.push(line(cx + d, cy - 5, cx + d, cy + 5, color, 1.5), line(cx - 5, cy - d, cx + 5, cy - d, color, 1.5));
    texts.push({ x: cx + d - 6, y: cy + 8, text: String(n), size: 12, color }, { x: cx + 10, y: cy - d - 8, text: String(n), size: 12, color });
  }
  return { strokes, texts };
});

// Moves each point towards the middle of its neighbours. Ends stay where they are.
function smooth(points) {
  let p = points;
  for (let pass = 0; pass < 4; pass++) {
    p = p.map((q, i) => {
      if (i === 0 || i === p.length - 1) return q;
      const [a, b] = [p[i - 1], p[i + 1]];
      return [(a[0] + 2 * q[0] + b[0]) / 4, (a[1] + 2 * q[1] + b[1]) / 4, q[2]];
    });
  }
  return p;
}

// The selection, or the whole page when nothing is selected.
strata.command("smooth", ({ pages: [page], selection }) => {
  const chosen = new Set(selection);
  const update = page.strokes
    .filter((s) => s.points.length > 2 && (!chosen.size || chosen.has(s.id)))
    .map((s) => ({ id: s.id, points: smooth(s.points) }));
  return { update, message: update.length ? `Smoothed ${update.length} stroke${update.length === 1 ? "" : "s"}.` : "There is no ink to smooth." };
});
