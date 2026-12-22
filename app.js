// flextile viewer (contract v0.1)
//
// This page never runs flextile code itself. Modules run in sandbox.html, an
// opaque-origin iframe, each in its own worker. This page only fetches data
// (the manifest and source text), draws polygons, and keeps state in the URL.

const CDN = "https://cdn.jsdelivr.net/gh/";
const RESERVED = new Set(["repo", "user", "t", "preset", "theme", "embed", "view"]);
const PALETTE = ["#e07a5f", "#3d405b", "#81b29a", "#f2cc8f", "#6d597a", "#9cc5d9",
                 "#c9867b", "#5f7f6b", "#e9b872", "#8d99ae", "#b56576", "#a3c4a5"];
const DEFAULT_VIEW = { cx: 0, cy: 0, width: 12 };
const MIN_WIDTH = 0.5;
const MAX_WIDTH = 150;
const DEFAULT_MARGIN = 2;   // used when a module does not declare meta.maxTileSize
const MAX_IN_FLIGHT = 2;
const CACHE_LIMIT = 600;    // chunks

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

// ---------------------------------------------------------------------------
// Host: messages to and from the sandbox
// ---------------------------------------------------------------------------

class Host {
  constructor(iframe) {
    this.iframe = iframe;
    this.nextId = 1;
    this.calls = new Map();
    this.ready = new Promise((resolve) => { this.markReady = resolve; });
    window.addEventListener("message", (e) => {
      if (e.source !== iframe.contentWindow) return;
      const m = e.data;
      if (!m) return;
      if (m.ready) { this.markReady(); return; }
      const call = this.calls.get(m.id);
      if (!call) return;
      this.calls.delete(m.id);
      if (m.ok) call.resolve(m); else call.reject(new Error(m.error));
    });
    // The sandbox announces itself when it starts; ping in case we missed it.
    const ping = setInterval(() => iframe.contentWindow?.postMessage({ type: "ping", key: "" }, "*"), 200);
    this.ready.then(() => clearInterval(ping));
  }
  async call(msg) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.calls.set(id, { resolve, reject });
      this.iframe.contentWindow.postMessage({ ...msg, id }, "*");
    });
  }
}

const host = new Host($("sandbox"));

// ---------------------------------------------------------------------------
// Collections and modules
// ---------------------------------------------------------------------------

let collection = null;          // { base, local, label, link, manifest, entries }
const modules = new Map();      // entry id -> Promise<{ key, info, text }>
let localEntry = null;
let localCounter = 0;

// With no repo= or user=, show the project's own examples collection. When the
// viewer runs on this computer (localhost), use the local copy in dev/examples
// so it can be tested offline.
const DEFAULT_REPO = "flextile/examples";
const RUNNING_LOCALLY = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

function parseRepo(qs) {
  let repo = qs.get("repo");
  const user = qs.get("user");
  if (!repo && user) repo = `${user}/flextiles`;
  if (!repo && RUNNING_LOCALLY) return null;
  if (!repo) repo = DEFAULT_REPO;
  const m = repo.match(/^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)(?:@([A-Za-z0-9._\/-]+))?$/);
  if (!m) throw new Error(`"${repo}" is not a repo. Use owner/name or owner/name@ref.`);
  const [, owner, name, ref] = m;
  return {
    owner, name, ref: ref || null,
    local: false,
    label: `${owner}/${name}${ref ? "@" + ref : ""}`,
    link: `https://github.com/${owner}/${name}${ref ? "/tree/" + ref : ""}`,
  };
}

// jsDelivr caches unpinned and branch URLs for hours, so a fresh push wouldn't
// show up. Ask GitHub which commit the branch (or HEAD) points to now, and load
// that exact commit instead. Falls back to the unpinned URL if GitHub can't be reached.
const GITHUB_API = "https://api.github.com/repos/";
const resolvedCommits = new Map();   // label -> Promise<full sha | null>

function resolveCommit(spec) {
  if (spec.ref && /^[0-9a-f]{40}$/i.test(spec.ref)) return Promise.resolve(spec.ref.toLowerCase());
  if (!resolvedCommits.has(spec.label)) {
    const url = `${GITHUB_API}${spec.owner}/${spec.name}/commits/${encodeURIComponent(spec.ref || "HEAD")}`;
    resolvedCommits.set(spec.label,
      fetch(url, { headers: { Accept: "application/vnd.github.sha" }, credentials: "omit" })
        .then((r) => (r.ok ? r.text() : null))
        .then((t) => (t && /^[0-9a-f]{40}$/.test(t.trim()) ? t.trim() : null))
        .catch(() => null));
  }
  return resolvedCommits.get(spec.label);
}

async function fetchText(url) {
  const res = await fetch(url, { credentials: "omit" });
  if (!res.ok) throw new Error(`${url} returned ${res.status}`);
  return res.text();
}

function safePath(p) {
  return typeof p === "string" && p.length > 0 && !p.startsWith("/") && !/^[a-z]+:/i.test(p) &&
         !p.split("/").includes("..");
}

