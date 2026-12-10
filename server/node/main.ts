/** Entry point for the Docker image: `node node/main.ts`. Settings come from the environment (see .env.example). */
import { startServer } from "./index.ts";

const port = Number(process.env.PORT ?? 8788);
const urls = (process.env.TURN_URLS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const secret = process.env.TURN_SECRET ?? "";
const s = await startServer({ port, turn: urls.length && secret ? { urls, secret } : undefined });
console.log(`Strata signaling on :${s.port}${urls.length && secret ? " with TURN" : ""}`);
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => void s.close().then(() => process.exit(0)));
