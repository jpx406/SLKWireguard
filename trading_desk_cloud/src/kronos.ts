// Kronos forecasts: the open-source candlestick foundation model (shiyu-coder/Kronos, AAAI 2026) run inside the
// agent's sandbox on a symbol's recent bars. The Worker mounts setup/kronos_forecast.py, the agent makes sure the
// repo, torch and the weights are present, runs the script, and returns its JSON: a mean path with a 10-90% band
// from sampled futures, the probability the final close is above the last one, and the expected move. Forecasts
// feed the chart overlay, the Crypto desk, the scan and Deep Analysis prompts, and (optionally) the chart autopilot.
import type { Env } from "./env";
import { client, createSession, deleteFile, uploadText } from "./agent";
import { capBlocks, isEngine, recordSpend } from "./cost";
import { getSetting, getSettings, setSetting } from "./db";
import { nyNow } from "./briefs";
import { candles } from "./market";
// The forecast script ships with the app (public/kronos_forecast.py) and rides into the sandbox as a mounted file.
async function forecastScript(env: Env) { return (await env.ASSETS.fetch("https://assets.local/kronos_forecast.py")).text(); }

export const KRONOS_REPO = "https://github.com/shiyu-coder/Kronos.git";
// Kronos' model code (MIT) ships vendored under public/kronos_model and is mounted into the sandbox, so a run needs
// no git clone: only torch (preinstalled by setup, else pip) and the weights from Hugging Face.
const MODEL_FILES = ["__init__.py", "kronos.py", "module.py"];
export const KRONOS_INTERVALS = ["5m", "15m", "60m", "1d"] as const;
const SCRIPT_MOUNT = "/workspace/kronos_forecast.py", REPO_DIR = "/workspace/kronos";
const BARS_MOUNT = `${REPO_DIR}/bars.csv`, WEIGHTS_DIR = `${REPO_DIR}/weights`;
// The weights (about 115 MB) are uploaded once to the Anthropic Files API by setup/setup-agent.mjs under these
// names and mounted into each run, so the sandbox needs no access to huggingface.co. The bars ride along as a CSV,
// so it needs no access to Yahoo either: only PyPI, for torch.
const WEIGHT_FILES: Record<string, string> = {
  "kronos-tokenizer-base.config.json": "tokenizer/config.json", "kronos-tokenizer-base.model.safetensors": "tokenizer/model.safetensors",
  "kronos-small.config.json": "model/config.json", "kronos-small.model.safetensors": "model/model.safetensors",
};
/** File ids of the uploaded weights (looked up by name, remembered for an hour), or null when setup has not uploaded them. */
async function weightFiles(env: Env): Promise<Record<string, string> | null> {
  const cached = await getSetting<{ at: number; ids: Record<string, string> | null } | null>(env.DB, "kronos_weights", null);
  if (cached && Date.now() - cached.at < (cached.ids ? 3600_000 : 300_000)) return cached.ids;
  let ids: Record<string, string> | null = {};
  try {
    for await (const f of client(env).files.list({ limit: 1000 } as never) as AsyncIterable<{ id: string; filename: string }>) if (WEIGHT_FILES[f.filename]) ids[f.filename] = f.id;
    if (Object.keys(ids).length < Object.keys(WEIGHT_FILES).length) ids = null;
  } catch { ids = null; }
  await setSetting(env.DB, "kronos_weights", { at: Date.now(), ids });
  return ids;
}
const DAYS: Record<string, number> = { "5m": 30, "15m": 30, "60m": 90, "1d": 730 };
const DEFAULT_PRED: Record<string, number> = { "5m": 36, "15m": 32, "60m": 24, "1d": 10 };

