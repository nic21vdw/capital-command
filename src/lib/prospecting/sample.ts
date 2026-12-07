import { readFile, stat } from "node:fs/promises";
import { parseCsv } from "@/lib/prospecting/csv";
import { MAX_SAMPLE_ITEMS, type DiscoveryStore, type LeadSample, type Prospect, type SampleItem, type SampleKind } from "@/lib/prospecting/model";
import { dataPath } from "@/lib/paths";
import { atomicWriteFile } from "@/lib/storage/atomic-json";

export { promisesSample, samplePromptLine, sampleProblem, sampleText } from "@/lib/prospecting/sample-shared";

/**
 * The free lead sample the DM promises (offer: "free sample, paid supply"). Built per lead from
 * public records only: open federal tenders from the CanadaBuys open data file (Open Government
 * Licence - Canada, refreshed every morning) and the tender, permit and announcement signals you
 * have already recorded on other leads in the same area. Nothing is scraped and nothing is sent.
 */

export const CANADABUYS_OPEN_TENDERS_URL = "https://canadabuys.canada.ca/opendata/pub/openTenderNotice-ouvertAvisAppelOffres.csv";
/** CanadaBuys answers 403 to Node's default User-Agent ("node"), measured 2026-12-03; any other agent gets the file. */
export const OPEN_DATA_USER_AGENT = "Mozilla/5.0 (compatible; CoLateral-LeadFinder/1.0)";
const CACHE_FILE = ["prospecting", "canadabuys-open-tenders.csv"];
const CACHE_HOURS = 12;
const MAX_BYTES = 80 * 1024 * 1024;
const MAX_TENDERS = 7;
const POOL_DAYS = 90;

export type Tender = {
  title: string;
  reference: string;
  publishedAt: string;
  closesAt: string;
  status: string;
  regions: string;
  categories: string;
  topic: string;
  buyer: string;
  url: string;
};

export type Area = { label: string; province: string; ncr: boolean };

const PROVINCES: [string, string[]][] = [
  ["Ontario", ["ontario", "on"]],
  ["Quebec", ["quebec", "québec", "qc"]],
  ["British Columbia", ["british columbia", "bc"]],
  ["Alberta", ["alberta", "ab"]],
  ["Manitoba", ["manitoba", "mb"]],
  ["Saskatchewan", ["saskatchewan", "sk"]],
  ["Nova Scotia", ["nova scotia", "ns"]],
  ["New Brunswick", ["new brunswick", "nb"]],
  ["Newfoundland and Labrador", ["newfoundland", "labrador", "nl"]],
  ["Prince Edward Island", ["prince edward island", "pei", "pe"]],
  ["Yukon", ["yukon", "yt"]],
  ["Northwest Territories", ["northwest territories", "nt"]],
  ["Nunavut", ["nunavut", "nu"]]
];

const CITIES: Record<string, string> = {
  london: "Ontario", toronto: "Ontario", ottawa: "Ontario", hamilton: "Ontario", kitchener: "Ontario", waterloo: "Ontario", cambridge: "Ontario", guelph: "Ontario", windsor: "Ontario", sarnia: "Ontario", mississauga: "Ontario", brampton: "Ontario", oakville: "Ontario", burlington: "Ontario", markham: "Ontario", vaughan: "Ontario", barrie: "Ontario", kingston: "Ontario", "st. catharines": "Ontario", niagara: "Ontario", oshawa: "Ontario", sudbury: "Ontario", "thunder bay": "Ontario", woodstock: "Ontario", stratford: "Ontario", "st. thomas": "Ontario", brantford: "Ontario", peterborough: "Ontario",
  montreal: "Quebec", "montréal": "Quebec", gatineau: "Quebec", "quebec city": "Quebec",
  vancouver: "British Columbia", victoria: "British Columbia", surrey: "British Columbia", kelowna: "British Columbia",
  calgary: "Alberta", edmonton: "Alberta", winnipeg: "Manitoba", regina: "Saskatchewan", saskatoon: "Saskatchewan", halifax: "Nova Scotia", moncton: "New Brunswick", fredericton: "New Brunswick", "st. john's": "Newfoundland and Labrador", charlottetown: "Prince Edward Island"
};

