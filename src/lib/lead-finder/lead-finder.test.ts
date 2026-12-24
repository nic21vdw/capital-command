import { buyability } from "@/lib/lead-finder/buyability";
import { planningSignals } from "@/lib/lead-finder/planning";
import { describe, expect, it } from "vitest";
import type { Tender } from "@/lib/prospecting/sample";
import { distanceKm, placeForCity, placeInText } from "@/lib/lead-finder/places";
import { blocklistMatch, companyKey } from "@/lib/lead-finder/names";
import { firmsFromAwards, isOntario, parseAwards, roleFor, type Award, type Firm } from "@/lib/lead-finder/awards";
import { buildSample, permitItems, tenderFitsRole, tenderItems } from "@/lib/lead-finder/sample";
import { principalHints, siteNamesFirm, teaserPoints, websiteGuesses } from "@/lib/lead-finder/site";
import { fitScore, sizeOf } from "@/lib/lead-finder/score";
import { torontoPermits } from "@/lib/lead-finder/permits";
import { bigFirms, buildLead, pickAwardResources } from "@/lib/lead-finder/build";

const award = (over: Partial<Award>): Award => ({ supplier: "Smith Architects Inc.", city: "London", province: "ON", postal: "N6A 1A1", title: "Architectural services for library renovation", topic: "", category: "SRV", buyer: "Public Services and Procurement Canada", date: "2026-06-01", value: 120000, url: "", source: "test", ...over });
const tender = (over: Partial<Tender>): Tender => ({ title: "Renovation of building 12", reference: "T-1", publishedAt: "2026-11-20", closesAt: "2026-12-20", status: "Open", regions: "Ontario", categories: "CNST", topic: "", buyer: "Defence Construction Canada", url: "https://canadabuys.canada.ca/x", ...over });

describe("places", () => {
  it("finds Ontario places and measures distance", () => {
    const london = placeForCity("London")!;
    const woodstock = placeForCity("WOODSTOCK")!;
    expect(london.name).toBe("London");
    expect(distanceKm(london, woodstock)).toBeGreaterThan(30);
    expect(distanceKm(london, woodstock)).toBeLessThan(60);
    expect(placeInText("New office building in Barrie, Ontario")?.name).toBe("Barrie");
    expect(placeForCity("Nowhere Town")).toBeNull();
  });
});

describe("names and blocklist", () => {
  it("reduces names to their identifying words", () => {
    expect(companyKey("Smith Architects Inc.")).toBe("smith architects");
    expect(companyKey("SMITH ARCHITECTS")).toBe("smith architects");
  });
  it("matches suffix and case differences but not one loose word", () => {
    expect(blocklistMatch("Smith Architects", { name: "SMITH ARCHITECTS INC." })).toBe(true);
    expect(blocklistMatch("Smith", { name: "Smith Construction Ltd" })).toBe(false);
    expect(blocklistMatch("smithbuild.ca", { name: "Smith Build", website: "https://www.smithbuild.ca/about" })).toBe(true);
    expect(blocklistMatch("smithbuild.ca", { name: "Smith Build" })).toBe(false);
  });
});