export type KronosRun = {
  id: string; symbol: string; interval: string; pred_len: number; status: "starting" | "running" | "done" | "error"; session_id: string | null;
  user: string | null; data: string | null; cost: string | null; error: string | null; created_at: string; finished_at: string | null; files: string | null;
};
export type Forecast = {
  symbol: string; interval: string; step_sec: number; samples: number; lookback: number; pred_len: number; last_time: number; last_close: number;
  times: number[]; mean_close: number[]; p10: number[]; p90: number[]; mean_high: number[]; mean_low: number[];
  prob_up: number; exp_move_pct: number; max_up_pct: number; max_down_pct: number; band_pct: number; elapsed_s: number; model: string;
  // The range job (src/range.ts): the best and the worst point each sampled future reached, in % of the last close (both
  // positive), at the 50 / 75 / 90 / 95 / 97.5% points; and the stock's own move per bar over the last 20 bars.
  up_q?: number[]; down_q?: number[]; hist_sigma_pct?: number | null;
};
export const RANGE_PROBS = [0.5, 0.75, 0.9, 0.95, 0.975];

let ready = false;
export async function ensureKronos(db: D1Database) {
  if (ready) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS kronos_runs (id TEXT PRIMARY KEY, symbol TEXT NOT NULL, interval TEXT NOT NULL, pred_len INTEGER NOT NULL, status TEXT NOT NULL,
    session_id TEXT, user TEXT, data TEXT, cost TEXT, error TEXT, created_at TEXT DEFAULT (datetime('now')), finished_at TEXT, files TEXT)`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS kronos_runs_sym ON kronos_runs (symbol, created_at)").run();
  for (const c of ["content TEXT", "actual_move_pct REAL", "hit INTEGER", "evaluated_at INTEGER", "base TEXT"]) { try { await db.prepare(`ALTER TABLE kronos_runs ADD COLUMN ${c}`).run(); } catch { /* exists */ } }
  ready = true;
}

export function kronosPrompt(symbol: string, interval: string, pred: number, samples: number, o: { weights?: boolean; csv?: boolean } = {}) {
  const src = o.csv ? ` --csv ${BARS_MOUNT}` : "", w = o.weights ? ` --tokenizer ${WEIGHTS_DIR}/tokenizer --model ${WEIGHTS_DIR}/model` : "";
  return `[Kronos forecast] Produce a probabilistic candlestick forecast for ${symbol} on ${interval} bars with the Kronos foundation model. Everything is already mounted: the model code at ${REPO_DIR}/model/, the forecast script at ${SCRIPT_MOUNT}${o.csv ? `, the price bars at ${BARS_MOUNT}` : ""}${o.weights ? ` and the model weights under ${WEIGHTS_DIR}/ (no download from huggingface.co is needed or possible)` : ""}. Nothing needs to be cloned. Do exactly this with bash, printing only short progress lines:
0. Files: if ${REPO_DIR}/model or ${SCRIPT_MOUNT} is missing, the mounts are under /mnt/session/uploads instead: \`mkdir -p /workspace && cp -r /mnt/session/uploads/workspace/. /workspace/\`.${o.weights ? ` Then check \`ls -l ${WEIGHTS_DIR}/tokenizer ${WEIGHTS_DIR}/model\` shows a config.json and a model.safetensors in each.` : ""}
1. SELF-TEST FIRST (a few seconds): \`python3 -c "import torch, einops, huggingface_hub, safetensors, pandas, tqdm; print('ok')"\`. If it does not print ok, or the files of step 0 are missing, STOP NOW: do not pip install anything, do not download anything, run nothing else, and answer with exactly one line \`SELFTEST_FAILED: <what is missing>\` and no JSON. A run that cannot finish must not spend money trying.
2. Run: \`cd ${REPO_DIR} && ${o.weights ? "HF_HUB_OFFLINE=1 " : ""}python3 ${SCRIPT_MOUNT} --symbol ${symbol} --interval ${interval} --pred ${pred} --samples ${samples} --kronos ${REPO_DIR}${src}${w} --out /workspace/kronos_fc.json 2>&1 | tail -n 15\`.${o.weights ? "" : " The weights NeoQuasar/Kronos-small and NeoQuasar/Kronos-Tokenizer-base download from huggingface.co on first use (about 115 MB)."}${o.csv ? "" : " If Yahoo returned too few bars, wait 20 seconds and run once more."}
3. Print the result: \`cat /workspace/kronos_fc.json\`.
If a step fails, print the last 30 lines of its output and say which host, file or package was the problem (for example "huggingface.co not allowed", "weights not mounted" or "torch not installed"), so the desk can show it. Do not write a JSON block of your own when the run failed.
Then one or two sentences reading the forecast for a trader (direction, size of the move versus the band; Kronos is a statistical model of past K-lines, not news-aware). End your answer with ONE fenced \`\`\`json block containing the file's JSON exactly as printed (nothing after it). Do not place orders and do not run any other skill.`;
}