export function areaFor(location: string): Area | null {
  const label = location.trim();
  const lower = ` ${label.toLowerCase().replace(/[(),]/g, " ").replace(/\s+/g, " ")} `;
  if (!label) return null;
  for (const [province, names] of PROVINCES) {
    if (names.some((name) => lower.includes(` ${name} `))) return { label, province, ncr: /\bottawa\b|\bgatineau\b/.test(lower) };
  }
  for (const [city, province] of Object.entries(CITIES)) {
    if (lower.includes(` ${city} `)) return { label, province, ncr: city === "ottawa" || city === "gatineau" };
  }
  return null;
}

function column(header: string[], key: string, english: boolean): number {
  const wanted = key.toLowerCase();
  return header.findIndex((name) => {
    const value = name.trim().toLowerCase();
    return value.startsWith(`${wanted}-`) && (!english || value.endsWith("-eng"));
  });
}

/** Columns are found by their English key (the part before the first hyphen), as the CanadaBuys data dictionary names them. */
export function parseCanadaBuys(csv: string): Tender[] {
  const [header, ...rows] = parseCsv(csv);
  if (!header) return [];
  const at = {
    title: column(header, "title", true),
    reference: column(header, "referenceNumber", false),
    solicitation: column(header, "solicitationNumber", false),
    publishedAt: column(header, "publicationDate", false),
    closesAt: column(header, "tenderClosingDate", false),
    status: column(header, "tenderStatus", true),
    regions: column(header, "regionsOfOpportunity", true),
    delivery: column(header, "regionsOfDelivery", true),
    category: column(header, "procurementCategory", false),
    unspsc: column(header, "unspscDescription", true),
    gsin: column(header, "gsinDescription", true),
    buyer: column(header, "contractingEntityName", true),
    url: column(header, "noticeURL", true)
  };
  if (at.title < 0 || at.closesAt < 0) throw new Error("The CanadaBuys file no longer has the title and closing date columns this reader expects.");
  const cell = (row: string[], index: number) => (index >= 0 ? (row[index] ?? "").trim() : "");
  return rows.map((row) => ({
    title: cell(row, at.title),
    reference: cell(row, at.solicitation) || cell(row, at.reference),
    publishedAt: cell(row, at.publishedAt).slice(0, 10),
    closesAt: cell(row, at.closesAt).slice(0, 16),
    status: cell(row, at.status),
    regions: [cell(row, at.regions), cell(row, at.delivery)].filter(Boolean).join(" | "),
    categories: cell(row, at.category),
    topic: [cell(row, at.unspsc), cell(row, at.gsin)].filter(Boolean).join(" | "),
    buyer: cell(row, at.buyer),
    url: cell(row, at.url)
  })).filter((tender) => tender.title);
}

const BUILDING_WORDS = /architect|design consult|building|construct|renovat|retrofit|rehabilitat|repair|restor|roof|facilit|real property|interior fit|fit-up|fit up|mechanical|electrical|hvac|envelope|masonry|demoli|site work|paving|landscap|accessib/i;

export function isBuildingWork(tender: Tender): boolean {
  if (/\bCNST\b/.test(tender.categories)) return true;
  const goodsOnly = /\bGD\b/.test(tender.categories) && !/\bSRV/.test(tender.categories);
  return !goodsOnly && BUILDING_WORDS.test(`${tender.title} ${tender.topic}`);
}

/** 2 = in the lead's own province (or the National Capital Region for Ottawa and Gatineau), 1 = Canada-wide, 0 = elsewhere. */
export function areaRank(regions: string, area: Area): number {
  const lower = regions.toLowerCase();
  if (lower.includes(area.province.toLowerCase())) return 2;
  if (area.ncr && lower.includes("national capital region")) return 2;
  if (/(^|[\s|,])canada($|[\s|,])/.test(lower) || lower.includes("all regions")) return 1;
  return 0;
}

export function pickTenders(tenders: readonly Tender[], area: Area, today: string, limit = MAX_TENDERS): SampleItem[] {
  return tenders
    .filter((tender) => !tender.status || /open/i.test(tender.status))
    .filter((tender) => tender.closesAt.slice(0, 10) >= today)
    .filter(isBuildingWork)
    .map((tender) => ({ tender, rank: areaRank(tender.regions, area) }))
    .filter((entry) => entry.rank > 0)
    .sort((a, b) => b.rank - a.rank || a.tender.closesAt.localeCompare(b.tender.closesAt))
    .slice(0, limit)
    .map(({ tender }) => ({
      kind: "tender" as const,
      title: tender.title,
      buyer: tender.buyer,
      area: tender.regions,
      publishedAt: tender.publishedAt,
      closesAt: tender.closesAt,
      url: tender.url,
      reference: tender.reference,
      source: "CanadaBuys open tenders"
    }));
}