describe("awards", () => {
  it("reads bilingual headers by pattern and prefers the English column", () => {
    const csv = [
      "title-titre-eng,title-titre-fra,supplierLegalName-nomLegalFournisseur-eng,supplierCity-villeFournisseur-eng,supplierProvince-provinceFournisseur-eng,contractAwardDate-dateAttributionContrat,totalContractValue-valeurTotaleContrat,procurementCategory-categorieApprovisionnement",
      '"Design services, new fire hall",Services de conception,"Smith Architects Inc.",London,Ontario,2026-05-02,"250,000.00",SRV'
    ].join("\n");
    const [row] = parseAwards(csv, "test");
    expect(row).toMatchObject({ supplier: "Smith Architects Inc.", title: "Design services, new fire hall", city: "London", value: 250000, date: "2026-05-02" });
  });
  it("keeps architects and GCs and drops engineering and trade firms", () => {
    expect(roleFor(award({}))).toBe("architect");
    expect(roleFor(award({ supplier: "Acme Construction Ltd", title: "Renovation of armoury", category: "CNST" }))).toBe("gc");
    expect(roleFor(award({ supplier: "Acme Structural Engineering", title: "Architectural services" }))).toBeNull();
    expect(roleFor(award({ supplier: "Acme Roofing", title: "Roof replacement", category: "CNST" }))).toBeNull();
    expect(roleFor(award({ supplier: "Acme Construction", title: "HVAC boiler replacement", category: "CNST" }))).toBeNull();
    expect(roleFor(award({ supplier: "Office Depot", title: "Supply of paper", category: "GD" }))).toBeNull();
  });
  it("knows Ontario by province or postal code", () => {
    expect(isOntario(award({ province: "Ontario" }))).toBe(true);
    expect(isOntario(award({ province: "Quebec" }))).toBe(false);
    expect(isOntario(award({ province: "", postal: "N5Y 2B3" }))).toBe(true);
  });
  it("groups awards into one firm per name, newest first", () => {
    const firms = firmsFromAwards([award({ date: "2026-01-01" }), award({ supplier: "SMITH ARCHITECTS", date: "2026-07-01", title: "Heritage study" }), award({ province: "Alberta", supplier: "Far Away Architects" }), award({ date: "2020-01-01", supplier: "Old Architects" })], "2025-01-01");
    expect(firms).toHaveLength(1);
    expect(firms[0]).toMatchObject({ role: "architect", lastWon: "2026-07-01", city: "London", awardCount: 2, totalValue: 240000, largestValue: 120000 });
    expect(firms[0].awards).toHaveLength(2);
  });
});

const firm = (over: Partial<Firm> = {}): Firm => ({ id: "smith-architects", name: "Smith Architects Inc.", role: "architect", city: "London", place: placeForCity("London"), awards: [award({})], lastWon: "2026-06-01", awardCount: 3, totalValue: 400000, largestValue: 150000, ...over });

describe("sample", () => {
  it("gives architects design work and GCs construction, never trade-only", () => {
    expect(tenderFitsRole(tender({ title: "Architectural and engineering services, new library", categories: "SRV" }), "architect")).toBe(true);
    expect(tenderFitsRole(tender({}), "architect")).toBe(false);
    expect(tenderFitsRole(tender({ title: "TBIPS, technology architects, level 3", categories: "SRV" }), "architect")).toBe(false);
    expect(tenderFitsRole(tender({}), "gc")).toBe(true);
    expect(tenderFitsRole(tender({ title: "Boiler replacement", categories: "SRV" }), "gc")).toBe(false);
    expect(tenderFitsRole(tender({ title: "Supply of chairs", categories: "GD" }), "gc")).toBe(false);
  });
  it("ranks by distance from the firm and drops closed notices", () => {
    const gc = firm({ role: "gc" });
    const items = tenderItems([tender({ title: "Renovation, Ottawa", reference: "far" }), tender({ title: "Renovation, St. Thomas", reference: "near" }), tender({ title: "Renovation, Woodstock", reference: "closed", closesAt: "2026-11-01" })], gc, "2026-12-03");
    const sample = buildSample(items);
    expect(sample.items.map((item) => item.reference)).toEqual(["near", "far"]);
    expect(sample.local).toBe(1);
  });
  it("searches Ontario-wide and lets permits fill at most half when tenders exist", () => {
    const permit = (n: number) => ({ title: "New building", address: `${n} Main St`, place: placeForCity("Toronto"), value: 2e6, date: "2026-10-01", url: "", source: "Toronto", reference: `P${n}` });
    const items = permitItems([permit(1)], firm());
    expect(items).toHaveLength(1);
    expect(items[0].km).toBeGreaterThan(150);
    const toronto = firm({ role: "gc", place: placeForCity("Toronto"), city: "Toronto" });
    const tenders = Array.from({ length: 8 }, (_, n) => tender({ title: "Renovation, Ottawa", reference: `T${n}` }));
    const sample = buildSample([...tenderItems(tenders, toronto, "2026-12-03"), ...permitItems(Array.from({ length: 8 }, (_, n) => permit(n)), toronto)]);
    expect(sample.items).toHaveLength(10);
    expect(sample.items.filter((item) => item.kind === "permit")).toHaveLength(5);
    expect(sample.items[0].kind).toBe("permit");
  });
});

