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

export function ontarioPipeline(role, sources, { now = new Date().toISOString(), region = "" } = {}) {
  const today = now.slice(0, 10);
  const year = Number(today.slice(0, 4));
  const out = [];
  const builds = sources.builds;
  for (const raw of builds?.rows ?? []) {
    const r = raw.project ? raw : buildsRow(raw);
    if (!r.project || !/planning/i.test(r.status) || TRADE_ONLY.test(`${r.project} ${r.summary}`)) continue;
    const done = yearOf(r.target);
    const early = !done || done - year >= 3;
    const health = r.category === "Health care";
    if (role === "architect" && !early && r.budget && r.budget < 5e6) continue;
    out.push({
      id: "ob-" + slug(r.project),
      kind: kindOf(r.category, r.project),
      title: health && r.project.includes(" - ") ? r.project.split(/\s+-\s+/).slice(1).join(" - ") : r.project,
      owner: ownerOf(r.category, r.project),
      place: [r.community, r.area && r.area !== r.community ? r.area : ""].filter(Boolean).join(", "),
      stage: `Planning${r.target ? `, target ${/determined/i.test(r.target) ? "not set" : r.target}` : ""}`,
      budget: money(r.budget),
      summary: r.summary,
      why: role === "architect"
        ? (early ? "In planning with years to go, so the design team may not be chosen yet. Get known to the owner now." : "In planning. Ask the owner how the design consultant will be procured.")
        : (r.category === "Education" ? "School boards tender new schools to general contractors. Get on the board's bidders list before the tender." : "In planning. Watch the hospital's procurement page and register as a bidder."),
      source: builds.source, sourceUrl: builds.url, snapshot: builds.snapshot,
      rank: (r.budget || 2e7) * (early ? 1.2 : 1) * (r.category === "Education" && role === "gc" ? 1.3 : 1) * (/redevelopment|campus|new |tower|centre of/i.test(r.project) ? 2 : 1)
    });
  }
  const io = sources.io;
  for (const r of io?.rows ?? []) {
    const small = /under \$(100|200)m/i.test(r.cost);
    let why = "";
    let rank = 0;
    if (r.phase === "Planning") {
      if (role !== "architect") continue;
      why = "In Infrastructure Ontario planning, no delivery model yet. Designers who know the owner early are first in line.";
      rank = 9e8;
    } else if (r.phase === "Pre-procurement") {
      if (role === "gc" && !(small || /dbb|ccdc|^db$|cmar/i.test(r.model))) continue;
      why = role === "architect"
        ? (/dbb|ccdc/i.test(r.model) ? "Design-bid-build, so the owner hires the design team. Ask how and when consultants are being procured." : "Design teams join a bidding team. Reach the likely bidders before the RFQ.")
        : "Line up your team and references before the RFQ opens.";
      rank = 1e9 + (small ? 5e8 : 0);
      const rfq = windowStart(r.rfq);
      if (rfq && rfq < today) why += " The RFQ window may already be open: check the IO page.";
    } else if (r.phase === "Active") {
      if (role !== "gc" || !small) continue;
      why = `Shortlist already set (RFQ ${r.rfq}). Teams pricing it now need trade partners: contact the shortlisted builders.`;
      rank = 4e8;
    } else continue;
    out.push({
      id: "io-" + slug(r.project),
      kind: kindOf(r.sector, r.project),
      title: r.project,
      owner: "Infrastructure Ontario",
      place: r.location || "Ontario",
      stage: r.phase === "Planning" ? "Planning" : [r.phase, r.model, r.rfq && `RFQ ${r.rfq}`, r.rfp && `RFP ${r.rfp}`].filter(Boolean).join(", "),
      budget: r.cost && r.cost !== "TBD" ? r.cost : "",
      summary: "",
      why,
      source: io.source, sourceUrl: io.url, snapshot: io.snapshot, rank
    });
  }
  const local = region.toLowerCase();
  const sorted = out
    .map((item) => ({ ...item, rank: item.rank * (local && item.place.toLowerCase().includes(local) ? 100 : 1) }))
    .sort((a, b) => b.rank - a.rank);
  const near = sorted.filter((item) => local && item.place.toLowerCase().includes(local));
  const groups = new Map();
  for (const item of sorted.filter((i) => !near.includes(i))) {
    const key = `${item.id.slice(0, 2)}-${item.kind}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const mixed = [...near];
  const queues = [...groups.values()];
  while (queues.some((q) => q.length)) for (const q of queues) if (q.length) mixed.push(q.shift());
  return mixed.map(({ rank, ...item }) => item);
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
