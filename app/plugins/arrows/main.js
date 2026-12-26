// Two short strokes back from `tip`, away from the direction the line came from.
function head(points, size) {
  const tip = points[points.length - 1];
  // Look back about a head's length, so a wobble at the end doesn't turn the arrow.
  const from = points.findLast((p) => Math.hypot(p[0] - tip[0], p[1] - tip[1]) >= size) ?? points[0];
  const angle = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
  // As hard as the middle of the line: its ends are often drawn lightly.
  const pressure = points[points.length >> 1][2];
  const side = (turn) => [tip[0] - size * Math.cos(angle + turn), tip[1] - size * Math.sin(angle + turn), pressure];
  return [side(0.45), [tip[0], tip[1], pressure], side(-0.45)];
}

// As a tool this gets only the stroke just drawn. From the panel's button it gets the page, and uses the selection.
strata.command("arrow", ({ pages: [page], selection, options }) => {
  const chosen = page.strokes.filter((s) => selection.includes(s.id) && s.points.length > 1);
  if (!chosen.length) return { message: "Select some lines first, or draw one." };
  const strokes = [];
  const update = [];
  for (const s of chosen) {
    const points = options.straight ? [s.points[0], s.points[s.points.length - 1]] : s.points;
    if (options.straight) update.push({ id: s.id, points });
    const add = (p) => strokes.push({ points: head(p, options.head), color: s.color, size: s.size, like: s.id });
    add(points);
    if (options.both) add([...points].reverse());
  }
  return { strokes, update };
});