/** Start a forecast (user action, the Crypto desk, or a scan asking for one). */
export async function startKronos(env: Env, symbol: string, interval: string, pred: number | null, user: string | null): Promise<{ id?: string; error?: string }> {
  await ensureKronos(env.DB);
  symbol = symbol.trim().toUpperCase();
  if (!/^[A-Z0-9.\-^=]{1,15}$/.test(symbol)) return { error: "Bad symbol" };
  if (!(KRONOS_INTERVALS as readonly string[]).includes(interval)) return { error: "Bar size must be 5m, 15m, 60m or 1d." };
  const n = Math.max(4, Math.min(120, Math.round(pred || DEFAULT_PRED[interval])));
  const running = await env.DB.prepare("SELECT id FROM kronos_runs WHERE symbol = ? AND interval = ? AND status IN ('starting','running')").bind(symbol, interval).first<{ id: string }>();
  if (running) return { id: running.id };
  const s = await getSettings(env.DB);
  const capped = await capBlocks(env.DB, s.daily_cap_usd, nyNow().date);
  if (capped) return { error: capped };
  // Never spend on a run that cannot complete: Kronos is paused after a failed self-test or two failed runs in a row,
  // and is not started at all while the model weights are not uploaded. The free built-in forecast answers instead.
  const health = await kronosHealth(env.DB);
  const pre = health.disabled ? `Kronos is paused: ${health.reason}` : !(await weightFiles(env)) ? "The Kronos model weights are not uploaded to the sandbox yet (run setup/setup-agent.mjs once)" : null;
  if (pre) { if (!health.disabled) await setSetting(env.DB, "kronos_health", { ...health, disabled: true, reason: "the model weights are not uploaded (run setup/setup-agent.mjs, then press Try Kronos again)", at: Math.floor(Date.now() / 1000) }); return runBuiltin(env.DB, symbol, interval, n, user, `${pre}. No paid run was started; this is the free built-in forecast.`); }
  const id = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const engine = isEngine(s.engines?.kronos) ? s.engines.kronos : "default";
  await env.DB.prepare("INSERT INTO kronos_runs (id, symbol, interval, pred_len, status, user) VALUES (?, ?, ?, ?, 'starting', ?)").bind(id, symbol, interval, n, user).run();
  const files: string[] = [];
  try {
    const fid = await uploadText(env, "kronos_forecast.py", await forecastScript(env), "text/x-python");
    files.push(fid);
    const resources = [{ file_id: fid, mount_path: SCRIPT_MOUNT }];
    for (const f of MODEL_FILES) { const t = await (await env.ASSETS.fetch(`https://assets.local/kronos_model/${f}`)).text(); const id = await uploadText(env, f, t, "text/x-python"); files.push(id); resources.push({ file_id: id, mount_path: `${REPO_DIR}/model/${f}` }); }
    // The bars the Worker already has ride along as a CSV, and the weights uploaded by setup are mounted (never deleted after a run).
    let csv = false;
    try {
      const bars = ((await candles(symbol, interval, DAYS[interval] ?? 30)) as { time: number; open: number; high: number; low: number; close: number; volume: number }[]).slice(-520);
      // The free built-in forecast on the very same bars is kept next to the run: the two are scored as a pair.
      try { const base = bootstrapForecast(symbol, interval, bars, n); if (base) await env.DB.prepare("UPDATE kronos_runs SET base = ? WHERE id = ?").bind(JSON.stringify({ lo: base.p10[n - 1], hi: base.p90[n - 1], last: base.last_close }), id).run(); } catch { /* unpaired run */ }
      if (bars.length >= 64) {
        const bid = await uploadText(env, "kronos_bars.csv", "time,open,high,low,close,volume\n" + bars.map((b) => `${b.time},${b.open},${b.high},${b.low},${b.close},${b.volume ?? 0}`).join("\n") + "\n", "text/csv");
        files.push(bid); resources.push({ file_id: bid, mount_path: BARS_MOUNT }); csv = true;
      }
    } catch { /* the script falls back to Yahoo */ }
    const weights = await weightFiles(env);
    if (weights) for (const [name, rel] of Object.entries(WEIGHT_FILES)) resources.push({ file_id: weights[name], mount_path: `${WEIGHTS_DIR}/${rel}` });
    // The run only executes what is already installed and mounted, so it gets a small budget: a failing self-test costs cents.
    const sid = await createSession(env, Math.min(Math.max(0.5, s.session_budget_usd), 1.5), engine as never, { resources });
    await client(env).beta.sessions.events.send(sid, { events: [{ type: "user.message", content: [{ type: "text", text: kronosPrompt(symbol, interval, n, Number((s as { kronos_samples?: number }).kronos_samples) || 20, { weights: !!weights, csv }) }] }] });
    await env.DB.prepare("UPDATE kronos_runs SET session_id = ?, status = 'running', files = ? WHERE id = ?").bind(sid, JSON.stringify(files), id).run();
  } catch (e) {
    for (const f of files) await deleteFile(env, f);
    await env.DB.prepare("UPDATE kronos_runs SET status = 'error', error = ?, finished_at = datetime('now') WHERE id = ?").bind(String((e as Error).message || e).slice(0, 500), id).run();
    // The session could not start (for example the mounts were refused): still give the chart a band.
    try { await runBuiltin(env.DB, symbol, interval, n, user, `Kronos could not start: ${String((e as Error).message || e).slice(0, 300)} Showing the built-in forecast instead.`, id); } catch { /* keep the error */ }
  }
  return { id };
}