describe("website teaser", () => {
  const site = { url: "https://www.smitharchitects.ca", title: "Home", description: "", text: "We design custom homes, cottages and condos. Contact us at info@smitharchitects.ca" };
  it("guesses domains and only accepts a page that names the firm", () => {
    expect(websiteGuesses("Smith Architects Inc.")).toContain("https://www.smitharchitects.ca");
    expect(siteNamesFirm({ ...site, text: "Smith Architects designs homes" }, "Smith Architects Inc.")).toBe(true);
    expect(siteNamesFirm({ ...site, title: "Jones Design", text: "Jones" }, "Smith Architects Inc.")).toBe(false);
  });
  it("gives three points, each with its basis", () => {
    const points = teaserPoints(site, firm());
    expect(points).toHaveLength(3);
    expect(points[0].text).toMatch(/residential/);
    expect(points[0].text).toMatch(/institutional/);
    expect(points[1].text).toMatch(/by email/);
    expect(points[2].text).toMatch(/is just "Home"/);
    expect(points[2].text).toMatch(/no meta description/);
    for (const point of points) expect(point.basis).toBeTruthy();
  });
});

describe("Toronto permits", () => {
  it("keeps new buildings and additions of $1M or more, not houses", () => {
    const rows = [
      { PERMIT_NUM: "1", WORK: "New Building", PERMIT_TYPE: "Building Additions/Alterations", EST_CONST_COST: "4,500,000", ISSUED_DATE: "2026-09-01T00:00:00", STREET_NUM: "10", STREET_NAME: "KING", STREET_TYPE: "ST", PROPOSED_USE: "Office" },
      { PERMIT_NUM: "2", WORK: "New Building", PERMIT_TYPE: "New Houses", EST_CONST_COST: "1,500,000", ISSUED_DATE: "2026-09-01" },
      { PERMIT_NUM: "3", WORK: "Interior Alterations", PERMIT_TYPE: "Small Residential", EST_CONST_COST: "2,000,000", ISSUED_DATE: "2026-09-01" },
      { PERMIT_NUM: "4", WORK: "Addition(s)", PERMIT_TYPE: "Building Additions/Alterations", EST_CONST_COST: "200000", ISSUED_DATE: "2026-09-01" }
    ];
    const permits = torontoPermits(rows, "2025-01-01");
    expect(permits.map((permit) => permit.reference)).toEqual(["1"]);
    expect(permits[0]).toMatchObject({ address: "10 KING ST", value: 4500000, date: "2026-09-01" });
    expect(permits[0].title).toMatch(/office/);
  });
});

describe("build", () => {
  it("picks recent English CSVs first and skips oversize files", () => {
    const picked = pickAwardResources([
      { name: "Award notices 2019-2020", url: "https://x/awardNotice-2019.csv", format: "CSV" },
      { name: "Award notices 2026-2027", url: "https://x/awardNotice-2026.csv", format: "CSV" },
      { name: "Avis 2026 fra", url: "https://x/avis-2026-fra.csv", format: "CSV" },
      { name: "Huge 2026", url: "https://x/huge-2026.csv", format: "CSV", size: 900 * 1024 * 1024 },
      { name: "Data dictionary", url: "https://x/dict.json", format: "JSON" }
    ], 2026, 2);
    expect(picked.map((resource) => resource.name)).toEqual(["Award notices 2026-2027", "Award notices 2019-2020"]);
  });
  it("builds a lead with a sample, distance and no teaser when no site was found", () => {
    const lead = buildLead(firm({ role: "gc", place: placeForCity("St. Thomas"), city: "St. Thomas", totalValue: 5e6, largestValue: 3e6 }), [tender({ title: "Renovation, London" })], [], "2026-12-03", null);
    expect(lead.sample.local).toBe(1);
    expect(lead.sample.enough).toBe(false);
    expect(lead.teaser).toBeNull();
    expect(lead.principals).toEqual([]);
    expect(lead.size.reason).toMatch(/\$5,000,000 won across 3 public wins/);
  });
});

