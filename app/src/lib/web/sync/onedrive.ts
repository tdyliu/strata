/**
 * OneDrive through Microsoft Graph, as `onedrive.rs` and `oauth.rs`, for a page: `fetch`, a
 * "single-page application" sign-in (docs/WEB-APP.md), and downloads through the file's own
 * short-lived address, since browsers may not follow Graph's redirect with a token.
 */
import { nameOf, parent, ProviderError, type Cond, type RemoteEntry, type SyncProvider } from "./core";

const API = "https://graph.microsoft.com/v1.0";
const LOGIN = "https://login.microsoftonline.com/consumers/oauth2/v2.0";
const SCOPE = "Files.ReadWrite.AppFolder offline_access";
const FIELDS = "$select=id,name,size,eTag,cTag,folder";
/** Pieces must be a multiple of 320 KiB. */
const CHUNK = 32 * 320 * 1024;

type Json = Record<string, any>;
type Fetch = typeof fetch;

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

/** A sign-in on its way through Microsoft's page; kept in sessionStorage until the reply. */
export interface SignIn {
  verifier: string;
  state: string;
  redirect: string;
}

export async function startSignIn(clientId: string, redirect: string): Promise<{ url: string; signIn: SignIn }> {
  const signIn = { verifier: random(), state: random(), redirect };
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(signIn.verifier))));
  const q = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    response_mode: "fragment", // the reply stays in the browser: a fragment isn't sent to the page's host
    redirect_uri: redirect,
    scope: SCOPE,
    state: signIn.state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return { url: `${LOGIN}/authorize?${q}`, signIn };
}

async function tokens(f: Fetch, clientId: string, fields: Record<string, string>): Promise<Json> {
  let r: Response;
  try {
    r = await f(`${LOGIN}/token`, { method: "POST", body: new URLSearchParams({ client_id: clientId, scope: SCOPE, ...fields }) });
  } catch (e) {
    throw new ProviderError("offline", String(e));
  }
  if (r.status >= 500 || r.status === 429) throw new ProviderError("offline", `sign-in service said ${r.status}`);
  const v: Json = await r.json().catch(() => ({}));
  if (r.ok) return v;
  // Revoked or expired (a page's sign-in lasts a day): the user has to sign in again.
  if (["invalid_grant", "interaction_required", "access_denied"].includes(v.error)) throw new ProviderError("auth");
  throw new ProviderError("server", v.error_description ?? v.error ?? "sign-in failed", r.status);
}

/** Trades the reply's code for a refresh token. */
export async function finishSignIn(clientId: string, s: SignIn, reply: URLSearchParams, f: Fetch = fetch.bind(globalThis)): Promise<string> {
  if (reply.get("state") !== s.state) throw new Error("That reply belongs to another sign-in.");
  const code = reply.get("code");
  if (!code) throw new Error(reply.get("error") === "access_denied" ? "Sign-in was cancelled." : (reply.get("error_description") ?? "Sign-in failed."));
  const v = await tokens(f, clientId, { grant_type: "authorization_code", code, redirect_uri: s.redirect, code_verifier: s.verifier });
  if (typeof v.refresh_token !== "string") throw new ProviderError("server", "no refresh token in the reply");
  return v.refresh_token;
}

function classify(status: number, v: Json): ProviderError {
  const code = v?.error?.code ?? "";
  const message = v?.error?.message || `server error ${status}`;
  if (status === 401) return new ProviderError("auth");
  if (status === 404 || status === 410) return new ProviderError("notFound");
  if (status === 412) return new ProviderError("precondition");
  if (status === 507 || code === "quotaLimitReached") return new ProviderError("server", "your cloud storage is full", 507);
  // Asked to slow down, or a passing fault: try again later, like a dropped connection.
  if ([429, 500, 502, 503, 504, 509].includes(status)) return new ProviderError("offline", message);
  return new ProviderError("server", message, status);
}

const segments = (p: string) => p.split("/").filter(Boolean);
/** The content tag: unlike the eTag it doesn't change when only metadata does. */
const tag = (v: Json): string => v?.cTag || v?.eTag || "";
const entry = (path: string, v: Json): RemoteEntry => ({ path, etag: tag(v), isDir: !!v.folder });
/** 409: something with that name is there, or it changed during the upload. */
const taken = (e: unknown) => (e instanceof ProviderError && e.status === 409 ? new ProviderError("precondition") : e);

export class OneDrive implements SyncProvider {
  private access: { token: string; until: number } | null = null;
  private renewing: Promise<string> | null = null;

  constructor(
    private clientId: string,
    private refresh: string,
    /** Stores the refresh token Microsoft replaced. */
    private save: (refresh: string) => void,
    private f: Fetch = fetch.bind(globalThis),
    private root = `${API}/me/drive/special/approot`,
  ) {}

  private bearer(): Promise<string> {
    if (this.access && Date.now() < this.access.until) return Promise.resolve(this.access.token);
    this.renewing ??= tokens(this.f, this.clientId, { grant_type: "refresh_token", refresh_token: this.refresh })
      .then((v) => {
        if (typeof v.refresh_token === "string" && v.refresh_token !== this.refresh) this.save((this.refresh = v.refresh_token));
        if (typeof v.access_token !== "string") throw new ProviderError("server", "no access token in the reply");
        this.access = { token: v.access_token, until: Date.now() + ((v.expires_in ?? 3600) - 120) * 1000 };
        return v.access_token as string;
      })
      .finally(() => (this.renewing = null));
    return this.renewing;
  }