/** Built-in baseline: block bootstrap of the symbol's own log returns (no model, no cost). Same shape as a Kronos forecast. */
export function bootstrapForecast(symbol: string, interval: string, bars: { time: number; high: number; low: number; close: number }[], pred: number, samples = 400): Forecast | null {
  const b = bars.slice(-401); if (b.length < 60) return null;
  const step = interval === "1d" ? 86400 : interval === "60m" ? 3600 : interval === "15m" ? 900 : 300;
  const rets = b.slice(1).map((x, i) => Math.log(x.close / b[i].close)), rng = b.slice(1).map((x) => Math.log(x.high / x.low) / 2);
  let seed = (b[b.length - 1].time % 2147483647) || 1; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const block = Math.max(2, Math.min(12, Math.floor(pred / 4))), last = b[b.length - 1].close, paths: number[][] = [], his: number[][] = [], los: number[][] = [];
  for (let s = 0; s < samples; s++) {
    const p: number[] = [], h: number[] = [], l: number[] = []; let px = last;
    while (p.length < pred) { const st = Math.floor(rnd() * (rets.length - block)); for (let k = 0; k < block && p.length < pred; k++) { px *= Math.exp(rets[st + k]); p.push(px); h.push(px * Math.exp(rng[st + k])); l.push(px * Math.exp(-rng[st + k])); } }
    paths.push(p); his.push(h); los.push(l);
  }
  const col = (m: number[][], i: number) => m.map((r) => r[i]).sort((x, y) => x - y), q = (v: number[], f: number) => v[Math.floor(f * (v.length - 1))], avg = (v: number[]) => v.reduce((x, y) => x + y, 0) / v.length;
  const r6 = (n: number) => Math.round(n * 1e6) / 1e6, r3 = (n: number) => Math.round(n * 1000) / 1000;
  const idx = Array.from({ length: pred }, (_, i) => i), fin = col(paths, pred - 1);
  const times: number[] = []; let t = b[b.length - 1].time; while (times.length < pred) { t += step; if (interval === "1d" && !/-(USD|USDT|USDC|EUR|BTC|ETH)$/.test(symbol) && [0, 6].includes(new Date(t * 1000).getUTCDay())) continue; times.push(t); }
  return { symbol, interval, step_sec: step, model: "built-in bootstrap", samples, lookback: b.length, pred_len: pred, last_time: b[b.length - 1].time, last_close: r6(last), times,
    mean_close: idx.map((i) => r6(avg(col(paths, i)))), p10: idx.map((i) => r6(q(col(paths, i), 0.1))), p90: idx.map((i) => r6(q(col(paths, i), 0.9))),
    mean_high: idx.map((i) => r6(avg(col(his, i)))), mean_low: idx.map((i) => r6(avg(col(los, i)))),
    prob_up: r3(fin.filter((v) => v > last).length / fin.length), exp_move_pct: r3(((avg(fin) - last) / last) * 100),
    max_up_pct: r3(((avg(his.map((h) => Math.max(...h))) - last) / last) * 100), max_down_pct: r3(((avg(los.map((l) => Math.min(...l))) - last) / last) * 100),
    band_pct: r3(((q(fin, 0.9) - q(fin, 0.1)) / last) * 100), elapsed_s: 0,
    up_q: RANGE_PROBS.map((f) => r3(Math.max(0, (q(his.map((h) => Math.max(...h)).sort((x, y) => x - y), f) / last - 1) * 100))),
    down_q: RANGE_PROBS.map((f) => r3(Math.max(0, (1 - q(los.map((l) => Math.min(...l)).sort((x, y) => y - x), f) / last) * 100))),
    hist_sigma_pct: (() => { const h = rets.slice(-20); if (h.length < 10) return null; const m = avg(h); return Math.round(Math.sqrt(avg(h.map((v) => (v - m) ** 2))) * 1e6) / 1e4; })() };
}
/** Run the built-in forecast now and store it as a finished run. */
export async function runBuiltin(db: D1Database, symbol: string, interval: string, pred: number | null, user: string | null, note: string | null = null, id: string | null = null) {
  await ensureKronos(db);
  symbol = symbol.trim().toUpperCase();
  if (!/^[A-Z0-9.\-^=]{1,15}$/.test(symbol)) return { error: "Bad symbol" };
  if (!(KRONOS_INTERVALS as readonly string[]).includes(interval)) return { error: "Bar size must be 5m, 15m, 60m or 1d." };
  const n = Math.max(4, Math.min(120, Math.round(pred || DEFAULT_PRED[interval])));
  let fc: Forecast | null = null;
  try { fc = bootstrapForecast(symbol, interval, (await candles(symbol, interval, interval === "1d" ? 730 : interval === "60m" ? 90 : 30)) as never, n); } catch (e) { return { error: String((e as Error).message || e).slice(0, 200) }; }
  if (!fc) return { error: `Not enough ${interval} bars for ${symbol}.` };
  if (id) { await db.prepare("UPDATE kronos_runs SET status = 'done', data = ?, error = ?, finished_at = datetime('now') WHERE id = ?").bind(JSON.stringify(fc), note, id).run(); return { id }; }
  const nid = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  await db.prepare("INSERT INTO kronos_runs (id, symbol, interval, pred_len, status, user, data, error, finished_at) VALUES (?, ?, ?, ?, 'done', ?, ?, ?, datetime('now'))").bind(nid, symbol, interval, n, user, JSON.stringify(fc), note).run();
  return { id: nid };
}

