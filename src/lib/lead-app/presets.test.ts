import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildClientCopy, OPERATOR_TRACE, OWNER_ONLY_PATTERN, RECIPIENT_FIELDS, type ClientProfile } from "../../../tools/lead-app/build-client-copy.mjs";
import { buildPrompt, classifySynthetic, MASTER_PROMPTS, SHARED_RULES, SYNTHETIC_CHECKED_AT, validateMatches } from "../../../tools/lead-app/presets.mjs";

const template = readFileSync(path.join(process.cwd(), "tools", "lead-app", "lead-magnet.html"), "utf8");
const byName = <T extends { opportunity: string }>(list: T[], word: string): T | undefined => list.find((m) => m.opportunity.includes(word));

describe("research presets on the synthetic set", () => {
  const architect = classifySynthetic("architect");
  const gc = classifySynthetic("gc");

  it("puts the funded school retrofit with no designer on the Architect Early Watchlist", () => {
    const riverside = byName(architect.matches, "Riverside");
    expect(riverside?.lane).toBe("watch");
    expect(riverside?.funded).toBe("funded");
    expect(architect.matches.filter((m) => m.lane === "now")).toEqual([]);
    expect(byName(architect.excluded, "Lakeview")?.reason).toMatch(/appointed architect/);
  });

  it("puts the open whole-building tender with a site visit pending on GC Bid Now", () => {
    const lakeview = byName(gc.matches, "Lakeview");
    expect(lakeview?.lane).toBe("now");
    expect(lakeview?.gate).toMatchObject({ name: "Mandatory site visit", status: "pending" });
    expect(String(lakeview?.gate.evidence)).toContain("register by Dec 8, 4:00 p.m.");
  });

  it("excludes the GC lead whose mandatory site visit was missed", () => {
    expect(byName(gc.matches, "Northgate")).toBeUndefined();
    expect(byName(gc.excluded, "Northgate")?.reason).toMatch(/Missed the mandatory site visit.*hard stop/);
    expect(byName(gc.excluded, "roof")?.reason).toMatch(/Trade-only/);
    expect(byName(gc.excluded, "Riverside")?.reason).toMatch(/Too early/);
  });

  it("gives the two presets different answers from the same records", () => {
    const lanes = (r: typeof gc) => r.matches.map((m) => `${m.lane}:${m.opportunity}`).sort();
    expect(lanes(architect)).not.toEqual(lanes(gc));
  });

  it("passes its own sample output through the result checker", () => {
    for (const result of [architect, gc]) expect(validateMatches(result, SYNTHETIC_CHECKED_AT).problems).toEqual([]);
  });
});

describe("prompt builder", () => {
  it("starts with the shared rules, carries the master prompt and writes unknown for missing inputs", () => {
    const prompt = buildPrompt("gc", { business: "Test GC" }, { travelRadiusKm: 150 });
    expect(prompt.startsWith(SHARED_RULES)).toBe(true);
    expect(prompt).toContain(MASTER_PROMPTS.gc.text);
    expect(prompt).toContain("Travel radius (km): 150");
    expect(prompt).toContain("Design fee band: unknown");
    expect(prompt).toContain("Region: unknown");
    expect(buildPrompt("architect")).toContain("ARCHITECT / DESIGN PIPELINE");
    expect(() => buildPrompt("engineer")).toThrow(/Unknown preset/);
  });
});

describe("result checker", () => {
  const good = classifySynthetic("gc");
  const lakeview = good.matches.find((m) => m.lane === "now")!;
  const check = (match: Record<string, unknown>) => validateMatches({ ...good, matches: [match] }, SYNTHETIC_CHECKED_AT).problems.join(" ");

  it("refuses an actionable card that is closed, ineligible, past its closing time or past a failed gate", () => {
    expect(check({ ...lakeview, status: "closed" })).toContain("cannot be actionable");
    expect(check({ ...lakeview, eligibility: "unknown" })).toContain("cannot be actionable");
    expect(check({ ...lakeview, closesAt: "2026-12-01T14:00:00-05:00" })).toContain("past");
    expect(check({ ...lakeview, gate: { ...lakeview.gate, status: "failed" } })).toContain("gate failed");
  });

  it("refuses a card with no https source or no gate evidence, and duplicates", () => {
    expect(check({ ...lakeview, sourceUrl: "http://example.org" })).toContain("https");
    expect(check({ ...lakeview, gate: { name: "Visit", evidence: "" } })).toContain("gate with evidence");
    expect(validateMatches({ ...good, matches: [lakeview, { ...lakeview }] }, SYNTHETIC_CHECKED_AT).problems.join(" ")).toContain("duplicate");
  });

  it("keeps at most 3 actionable cards and marks missing money unknown", () => {
    const four = [1, 2, 3, 4].map((n) => ({ ...lakeview, solicitation: `ST-${n}` }));
    expect(validateMatches({ ...good, matches: four }, SYNTHETIC_CHECKED_AT).problems.join(" ")).toContain("At most 3");
    const { matches } = validateMatches({ ...good, matches: [{ ...lakeview, designFee: "", constructionBudget: undefined }] }, SYNTHETIC_CHECKED_AT);
    expect(matches[0]).toMatchObject({ designFee: "unknown", constructionBudget: "unknown" });
  });
});

