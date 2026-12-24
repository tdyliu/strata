const SIZE = 16;
const LINE = SIZE * 1.3; // Strata's line height
const LEFT = 64;
const TOP = 64;
const WIDTH = 666;
// The default font averages just under half its size per character; a little less, so lines never wrap again.
const PER_LINE = Math.floor(WIDTH / (SIZE * 0.6));
const PER_PAGE = Math.floor((1123 - 2 * TOP) / LINE);

function wrap(line) {
  const out = [];
  let rest = line.replaceAll("\t", "    ");
  while (rest.length > PER_LINE) {
    const space = rest.lastIndexOf(" ", PER_LINE);
    const at = space > 0 ? space : PER_LINE;
    out.push(rest.slice(0, at));
    rest = rest.slice(space > 0 ? at + 1 : at);
  }
  return [...out, rest];
}

strata.importer("text", ({ bytes }) => {
  const text = new TextDecoder().decode(bytes);
  const lines = text.replace(/\r\n?/g, "\n").trimEnd().split("\n").flatMap(wrap);
  const pages = [];
  for (let i = 0; i < lines.length; i += PER_PAGE) {
    pages.push({ texts: [{ x: LEFT, y: TOP, w: WIDTH, size: SIZE, text: lines.slice(i, i + PER_PAGE).join("\n") }] });
  }
  return { pages };
});

strata.exporter("markdown", ({ title, pages, options }) => {
  const out = [`# ${title}`];
  for (const page of pages) {
    if (options.headings) out.push(`## Page ${page.index + 1}`);
    // Reading order: down the page, then across.
    const texts = [...page.texts].sort((a, b) => a.y - b.y || a.x - b.x);
    out.push(...texts.map((t) => t.text.trim()).filter(Boolean));
  }
  return out.join("\n\n") + "\n";
});