const SIGNAL_KIND: Record<string, SampleKind> = { "tender-or-rfp": "tender", "permit-filing": "permit", "project-announcement": "announcement" };

function daysBetween(from: string, to: string): number {
  return (Date.parse(to.slice(0, 10)) - Date.parse(from.slice(0, 10))) / 86_400_000;
}

/** Tender, permit and announcement signals recorded on OTHER firms in the same province: public records you already found, reused as leads for this firm. */
export function pooledItems(store: DiscoveryStore, prospect: Prospect, area: Area, today: string, limit: number): SampleItem[] {
  const company = prospect.facts.company.trim().toLowerCase();
  const seen = new Set<string>();
  const items: SampleItem[] = [];
  for (const other of store.prospects) {
    if (other.id === prospect.id) continue;
    if (company && other.facts.company.trim().toLowerCase() === company) continue;
    const otherArea = areaFor(other.facts.location);
    if (!otherArea || otherArea.province !== area.province) continue;
    for (const signal of other.signals) {
      const kind = SIGNAL_KIND[signal.type];
      const note = signal.note.trim();
      if (!kind || !note) continue;
      if (signal.at && daysBetween(signal.at, today) > POOL_DAYS) continue;
      const key = note.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ kind, title: note, buyer: "", area: other.facts.location, publishedAt: signal.at.slice(0, 10), closesAt: "", url: signal.url ?? "", reference: "", source: "Your recorded signals" });
    }
  }
  return items.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).slice(0, limit);
}

export type SampleDeps = { loadTenders?: () => Promise<Tender[]> };

export async function buildLeadSample(prospect: Prospect, store: DiscoveryStore, now: string, deps: SampleDeps = {}): Promise<LeadSample> {
  const today = now.slice(0, 10);
  const area = areaFor(prospect.facts.location);
  if (!area) {
    return { area: prospect.facts.location, builtAt: now, items: [], sources: [{ name: "Area", count: 0, note: "Add this lead's city and province (for example London, Ontario) so the sample can be built for their area." }] };
  }
  const sources: LeadSample["sources"] = [];
  let tenders: SampleItem[] = [];
  try {
    tenders = pickTenders(await (deps.loadTenders ?? loadCanadaBuysTenders)(), area, today);
    sources.push({ name: "CanadaBuys open tenders", count: tenders.length, note: tenders.length ? undefined : `No open building tenders for ${area.province} right now.` });
  } catch (error) {
    sources.push({ name: "CanadaBuys open tenders", count: 0, note: `Could not read the file: ${error instanceof Error ? error.message : String(error)}` });
  }
  const pooled = pooledItems(store, prospect, area, today, MAX_SAMPLE_ITEMS - tenders.length);
  sources.push({ name: "Your recorded signals", count: pooled.length, note: pooled.length ? undefined : "Record permit filings and project announcements on leads in this area and they show up here." });
  return { area: `${area.label} (${area.province})`, builtAt: now, items: [...tenders, ...pooled], sources };
}

let memo: { mtimeMs: number; tenders: Tender[] } | null = null;

/** Reads the open tenders file, refreshed from CanadaBuys when the local copy is over 12 hours old. A failed refresh falls back to the old copy. */
export async function loadCanadaBuysTenders(fetchImpl: typeof fetch = fetch): Promise<Tender[]> {
  const file = dataPath(...CACHE_FILE);
  const info = await stat(file).catch(() => null);
  const fresh = info && Date.now() - info.mtimeMs < CACHE_HOURS * 3_600_000;
  if (!fresh) {
    try {
      const response = await fetchImpl(CANADABUYS_OPEN_TENDERS_URL, { headers: { "user-agent": OPEN_DATA_USER_AGENT }, signal: AbortSignal.timeout(90_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const length = Number(response.headers.get("content-length") ?? 0);
      if (length > MAX_BYTES) throw new Error("file larger than expected");
      const body = await response.text();
      if (body.length > MAX_BYTES) throw new Error("file larger than expected");
      parseCanadaBuys(body);
      await atomicWriteFile(file, body);
    } catch (error) {
      if (!info) throw error;
    }
  }
  const current = await stat(file);
  if (memo && memo.mtimeMs === current.mtimeMs) return memo.tenders;
  const tenders = parseCanadaBuys(await readFile(file, "utf8"));
  memo = { mtimeMs: current.mtimeMs, tenders };
  return tenders;
}