describe("bigger-ticket firms", () => {
  it("keeps firms over the role's size bar and drops small ones", () => {
    expect(sizeOf(firm()).keep).toBe(true);
    expect(sizeOf(firm({ totalValue: 60000, largestValue: 30000 })).keep).toBe(false);
    expect(sizeOf(firm({ role: "gc", totalValue: 400000, largestValue: 150000 })).keep).toBe(false);
    expect(sizeOf(firm({ role: "gc", totalValue: 1500000, largestValue: 1200000 })).keep).toBe(true);
    expect(sizeOf(firm({ totalValue: 0, largestValue: 0, awardCount: 3 }))).toMatchObject({ keep: true, known: false });
    expect(sizeOf(firm({ totalValue: 0, largestValue: 0, awardCount: 1 })).keep).toBe(false);
    const { kept, dropped } = bigFirms([firm(), firm({ id: "small", totalValue: 50000, largestValue: 50000 })]);
    expect(kept.map((item) => item.id)).toEqual(["smith-architects"]);
    expect(dropped).toEqual({ "under the size bar": 1 });
  });
  it("scores bigger, proven firms higher and ignores how recent the last win was", () => {
    const big = fitScore(firm({ totalValue: 2.5e6, awardCount: 5 }), 10);
    const small = fitScore(firm({ totalValue: 260000, awardCount: 1 }), 2);
    expect(big).toBe(100);
    expect(small).toBeLessThan(50);
    expect(fitScore(firm({ lastWon: "2024-01-01" }), 5)).toBe(fitScore(firm({ lastWon: "2026-11-30" }), 5));
  });
});

describe("principal hints", () => {
  it("finds names next to principal-level titles on the firm's pages", () => {
    const hints = principalHints({ url: "", title: "", description: "", text: "Meet Jane Doe, Principal. Our team. President: Robert Lee. Read More Services Owner" });
    expect(hints).toEqual([{ name: "Jane Doe", title: "Principal" }, { name: "Robert Lee", title: "President" }]);
  });
});

describe("who counts as an architect or GC (from the first real run)", () => {
  const role = (supplier: string, title: string, category = "SRV") => roleFor(award({ supplier, title, category }));
  it("drops IT, staffing, engineering, civil, marine, trade and public bodies", () => {
    expect(role("Experis Canada Inc.", "TBIPS Multiple Categories RFP for Cloud Services")).toBeNull();
    expect(role("Adirondack Information Management", "P.2. Enterprise Architect")).toBeNull();
    expect(role("S.i. Systems", "Technology Architect - Level 3")).toBeNull();
    expect(role("Royal Architectural Institute of Canada", "Indian Residential Schools National Monument")).toBeNull();
    expect(role("AECOM Canada ULC", "Prime Consultant Services")).toBeNull();
    expect(role("Marine Recycling Corporation", "Removal/Deconstruction/Disposal of the MV Capt. Earl W. Winsor")).toBeNull();
    expect(role("Microsoft", "Digital Platform Modernization Phase 3", "CNST")).toBeNull();
    expect(role("BLACK & MCDONALD LIMITED", "HVAC Maintenance Services at 180 Wellington", "CNST")).toBeNull();
    expect(role("Milestone Environmental Contracting Inc.", "PEC Site Remedial Excavation 2025 to 2027", "CNST")).toBeNull();
    expect(role("Strong Bros General Contracting Ltd", "Port Maitland Breakwater Repairs", "CNST")).toBeNull();
    expect(role("Bird Construction Group", "Blackburn - Roof Resurfacing", "CNST")).toBeNull();
  });
  it("keeps real architects and building contractors", () => {
    expect(role("Robertson Martin Architects Incorporated", "Heritage Conservation Architectural Services")).toBe("architect");
    expect(role("MORIYAMA TESHIMA ARCHITECTS", "Architectural Services for the NCC Building Adaptation Project")).toBe("architect");
    expect(role("Perkins and Will Canada Inc", "ARCHITECTURAL AND ENGINEERING SERVICES - EMBASSY OF CANADA")).toBe("architect");
    expect(role("Brawn Construction Ltd", "Centennial Flame Rehabilitation", "CNST")).toBe("gc");
    expect(role("Ledcor Construction Limited", "M-55 Office Accommodations Project", "CNST")).toBe("gc");
    expect(role("Pine Valley Corporation", "REQUEST FOR PREQUALIFICATION FOR GENERAL CONTRACTOR FOR THE NATIONAL MUSEUM", "CNST")).toBe("gc");
  });
  it("leaves out a firm whose building wins are a small share of what it wins", () => {
    const it = (title: string) => award({ supplier: "Acme Group", title, category: "SRV" });
    const firms = firmsFromAwards([it("Office fit-up, 200 Town Centre"), it("Snow removal"), it("Janitorial services"), it("Fleet rental"), it("Courier services")], "2025-01-01");
    expect(firms).toHaveLength(0);
  });
  it("leaves out national-scale firms", () => {
    expect(sizeOf(firm({ role: "gc", totalValue: 400_000_000, largestValue: 90_000_000 }))).toMatchObject({ keep: false });
    expect(fitScore(firm({ role: "gc", totalValue: 20_000_000, awardCount: 5 }), 10)).toBeGreaterThan(fitScore(firm({ role: "gc", totalValue: 90_000_000, awardCount: 5 }), 10));
  });
  it("does not read a heading as part of a principal's name", () => {
    expect(principalHints({ url: "", title: "", description: "", text: "LEADERSHIP Matt Swann, President. Control System Engineering President" })).toEqual([{ name: "Matt Swann", title: "President" }]);
  });
});

