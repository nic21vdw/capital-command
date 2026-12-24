import path from "node:path";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { config } from "dotenv";
import { atomicWriteJson } from "@/lib/storage/atomic-json";
import { dataPath } from "@/lib/paths";
import { loadCanadaBuysTenders, OPEN_DATA_USER_AGENT, type Tender } from "@/lib/prospecting/sample";
import { fetchSiteText } from "@/lib/prospecting/learn";
import { firmsFromAwards, parseAwards, type Award, type Firm } from "@/lib/lead-finder/awards";
import { bigFirms, buildLead, MAX_AWARD_BYTES, pickAwardResources, siteOrder, type CkanResource, type Lead, type SiteFind } from "@/lib/lead-finder/build";
import { siteNamesFirm, websiteGuesses } from "@/lib/lead-finder/site";
import { planningSignals, probePlanning } from "@/lib/lead-finder/planning";
import { torontoPermits, TORONTO_CKAN, TORONTO_LICENCE, TORONTO_PERMITS_PACKAGE } from "@/lib/lead-finder/permits";
import type { Permit } from "@/lib/lead-finder/sample";

config({ path: path.join(process.cwd(), ".env"), quiet: true });

const OPEN_CANADA = "https://open.canada.ca/data/api/action";
const AWARD_PACKAGES = [
  { id: "a1acb126-9ce8-40a9-b889-5da2b1dd20cb", label: "CanadaBuys award notices" },
  { id: "4fe645a1-ffcd-40c1-9385-2c771be956a4", label: "CanadaBuys contract history" }
];
const CACHE_DAYS = 7;

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

type Note = { source: string; ok: boolean; detail: string };
const notes: Note[] = [];
const log = (message: string) => console.log(`[lead-finder] ${message}`);