async function loadCollection(qs) {
  let spec = parseRepo(qs);
  if (spec) {
    spec.commit = await resolveCommit(spec);
    const version = spec.commit || spec.ref;
    spec.base = `${CDN}${spec.owner}/${spec.name}${version ? "@" + version : ""}/`;
  } else {
    spec = { base: new URL("dev/examples/", location.href).href, local: true, label: "local examples", link: null, commit: null };
  }
  if (collection && collection.base === spec.base) return collection;
  const text = await fetchText(spec.base + "flextiles.json");
  let manifest;
  try { manifest = JSON.parse(text); } catch (err) { throw new Error(`flextiles.json is not valid JSON: ${err.message}`); }
  const entries = (Array.isArray(manifest.flextiles) ? manifest.flextiles : []).filter((e) =>
    e && typeof e.id === "string" && /^[a-z0-9-]+$/.test(e.id) && safePath(e.file) && /\.m?js$/.test(e.file));
  modules.clear();
  collection = { ...spec, manifest, entries };
  return collection;
}

function loadModule(entry) {
  if (modules.has(entry.id)) return modules.get(entry.id);
  const promise = (async () => {
    let text = entry.source ?? null;
    const url = entry.source != null ? null : collection.base + entry.file;
    // Local collections are on this site, so send the source text; the sandbox has
    // an opaque origin and can't import same-site URLs that lack CORS headers.
    // Remote collections are imported by URL so relative imports keep working.
    if (text == null && collection.local) text = await fetchText(url);
    const key = entry.source != null ? `local:${++localCounter}` : `m:${entry.id}`;
    const [info, fetched] = await Promise.all([
      host.call({ type: "load", key, url: text == null ? url : undefined, source: text ?? undefined }),
      text == null ? fetchText(url).catch(() => null) : Promise.resolve(text),
    ]);
    return { key, info, text: fetched };
  })();
  promise.catch(() => modules.delete(entry.id));
  modules.set(entry.id, promise);
  return promise;
}

function leadingComment(text) {
  if (!text) return null;
  const m = text.match(/^\s*\/\*([\s\S]*?)\*\//);
  if (!m) return null;
  let lines = m[1].replace(/^\*/, "").split("\n");
  // Strip a leading " * " from every line when the comment is written in that style.
  const body = lines.filter((l) => l.trim());
  if (body.length && body.every((l) => /^\s*\*/.test(l))) lines = lines.map((l) => l.replace(/^\s*\* ?/, ""));
  const body2 = lines.join("\n").trim();
  if (!body2) return null;
  // Reflow hard-wrapped prose: join lines within a paragraph, but keep lines
  // that look deliberately laid out (indented, list items, or very short).
  return body2.split(/\n\s*\n/).map((para) => para.split("\n").reduce((out, line, i, all) => {
    if (i === 0) return line;
    const prev = all[i - 1];
    const keep = /^\s/.test(line) || /^\s*([-*•]|\d+[.)])\s/.test(line) || prev.trim().length < 40;
    return out + (keep ? "\n" : " ") + line.trim();
  }, "")).join("\n\n");
}

// ---------------------------------------------------------------------------
// Parameters
// ---------------------------------------------------------------------------

function defaults(params) {
  const out = {};
  for (const [k, d] of Object.entries(params)) out[k] = coerce(d, d.value);
  return out;
}

function range(d) {
  if (d.type === "angle") return [d.min ?? 0, d.max ?? 360];
  return [d.min, d.max];
}

function coerce(d, v) {
  switch (d.type) {
    case "number":
    case "angle": {
      const [lo, hi] = range(d);
      let x = Number(v);
      if (v === "" || v == null || !Number.isFinite(x)) x = Number(d.value);
      return Math.min(hi, Math.max(lo, x));
    }
    case "integer": {
      let x = Math.round(Number(v));
      if (v === "" || v == null || !Number.isFinite(x)) x = Math.round(Number(d.value));
      return Math.min(d.max, Math.max(d.min, x));
    }
    case "boolean":
      if (v === true || v === "true" || v === "1") return true;
      if (v === false || v === "false" || v === "0") return false;
      return !!d.value;
    case "choice":
      return Array.isArray(d.options) && d.options.includes(v) ? v : d.value;
    default:
      return v ?? d.value;
  }
}

function withValues(params, base, overrides) {
  const out = { ...base };
  for (const [k, v] of Object.entries(overrides || {})) if (k in params) out[k] = coerce(params[k], v);
  return out;
}

const keyOf = (values) => JSON.stringify(Object.keys(values).sort().map((k) => [k, values[k]]));

// ---------------------------------------------------------------------------
// Geometry: packed results to Path2D, drawing
// ---------------------------------------------------------------------------

function buildShape(r) {
  const byClass = new Map();
  const outline = new Path2D();
  let v = 0, ri = 0;
  for (let t = 0; t < r.count; t++) {
    let path = byClass.get(r.cls[t]);
    if (!path) { path = new Path2D(); byClass.set(r.cls[t], path); }
    for (let q = 0; q < r.tileRings[t]; q++) {
      const n = r.ringLen[ri++];
      const x0 = r.coords[2 * v], y0 = r.coords[2 * v + 1];
      path.moveTo(x0, y0); outline.moveTo(x0, y0);
      for (let j = 1; j < n; j++) {
        const x = r.coords[2 * (v + j)], y = r.coords[2 * (v + j) + 1];
        path.lineTo(x, y); outline.lineTo(x, y);
      }
      path.closePath(); outline.closePath();
      v += n;
    }
  }
  let lines = null;
  if (r.lineLen.length) {
    lines = new Path2D();
    let lv = 0;
    for (const n of r.lineLen) {
      lines.moveTo(r.lineCoords[2 * lv], r.lineCoords[2 * lv + 1]);
      for (let j = 1; j < n; j++) lines.lineTo(r.lineCoords[2 * (lv + j)], r.lineCoords[2 * (lv + j) + 1]);
      lv += n;
    }
  }
  return { byClass, outline, lines, count: r.count };
}