describe("exported client copy with two overlapping clients", () => {
  const first: ClientProfile = {
    clientId: "client-alpha-7731",
    business: "Alpha Builders (synthetic)",
    role: "gc",
    niche: "Institutional renovation",
    region: "Ontario",
    keywords: "renovation, school",
    auditUrl: "https://claude.ai/artifact/alpha-audit",
    contactEmail: "estimating@alpha.example",
    notes: "Private: met at a trade show, budget concerns",
    operator: { capacity: "1 bid a month", restrictions: "Private restriction text", portfolio: "Private portfolio note" }
  };
  const second: ClientProfile = { ...first, clientId: "client-beta-4410", business: "Beta Construction (synthetic)", contactEmail: "info@beta.example", notes: "Beta private note" };
  const registry = [first, second];

  it("refuses the overlap until both clients were told", () => {
    expect(() => buildClientCopy(template, first, { registry })).toThrow(/client-beta-4410 already has/);
  });

  it("ships only the allowlisted recipient fields and a generic overlap flag", () => {
    const html = buildClientCopy(template, first, { registry, disclosed: true });
    const injected = JSON.parse(html.match(/window\.__PROFILE__=(\{.*?\});<\/script>/)![1]);
    expect(Object.keys(injected).sort()).toEqual([...RECIPIENT_FIELDS, "viewKey", "shared"].sort());
    expect(injected.shared).toBe(true);
    expect(injected.viewKey).toMatch(/^[0-9a-f]{12}$/);
    for (const secret of ["client-alpha-7731", "client-beta-4410", "Beta Construction", "estimating@alpha", "info@beta", "trade show", "Private restriction", "Private portfolio", "1 bid a month"]) expect(html).not.toContain(secret);
    expect(html).toContain("Other firms in your niche and region may receive the same public leads.");
  });

  it("keeps the prompts, operator panel and owner wording out of the client copy", () => {
    const html = buildClientCopy(template, first, { registry, disclosed: true });
    expect(html.match(OPERATOR_TRACE)).toBeNull();
    expect(html.match(OWNER_ONLY_PATTERN)).toBeNull();
    for (const text of [SHARED_RULES.slice(0, 40), MASTER_PROMPTS.gc.text.slice(0, 40), MASTER_PROMPTS.architect.text.slice(0, 40), "mountOperator", "Research presets", "Synthetic Builders"]) expect(html).not.toContain(text);
    expect(html).toContain("Early Watchlist");
    expect(html).toContain("Bid Now");
  });

  it("carries the prompts, inputs and sample output only in the owner build", () => {
    const html = buildClientCopy(template, first, { registry, disclosed: true, operator: true });
    expect(html).toContain("GENERAL CONTRACTOR / BID DESK");
    expect(html).toContain("ARCHITECT / DESIGN PIPELINE");
    expect(html).toContain("Private restriction text");
    expect(html).toContain("const validateMatches = ");
    expect(html).not.toContain("/*OPERATOR_DATA*/");
    expect(html).not.toContain("client-beta-4410");
  });

  it("refuses a client build if owner tooling slips outside its markers", () => {
    expect(() => buildClientCopy(template + "<script>user.isOwner()</script>", first)).toThrow(/Owner tooling/);
    expect(() => buildClientCopy(template + "/*OPERATOR_START*/", first)).toThrow(/Unbalanced/);
  });
});

describe("three versions", () => {
  const base: ClientProfile = { clientId: "t1", business: "Test Firm", niche: "Schools", region: "Ontario", keywords: "school" };
  it("names the architect, contractor and internal builds", () => {
    expect(buildClientCopy(template, { ...base, role: "architect" })).toContain("<title>Lead Magnet for Architects</title>");
    expect(buildClientCopy(template, { ...base, role: "gc" })).toContain("<title>Lead Magnet for Contractors</title>");
    expect(buildClientCopy(template, { ...base, role: "gc" }, { operator: true })).toContain("<title>Lead Magnet Internal</title>");
    expect(buildClientCopy(template, { ...base, role: "architect" })).not.toContain("Internal");
  });
});