export function extractForecast(text: string): Forecast | null {
  const last = [...text.matchAll(/```json\s*([\s\S]*?)```/g)].at(-1);
  if (!last) return null;
  try {
    const o = JSON.parse(last[1]) as Forecast;
    if (!o || !Array.isArray(o.mean_close) || !o.mean_close.length || typeof o.last_close !== "number") return null;
    return o;
  } catch { return null; }
}

/** Collect finished sessions: parse the forecast, record the spend, delete the mounted file. */
export async function finalizeKronos(env: Env) {
  await ensureKronos(env.DB);
  const { results } = await env.DB.prepare("SELECT * FROM kronos_runs WHERE status = 'running'").all<KronosRun>();
  const anthropic = client(env);
  for (const r of results) {
    if (!r.session_id) continue;
    try {
      const s = await anthropic.beta.sessions.retrieve(r.session_id);
      const ageMin = (Date.now() - Date.parse(r.created_at.replace(" ", "T") + "Z")) / 60000;
      const texts: string[] = [], errors: string[] = [], asks = new Set<string>(), answered = new Set<string>();
      let sawPrompt = false, idleReason: string | null = null;
      for await (const ev of anthropic.beta.sessions.events.list(r.session_id, { order: "asc" })) {
        if (ev.type === "user.message") { sawPrompt = true; idleReason = null; }
        if (ev.type === "agent.message") for (const c of ev.content) { if (c.type === "text") texts.push(c.text); }
        if ((ev.type === "agent.tool_use" || ev.type === "agent.mcp_tool_use") && ev.evaluated_permission === "ask") asks.add(ev.id);
        if (ev.type === "user.tool_confirmation") answered.add(ev.tool_use_id);
        if (ev.type === "session.error") errors.push(`${ev.error.type}${"message" in ev.error && ev.error.message ? `: ${ev.error.message}` : ""}`);
        if (ev.type === "session.status_idle" && sawPrompt) idleReason = ev.stop_reason.type;
      }
      const cost = s.usage?.list_cost ? `${s.usage.list_cost.amount} ${s.usage.list_cost.currency}` : null;
      const content = texts.join("\n\n"), fc = extractForecast(content);
      const finish = async (status: "done" | "error", error: string | null) => {
        await recordSpend(env.DB, { session_id: r.session_id!, kind: "brief", slot: "kronos", day: nyNow().date, cost, engine: null, user: r.user });
        for (const f of (() => { try { return JSON.parse(r.files || "[]") as string[]; } catch { return []; } })()) await deleteFile(env, f);
        await env.DB.prepare("UPDATE kronos_runs SET status = ?, data = ?, cost = ?, error = ?, content = ?, finished_at = datetime('now') WHERE id = ?")
          .bind(status, fc ? JSON.stringify(fc) : null, cost, error, content.replace(/```json[\s\S]*?```/g, "").trim().slice(0, 3000) || null, r.id).run();
      };
      if (idleReason === "requires_action") {
        const pending = [...asks].filter((x) => !answered.has(x));
        if (pending.length) await anthropic.beta.sessions.events.send(r.session_id, { events: pending.map((tool_use_id) => ({ type: "user.tool_confirmation" as const, tool_use_id, result: "deny" as const })) });
        continue;
      }
      if (idleReason) {
        const why: Record<string, string> = { budget_reached: "Stopped at the session budget.", refusal: "Claude declined this request.", retries_exhausted: "Failed after retries." };
        const err = idleReason === "end_turn" ? null : why[idleReason] ?? idleReason;
        if (fc) { await finish("done", err); if (!/bootstrap/.test(String((fc as { model?: string }).model || ""))) await setSetting(env.DB, "kronos_health", { disabled: false, fails: 0, reason: "", at: Math.floor(Date.now() / 1000) }); }
        else {
          const why2 = [err, ...errors, content ? "Kronos did not return a forecast: see the agent's notes below (usually the model weights are not uploaded yet: run setup/setup-agent.mjs again, it uploads them)." : "Claude finished without writing an answer."].filter(Boolean).join(" · ");
          await finish("error", why2);
          await kronosFailed(env.DB, /SELFTEST_FAILED/i.test(content) ? `the sandbox self-test failed (${(content.match(/SELFTEST_FAILED:?\s*([^\n]{0,160})/i)?.[1] || "a package or file is missing").trim()})` : null, why2);
          // Fall back to the built-in forecast so the chart still gets a band; the row keeps the reason.
          try { await runBuiltin(env.DB, r.symbol, r.interval, r.pred_len, r.user, `${why2} Showing the built-in forecast instead.`, r.id); } catch { /* keep the error */ }
        }
      } else if (ageMin > 15) { await finish("error", "Timed out after 15 minutes."); await kronosFailed(env.DB, null, "timed out"); }
    } catch (e) { console.error("kronos", r.id, e); }
  }
}