function paletteFor(info) {
  const p = info && info.meta && info.meta.palette;
  return Array.isArray(p) && p.length && p.every((c) => typeof c === "string") ? p : PALETTE;
}

function drawShape(ctx, shape, palette, pxPerUnit) {
  for (const [c, path] of shape.byClass) {
    ctx.fillStyle = palette[c % palette.length];
    ctx.fill(path, "evenodd");
  }
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(28, 27, 25, 0.85)";
  ctx.lineWidth = 0.9 / pxPerUnit;
  ctx.stroke(shape.outline);
  if (shape.lines) {
    ctx.strokeStyle = "rgba(28, 27, 25, 0.95)";
    ctx.lineWidth = 1.6 / pxPerUnit;
    ctx.stroke(shape.lines);
  }
}

// ---------------------------------------------------------------------------
// Gallery
// ---------------------------------------------------------------------------

async function showGallery() {
  $("detail").hidden = true;
  $("gallery").hidden = false;
  stopDetail();
  stopListening();
  const m = collection.manifest;
  $("coll-title").textContent = m.title || collection.label;
  $("coll-author").textContent = m.author ? `by ${m.author}` : "";
  $("coll-desc").textContent = m.description || "";
  setCrumb();
  document.title = `${m.title || collection.label} · flextile`;

  const grid = $("grid");
  grid.replaceChildren();
  if (!collection.entries.length) grid.append(el("p", "loading", "This collection lists no flextiles."));
  for (const entry of collection.entries) {
    const card = el("a", "card");
    card.href = linkFor({ t: entry.id });
    card.addEventListener("click", (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      navigate({ t: entry.id });
    });
    const meta = el("div", "meta");
    const h = el("h3", null, entry.title || entry.id);
    const p = el("p");
    meta.append(h, p);
    if (entry.thumbnail && safePath(entry.thumbnail)) {
      const img = el("img");
      img.alt = "";
      img.src = collection.base + entry.thumbnail;
      card.append(img, meta);
    } else {
      const canvas = el("canvas");
      card.append(canvas, meta);
      renderThumbnail(entry, canvas).catch((err) => {
        p.className = "err";
        p.textContent = `Error: ${err.message}`;
      });
    }
    grid.append(card);
    loadModule(entry).then(({ info }) => {
      if (!entry.title && info.meta.title) h.textContent = info.meta.title;
      if (!p.textContent && info.meta.description) p.textContent = info.meta.description;
    }).catch(() => {});
  }
}

async function renderThumbnail(entry, canvas) {
  const { key, info } = await loadModule(entry);
  const values = withValues(info.params, defaults(info.params), entry.view);
  const W = 320, H = 200, width = 12.8, height = width * H / W;
  const r = await host.call({ type: "tiles", key, p: values,
    rect: { xmin: -width / 2, ymin: -height / 2, xmax: width / 2, ymax: height / 2, detail: width / W } });
  const dpr = window.devicePixelRatio || 1;
  canvas.width = W * dpr; canvas.height = H * dpr;
  const ctx = canvas.getContext("2d");
  const s = W / width;
  ctx.setTransform(dpr * s, 0, 0, -dpr * s, dpr * W / 2, dpr * H / 2);
  drawShape(ctx, buildShape(r), paletteFor(info), s);
}

// ---------------------------------------------------------------------------
// Detail view
// ---------------------------------------------------------------------------

const canvas = $("canvas");
const ctx = canvas.getContext("2d");
let current = null;   // { entry, mod, values, defaults, key, error, mts, mtsKey, mtsPending }
const view = { ...DEFAULT_VIEW };
const cache = new Map();    // `${paramsKey}|${level}|${i}|${j}` -> shape
const latest = new Map();   // `${level}|${i}|${j}` -> most recent shape at that place, any params
const failed = new Set();
const requested = new Set();
let wanted = [];
let inFlight = 0;
let drawQueued = false;

// Live mode. While parameters are changing (a slider being dragged, and later
// animation or sound), the whole screen is fetched in one request, only one such
// request is in flight, and the newest values always win. The chunked drawing
// below is kept for panning and zooming, and takes over again once the values
// have been still for LIVE_SETTLE_MS. Old and new tiles are never mixed.
const LIVE_SETTLE_MS = 350;
let lastParamChange = -Infinity;
let liveTimer = null;
const live = { shape: null, key: null, sig: null, inFlight: false, want: null, broken: false };

function resetLive() {
  live.shape = null; live.key = null; live.sig = null; live.want = null; live.broken = false;
  // live.inFlight is cleared when its own reply arrives.
}

function requestLive(rect) {
  const c = current;
  const sig = `${c.key}|${[rect.xmin, rect.ymin, rect.xmax, rect.ymax].map((x) => x.toFixed(4)).join(",")}`;
  live.want = { c, key: c.key, p: c.values, rect, sig };
  sendLive();
}

function sendLive() {
  if (live.inFlight || !live.want) return;
  const job = live.want;
  live.want = null;
  if (job.c !== current || job.sig === live.sig) return;
  live.inFlight = true;
  host.call({ type: "tiles", key: job.c.mod.key, p: job.p, rect: job.rect })
    .then((r) => {
      if (job.c !== current) return;
      live.shape = buildShape(r);
      live.key = job.key;
      live.sig = job.sig;
    })
    .catch(() => {
      // For example too many tiles for the whole screen at once. Fall back to
      // chunks, which report their own errors.
      if (job.c === current) live.broken = true;
    })
    .finally(() => { live.inFlight = false; sendLive(); requestDraw(); });
}