describe("review of 2026-12-03: buyability, numbered companies, planning, quoted names", () => {
  const firm = (over: Partial<Firm> = {}): Firm => ({ id: "x", name: "Acme Construction", role: "gc", city: "Ottawa", place: null, awards: [], lastWon: "2026-01-01", awardCount: 2, totalValue: 3_000_000, largestValue: 2_000_000, ...over });
  const site = (text: string) => ({ url: "https://acme.ca", title: "Acme", description: "", text });

  it("treats a numbered company as a holding entity, not a lead", async () => {
    const { isNumberedCompany } = await import("@/lib/lead-finder/buyability");
    expect(isNumberedCompany("1872087 Ontario Inc")).toBe(true);
    expect(isNumberedCompany("2449214  ONTARIO INC O/A PREMIUM CON")).toBe(true);
    expect(isNumberedCompany("Brawn Construction Ltd")).toBe(false);
    const { kept, dropped } = bigFirms([firm({ name: "1872087 Ontario Inc", totalValue: 21_000_000, largestValue: 21_000_000 }), firm()]);
    expect(kept.map((f) => f.name)).toEqual(["Acme Construction"]);
    expect(Object.keys(dropped)).toContain("numbered company, find the operating name");
  });

  it("stays neutral and says so when the site was not read", async () => {
    const { buyability } = await import("@/lib/lead-finder/buyability");
    const result = buyability(firm(), null);
    expect(result).toMatchObject({ score: 40, known: false, staffHint: null });
    expect(result.reasons[0]).toMatch(/not read/);
  });

  it("rewards a 10 to 60 person firm that is hiring and penalises a large one", async () => {
    const { buyability } = await import("@/lib/lead-finder/buyability");
    const small = buyability(firm(), site("We are a team of 25 staff. Careers: we're hiring a project coordinator. Family owned since 1985."));
    const large = buyability(firm(), site("We have 900 employees across Canada."));
    expect(small.score).toBe(100);
    expect(small.staffHint).toBe(25);
    expect(large.score).toBe(15);
  });

  it("blends fit and buyability so size alone cannot reach the top", async () => {
    const { blendScore } = await import("@/lib/lead-finder/buyability");
    expect(blendScore(100, 40)).toBe(79);
    expect(blendScore(80, 90)).toBe(84);
  });

  it("drops quoted names, other-company titles and any title three names share", () => {
    const quoted = principalHints({ url: "", title: "", description: "", text: "“Great builder,” said Darren Entwistle, President of Telus. Meet Jane Doe, Principal." }, "Chmiel Architects");
    expect(quoted).toEqual([{ name: "Jane Doe", title: "Principal" }]);
    const three = principalHints({ url: "", title: "", description: "", text: "Courtney Turk, President. Dan Lanthier, President. Matt Swann, President." }, "Brawn Construction");
    expect(three).toEqual([]);
    const own = principalHints({ url: "", title: "", description: "", text: "Ann Lee, President of Brawn Construction." }, "Brawn Construction Ltd");
    expect(own).toEqual([{ name: "Ann Lee", title: "President" }]);
  });

  it("keeps software architects and other provinces out of a sample", () => {
    const base = { reference: "r", buyer: "PSPC", publishedAt: "2026-11-01", closesAt: "2099-01-01", status: "Open", url: "", categories: "SRV", topic: "" } as unknown as Tender;
    expect(tenderFitsRole({ ...base, title: "GIS System Architect for MCE", regions: "Ottawa" }, "architect")).toBe(false);
    expect(tenderFitsRole({ ...base, title: "Architectural design services for a library", regions: "Ontario" }, "architect")).toBe(true);
    const itemsFor = tenderItems([{ ...base, title: "Timber Bastion Rehabilitation", categories: "CNST", regions: "*Canada | *British Columbia" }], firm(), "2026-12-03");
    expect(itemsFor).toEqual([]);
  });

  it("reads planning applications by field pattern and probes what a real file contains", async () => {
    const { planningSignals, probePlanning } = await import("@/lib/lead-finder/planning");
    const rows = [{ "APPLICATION#": "25 1", APPLICATION_TYPE: "Site Plan", DATE_SUBMITTED: "2026-10-01", STREET_NUM: "10", STREET_NAME: "Main", STREET_TYPE: "St", DESCRIPTION: "New 6 storey building", APPLICANT: "Maple Homes", AGENT: "Doe Architects" }, { DESCRIPTION: "Old", DATE_SUBMITTED: "2020-01-01" }];
    const signals = planningSignals(rows, "City open data", "https://example.test", "2026-01-01");
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ applicant: "Maple Homes", agent: "Doe Architects", address: "10 Main St", reference: "25 1" });
    expect(probePlanning(rows)).toMatchObject({ namesApplicant: true, namesAgent: true, rows: 2 });
    expect(probePlanning([{ DESCRIPTION: "x" }])).toMatchObject({ namesApplicant: false, namesAgent: false });
  });

  it("reads a firm with three principals but still drops three presidents", () => {
    const hints = principalHints({ url: "", title: "", description: "", text: "Jane Doe, Principal. Ravi Shah, Principal. Lee Chan, Principal." }, "Doe Architects");
    expect(hints).toHaveLength(3);
  });

  it("does not read 10,000 people as a team of 0", () => {
    const big = buyability({} as never, { url: "", title: "", description: "", text: "Over 10,000 people across Canada." });
    expect(big.staffHint).toBeNull();
    const small = buyability({} as never, { url: "", title: "", description: "", text: "A team of 25 people." });
    expect(small.staffHint).toBe(25);
  });

  it("does not read a year in a page heading as a team size", () => {
    const dated = buyability({} as never, { url: "", title: "", description: "", text: "News from 2026 Architects DCA wins." });
    expect(dated.staffHint).toBeNull();
  });

  it("needs a hiring phrase near a coordination role, not a careers link and a job title", () => {
    const nav = buyability({} as never, { url: "", title: "", description: "", text: "Careers. Our Project Manager is Sam." });
    const hiring = buyability({} as never, { url: "", title: "", description: "", text: "We're hiring a project coordinator for our Ottawa office." });
    expect(hiring.score).toBeGreaterThan(nav.score);
  });

  it("planning: takes the applicant name, not the applicant type, and reads slash dates", () => {
    const rows = [{ APPLICANT_TYPE: "Individual", APPLICANT: "Rivera Holdings", AGENT_TYPE: "Arch", AGENT: "Rivera Architects", DATE_SUBMITTED: "10/01/2026", DESCRIPTION: "New school", STREET_NAME: "Main" }];
    const out = planningSignals(rows, "t", "", "2026-01-01");
    expect(out).toHaveLength(1);
    expect(out[0].applicant).toBe("Rivera Holdings");
    expect(out[0].agent).toBe("Rivera Architects");
  });
});