export async function listKronos(db: D1Database, limit = 40) {
  await ensureKronos(db);
  const { results } = await db.prepare("SELECT id, symbol, interval, pred_len, status, user, data, cost, error, content, actual_move_pct, hit, evaluated_at, created_at, finished_at FROM kronos_runs ORDER BY created_at DESC LIMIT ?").bind(limit)
    .all<KronosRun & { content: string | null; actual_move_pct: number | null; hit: number | null; evaluated_at: number | null }>();
  return results.map((r) => ({ ...r, data: r.data ? (JSON.parse(r.data) as Forecast) : null }));
}

/** Score finished forecasts once their horizon has passed: did the market close above or below the last close as the
 *  forecast said (hit), how big was the actual move, and how well calibrated the probability was (Brier). */
export async function evaluateForecasts(db: D1Database, limit = 10) {
  await ensureKronos(db);
  const now = Math.floor(Date.now() / 1000);
  // Only forecasts whose horizon has passed (last bar + horizon + one more bar), oldest first.
  const { results } = await db.prepare(`SELECT id, symbol, interval, data FROM kronos_runs WHERE status = 'done' AND data IS NOT NULL AND evaluated_at IS NULL
    AND json_extract(data, '$.last_time') + (json_extract(data, '$.pred_len') + 1) * json_extract(data, '$.step_sec') <= ? ORDER BY created_at LIMIT ?`).bind(now, limit).all<{ id: string; symbol: string; interval: string; data: string }>();
  let n = 0;
  for (const r of results) {
    try {
      const fc = JSON.parse(r.data) as Forecast;
      const end = fc.last_time + fc.pred_len * fc.step_sec;
      if (now < end + fc.step_sec) continue;
      const bars = (await candles(r.symbol, r.interval === "1h" ? "60m" : r.interval, Math.min(59, Math.ceil((now - fc.last_time) / 86400) + 2))) as { time: number; close: number }[];
      const at = [...bars].reverse().find((b) => b.time <= end) ?? bars.find((b) => b.time > end); // the bar at the horizon, else the first after it
      if (!at) continue;
      const move = ((at.close - fc.last_close) / fc.last_close) * 100;
      const hit = (move > 0) === (fc.prob_up > 0.5) ? 1 : 0;
      await db.prepare("UPDATE kronos_runs SET actual_move_pct = ?, hit = ?, evaluated_at = ? WHERE id = ?").bind(Math.round(move * 100) / 100, hit, now, r.id).run();
      n++;
    } catch { /* data hiccup: next time */ }
  }
  return n;
}
/** Track record of the forecasts: hit rate, Brier score (0 = perfect, 0.25 = coin flip), average absolute error of the expected move. */
export async function forecastScore(db: D1Database) {
  await ensureKronos(db);
  const { results } = await db.prepare("SELECT data, actual_move_pct, hit FROM kronos_runs WHERE evaluated_at IS NOT NULL").all<{ data: string; actual_move_pct: number; hit: number }>();
  if (!results.length) return { n: 0, hit_rate: null, brier: null, avg_abs_error_pct: null };
  let brier = 0, err = 0, hits = 0;
  for (const r of results) { const fc = JSON.parse(r.data) as Forecast; const y = r.actual_move_pct > 0 ? 1 : 0; brier += (fc.prob_up - y) ** 2; err += Math.abs(fc.exp_move_pct - r.actual_move_pct); hits += r.hit; }
  const n = results.length;
  const by: Record<string, { n: number; hits: number; brier: number }> = {};
  for (const r of results) { const fc = JSON.parse(r.data) as Forecast, k = /bootstrap/.test(fc.model || "") ? "Built-in" : "Kronos", y = r.actual_move_pct > 0 ? 1 : 0; const g = (by[k] ??= { n: 0, hits: 0, brier: 0 }); g.n++; g.hits += r.hit; g.brier += (fc.prob_up - y) ** 2; }
  const by_model = Object.fromEntries(Object.entries(by).map(([k, g]) => [k, { n: g.n, hit_rate: Math.round((g.hits / g.n) * 1000) / 10, brier: Math.round((g.brier / g.n) * 1000) / 1000 }]));
  return { n, hit_rate: Math.round((hits / n) * 1000) / 10, brier: Math.round((brier / n) * 1000) / 1000, avg_abs_error_pct: Math.round((err / n) * 100) / 100, by_model };
}