function stopDetail() {
  current = null;
  cache.clear(); latest.clear(); failed.clear(); wanted = [];
  resetLive();
  motion.clear();
}

async function showDetail(entry, qs) {
  $("gallery").hidden = true;
  $("detail").hidden = false;
  stopDetail();
  setCrumb(entry);
  $("ft-title").textContent = entry.title || entry.id;
  $("ft-author").textContent = "";
  $("controls").replaceChildren(el("p", "loading", "Loading…"));
  showError(null);
  $("desc-box").hidden = true;

  let mod;
  try {
    mod = await loadModule(entry);
  } catch (err) {
    $("controls").replaceChildren();
    showError(`Could not load this flextile.\n${err.message}`);
    return;
  }
  const { info } = mod;
  const title = entry.title || info.meta.title || entry.id;
  $("ft-title").textContent = title;
  document.title = `${title} · flextile`;
  const author = info.meta.author || (collection && collection.manifest.author);
  $("ft-author").textContent = author ? `by ${author}` : "";

  const desc = leadingComment(mod.text);
  $("desc-box").hidden = !desc;
  $("ft-desc").textContent = desc || "";

  const base = defaults(info.params);
  let values = withValues(info.params, base, entry.view);
  const urlValues = {};
  if (qs) {
    const preset = qs.get("preset");
    if (preset && info.presets[preset]) values = withValues(info.params, base, info.presets[preset]);
    for (const [k, v] of qs) if (!RESERVED.has(k) && !k.startsWith("_") && k in info.params) urlValues[k] = v;
    values = withValues(info.params, values, urlValues);
    const vparts = (qs.get("view") || "").split(",").map(Number);
    if (vparts.length === 3 && vparts.every(Number.isFinite)) {
      Object.assign(view, { cx: vparts[0], cy: vparts[1], width: clampWidth(vparts[2]) });
    } else Object.assign(view, DEFAULT_VIEW);
  } else Object.assign(view, DEFAULT_VIEW);

  current = { entry, mod, values, defaults: base, key: keyOf(values), error: null,
              palette: paletteFor(info), mts: null, mtsKey: null, mtsPending: false };
  buildControls(info);
  requestDraw();
}

function setCrumb(entry) {
  const crumb = $("crumb");
  crumb.replaceChildren();
  if (!collection && !entry) return;
  if (entry && entry.source != null) { crumb.textContent = "local file"; return; }
  if (collection) {
    const a = el("a", null, collection.label);
    a.href = collection.link || linkFor({});
    if (collection.link) {
      a.target = "_blank"; a.rel = "noopener";
      a.title = "Source on GitHub" + (collection.commit ? ` (commit ${collection.commit.slice(0, 7)})` : "");
    }
    else a.addEventListener("click", (e) => { e.preventDefault(); navigate({}); });
    crumb.append(a);
    if (entry) {
      crumb.append(" / ");
      const back = el("a", null, "gallery");
      back.href = linkFor({});
      back.addEventListener("click", (e) => { e.preventDefault(); navigate({}); });
      crumb.append(back);
    }
  }
}

function showError(msg) {
  const box = $("ft-error");
  box.hidden = !msg;
  box.textContent = msg || "";
}

// ---- Controls -------------------------------------------------------------

const controlUpdaters = [];

function buildControls(info) {
  const box = $("controls");
  box.replaceChildren();
  controlUpdaters.length = 0;
  soundUI = null;
  let group = null;
  for (const [key, d] of Object.entries(info.params)) {
    if ((d.group || null) !== group) {
      group = d.group || null;
      if (group) box.append(el("div", "group-title", group));
    }
    box.append(makeControl(key, d));
  }
  if (!Object.keys(info.params).length) box.append(el("p", "by", "This flextile has no parameters."));
  if (Object.values(info.params).some(isAnimatable)) box.append(makeSoundControls());

  const presets = Object.keys(info.presets || {});
  $("preset-row").hidden = !presets.length;
  const sel = $("presets");
  sel.replaceChildren(el("option", null, "Choose a preset…"));
  sel.firstChild.value = "";
  for (const name of presets) {
    const o = el("option", null, name);
    o.value = name;
    sel.append(o);
  }
}

function formatValue(d, v) {
  if (d.type === "integer") return String(v);
  if (d.type === "angle") return `${+v.toFixed(1)}°`;
  const span = d.max - d.min;
  const digits = span >= 100 ? 1 : span >= 10 ? 2 : 3;
  return v.toFixed(digits);
}

