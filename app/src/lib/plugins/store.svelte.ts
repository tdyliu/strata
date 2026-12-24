/**
 * Installed plugins: kept in this device's IndexedDB, and put into the same registries the built-ins use
 * while they are on. Their code runs only through `runPlugin`, one call at a time, when the user asks.
 */
import { registerPalette } from "../color.svelte";
import { registerTemplate } from "../doc/templates";
import { pageFileNames, registerExporter } from "../export/registry";
import { registerImporter } from "../import/registry";
import { makePackage, type PluginCommand, type PluginManifest, type PluginPackage } from "./manifest";
import { fileFrom, noteFrom, pagesFor } from "./note";
import { runPlugin } from "./sandbox";

export interface Installed {
  manifest: PluginManifest;
  code: string;
  on: boolean;
}

/** A command of a plugin that is on. */
export interface ActiveCommand {
  plugin: Installed;
  command: PluginCommand;
}

/** Where plugins are kept between launches. Tests use a Map. */
export interface PluginStorage {
  all(): Promise<unknown[]>;
  put(id: string, value: unknown): Promise<void>;
  remove(id: string): Promise<void>;
}

const done = <T>(r: IDBRequest<T>) => new Promise<T>((ok, no) => ((r.onsuccess = () => ok(r.result)), (r.onerror = () => no(r.error))));

class IdbStorage implements PluginStorage {
  private db: Promise<IDBDatabase> | null = null;
  private async objects(mode: IDBTransactionMode) {
    this.db ??= new Promise((ok, no) => {
      const r = indexedDB.open("strata-plugins", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("plugins");
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
    return (await this.db).transaction("plugins", mode).objectStore("plugins");
  }
  all = async () => done((await this.objects("readonly")).getAll());
  put = async (id: string, value: unknown) => void (await done((await this.objects("readwrite")).put(value, id)));
  remove = async (id: string) => void (await done((await this.objects("readwrite")).delete(id)));
}

export class PluginStore {
  list: Installed[] = $state.raw([]);
  /** Bumped when page templates came or went, so an open note can redraw its pages. */
  changed = $state(0);
  private off = new Map<string, (() => void)[]>();
  private loading: Promise<void> | null = null;

  constructor(private storage: PluginStorage = new IdbStorage()) {}

  /** Loads the installed plugins, once. A plugin that no longer reads is skipped, never fatal. */
  load(): Promise<void> {
    return (this.loading ??= this.storage.all().then(
      (rows) => {
        const found: Installed[] = [];
        for (const row of rows as { manifest?: unknown; code?: unknown; on?: unknown }[]) {
          try {
            found.push({ ...makePackage(JSON.stringify(row.manifest), String(row.code ?? "")), on: row.on !== false });
          } catch (e) {
            console.warn("skipped a plugin:", e);
          }
        }
        this.list = found.sort(byName);
        for (const p of this.list) if (p.on) this.enable(p);
      },
      (e) => console.warn("plugins unavailable:", e),
    ));
  }

  /** Installs a package, or replaces the version of it already here. */
  async install(pkg: PluginPackage): Promise<void> {
    await this.load();
    await this.save({ ...pkg, on: true });
  }

  async setOn(id: string, on: boolean): Promise<void> {
    const p = this.list.find((x) => x.manifest.id === id);
    if (p) await this.save({ ...p, on });
  }

  async remove(id: string): Promise<void> {
    await this.storage.remove(id);
    this.disable(id);
    this.list = this.list.filter((x) => x.manifest.id !== id);
  }

  commands(): ActiveCommand[] {
    return this.list.filter((p) => p.on).flatMap((plugin) => plugin.manifest.commands.map((command) => ({ plugin, command })));
  }

  private async save(p: Installed) {
    const { id } = p.manifest;
    await this.storage.put(id, { manifest: p.manifest, code: p.code, on: p.on });
    this.disable(id);
    if (p.on) this.enable(p);
    this.list = [...this.list.filter((x) => x.manifest.id !== id), p].sort(byName);
  }

  private disable(id: string) {
    this.off.get(id)?.forEach((f) => f());
    this.off.delete(id);
    if (this.list.find((x) => x.manifest.id === id)?.manifest.templates.length) this.changed++;
  }

  /** Ids are prefixed with the plugin's, so one plugin can't replace another's or a built-in. */
  private enable({ manifest: m, code }: Installed) {
    const own = (id: string) => `${m.id}/${id}`;
    if (m.templates.length) this.changed++;
    this.off.set(m.id, [
      ...m.templates.map((t) => registerTemplate({ ...t, id: own(t.id) })),
      ...m.palettes.map((p) => registerPalette({ ...p, id: own(p.id) })),
      ...m.exporters.map((e) =>
        registerExporter({
          ...e,
          id: own(e.id),
          run: async (ctx, opts) => {
            const pages = pagesFor(ctx.doc, ctx.pages);
            const options = Object.fromEntries(e.fields.map((f) => [f.key, opts[f.key]]));
            const jobs = e.perPage ? pages.map((p) => [p]) : [pages];
            const names = pageFileNames(`${ctx.title}.${e.ext}`, jobs.length);
            const out = [];
            for (const [i, some] of jobs.entries())
              out.push({ name: names[i], bytes: fileFrom(await named(m, runPlugin(code, { kind: "exporter", id: e.id, input: { title: ctx.title, pages: some, options } }))) });
            return out;
          },
        }),
      ),
      ...m.importers.map((i) =>
        registerImporter({
          ...i,
          id: own(i.id),
          run: async (bytes, name, ctx) => noteFrom(await named(m, runPlugin(code, { kind: "importer", id: i.id, input: { name, bytes } })), ctx.template),
        }),
      ),
    ]);
  }
}

const byName = (a: Installed, b: Installed) => a.manifest.name.localeCompare(b.manifest.name);

/** Says which plugin an error came from. */
export const named = <T>(m: PluginManifest, p: Promise<T>): Promise<T> =>
  p.catch((e) => {
    throw new Error(`${m.name}: ${e instanceof Error ? e.message : e}`);
  });

export const plugins = new PluginStore();