/** Freshest finished forecast per symbol (any bar size) within `hours`. */
export async function latestForecasts(db: D1Database, symbols?: string[], hours = 24) {
  await ensureKronos(db);
  const { results } = await db.prepare(`SELECT id, symbol, interval, data, created_at FROM kronos_runs WHERE status = 'done' AND data IS NOT NULL AND created_at >= datetime('now', ?) ORDER BY created_at DESC`)
    .bind(`-${hours} hours`).all<{ id: string; symbol: string; interval: string; data: string; created_at: string }>();
  const out: Record<string, { id: string; interval: string; created_at: string; prob_up: number; exp_move_pct: number; band_pct: number; max_up_pct: number; max_down_pct: number; pred_len: number; step_sec: number }> = {};
  for (const r of results) {
    if (out[r.symbol] || (symbols && !symbols.includes(r.symbol))) continue;
    try { const d = JSON.parse(r.data) as Forecast; out[r.symbol] = { id: r.id, interval: r.interval, created_at: r.created_at, prob_up: d.prob_up, exp_move_pct: d.exp_move_pct, band_pct: d.band_pct, max_up_pct: d.max_up_pct, max_down_pct: d.max_down_pct, pred_len: d.pred_len, step_sec: d.step_sec }; } catch { /* skip */ }
  }
  return out;
}

