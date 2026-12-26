/**
 * Tests only: a stand-in for Microsoft's sign-in and the parts of Graph that `onedrive.ts` uses, in
 * memory. `fetch` has the browser's signature, so unit tests pass it in and the browser tests route to it.
 */
interface Item {
  id: string;
  folder: boolean;
  bytes: Uint8Array;
  tag: string;
}
type Reply = [status: number, body?: unknown];
const ROOT = "/v1.0/me/drive/special/approot";
const up = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf("/")));

export class FakeGraph {
  /** Path (no leading slash; "" is the app's folder) -> item. */
  items = new Map<string, Item>([["", { id: "root", folder: true, bytes: new Uint8Array(), tag: "c0" }]]);
  log: string[] = [];
  /** Answers instead of the server when it returns something: faults, races. */
  before: (method: string, url: string) => Response | void | Promise<Response | void> = () => {};
  refresh = "refresh-0";
  access = "";
  challenge = "";
  pageSize = 200;
  private n = 0;
  private sessions = new Map<string, { path: string; replace: boolean; match: string | null; got: Uint8Array[] }>();

  private folder(path: string) {
    this.items.set(path, { id: `i${++this.n}`, folder: true, bytes: new Uint8Array(), tag: `c${this.n}` });
  }
  write(path: string, bytes: Uint8Array) {
    for (let d = up(path); d; d = up(d)) if (!this.items.has(d)) this.folder(d);
    this.items.set(path, { id: this.items.get(path)?.id ?? `i${++this.n}`, folder: false, bytes, tag: `c${++this.n}` });
  }
  read = (path: string) => this.items.get(path)?.bytes;
  files = () => [...this.items].filter(([, i]) => !i.folder).map(([p]) => p).sort();

  fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    const early = await this.before(method, url.href);
    if (early) return early;
    const raw = init.body == null ? new Uint8Array() : new Uint8Array(await new Response(init.body).arrayBuffer());
    this.log.push(`${method} ${decodeURIComponent(url.pathname)}`);
    const headers = new Headers(init.headers);
    if (url.hostname === "login.microsoftonline.com") return json(await this.token(new URLSearchParams(new TextDecoder().decode(raw))));
    if (url.hostname === "download.test") {
      if (headers.has("authorization")) return json([401, err("tokenNotAllowed")]);
      const it = [...this.items.values()].find((i) => i.id === url.pathname.slice(1));
      return it ? new Response(it.bytes as BufferSource) : json([404, err("itemNotFound")]);
    }
    if (url.hostname === "upload.test") return json(headers.has("authorization") ? [401, err("tokenNotAllowed")] : this.piece(url.pathname.slice(1), headers, raw));
    if (headers.get("authorization") !== `Bearer ${this.access}`) return json([401, err("InvalidAuthenticationToken")]);
    return json(this.graph(method, url, headers, raw));
  };

  private async token(q: URLSearchParams): Promise<Reply> {
    if (q.get("grant_type") === "refresh_token") {
      if (q.get("refresh_token") !== this.refresh) return [400, { error: "invalid_grant" }];
    } else {
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(q.get("code_verifier") ?? "")));
      const challenge = btoa(String.fromCharCode(...hash)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      if (q.get("code") !== "code-1" || challenge !== this.challenge) return [400, { error: "invalid_grant" }];
    }
    this.access = `access-${++this.n}`;
    this.refresh = `refresh-${this.n}`;
    return [200, { access_token: this.access, refresh_token: this.refresh, expires_in: 3600 }];
  }

  private view(path: string) {
    const i = this.items.get(path)!;
    return {
      id: i.id,
      name: path.slice(path.lastIndexOf("/") + 1),
      size: i.bytes.length,
      cTag: i.tag,
      eTag: `e-${i.tag}`,
      ...(i.folder ? { folder: {} } : { "@microsoft.graph.downloadUrl": `https://download.test/${i.id}` }),
      ...(path ? {} : { createdBy: { user: { displayName: "Test Person" } } }),
    };
  }

  /** Why a write can't go ahead, or null. */
  private refuse(path: string, replace: boolean, match: string | null): Reply | null {
    const old = this.items.get(path);
    if (!this.items.has(up(path)) || (match && !old)) return [404, err("itemNotFound")];
    if (match && old!.tag !== match) return [412, err("resourceModified")];
    return old && !replace ? [409, err("nameAlreadyExists")] : null;
  }
  private save(path: string, bytes: Uint8Array, replace: boolean, match: string | null): Reply {
    const no = this.refuse(path, replace, match);
    if (no) return no;
    this.write(path, bytes);
    return [201, this.view(path)];
  }

  private piece(id: string, h: Headers, bytes: Uint8Array): Reply {
    const s = this.sessions.get(id);
    const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(h.get("content-range") ?? "");
    const have = s?.got.reduce((n, b) => n + b.length, 0);
    if (!s || !m || +m[1] !== have || +m[2] - +m[1] + 1 !== bytes.length) return [416, err("invalidRange")];
    s.got.push(bytes);
    if (+m[2] + 1 < +m[3]) return bytes.length % (320 * 1024) ? [400, err("invalidRequest")] : [202, {}];
    const all = new Uint8Array(+m[3]);
    let at = 0;
    for (const b of s.got) {
      all.set(b, at);
      at += b.length;
    }
    return this.save(s.path, all, s.replace, s.match);
  }

  private graph(method: string, url: URL, h: Headers, raw: Uint8Array): Reply {
    const p = decodeURIComponent(url.pathname);
    // "", "/children", ":/a/b" or ":/a/b:/children"
    const m = p.startsWith(ROOT) && /^(?::\/([^:]+))?(?::?\/(children|content|createUploadSession))?$/.exec(p.slice(ROOT.length));
    if (!m) return [400, err("invalidRequest")];
    const [path, under] = [m[1] ?? "", m[2]];
    const BEHAVIOR = "@microsoft.graph.conflictBehavior";
    if (under === "content") return this.save(path, raw, url.searchParams.get(BEHAVIOR) === "replace", h.get("if-match"));
    const data = raw.length ? JSON.parse(new TextDecoder().decode(raw)) : {};
    if (under === "createUploadSession") {
      const [replace, match] = [data.item?.[BEHAVIOR] === "replace", h.get("if-match")];
      const no = this.refuse(path, replace, match);
      if (no) return no;
      const id = `s${++this.n}`;
      this.sessions.set(id, { path, replace, match, got: [] });
      return [200, { uploadUrl: `https://upload.test/${id}` }];
    }
    if (!this.items.has(path)) return [404, err("itemNotFound")];
    if (under === "children" && method === "GET") {
      const all = [...this.items.keys()].filter((k) => k && up(k) === path).sort();
      const from = +(url.searchParams.get("skip") ?? 0);
      const next = new URL(url);
      next.searchParams.set("skip", String(from + this.pageSize));
      return [200, { value: all.slice(from, from + this.pageSize).map((k) => this.view(k)), ...(all.length > from + this.pageSize ? { "@odata.nextLink": next.href } : {}) }];
    }
    if (under === "children") {
      const at = path ? `${path}/${data.name}` : data.name;
      if (this.items.has(at)) return [409, err("nameAlreadyExists")];
      this.folder(at);
      return [201, this.view(at)];
    }
    const inside = () => [...this.items.keys()].filter((k) => k === path || k.startsWith(`${path}/`));
    if (method === "GET") return [200, this.view(path)];
    if (method === "DELETE") {
      for (const k of inside()) this.items.delete(k);
      return [204];
    }
    if (method !== "PATCH") return [405, err("notAllowed")];
    const dir = [...this.items].find(([, i]) => i.id === data.parentReference.id)?.[0];
    if (dir === undefined) return [404, err("itemNotFound")];
    const to = dir ? `${dir}/${data.name}` : data.name;
    if (this.items.has(to)) return [409, err("nameAlreadyExists")];
    for (const k of inside()) {
      this.items.set(to + k.slice(path.length), this.items.get(k)!); // a rename keeps the content tag
      this.items.delete(k);
    }
    return [200, this.view(to)];
  }
}

const err = (code: string) => ({ error: { code, message: code } });
const json = ([status, body]: Reply) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