async function json<T>(url: string): Promise<T> {
  const response = await fetch(url, { headers: { "user-agent": OPEN_DATA_USER_AGENT }, signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
  return (await response.json()) as T;
}

async function cachedDownload(url: string, file: string): Promise<{ body: string; stale: string }> {
  const info = await stat(file).catch(() => null);
  if (info && Date.now() - info.mtimeMs < CACHE_DAYS * 86_400_000) return { body: await readFile(file, "utf8"), stale: "" };
  try {
    const response = await fetch(url, { headers: { "user-agent": OPEN_DATA_USER_AGENT }, signal: AbortSignal.timeout(600_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (Number(response.headers.get("content-length") ?? 0) > MAX_AWARD_BYTES) throw new Error("file larger than 300 MB");
    const body = await response.text();
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, body, "utf8");
    return { body, stale: "" };
  } catch (error) {
    if (info) return { body: await readFile(file, "utf8"), stale: `; refresh failed (${error instanceof Error ? error.message : String(error)}), using the copy from ${info.mtime.toISOString().slice(0, 10)}` };
    throw error;
  }
}

async function loadAwards(year: number): Promise<Award[]> {
  const local = process.argv.filter((_, index) => process.argv[index - 1] === "--award-file");
  const all: Award[] = [];
  for (const file of local) {
    const awards = parseAwards(await readFile(file, "utf8"), path.basename(file));
    notes.push({ source: `Award file ${path.basename(file)}`, ok: true, detail: `${awards.length} rows` });
    all.push(...awards);
  }
  if (local.length) return all;
  for (const pkg of AWARD_PACKAGES) {
    try {
      const meta = await json<{ result: { resources: CkanResource[]; license_title?: string } }>(`${OPEN_CANADA}/package_show?id=${pkg.id}`);
      const picked = pickAwardResources(meta.result.resources, year);
      log(`${pkg.label}: ${meta.result.resources.length} resources, licence "${meta.result.license_title ?? "?"}", reading ${picked.map((resource) => resource.name || resource.url).join(" | ")}`);
      for (const resource of picked) {
        if (!resource.url) continue;
        const file = dataPath("lead-finder", "cache", `${pkg.id.slice(0, 8)}-${path.basename(new URL(resource.url).pathname)}`);
        try {
          const { body: csv, stale } = await cachedDownload(resource.url, file);
          const firstLine = csv.slice(0, csv.indexOf("\n"));
          const awards = parseAwards(csv, pkg.label);
          log(`  ${resource.name || resource.url}: ${awards.length} rows. Header: ${firstLine.slice(0, 600)}`);
          notes.push({ source: `${pkg.label}: ${resource.name || resource.url}`, ok: !stale, detail: `${awards.length} rows; licence ${meta.result.license_title ?? "not stated"}${stale}` });
          all.push(...awards);
        } catch (error) {
          notes.push({ source: `${pkg.label}: ${resource.name || resource.url}`, ok: false, detail: error instanceof Error ? error.message : String(error) });
        }
      }
    } catch (error) {
      notes.push({ source: pkg.label, ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  }
  return all;
}

async function loadTorontoPermits(since: string): Promise<Permit[]> {
  try {
    const meta = await json<{ result: { resources: CkanResource[]; license_title?: string; license_url?: string } }>(`${TORONTO_CKAN}/package_show?id=${TORONTO_PERMITS_PACKAGE}`);
    const licence = `${meta.result.license_title ?? "not stated"} ${meta.result.license_url ?? ""}`.trim();
    const resource = meta.result.resources.find((item) => item.datastore_active);
    if (!resource?.id) throw new Error("no datastore resource");
    const rows: Record<string, unknown>[] = [];
    for (let offset = 0; offset < 400_000; offset += 32_000) {
      const page = await json<{ result: { records: Record<string, unknown>[] } }>(`${TORONTO_CKAN}/datastore_search?resource_id=${resource.id}&limit=32000&offset=${offset}`);
      rows.push(...page.result.records);
      if (page.result.records.length < 32_000) break;
    }
    const permits = torontoPermits(rows, since);
    log(`Toronto permits: ${rows.length} rows, ${permits.length} kept. Licence "${licence}" (Open Government Licence - Toronto: ${TORONTO_LICENCE}). Fields: ${Object.keys(rows[0] ?? {}).join(", ")}`);
    notes.push({ source: "City of Toronto building permits", ok: true, detail: `${permits.length} of ${rows.length} kept; licence ${licence}` });
    return permits;
  } catch (error) {
    notes.push({ source: "City of Toronto building permits", ok: false, detail: error instanceof Error ? error.message : String(error) });
    return [];
  }
}

async function probePlanningPortal(since: string): Promise<void> {
  const found = await json<{ result: { results: { name: string; title: string }[] } }>(`${TORONTO_CKAN}/package_search?q=development+applications&rows=10`);
  log(`UNVERIFIED planning probe. Packages matching "development applications": ${found.result.results.map((item) => `${item.name} (${item.title})`).join(" | ") || "none"}`);
  for (const item of found.result.results.slice(0, 3)) {
    const meta = await json<{ result: { resources: CkanResource[]; license_title?: string } }>(`${TORONTO_CKAN}/package_show?id=${item.name}`);
    const resource = meta.result.resources.find((entry) => entry.datastore_active);
    if (!resource?.id) {
      log(`  ${item.name}: no datastore resource, licence "${meta.result.license_title ?? "?"}"`);
      continue;
    }
    const page = await json<{ result: { records: Record<string, unknown>[] } }>(`${TORONTO_CKAN}/datastore_search?resource_id=${resource.id}&limit=200`);
    const probe = probePlanning(page.result.records);
    const kept = planningSignals(page.result.records, item.title, "", since).length;
    log(`  ${item.name}: licence "${meta.result.license_title ?? "?"}", ${probe.fields.length} fields (${probe.fields.join(", ")}), names applicant: ${probe.namesApplicant}, names agent: ${probe.namesAgent}, ${kept} of ${probe.rows} sampled rows since ${since}`);
  }
}

async function readOverrides(): Promise<Record<string, string>> {
  try {
    return JSON.parse(await readFile(dataPath("lead-finder", "websites.json"), "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
}

async function findSite(firm: Firm, overrides: Record<string, string>): Promise<SiteFind | null> {
  const override = overrides[firm.id] ?? overrides[firm.name];
  if (override) {
    try {
      return { site: await fetchSiteText(override), source: "override" };
    } catch {
      return null;
    }
  }
  for (const guess of websiteGuesses(firm.name)) {
    try {
      const site = await fetchSiteText(guess);
      if (siteNamesFirm(site, firm.name)) return { site, source: "guessed" };
    } catch {
      continue;
    }
  }
  return null;
}

async function pool<T>(items: readonly T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}

async function main() {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const months = Number(arg("months", "36"));
  const since = new Date(now.getTime() - months * 30.44 * 86_400_000).toISOString().slice(0, 10);
  const maxSites = Number(arg("max-sites", "120"));

  if (process.argv.includes("--probe-planning")) {
    await probePlanningPortal(since);
    return;
  }

  const awards = await loadAwards(now.getFullYear());
  const allFirms = firmsFromAwards(awards, since);
  const { kept: firms, dropped } = bigFirms(allFirms);
  log(`${awards.length} award rows, ${allFirms.length} Ontario architect and GC firms since ${since}, ${firms.length} over the size bar. Left out: ${JSON.stringify(dropped)}`);

  let tenders: Tender[] = [];
  try {
    tenders = await loadCanadaBuysTenders();
    notes.push({ source: "CanadaBuys open tenders", ok: true, detail: `${tenders.length} notices` });
  } catch (error) {
    notes.push({ source: "CanadaBuys open tenders", ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
  const permits = await loadTorontoPermits(since);

  const overrides = await readOverrides();
  const sites = new Map<string, SiteFind | null>();
  const toRead = siteOrder(firms).slice(0, maxSites);
  await pool(toRead, 4, async (firm) => {
    sites.set(firm.id, await findSite(firm, overrides));
  });
  log(`Websites: ${[...sites.values()].filter(Boolean).length} of ${toRead.length} found`);

  const leads: Lead[] = firms.map((firm) => buildLead(firm, tenders, permits, today, sites.get(firm.id) ?? null)).sort((a, b) => b.score - a.score);
  const out = {
    builtAt: now.toISOString(),
    scope: "Ontario-wide; architects and GCs; bigger-ticket firms by public award value; ranked by fit, not proximity or freshness",
    since,
    counts: { foundInAwards: allFirms.length, leftOutSmall: dropped, firms: firms.length, withSite: leads.filter((lead) => lead.teaser).length, enoughSample: leads.filter((lead) => lead.sample.enough).length, withPrincipalHint: leads.filter((lead) => lead.principals.length).length },
    sources: notes,
    leads
  };
  const file = dataPath("lead-finder", "leads.json");
  await mkdir(path.dirname(file), { recursive: true });
  await atomicWriteJson(file, out);
  for (const note of notes) log(`${note.ok ? "ok  " : "FAIL"} ${note.source}: ${note.detail}`);
  log(`Wrote ${file}: ${out.counts.firms} firms, ${out.counts.withSite} with a website teaser, ${out.counts.enoughSample} with 5+ sample items, ${out.counts.withPrincipalHint} with a principal named on their site`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
