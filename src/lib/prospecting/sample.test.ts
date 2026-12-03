import { describe, expect, it } from "vitest";
import { BUILDING_DESIGN_PRESET, defaultDiscoveryStore, type CampaignStep, type DiscoveryStore } from "@/lib/prospecting/model";
import { areaFor, areaRank, buildLeadSample, isBuildingWork, parseCanadaBuys, pickTenders, pooledItems, promisesSample, sampleProblem, samplePromptLine, sampleText, type Tender } from "@/lib/prospecting/sample";
import { makeAgent, makeFacts, makeProspect } from "@/lib/prospecting/testkit";

const HEADER = [
  "title-titre-eng",
  "title-titre-fra",
  "referenceNumber-numeroReference",
  "solicitationNumber-numeroSollicitation",
  "publicationDate-datePublication",
  "tenderClosingDate-appelOffresDateCloture",
  "tenderStatus-appelOffresStatut-eng",
  "regionsOfOpportunity-regionAppelOffres-eng",
  "procurementCategory-categorieApprovisionnement",
  "unspscDescription-eng",
  "contractingEntityName-nomEntitContractante-eng",
  "noticeURL-URLavis-eng"
].join(",");

const row = (title: string, closes: string, region: string, category: string, topic = "", status = "Open") =>
  [`"${title}"`, `"${title} (fr)"`, "PW-1", "W123", "2026-11-20", closes, status, `"${region}"`, category, `"${topic}"`, `"Public Services and Procurement Canada"`, `https://canadabuys.canada.ca/en/tender/${title.length}`].join(",");

const CSV = [
  HEADER,
  row("Roof replacement, Building 12", "2026-12-20T14:00:00", "Ontario", "*CNST"),
  row("Office chairs", "2026-12-15", "Ontario", "*GD", "Furniture"),
  row("Architectural design services for a laboratory", "2026-12-10", "Canada", "*SRV", "Architectural services"),
  row("HVAC retrofit", "2026-12-05", "British Columbia", "*CNST"),
  row("Masonry repair", "2026-11-30", "Ontario", "*CNST"),
  row("Parking repaving", "2026-12-30", "National Capital Region (NCR)", "*CNST")
].join("\n");

const tenders = parseCanadaBuys(CSV);
const TODAY = "2026-12-02";

describe("CanadaBuys open tenders", () => {
  it("reads columns by their English key, whatever the order", () => {
    expect(tenders).toHaveLength(6);
    expect(tenders[0]).toMatchObject({ title: "Roof replacement, Building 12", reference: "W123", closesAt: "2026-12-20T14:00", regions: "Ontario", buyer: "Public Services and Procurement Canada" });
    expect(() => parseCanadaBuys("a,b\n1,2")).toThrow(/columns/);
  });
  it("keeps building work and drops goods-only notices", () => {
    expect(tenders.filter(isBuildingWork).map((tender) => tender.title)).not.toContain("Office chairs");
    expect(isBuildingWork({ ...tenders[2] } as Tender)).toBe(true);
  });
  it("picks open notices in the lead's province first, then Canada-wide, soonest closing first, never closed ones", () => {
    const area = areaFor("London, Ontario")!;
    const picked = pickTenders(tenders, area, TODAY);
    expect(picked.map((item) => item.title)).toEqual(["Roof replacement, Building 12", "Architectural design services for a laboratory"]);
    expect(picked[0]).toMatchObject({ kind: "tender", source: "CanadaBuys open tenders" });
  });
  it("counts the National Capital Region for Ottawa and Gatineau only", () => {
    expect(areaRank("National Capital Region (NCR)", areaFor("Ottawa, ON")!)).toBe(2);
    expect(areaRank("National Capital Region (NCR)", areaFor("London, ON")!)).toBe(0);
  });
});

describe("area", () => {
  it("finds the province from a province name, an abbreviation or a known city", () => {
    expect(areaFor("London, Ontario")?.province).toBe("Ontario");
    expect(areaFor("Kelowna BC")?.province).toBe("British Columbia");
    expect(areaFor("Woodstock")?.province).toBe("Ontario");
    expect(areaFor("Remote")).toBeNull();
    expect(areaFor("")).toBeNull();
  });
});