/** A short block for scan / Deep Analysis prompts: what Kronos expects for these symbols right now. */
export async function kronosContext(db: D1Database, symbols: string[]) {
  const fc = await latestForecasts(db, symbols, 24);
  const rows = Object.entries(fc);
  if (!rows.length) return "";
  const horizon = (f: { pred_len: number; step_sec: number }) => { const h = (f.pred_len * f.step_sec) / 3600; return h >= 48 ? `${Math.round(h / 24)} days` : `${Math.round(h)}h`; };
  return `[Range forecasts] A statistical model (not news-aware) sampled ${rows.length} symbol${rows.length > 1 ? "s" : ""} within the last 24 hours: ` +
    rows.map(([s, f]) => `${s} (${f.interval}, next ${horizon(f)}): 10-90% band ${f.band_pct}% wide, typical best point +${f.max_up_pct}%, typical worst point ${f.max_down_pct}%`).join("; ") +
    `. Use it ONLY for the size of the move (is the stop inside the normal range, is the target reachable in the time). It says nothing reliable about direction and knows nothing about news or levels.\n\n`;
}

/** Does a fresh Kronos forecast disagree with this side? (null = no forecast). */
export async function kronosAgrees(db: D1Database, symbol: string, side: "long" | "short"): Promise<boolean | null> {
  const f = (await latestForecasts(db, [symbol], 12))[symbol];
  if (!f) return null;
  return side === "long" ? f.prob_up >= 0.45 : f.prob_up <= 0.55;
}

// ------------------------------------------------------------------------------------------- health: do not pay for runs that cannot finish
export type KronosHealth = { disabled: boolean; fails: number; reason: string; at?: number };
export async function kronosHealth(db: D1Database): Promise<KronosHealth> { return (await getSetting<KronosHealth | null>(db, "kronos_health", null)) || { disabled: false, fails: 0, reason: "" }; }
/** A paid run ended without a forecast. A failed self-test pauses Kronos at once; otherwise the second failure in a row does. */
async function kronosFailed(db: D1Database, selftest: string | null, why: string) {
  const h = await kronosHealth(db), fails = h.fails + 1, disabled = !!selftest || fails >= 2;
  await setSetting(db, "kronos_health", { disabled, fails, reason: disabled ? selftest || `${fails} runs in a row ended without a forecast (${why.slice(0, 140)})` : "", at: Math.floor(Date.now() / 1000) });
}
export async function rearmKronos(db: D1Database) { await setSetting(db, "kronos_health", { disabled: false, fails: 0, reason: "", at: Math.floor(Date.now() / 1000) }); return kronosHealth(db); }
/** What Kronos has cost so far and how its paid runs ended. */
export async function kronosStats(db: D1Database) {
  await ensureKronos(db);
  const { results } = await db.prepare("SELECT status, cost, data FROM kronos_runs WHERE cost IS NOT NULL").all<{ status: string; cost: string | null; data: string | null }>();
  let usd = 0, ok = 0; for (const r of results) { usd += parseFloat(r.cost || "0") || 0; if (r.status === "done" && r.data && !/bootstrap/.test(r.data)) ok++; }
  return { paid_runs: results.length, completed: ok, failed: results.length - ok, cost_usd: Math.round(usd * 100) / 100, health: await kronosHealth(db) };
}
