// Unit-test helper: bundle TypeScript modules from src/ with esbuild into a temp dir and import them.
//   const { sanitizeDesk } = await load("deskcfg");            // one module
//   const [learn, exits] = await loadAll(["learn", "exits"]);  // several, one esbuild run
// Every bundle is self-contained (its own copy of what it imports), so module-level state is not shared between them.
import { spawnSync } from "node:child_process";
import { mkdirSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const OUT = join(process.env.TD_UNIT_TMP || join(tmpdir(), "trading-desk-unit"), String(process.pid));

process.on("exit", () => { try { rmSync(OUT, { recursive: true, force: true }); } catch { /* temp files only */ } });

export async function loadAll(names) {
  mkdirSync(OUT, { recursive: true });
  const bin = join(ROOT, "node_modules", ".bin", "esbuild"), entries = names.map((n) => join(ROOT, "src", `${n}.ts`));
  const args = [...entries, "--bundle", "--format=esm", "--platform=node", "--log-level=error", `--outdir=${OUT}`, "--out-extension:.js=.mjs", `--outbase=${join(ROOT, "src")}`];
  const r = existsSync(bin) ? spawnSync(bin, args, { encoding: "utf8" }) : spawnSync("npx", ["esbuild", ...args], { encoding: "utf8", cwd: ROOT });
  if (r.status !== 0) throw new Error(`esbuild failed for ${names.join(", ")}:\n${r.stderr || r.stdout || r.error}`);
  return Promise.all(names.map((n) => import(pathToFileURL(join(OUT, `${n}.mjs`)).href)));
}
export const load = async (name) => (await loadAll([name]))[0];

// ---- small shared helpers for the tests
/** Deterministic random numbers (mulberry32) and a normal draw, so statistical tests give the same answer every run. */
export function rng(seed) {
  let a = seed >>> 0;
  const u = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const n = () => { let x = 0, y = 0; while (x === 0) x = u(); y = u(); return Math.sqrt(-2 * Math.log(x)) * Math.cos(2 * Math.PI * y); };
  return { u, n };
}
/** Unix seconds of a New York wall-clock time on a date (handles EST / EDT). */
export function nyTime(date, hhmm) {
  const [h, m] = hhmm.split(":").map(Number), probe = new Date(`${date}T12:00:00Z`);
  const nyHour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit" }).format(probe));
  const [y, mo, d] = date.split("-").map(Number);
  return Date.UTC(y, mo - 1, d) / 1000 + h * 3600 + m * 60 + (12 - nyHour) * 3600;
}
export const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