function makeControl(key, d) {
  const label = d.label || key;
  if (d.type === "boolean") {
    const row = el("div", "row check");
    const lab = el("label");
    const input = el("input");
    input.type = "checkbox";
    lab.append(input, label);
    if (d.help) lab.title = d.help;
    row.append(lab);
    input.addEventListener("change", () => setValue(key, input.checked));
    controlUpdaters.push(() => { input.checked = current.values[key]; });
    controlUpdaters.at(-1)();
    return row;
  }
  if (d.type === "choice") {
    const row = el("div", "row");
    const lab = el("label", null, label);
    const sel = el("select");
    for (const o of d.options || []) { const opt = el("option", null, o); opt.value = o; sel.append(opt); }
    if (d.help) lab.title = d.help;
    row.append(lab, sel);
    sel.addEventListener("change", () => setValue(key, sel.value));
    controlUpdaters.push(() => { sel.value = current.values[key]; });
    controlUpdaters.at(-1)();
    return row;
  }
  // number, integer, angle
  const row = el("div", "row");
  const lab = el("label");
  const name = el("span", null, label);
  const val = el("span", "value");
  lab.append(name, val);
  if (d.help) lab.title = d.help;
  const input = el("input");
  input.type = "range";
  const [lo, hi] = range(d);
  input.min = lo; input.max = hi;
  input.step = d.type === "integer" ? 1 : (d.step ?? (d.type === "angle" ? 0.5 : "any"));
  row.append(lab, input);
  let msel = null;
  if (isAnimatable(d)) {
    const mrow = el("div", "motion");
    msel = el("select");
    msel.title = "Move this parameter by itself";
    for (const [v, text] of MOTION_OPTIONS) { const o = el("option", null, text); o.value = v; msel.append(o); }
    msel.value = motion.get(key) || "still";
    msel.addEventListener("change", () => setMotion(key, msel.value));
    mrow.append(msel);
    row.append(mrow);
  }
  input.addEventListener("input", () => {
    // Taking hold of the slider stops this parameter's motion.
    if (msel && motion.get(key) && motion.get(key) !== "still") { motion.set(key, "still"); msel.value = "still"; }
    setValue(key, input.value);
  });
  controlUpdaters.push(() => {
    input.value = current.values[key];
    val.textContent = formatValue(d, current.values[key]);
  });
  controlUpdaters.at(-1)();
  return row;
}

// ---- Motion: animation and sound --------------------------------------------------
//
// Parameters marked animate: true get a menu: still, a slow sweep across their
// range, or following the bass, mids or treble of a sound source. Motion sets
// the values every frame and goes through paramsChanged, so it uses live mode.

const MOTION_OPTIONS = [["still", "Still"], ["sweep", "Sweep"],
                        ["bass", "Follow bass"], ["mid", "Follow mids"], ["treble", "Follow treble"]];
const SWEEP_SECONDS = 8;
const BANDS = { bass: [20, 250], mid: [250, 2000], treble: [2000, 8000] };   // Hz
const motion = new Map();   // param key -> one of the MOTION_OPTIONS values
let motionStart = 0;
let motionRunning = false;
let soundUI = null;
const audio = { ctx: null, analyser: null, source: null, stream: null, data: null,
                bands: { bass: 0, mid: 0, treble: 0 },
                peak: { bass: 0, mid: 0, treble: 0 }, floor: { bass: 1, mid: 1, treble: 1 } };

function isAnimatable(d) {
  return !!d.animate && (d.type === "number" || d.type === "angle" || d.type === "integer");
}

function setMotion(key, mode) {
  motion.set(key, mode);
  if (mode === "sweep") {
    // Start the sweep from the current value, so nothing jumps.
    const d = current.mod.info.params[key];
    const [lo, hi] = range(d);
    const f = hi > lo ? (current.values[key] - lo) / (hi - lo) : 0;
    const phase = Math.acos(Math.min(1, Math.max(-1, 1 - 2 * f))) / (2 * Math.PI);
    motionStart = performance.now() - phase * SWEEP_SECONDS * 1000;
  }
  if (mode in BANDS && !audio.stream) toast("Choose a sound source under Sound");
  startMotion();
}

function startMotion() {
  if (motionRunning) return;
  motionRunning = true;
  requestAnimationFrame(motionTick);
}

function motionTick(now) {
  if (!current || (![...motion.values()].some((m) => m !== "still") && !audio.stream)) {
    motionRunning = false;
    return;
  }
  readAudio();
  updateMeter();
  const { params } = current.mod.info;
  const next = { ...current.values };
  let changed = false;
  for (const [key, mode] of motion) {
    if (mode === "still" || !(key in params)) continue;
    const d = params[key];
    const [lo, hi] = range(d);
    const f = mode === "sweep"
      ? 0.5 - 0.5 * Math.cos(2 * Math.PI * (now - motionStart) / (SWEEP_SECONDS * 1000))
      : audio.bands[mode];
    const v = coerce(d, lo + (hi - lo) * f);
    if (v !== next[key]) { next[key] = v; changed = true; }
  }
  if (changed) {
    current.values = next;
    paramsChanged();
  }
  requestAnimationFrame(motionTick);
}

