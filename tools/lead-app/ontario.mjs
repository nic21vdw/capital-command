import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
export const SOURCE_FILES = { builds: join(HERE, "sources/ontario-builds.json"), io: join(HERE, "sources/io-market-update.json") };

const TRADE_ONLY = /\b(boiler|chiller|generator|emergency power|power system|sewer|linear accelerator|pet-?ct|scanner|air conditioning|roof replacement|hirf grant|elevator)\b/i;
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((v) => v.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((v) => v.trim())) rows.push(row);
  const [head, ...body] = rows;
  if (!head) return [];
  return body.map((values) => Object.fromEntries(head.map((key, i) => [key.trim(), (values[i] ?? "").trim()])));
}

function field(row, patterns) {
  const keys = Object.keys(row);
  for (const pattern of patterns) {
    const key = keys.find((k) => pattern.test(k.toLowerCase().replace(/[^a-z]/g, "")));
    if (key && String(row[key] ?? "").trim()) return String(row[key]).trim();
  }
  return "";
}

export function buildsRow(row) {
  const budget = Number(String(field(row, [/^estimatedtotalbudget/, /^estimatedbudget/, /budget/])).replace(/[^0-9.]/g, "")) || 0;
  return {
    category: field(row, [/^category$/]),
    project: field(row, [/^project$/, /^projectname$/]),
    status: field(row, [/^status$/]),
    target: field(row, [/^targetcompletiondate$/, /^targetcompletion/]),
    community: field(row, [/^community$/, /^municipality$/]),
    area: field(row, [/^area$/]),
    budget,
    latitude: field(row, [/^latitude$/]),
    longitude: field(row, [/^longitude$/]),
    summary: field(row, [/^summary$/, /^description$/]),
    website: field(row, [/^website$/])
  };
}

export function money(n) {
  if (!n) return "";
  return n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : `$${Math.round(n / 1e3)}K`;
}

function yearOf(text) {
  const m = String(text).match(/(20\d\d)/);
  return m ? Number(m[1]) : null;
}

export function windowStart(text) {
  const m = String(text).match(/([A-Z][a-z]{2})[a-z]*(?:\s*-\s*[A-Z][a-z]{2}[a-z]*)?\s+(20\d\d)/);
  if (!m || !(m[1].toLowerCase() in MONTHS)) return null;
  return new Date(Date.UTC(Number(m[2]), MONTHS[m[1].toLowerCase()], 1)).toISOString().slice(0, 10);
}

function ownerOf(category, project) {
  const split = project.split(/\s+-\s+/);
  if (category === "Health care" && split.length > 1) return split[0];
  if (category === "Education") return /catholique|catholic/i.test(project) ? "Catholic school board" : /école|ecole/i.test(project) ? "French-language school board" : "School board";
  return "";
}

function kindOf(category, title) {
  if (category === "Education") return "School";
  if (/correction|detention|\bopp\b|police|courthouse/i.test(title)) return "Justice";
  if (category === "Health care" || category === "Health") return "Hospital";
  return "Public building";
}

const slug = (text) => text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

