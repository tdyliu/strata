/**
 * Where plugin code runs: a worker, inside a frame with no origin of its own, made for one call and
 * thrown away after it. What each layer is for:
 * - the frame (`sandbox="allow-scripts"`) has an opaque origin, so the code can't reach Strata's page,
 *   storage or, in the apps, the native commands;
 * - the frame's content policy, which the worker inherits, blocks every network request;
 * - the worker keeps a slow or endless plugin off the drawing thread, and can be stopped.
 * Plain data goes in and plain data comes out. The caller must treat what comes out as untrusted.
 */

export type JobKind = "command" | "exporter" | "importer";

/** How long one call may take. */
export const TIME_LIMIT = 60_000;

/** `strata` as the plugin sees it. Runs before the plugin's code, on one line so its line numbers stay true. */
const PRELUDE = `(()=>{const h=new Map(),post=self.postMessage.bind(self),reg=k=>(id,fn)=>{if(typeof fn!=="function")throw new TypeError("strata."+k+"(\\""+id+"\\") needs a function");h.set(k+":"+id,fn)};Object.defineProperty(self,"strata",{value:Object.freeze({apiVersion:2,command:reg("command"),exporter:reg("exporter"),importer:reg("importer")})});self.onmessage=async e=>{const{kind,id,input}=e.data;try{const fn=h.get(kind+":"+id);if(!fn)throw new Error("main.js has no strata."+kind+"(\\""+id+"\\")");post({out:await fn(input)})}catch(x){post({error:String((x&&x.message)||x)})}}})();`;

const FRAME = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:"><script>
onmessage = (e) => {
  onmessage = null;
  const port = e.ports[0];
  const fail = (error) => port.postMessage({ error });
  try {
    const w = new Worker(URL.createObjectURL(new Blob([e.data.code], { type: "text/javascript" })));
    w.onmessage = (m) => port.postMessage(m.data);
    w.onerror = (x) => fail((x.message || "main.js didn't start") + (x.lineno ? " (main.js line " + x.lineno + ")" : ""));
    w.postMessage(e.data.job);
  } catch (x) {
    fail(String(x));
  }
};
</` + `script>`;

/** Runs one of a plugin's functions on `input` and returns what it returned. */
export function runPlugin(code: string, job: { kind: JobKind; id: string; input: unknown }, limit = TIME_LIMIT): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.style.display = "none";
    frame.srcdoc = FRAME;
    const { port1, port2 } = new MessageChannel();
    const end = (fn: () => void) => {
      clearTimeout(timer);
      port1.close();
      frame.remove(); // stops the worker with it
      fn();
    };
    const timer = setTimeout(() => end(() => reject(new Error(`it took longer than ${Math.round(limit / 1000)} seconds and was stopped`))), limit);
    port1.onmessage = (e) => {
      const r = (e.data ?? {}) as { out?: unknown; error?: unknown };
      end(() => (r.error === undefined ? resolve(r.out) : reject(new Error(String(r.error).slice(0, 300)))));
    };
    port1.onmessageerror = () => end(() => reject(new Error("its answer couldn't be read")));
    // "*": the frame's origin is opaque, so there is no origin to name. Only this frame gets the message.
    frame.onload = () => {
      try {
        frame.contentWindow!.postMessage({ code: PRELUDE + code, job }, "*", [port2]);
      } catch (e) {
        end(() => reject(e));
      }
    };
    document.body.append(frame);
  });
}