async function listen(kind) {
  stopListening();
  try {
    let stream;
    if (kind === "mic") {
      stream = await navigator.mediaDevices.getUserMedia(
        { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } else {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      stream.getVideoTracks().forEach((t) => t.stop());
      if (!stream.getAudioTracks().length) {
        stream.getTracks().forEach((t) => t.stop());
        toast("No sound was shared. Pick a tab and turn on “Share tab audio”.");
        return;
      }
    }
    audio.ctx = audio.ctx || new AudioContext();
    await audio.ctx.resume();
    audio.analyser = audio.ctx.createAnalyser();
    audio.analyser.fftSize = 2048;
    audio.analyser.smoothingTimeConstant = 0.5;
    audio.data = new Uint8Array(audio.analyser.frequencyBinCount);
    audio.source = audio.ctx.createMediaStreamSource(stream);
    audio.source.connect(audio.analyser);   // analysed only, not played again
    audio.stream = stream;
    stream.getAudioTracks()[0].addEventListener("ended", stopListening);
    for (const b of Object.keys(BANDS)) { audio.peak[b] = 0; audio.floor[b] = 1; audio.bands[b] = 0; }
    updateSoundUI();
    startMotion();
  } catch (err) {
    toast(err && err.name === "NotAllowedError" ? "Permission wasn't given" : `Couldn't listen: ${err.message}`);
  }
}

function stopListening() {
  if (audio.stream) audio.stream.getTracks().forEach((t) => t.stop());
  if (audio.source) audio.source.disconnect();
  audio.stream = null; audio.source = null; audio.analyser = null;
  for (const b of Object.keys(BANDS)) audio.bands[b] = 0;
  updateSoundUI();
  updateMeter();
}

// Band levels between 0 and 1. Each band adapts to its own loudest and quietest
// recent levels, then rises quickly and falls slowly, so the motion follows the
// beat without twitching.
function readAudio() {
  if (!audio.stream || !audio.analyser) return;
  audio.analyser.getByteFrequencyData(audio.data);
  const hzPerBin = audio.ctx.sampleRate / audio.analyser.fftSize;
  for (const [band, [f0, f1]] of Object.entries(BANDS)) {
    const b0 = Math.max(1, Math.floor(f0 / hzPerBin));
    const b1 = Math.min(audio.data.length - 1, Math.ceil(f1 / hzPerBin));
    let sum = 0;
    for (let b = b0; b <= b1; b++) sum += audio.data[b];
    const e = sum / ((b1 - b0 + 1) * 255);
    audio.peak[band] = Math.max(e, audio.peak[band] * 0.998);
    audio.floor[band] = Math.min(e, audio.floor[band] + 0.0004);
    const span = audio.peak[band] - audio.floor[band];
    const target = span > 0.02 ? Math.min(1, Math.max(0, (e - audio.floor[band]) / span)) : 0;
    const prev = audio.bands[band];
    audio.bands[band] = prev + (target - prev) * (target > prev ? 0.5 : 0.1);
  }
}

function makeSoundControls() {
  const box = el("div", "sound");
  box.append(el("div", "group-title", "Sound"));
  const row = el("div", "actions");
  const mic = el("button", null, "Microphone");
  const tab = el("button", null, "Tab audio");
  const stop = el("button", null, "Stop");
  mic.title = "Listen through the microphone";
  tab.title = "Listen to another browser tab (Chrome: pick the tab and turn on “Share tab audio”)";
  mic.addEventListener("click", () => listen("mic"));
  tab.addEventListener("click", () => listen("tab"));
  stop.addEventListener("click", stopListening);
  row.append(mic, tab, stop);
  const meter = el("div", "meter");
  const bars = {};
  for (const b of Object.keys(BANDS)) {
    const bar = el("span");
    bar.title = b;
    const fill = el("i");
    bar.append(fill);
    meter.append(bar);
    bars[b] = fill;
  }
  box.append(row, meter, el("p", "hint", "Set a parameter to follow the bass, mids or treble, then pick a source."));
  soundUI = { stop, meter, bars };
  updateSoundUI();
  return box;
}

function updateSoundUI() {
  if (!soundUI) return;
  soundUI.stop.disabled = !audio.stream;
  soundUI.meter.classList.toggle("on", !!audio.stream);
}

function updateMeter() {
  if (!soundUI) return;
  for (const [b, fill] of Object.entries(soundUI.bars)) fill.style.width = `${Math.round(audio.bands[b] * 100)}%`;
}

function syncControls() { for (const f of controlUpdaters) f(); }

function setValue(key, raw) {
  const d = current.mod.info.params[key];
  current.values = { ...current.values, [key]: coerce(d, raw) };
  $("presets").value = "";
  paramsChanged();
}

function paramsChanged() {
  current.key = keyOf(current.values);
  current.error = null;
  lastParamChange = performance.now();
  clearTimeout(liveTimer);
  liveTimer = setTimeout(requestDraw, LIVE_SETTLE_MS + 20);   // switch back to chunks when still
  showError(null);
  syncControls();
  scheduleURL();
  requestDraw();
}

$("presets").addEventListener("change", (e) => {
  const name = e.target.value;
  if (!current || !name) return;
  const { info } = current.mod;
  current.values = withValues(info.params, current.defaults, info.presets[name]);
  paramsChanged();
  $("presets").value = name;
});

$("reset-params").addEventListener("click", () => {
  if (!current) return;
  current.values = withValues(current.mod.info.params, current.defaults, current.entry.view);
  paramsChanged();
});

$("copy-link").addEventListener("click", async () => {
  if (!current) return;
  writeURL();
  const pinned = collection && !collection.local && collection.commit && current.entry.source == null;
  const link = location.origin + location.pathname + "?" + viewQuery(pinned);
  try {
    await navigator.clipboard.writeText(link);
    toast(pinned ? "Link copied, pinned to this version" : "Link copied");
  } catch {
    toast("Copy the address bar to share this view");
  }
});

// ---- Drawing and chunk requests -----------------------------------------------

function requestDraw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => { drawQueued = false; draw(); });
}

new ResizeObserver(requestDraw).observe(canvas);

function clampWidth(w) { return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, w)); }