const COORDS = {
  ajax: [43.851, -79.02], barrie: [44.389, -79.69], belleville: [44.163, -77.383], bowmanville: [43.912, -78.688], brampton: [43.731, -79.762],
  "bradford west gwillimbury": [44.114, -79.567], brockville: [44.59, -75.684], burlington: [43.325, -79.8], caledon: [43.866, -79.858],
  "carleton place": [45.14, -76.141], "central elgin": [42.77, -81.1], "chatham kent": [42.404, -82.191], clarington: [43.935, -78.608],
  collingwood: [44.5, -80.217], cornwall: [45.021, -74.73], dryden: [49.783, -92.837], "dufferin county": [43.92, -80.094], durham: [43.897, -78.866],
  "east gwillimbury": [44.1, -79.44], "elizabethtown kitley": [44.65, -75.75], "greater sudbury": [46.492, -80.993], guelph: [43.545, -80.248],
  "guelph eramosa": [43.63, -80.22], hamilton: [43.256, -79.869], "kawartha lakes": [44.35, -78.74], kemptville: [45.016, -75.646], kingston: [44.231, -76.486],
  "kirkland lake": [48.153, -80.032], kitchener: [43.452, -80.493], london: [42.984, -81.246], milton: [43.518, -79.877], mississauga: [43.589, -79.644],
  muskoka: [45.042, -79.31], napanee: [44.248, -76.95], newmarket: [44.056, -79.461], oakville: [43.467, -79.687], orillia: [44.608, -79.42],
  oshawa: [43.897, -78.866], ottawa: [45.421, -75.697], "st thomas": [42.778, -81.175], toronto: [43.653, -79.383], uxbridge: [44.109, -79.12],
  windsor: [42.317, -83.036], cambridge: [43.36, -80.315], bracebridge: [45.042, -79.31], huntsville: [45.326, -79.218]
};
const key = (text) => String(text).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\./g, "").replace(/[^a-z]+/g, " ").trim();
export function coordsOf(place) {
  const k = key(place);
  if (COORDS[k]) return COORDS[k];
  const first = key(String(place).split(",")[0]);
  return COORDS[first] ?? null;
}
export function kmBetween(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad, dLon = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}
export function band(text) {
  const values = [...String(text ?? "").matchAll(/\$\s?(\d+(?:\.\d+)?)\s*([KMB])/gi)].map((m) => Number(m[1]) * { k: 1e3, m: 1e6, b: 1e9 }[m[2].toLowerCase()]);
  if (!values.length) return null;
  return { min: /under/i.test(text) ? 0 : Math.min(...values), max: Math.max(...values) };
}

const MAJOR = /redevelopment|campus|tower|(?:^|\s)new hospital|centre of excellence/i;