  /** One request, without the token when the address itself is the permission. */
  private async raw(method: string, url: string, headers: Record<string, string>, body?: BodyInit, token?: string): Promise<Response> {
    let r: Response;
    try {
      r = await this.f(url, { method, headers: { ...headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body, cache: "no-store" });
    } catch (e) {
      throw new ProviderError("offline", String(e));
    }
    if (r.status < 400) return r;
    throw classify(r.status, await r.json().catch(() => ({})));
  }

  private async send(method: string, url: string, headers: Record<string, string> = {}, body?: BodyInit): Promise<Response> {
    try {
      return await this.raw(method, url, headers, body, await this.bearer());
    } catch (e) {
      if (!(e instanceof ProviderError && e.kind === "auth") || !this.access) throw e;
      this.access = null; // one retry with a fresh token
      return this.raw(method, url, headers, body, await this.bearer());
    }
  }

  private async json(method: string, url: string, headers: Record<string, string> = {}, body?: Json): Promise<Json> {
    const r = await this.send(method, url, body ? { ...headers, "Content-Type": "application/json" } : headers, body && JSON.stringify(body));
    return read(r);
  }

  /** The address of an item, or of something under it ("children", "content"). */
  private url(rel: string, under = ""): string {
    const path = segments(rel).map(encodeURIComponent).join("/");
    if (!path) return under ? `${this.root}/${under}` : this.root;
    return under ? `${this.root}:/${path}:/${under}` : `${this.root}:/${path}`;
  }
  private meta = (rel: string) => this.json("GET", `${this.url(rel)}?${FIELDS}`);

  async list(dir: string) {
    const me = segments(dir).join("/");
    const out: RemoteEntry[] = [];
    let next: string | undefined = `${this.url(dir, "children")}?${FIELDS}&$top=200`;
    while (next) {
      const page: Json = await this.json("GET", next);
      for (const v of page.value ?? []) out.push(entry(me ? `${me}/${v.name}` : v.name, v));
      next = page["@odata.nextLink"];
    }
    return out;
  }

  async stat(path: string) {
    try {
      return entry(path, await this.meta(path));
    } catch (e) {
      if (e instanceof ProviderError && e.kind === "notFound") return null;
      throw e;
    }
  }

  async get(path: string) {
    // The tag comes with the address: if the file changes in between, the old tag makes the next sweep look again.
    const v = await this.json("GET", this.url(path));
    const url = v["@microsoft.graph.downloadUrl"];
    if (typeof url !== "string") throw new ProviderError("server", "OneDrive gave no download address");
    const r = await this.raw("GET", url, {});
    return { bytes: await body(r), etag: tag(v) };
  }

  private async upload(path: string, bytes: Uint8Array, cond: Cond): Promise<Json> {
    const behavior = cond ? "replace" : "fail";
    const headers: Record<string, string> = cond ? { "If-Match": cond.ifMatch } : {};
    // Upload sessions can't carry an empty file.
    if (!bytes.length) return read(await this.send("PUT", `${this.url(path, "content")}?@microsoft.graph.conflictBehavior=${behavior}`, headers, new Uint8Array()));
    const session = await this.json("POST", this.url(path, "createUploadSession"), headers, { item: { "@microsoft.graph.conflictBehavior": behavior } });
    let last: Json = {};
    for (let from = 0; from < bytes.length; from += CHUNK) {
      const piece = bytes.subarray(from, from + CHUNK);
      last = await read(await this.raw("PUT", session.uploadUrl, { "Content-Range": `bytes ${from}-${from + piece.length - 1}/${bytes.length}` }, piece as BufferSource));
    }
    return last;
  }

  async put(path: string, bytes: Uint8Array, cond: Cond) {
    let v: Json;
    try {
      v = await this.upload(path, bytes, cond);
    } catch (e) {
      if (!(e instanceof ProviderError && e.kind === "notFound")) throw taken(e);
      if (cond) throw new ProviderError("precondition"); // the file this replaces is gone
      await this.mkdirAll(parent(path));
      v = await this.upload(path, bytes, cond).catch((e) => Promise.reject(taken(e)));
    }
    const etag = tag(v) || (await this.stat(path))?.etag;
    if (!etag) throw new ProviderError("notFound");
    return etag;
  }

  async mkdirAll(dir: string) {
    await this.meta(""); // the first call makes `Apps/Strata`
    let at = "";
    for (const name of segments(dir)) {
      await this.json("POST", this.url(at, "children"), {}, { name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }).catch((e) => {
        if (!(e instanceof ProviderError && e.status === 409)) throw e; // 409: already there
      });
      at = `${at}/${name}`;
    }
  }

  async rename(from: string, to: string) {
    await this.mkdirAll(parent(to));
    const body = { name: nameOf(to), parentReference: { id: (await this.meta(parent(to))).id }, "@microsoft.graph.conflictBehavior": "fail" };
    await this.json("PATCH", this.url(from), {}, body).catch((e) => Promise.reject(taken(e)));
  }

  async delete(path: string) {
    await this.send("DELETE", this.url(path));
  }

  async account() {
    return (await this.json("GET", this.root)).createdBy?.user?.displayName ?? "";
  }

  /** Stays the same however often the user signs in: Strata's folder has one id per account. */
  async accountId() {
    return String((await this.meta("")).id ?? "");
  }
}

/** A connection lost halfway through a reply is like one never made. */
const lost = (e: unknown) => Promise.reject(new ProviderError("offline", String(e)));
const body = (r: Response) => r.arrayBuffer().then((b) => new Uint8Array(b), lost);
async function read(r: Response): Promise<Json> {
  const text = await r.text().catch(lost);
  return text.trim() ? JSON.parse(text) : {};
}
