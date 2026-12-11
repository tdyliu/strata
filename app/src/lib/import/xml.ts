/**
 * A small XML reader for note formats (elements, attributes, text; no DTDs or namespaces).
 * Runs anywhere, including workers and tests, where DOMParser may be missing.
 */

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** Text directly inside this element (entities decoded). */
  text: string;
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENT[e] ?? m),
  );
}

/** The document's root element; throws on unbalanced or truncated markup. */
export function parseXml(src: string): XmlNode {
  const root: XmlNode = { name: "#doc", attrs: {}, children: [], text: "" };
  const stack = [root];
  const tag = /<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[^>]*>/g;
  let at = 0;
  for (let m = tag.exec(src); m; m = tag.exec(src)) {
    const top = stack[stack.length - 1];
    if (m.index > at) top.text += decode(src.slice(at, m.index));
    at = tag.lastIndex;
    if (m[5] !== undefined) {
      top.text += m[5];
      continue;
    }
    if (!m[2]) continue; // declaration, comment, doctype
    if (m[1]) {
      if (top.name !== m[2]) throw new Error(`unexpected </${m[2]}>`);
      stack.pop();
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of m[3].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decode(a[2] ?? a[3]);
    const node: XmlNode = { name: m[2], attrs, children: [], text: "" };
    top.children.push(node);
    if (!m[4]) stack.push(node);
  }
  if (/<[^>]*$/.test(src.slice(at))) throw new Error("the file ends inside a tag");
  if (stack.length !== 1 || root.children.length !== 1) throw new Error("the file ends early");
  return root.children[0];
}