export function ontarioPipeline(role, sources, { now = new Date().toISOString(), region = "", radiusKm = 0, jobBand = "" } = {}) {
  const today = now.slice(0, 10);
  const year = Number(today.slice(0, 4));
  const base = region ? coordsOf(region) : null;
  const firm = role === "gc" ? band(jobBand) : null;
  const tooBig = (min) => firm && min > firm.max * 3;
  const out = [];
  const builds = sources.builds;
  for (const raw of builds?.rows ?? []) {
    const r = raw.project ? raw : buildsRow(raw);
    if (!r.project || !/planning/i.test(r.status) || TRADE_ONLY.test(`${r.project} ${r.summary}`) || /subproject of/i.test(r.project)) continue;
    const done = yearOf(r.target);
    const early = !done || done - year >= 5;
    const health = r.category === "Health care";
    const school = r.category === "Education";
    let why;
    if (role === "architect") {
      if (!early) continue;
      why = done ? "In planning with years to go, so the design team may not be chosen yet. Get known to the owner now." : "In planning with no completion date yet, so the design team may not be chosen. Get known to the owner now.";
    } else {
      if (tooBig(r.budget)) continue;
      if (health && MAJOR.test(r.project) && (!firm || firm.max < 1e8)) continue;
      why = school
        ? "School boards usually tender school builds and additions as stipulated-price contracts to prequalified general contractors. Get prequalified with the board before the tender."
        : "Hospitals usually tender renovations this size themselves. Ask the facilities team how to get prequalified.";
    }
    out.push({
      id: "ob-" + slug(r.project), kind: kindOf(r.category, r.project),
      title: health && r.project.includes(" - ") && r.project.split(/\s+-\s+/).slice(1).join(" - ").split(/\s+/).length >= 4 ? r.project.split(/\s+-\s+/).slice(1).join(" - ") : r.project,
      owner: ownerOf(r.category, r.project),
      place: [r.community, r.area && r.area !== r.community ? r.area : ""].filter(Boolean).join(", "),
      at: Number(r.latitude) && Number(r.longitude) ? [Number(r.latitude), Number(r.longitude)] : coordsOf(r.community),
      stage: `Planning${r.target ? `, completion ${/determined/i.test(r.target) ? "not set" : r.target}` : ""}`,
      budget: money(r.budget), summary: r.summary, why,
      source: builds.source, sourceUrl: builds.url, snapshot: builds.snapshot,
      rank: (r.budget || 2e7) * (school && role === "gc" ? 1.3 : 1) * (MAJOR.test(r.project) ? 2 : 1)
    });
  }
  const io = sources.io;
  const asOf = io?.snapshot ? ` (IO plan, ${new Date(io.snapshot + "-01T12:00:00Z").toLocaleString("en-CA", { month: "long", year: "numeric", timeZone: "UTC" })})` : "";
  for (const r of io?.rows ?? []) {
    const cost = band(r.cost);
    const stipulated = /dbb|ccdc/i.test(r.model);
    let why;
    let rank;
    if (r.phase === "Planning") {
      if (role !== "architect") continue;
      why = "In Infrastructure Ontario planning, with no delivery model yet. Designers who know the owner early are first in line.";
      rank = 9e8;
    } else if (r.phase === "Pre-procurement") {
      if (role === "architect") {
        if (stipulated || !r.model || /tbd/i.test(r.model)) continue;
        why = "Design teams join the bidding consortia. Reach the likely bidders before the RFQ.";
      } else {
        if (!(stipulated || /^db$|cmar/i.test(r.model)) || (cost && tooBig(cost.min))) continue;
        why = "Line up your team and references before the RFQ.";
      }
      rank = 1e9;
      const rfq = windowStart(r.rfq);
      if (rfq && rfq < today) why += " The planned RFQ date has passed, so check whether it is already out.";
    } else if (r.phase === "Active") {
      if (role !== "gc" || !cost || cost.min > 0 || (firm && cost.max > firm.max * 10)) continue;
      why = "The builder shortlist is already set. Builders pricing it now need trade partners: contact them.";
      rank = 4e8;
    } else continue;
    out.push({
      id: "io-" + slug(r.project), kind: kindOf(r.sector, r.project), title: r.project, owner: "Infrastructure Ontario",
      place: r.location || "Ontario", at: coordsOf(r.location || ""),
      stage: (r.phase === "Planning" ? "Planning" : [r.phase, r.model, r.rfq && `RFQ ${r.rfq}`, r.rfp && `RFP ${r.rfp}`].filter(Boolean).join(", ")) + asOf,
      budget: r.cost && r.cost !== "TBD" ? r.cost : "", summary: "", why,
      source: io.source, sourceUrl: io.url, snapshot: io.snapshot, rank
    });
  }
  const placed = out
    .map((item) => ({ ...item, km: base && item.at ? kmBetween(base, item.at) : null }))
    .filter((item) => !(radiusKm && item.km != null && item.km > radiusKm));
  const nearCut = radiusKm ? Math.min(80, radiusKm / 2) : 80;
  const near = placed.filter((item) => item.km != null && item.km <= nearCut).sort((a, b) => a.km - b.km || b.rank - a.rank);
  const groups = new Map();
  for (const item of placed.filter((i) => !near.includes(i)).sort((a, b) => b.rank - a.rank)) {
    const g = `${item.id.slice(0, 2)}-${item.kind}`;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(item);
  }
  const mixed = [...near];
  const queues = [...groups.values()];
  while (queues.some((q) => q.length)) for (const q of queues) if (q.length) mixed.push(q.shift());
  return mixed.map(({ rank, at, km, ...item }) => item);
}

export async function loadSources(files = SOURCE_FILES) {
  const [builds, io] = await Promise.all([readFile(files.builds, "utf8"), readFile(files.io, "utf8")]);
  return { builds: JSON.parse(builds), io: JSON.parse(io) };
}

export async function refreshBuilds(fetchImpl = fetch, files = SOURCE_FILES) {
  const current = JSON.parse(await readFile(files.builds, "utf8"));
  const rows = [];
  for (const [name, url] of Object.entries(current.files)) {
    const res = await fetchImpl(url);
    if (!res.ok) throw new Error(`${name}: HTTP ${res.status} from ${url}`);
    rows.push(...parseCsv(await res.text()).map(buildsRow).filter((r) => r.project));
  }
  if (!rows.length) throw new Error("No rows read; the snapshot was kept.");
  await writeFile(files.builds, JSON.stringify({ ...current, snapshot: new Date().toISOString().slice(0, 10), note: "Full refresh from the CSV files.", rows }, null, 1));
  return rows.length;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--refresh")) {
    console.log(`Ontario Builds refreshed: ${await refreshBuilds()} rows`);
  } else {
    const role = process.argv.includes("--architect") ? "architect" : "gc";
    const list = ontarioPipeline(role, await loadSources());
    for (const item of list) console.log(`${item.kind.padEnd(9)} ${item.title} | ${item.place} | ${item.stage} | ${item.budget}`);
    console.log(`${list.length} ${role} items`);
  }
}