describe("the lead sample", () => {
  const lead = makeProspect({ id: "lead", facts: makeFacts({ company: "Forest City Builders", location: "London, Ontario" }) });
  const other = (id: string, company: string, location: string, type: string, note: string, at = "2026-11-25") =>
    makeProspect({ id, facts: makeFacts({ company, location }), signals: [{ type: type as never, note, at, url: "https://city.example/permit" }] });
  const store: DiscoveryStore = {
    ...defaultDiscoveryStore,
    prospects: [
      lead,
      other("a", "Grand River Architects", "Kitchener, ON", "permit-filing", "Permit for a 6 storey mixed use building at 100 King St"),
      other("b", "Forest City Builders", "London, ON", "permit-filing", "Their own permit"),
      other("c", "Coast Design", "Vancouver, BC", "permit-filing", "BC permit"),
      other("d", "Old News Ltd", "Toronto", "project-announcement", "Announced long ago", "2026-06-01"),
      other("e", "Hiring Co", "Toronto", "buying-event", "hiring")
    ]
  };

  it("reuses public signals recorded on other firms in the same province, never the lead's own company or stale ones", () => {
    const items = pooledItems(store, lead, areaFor(lead.facts.location)!, TODAY, 10);
    expect(items.map((item) => item.title)).toEqual(["Permit for a 6 storey mixed use building at 100 King St"]);
    expect(items[0]).toMatchObject({ kind: "permit", source: "Your recorded signals", url: "https://city.example/permit" });
  });

  it("combines tenders and recorded signals, and says why a source came back empty", async () => {
    const sample = await buildLeadSample(lead, store, `${TODAY}T12:00:00.000Z`, { loadTenders: async () => tenders });
    expect(sample.items.map((item) => item.kind)).toEqual(["tender", "tender", "permit"]);
    expect(sample.area).toBe("London, Ontario (Ontario)");
    const failed = await buildLeadSample(lead, store, `${TODAY}T12:00:00.000Z`, { loadTenders: async () => { throw new Error("HTTP 503"); } });
    expect(failed.items).toHaveLength(1);
    expect(failed.sources[0].note).toMatch(/HTTP 503/);
    const nowhere = await buildLeadSample(makeProspect({ facts: makeFacts({ location: "" }) }), store, TODAY, { loadTenders: async () => tenders });
    expect(nowhere.items).toEqual([]);
    expect(nowhere.sources[0].note).toMatch(/city and province/);
    expect(sampleText(sample, lead)).toMatch(/^Project leads for Forest City Builders, London, Ontario \(Ontario\)\./);
    expect(sampleText(sample, lead)).toContain("1. [Tender] Roof replacement, Building 12 (Public Services and Procurement Canada, closes 2026-12-20, W123)");
  });
});

describe("the sample gate", () => {
  const preset = makeAgent({ offer: BUILDING_DESIGN_PRESET.offer, pitch: BUILDING_DESIGN_PRESET.pitch, campaign: BUILDING_DESIGN_PRESET.campaign });
  const [invite, message] = BUILDING_DESIGN_PRESET.campaign as CampaignStep[];
  const bare = makeProspect();
  const withSample = makeProspect({ leadSample: { area: "London", builtAt: TODAY, items: [{ kind: "tender", title: "Roof", buyer: "", area: "", publishedAt: "", closesAt: "", url: "", reference: "", source: "x" }], sources: [] } });

  it("holds a message that promises the sample until the lead has one, and never holds the invite", () => {
    expect(promisesSample(preset)).toBe(true);
    expect(sampleProblem(bare, preset, invite)).toBeNull();
    expect(sampleProblem(bare, preset, message)).toMatch(/lead sample/);
    expect(sampleProblem(withSample, preset, message)).toBeNull();
  });
  it("does not apply to an agent whose offer has no sample", () => {
    expect(promisesSample(makeAgent())).toBe(false);
    expect(sampleProblem(bare, makeAgent(), message)).toBeNull();
  });
  it("tells the writer the sample is ready without listing it", () => {
    expect(samplePromptLine(undefined)).toMatch(/not built yet/);
    expect(samplePromptLine(withSample.leadSample)).toMatch(/1 public project leads \(tender\)/);
  });
});