function margin(farthest) {
  const m = current.mod.info.maxTileSize;
  if (typeof m === "number" && m > 0) return m;
  if (m !== "function") return DEFAULT_MARGIN;
  const r = Math.ceil(farthest);
  const mkey = `${current.key}|${r}`;
  if (current.mtsKey !== mkey && !current.mtsPending) {
    const c = current;
    c.mtsPending = true;
    host.call({ type: "maxTileSize", key: c.mod.key, p: c.values, r })
      .then((res) => { const v = Number(res.value); c.mts = v > 0 ? v : DEFAULT_MARGIN; c.mtsKey = mkey; })
      .catch((err) => { c.mts = DEFAULT_MARGIN; c.mtsKey = mkey; console.warn(err); })
      .finally(() => { c.mtsPending = false; requestDraw(); });
  }
  return current.mts ?? DEFAULT_MARGIN;
}

function draw() {
  if (!current) return;
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  if (!W || !H) return;
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  }
  const s = W / view.width;           // pixels per unit
  const halfW = W / 2 / s, halfH = H / 2 / s;
  const xmin = view.cx - halfW, xmax = view.cx + halfW, ymin = view.cy - halfH, ymax = view.cy + halfH;

  // Chunk size: a power of two, about a quarter of the larger screen dimension.
  const level = Math.ceil(Math.log2(Math.max(halfW, halfH) * 2 / 4));
  const C = 2 ** level;
  const farthest = Math.hypot(Math.max(Math.abs(xmin), Math.abs(xmax)), Math.max(Math.abs(ymin), Math.abs(ymax))) + C;
  const M = margin(farthest);
  const i0 = Math.floor((xmin - M) / C), i1 = Math.floor((xmax + M) / C);
  const j0 = Math.floor((ymin - M) / C), j1 = Math.floor((ymax + M) / C);

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(dpr * s, 0, 0, -dpr * s, dpr * (W / 2 - view.cx * s), dpr * (H / 2 + view.cy * s));

  // Live mode: one whole-screen request, newest values win, no chunk requests.
  const changing = !live.broken && performance.now() - lastParamChange < LIVE_SETTLE_MS;
  if (changing) {
    requestLive({ xmin: xmin - M, ymin: ymin - M, xmax: xmax + M, ymax: ymax + M, detail: view.width / W });
    let count = 0;
    if (live.shape) {
      drawShape(ctx, live.shape, current.palette, s);
      count = live.shape.count;
    } else {
      // Nothing live yet: show the last chunks drawn, until the first reply arrives.
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        const shape = latest.get(`${level}|${i}|${j}`);
        if (shape) { drawShape(ctx, shape, current.palette, s); count += shape.count; }
      }
    }
    // Live mode is always about one frame behind the slider, which isn't worth
    // flagging; say "computing" only until the first live picture arrives.
    $("status").textContent = `${count.toLocaleString()} tiles${live.shape ? "" : " · computing…"}`;
    return;
  }

  // Settled. If the live picture matches the current values, draw it underneath
  // and use it in place of stale chunks while the chunks for these values arrive.
  const liveFits = !!live.shape && live.key === current.key;
  if (liveFits) drawShape(ctx, live.shape, current.palette, s);

  const missing = [];
  let shown = 0, stale = 0;
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      const pos = `${level}|${i}|${j}`;
      const key = `${current.key}|${pos}`;
      let shape = cache.get(key);
      if (shape) {
        cache.delete(key); cache.set(key, shape);   // keep recently used chunks
      } else {
        if (!failed.has(key)) missing.push({ key, pos, i, j, level, C, d: Math.hypot((i + 0.5) * C - view.cx, (j + 0.5) * C - view.cy) });
        shape = liveFits ? null : latest.get(pos);
        if (shape || liveFits) stale++;
      }
      if (shape) { drawShape(ctx, shape, current.palette, s); shown += shape.count; }
    }
  }

  missing.sort((a, b) => a.d - b.d);
  wanted = missing;
  pump();

  const busy = wanted.length + inFlight > 0;
  $("status").textContent = `${shown.toLocaleString()} tiles${busy || stale ? " · computing…" : ""}`;
}

function pump() {
  while (inFlight < MAX_IN_FLIGHT && wanted.length) {
    const job = wanted.shift();
    if (cache.has(job.key) || requested.has(job.key) || failed.has(job.key)) continue;
    const c = current;
    requested.add(job.key);
    inFlight++;
    const rect = { xmin: job.i * job.C, ymin: job.j * job.C, xmax: (job.i + 1) * job.C, ymax: (job.j + 1) * job.C,
                   detail: job.C / 256 };
    host.call({ type: "tiles", key: c.mod.key, p: c.values, rect })
      .then((r) => {
        if (c !== current) return;
        const shape = buildShape(r);
        cache.set(job.key, shape);
        if (job.key.startsWith(c.key + "|")) latest.set(job.pos, shape);
        while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
      })
      .catch((err) => {
        if (c !== current) return;
        failed.add(job.key);
        if (!c.error) { c.error = err.message; showError(err.message); }
      })
      .finally(() => {
        requested.delete(job.key);
        inFlight--;
        requestDraw();
      });
  }
}

// ---- Pan and zoom --------------------------------------------------------------

function zoomAt(px, py, factor) {
  const W = canvas.clientWidth, H = canvas.clientHeight;
  const s = W / view.width;
  const wx = view.cx + (px - W / 2) / s;
  const wy = view.cy - (py - H / 2) / s;
  view.width = clampWidth(view.width * factor);
  const s2 = W / view.width;
  view.cx = wx - (px - W / 2) / s2;
  view.cy = wy + (py - H / 2) / s2;
  scheduleURL();
  requestDraw();
}

