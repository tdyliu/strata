/**
 * Per-update permission check for edits from a guest (phase 9). Decodes the update without applying it, finds
 * where each new or deleted piece lands in the note, and checks the guest's role, permissions and authorship.
 */
import * as Y from "yjs";
import type { Access } from "./grants";
import type { Perm } from "./keys";

export type Need = Perm | "collab" | "view" | "unknown";
export type Check = { ok: true; update: Uint8Array } | { ok: false; need: Need };

type Link = { item: Y.Item; sub: string | null };
type Loc = { root: string; rootSub: string | null; chain: Link[] };

/** Container keys on a page whose array holds strokes, objects or layers. */
const LISTS = new Set(["strokes", "items", "layers"]);

export function checkUpdate(doc: Y.Doc, update: Uint8Array, access: Access, guest: string, authors: Map<number, string>): Check {
  if (access.role === "member") return { ok: true, update };
  const own = (client: number) => authors.get(client) === guest;
  if (access.role !== "edit") {
    // A catch-up with nothing of the guest's own (after every handshake) is fine: there is nothing to apply.
    const d = Y.decodeUpdate(update);
    if (!d.structs.some((s) => own(s.id.client)) && d.ds.clients.size === 0) return { ok: true, update: Y.encodeStateAsUpdate(new Y.Doc()) };
    return { ok: false, need: "view" };
  }

  // Keep only the guest's own structs.
  let decoded = Y.decodeUpdate(update);
  const foreign = new Map<number, number>();
  for (const s of decoded.structs) {
    if (!own(s.id.client)) foreign.set(s.id.client, Math.max(foreign.get(s.id.client) ?? 0, s.id.clock + s.length));
  }
  if (foreign.size) {
    update = Y.diffUpdate(update, Y.encodeStateVector(foreign));
    decoded = Y.decodeUpdate(update);
  }

  const byClient = new Map<number, Y.Item[]>();
  for (const s of decoded.structs) {
    if (!(s instanceof Y.Item)) continue;
    let l = byClient.get(s.id.client);
    if (!l) byClient.set(s.id.client, (l = []));
    l.push(s);
  }
  const store = doc.store;
  const find = (id: Y.ID | null): Y.Item | null => {
    if (!id) return null;
    for (const s of byClient.get(id.client) ?? []) if (s.id.clock <= id.clock && id.clock < s.id.clock + s.length) return s;
    if (Y.getState(store, id.client) <= id.clock) return null;
    const it = Y.getItem(store, id);
    return it instanceof Y.Item ? it : null;
  };

  const memo = new Map<Y.Item, Loc | null>();
  const locate = (it: Y.Item): Loc | null => {
    if (memo.has(it)) return memo.get(it)!;
    memo.set(it, null); // cycle guard
    let loc: Loc | null = null;
    const p = it.parent as unknown;
    if (p === null) {
      // Parent info was left out because a neighbour carries it.
      const o = find(it.origin) ?? find(it.rightOrigin);
      const ol = o && locate(o);
      if (ol) loc = { ...ol, chain: [...ol.chain.slice(0, -1), { item: it, sub: ol.chain[ol.chain.length - 1].sub }] };
    } else if (typeof p === "string") {
      loc = { root: p, rootSub: it.parentSub, chain: [{ item: it, sub: it.parentSub }] };
    } else if (p instanceof Y.AbstractType) {
      const pi = p._item;
      if (!pi) loc = { root: Y.findRootTypeKey(p), rootSub: it.parentSub, chain: [{ item: it, sub: it.parentSub }] };
      else {
        const pl = locate(pi);
        if (pl) loc = { ...pl, chain: [...pl.chain, { item: it, sub: it.parentSub }] };
      }
    } else {
      const pi = find(p as Y.ID);
      const pl = pi && locate(pi);
      if (pl) loc = { ...pl, chain: [...pl.chain, { item: it, sub: it.parentSub }] };
    }
    memo.set(it, loc);
    return loc;
  };

  const needs = new Set<Need>();
  const newKinds = new Map<Y.Item, string>();
  const kindOwners = new Set<Y.Item>();

  const typeOf = (it: Y.Item) => (it.content instanceof Y.ContentType ? (it.content.type as Y.Map<unknown>) : null);

  const classify = (loc: Loc, it: Y.Item, deleting: boolean) => {
    const { root, chain } = loc;
    if (root === "collab" || root.startsWith("collab:")) return needs.add("collab");
    if (root === "setup") return needs.add("pages");
    if (root === "brushes") return needs.add("ink");
    if (root !== "pages") return needs.add("pages");
    if (chain.length === 1) return needs.add("pages");
    const key = chain[1].sub ?? "";
    if (!LISTS.has(key)) {
      needs.add("pages");
      if (key === "bg" && !deleting && it.content instanceof Y.ContentAny && (it.content.arr[0] as { kind?: string })?.kind === "pdf") needs.add("images");
      return;
    }
    if (chain.length === 2) {
      // A whole list set on a page: fine when the page had none (created lazily), else it replaces everyone's.
      const page = typeOf(chain[0].item);
      if (deleting || (page && page.has(key) && chain[0].item.parent !== null)) needs.add("pages").add("others");
      return;
    }
    const owner = chain[2].item;
    if (key === "items") {
      kindOwners.add(owner);
      if (chain.length === 4 && chain[3].sub === "kind" && it.content instanceof Y.ContentAny) newKinds.set(owner, String(it.content.arr[0]));
    } else needs.add("ink");
    if (!own(owner.id.client)) needs.add("others");
  };

  for (const s of decoded.structs) {
    if (!(s instanceof Y.Item)) continue;
    const loc = locate(s);
    if (!loc) return { ok: false, need: "unknown" };
    classify(loc, s, false);
  }

  // Deletions of things already in this doc. Things the update itself adds and deletes are the guest's own.
  for (const [client, ranges] of decoded.ds.clients) {
    const known = Y.getState(store, client);
    for (const r of ranges) {
      let clock = r.clock;
      const end = Math.min(r.clock + r.len, known);
      while (clock < end) {
        const it = Y.getItem(store, Y.createID(client, clock));
        clock = it.id.clock + it.length;
        if (!(it instanceof Y.Item) || it.deleted) continue;
        const loc = locate(it);
        if (!loc) return { ok: false, need: "unknown" };
        classify(loc, it, true);
      }
    }
  }

  for (const owner of kindOwners) {
    const kind = newKinds.get(owner) ?? String(typeOf(owner)?.get("kind") ?? "");
    needs.add(kind === "image" ? "images" : "text");
  }

  if (needs.has("collab")) return { ok: false, need: "collab" };
  for (const n of ["pages", "images", "text", "ink", "others"] as const) if (needs.has(n) && !access.perms.has(n)) return { ok: false, need: n };
  return { ok: true, update };
}