const pointers = new Map();
let pinchDist = null;

canvas.addEventListener("pointerdown", (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
  canvas.classList.add("dragging");
  pinchDist = null;
});
canvas.addEventListener("pointermove", (e) => {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  const s = canvas.clientWidth / view.width;
  if (pointers.size === 1) {
    view.cx -= (e.offsetX - p.x) / s;
    view.cy += (e.offsetY - p.y) / s;
    p.x = e.offsetX; p.y = e.offsetY;
    scheduleURL();
    requestDraw();
  } else if (pointers.size === 2) {
    p.x = e.offsetX; p.y = e.offsetY;
    const [a, b] = [...pointers.values()];
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchDist) zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, pinchDist / dist);
    pinchDist = dist;
  }
});
const endPointer = (e) => {
  pointers.delete(e.pointerId);
  pinchDist = null;
  if (!pointers.size) canvas.classList.remove("dragging");
};
canvas.addEventListener("pointerup", endPointer);
canvas.addEventListener("pointercancel", endPointer);
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  zoomAt(e.offsetX, e.offsetY, Math.exp(e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)));
}, { passive: false });

$("zoom-in").addEventListener("click", () => zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1 / 1.5));
$("zoom-out").addEventListener("click", () => zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1.5));
$("zoom-reset").addEventListener("click", () => { Object.assign(view, DEFAULT_VIEW); scheduleURL(); requestDraw(); });

// ---------------------------------------------------------------------------
// URLs and navigation
// ---------------------------------------------------------------------------

// pin: replace the repo's branch with the exact commit being shown, so a shared
// link keeps showing this version after later pushes.
function baseQuery(pin = false) {
  const qs = new URLSearchParams(location.search);
  const out = new URLSearchParams();
  for (const k of ["repo", "user"]) if (qs.has(k)) out.set(k, qs.get(k));
  if (pin && collection && !collection.local && collection.commit) {
    out.delete("user");
    out.set("repo", `${collection.owner}/${collection.name}@${collection.commit}`);
  }
  return out;
}

// "/", "@" and "," are fine in a query string; keep repo=owner/name@ref and view=x,y,w readable.
const query = (qs) => qs.toString().replace(/%2F/gi, "/").replace(/%40/g, "@").replace(/%2C/gi, ",");

function linkFor({ t }) {
  const qs = baseQuery();
  if (t) qs.set("t", t);
  const s = query(qs);
  return location.pathname + (s ? "?" + s : "");
}

function navigate({ t }) {
  history.pushState(null, "", linkFor({ t }));
  route();
}

function viewQuery(pin) {
  const qs = baseQuery(pin);
  if (current.entry.source != null) qs.set("_local", "1");
  else qs.set("t", current.entry.id);
  const { info } = current.mod;
  const start = withValues(info.params, current.defaults, current.entry.view);
  for (const [k, v] of Object.entries(current.values)) {
    if (v === start[k]) continue;
    qs.set(k, typeof v === "number" ? String(+v.toFixed(6)) : String(v));
  }
  if (view.cx !== DEFAULT_VIEW.cx || view.cy !== DEFAULT_VIEW.cy || view.width !== DEFAULT_VIEW.width) {
    qs.set("view", [view.cx, view.cy, view.width].map((x) => +x.toFixed(4)).join(","));
  }
  return query(qs);
}

function writeURL() {
  if (!current) return;
  history.replaceState(null, "", location.pathname + "?" + viewQuery(false));
}

let urlTimer = null;
function scheduleURL() {
  clearTimeout(urlTimer);
  urlTimer = setTimeout(writeURL, 300);
}

function toast(text) {
  const m = $("message");
  m.textContent = text;
  m.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { m.hidden = true; }, 2200);
}

async function route() {
  const qs = new URLSearchParams(location.search);
  if (qs.has("_local")) {
    if (localEntry) return showDetail(localEntry, qs);
    toast("Local files aren't kept after a reload. Open the file again.");
  }
  try {
    await loadCollection(qs);
  } catch (err) {
    collection = null;
    $("detail").hidden = true;
    $("gallery").hidden = false;
    $("coll-title").textContent = "Couldn't load this collection";
    $("coll-author").textContent = "";
    $("coll-desc").textContent = err.message;
    $("grid").replaceChildren();
    setCrumb();
    return;
  }
  const t = qs.get("t");
  const entry = t && collection.entries.find((e) => e.id === t);
  if (entry) showDetail(entry, qs);
  else {
    if (t) toast(`No flextile called "${t}" in this collection`);
    showGallery();
  }
}

window.addEventListener("popstate", route);

// ---------------------------------------------------------------------------
// Local files, for developing a flextile before it is in a repo
// ---------------------------------------------------------------------------

async function openLocal(file) {
  const source = await file.text();
  localEntry = { id: "_local", title: file.name.replace(/\.m?js$/, ""), source };
  modules.delete("_local");
  const qs = baseQuery();
  qs.set("_local", "1");
  history.pushState(null, "", location.pathname + "?" + query(qs));
  showDetail(localEntry, null);
}

$("open-file").addEventListener("click", () => $("file-input").click());
$("file-input").addEventListener("change", (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (f) openLocal(f);
});
document.addEventListener("dragover", (e) => { e.preventDefault(); });
document.addEventListener("drop", (e) => {
  e.preventDefault();
  const f = [...(e.dataTransfer?.files || [])].find((f) => /\.m?js$/.test(f.name));
  if (f) openLocal(f);
});

route();
