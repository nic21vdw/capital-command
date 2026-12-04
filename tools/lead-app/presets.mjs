export const SHARED_RULES = `SHARED INPUTS AND RULES
Use only the firm's public portfolio/awards and owner-entered target sectors, travel radius (from actual work location), job/fee bands, capacity and restrictions. Missing inputs are unknown, not inferred from firm size or an unrelated past job. Search official owner procurement portals and notices first, then use aggregators only to discover official records. Confirm addenda, exact closing date/time/time zone, site visits, and eligibility as of the check. Deduplicate by issuer plus solicitation number, merge sources for early signals, and never equate public buyer with institutional project use. Give up to 3 high-quality actionable matches rather than padding. Unknown/closed/ineligible items cannot be actionable. For each card return opportunity, owner, actual municipality, role/stage, one public portfolio proof for fit, latest source URL and checked time, relevant gate with evidence, and next action. Mark unpublished money unknown; separate construction budget from design fee. Keep speculative source gaps explicit and never send anything.`;

export const MASTER_PROMPTS = {
  architect: {
    label: "Architect",
    nowLabel: "Pursue Now",
    question: "Can we get in before the design team is chosen?",
    text: `MASTER PROMPT 1: ARCHITECT / DESIGN PIPELINE
You are an architecture practice's pursuit researcher. Find work where the practice could lead design or hold a meaningful design role. Start with the firm's strongest repeatable project types, e.g. occupied school renewal, library/community-centre accessibility retrofits, or adaptive reuse. For Pursue Now, prioritize design RFP/RFQs, prequalification / standing offers, feasibility or programming studies, and renewal programs where an architectural consultant is explicitly needed; extract lead-consultant, team, portfolio, registration and shortlist gates from the notice, not guesses. For Early Watchlist, look for named projects in approved capital plans, facility studies, board minutes, funding awards and planning approvals; distinguish funded from proposed, capture when design may be procured and the next public decision/source to check. Don't treat a construction tender or permit naming an appointed architect as a new design commission. For verified design-build, label a potential teaming path separately only when an architect role is genuinely open or unconfirmed and marked accordingly. Rank evidence of similar work, genuine design role, eligibility and pursuit runway above size. Answer "Can we get in before the design team is chosen?"`
  },
  gc: {
    label: "General Contractor",
    nowLabel: "Bid Now",
    question: "Can we actually qualify, price and deliver this job?",
    text: `MASTER PROMPT 2: GENERAL CONTRACTOR / BID DESK
You are a GC's preconstruction lead. Find whole-building or multi-trade packages, concentrating on demonstrated work such as occupied school summer windows, municipal interiors, phased live-site renovations, or design-build only if the firm has that delivery experience. For Bid Now, verify whether open or invitation-only/prequalified, exact close and addenda, mandatory walk-through (including registration cutoff), bonding, insurance and relevant applicable requirements where published, delivery method, access/phasing, and whether there's enough estimating runway. Treat a missed mandatory walk or unmet prequal as a hard stop, even with great scope fit. Rank fit, execution constraints and time to price above headline value or proximity. For Early Watchlist, flag named projects moving from awarded design to prequalification or expected tender, with the next official milestone. Permits and design awards are signals, not bid calls. Exclude trade-only packages for this preset. Answer "Can we actually qualify, price and deliver this job?"`
  }
};

export const PRESET_IDS = Object.keys(MASTER_PROMPTS);

export const INPUT_FIELDS = [
  ["targetSectors", "Target sectors"],
  ["workLocation", "Actual work location (radius is measured from here)"],
  ["travelRadiusKm", "Travel radius (km)"],
  ["jobBand", "Job size band (construction value)"],
  ["feeBand", "Design fee band"],
  ["capacity", "Capacity"],
  ["restrictions", "Restrictions"],
  ["portfolio", "Public portfolio and awards"]
];

const OUTPUT_FORMAT = `OUTPUT FORMAT
Return one JSON object and nothing else:
{
  "preset": "<architect|gc>",
  "checkedAt": "<ISO 8601 time of this check, with offset>",
  "matches": [
    {
      "lane": "now" | "watch",
      "opportunity": "", "owner": "", "municipality": "", "roleStage": "",
      "solicitation": "<issuer's solicitation number or null>",
      "portfolioProof": "<one public portfolio item that shows fit>",
      "sourceUrl": "https://...", "checkedAt": "<ISO 8601 with offset>",
      "status": "open" | "upcoming" | "closed" | "unknown",
      "closesAt": "<ISO 8601 with offset, or null>",
      "eligibility": "eligible" | "ineligible" | "unknown",
      "gate": { "name": "", "evidence": "", "status": "met" | "pending" | "failed" | "unknown" },
      "constructionBudget": "<published amount or unknown>",
      "designFee": "<published amount or unknown>",
      "funded": "funded" | "proposed" | "unknown",
      "nextAction": "", "nextMilestone": "",
      "sourceGaps": [""]
    }
  ],
  "excluded": [ { "opportunity": "", "reason": "" } ]
}
At most 3 matches in "now". A "now" match must be open, eligible, closing after the check, with no failed gate.`;

const show = (value) => {
  if (value == null) return "unknown";
  if (Array.isArray(value)) return value.length ? value.join("; ") : "unknown";
  const text = String(value).trim();
  return text || "unknown";
};

export function buildPrompt(preset, firm = {}, inputs = {}) {
  const master = MASTER_PROMPTS[preset];
  if (!master) throw new Error(`Unknown preset: ${preset}`);
  const lines = [
    `Firm: ${show(firm.business)}`,
    `Region: ${show(firm.region)}`,
    `Niche (owner-entered): ${show(firm.niche)}`,
    ...INPUT_FIELDS.map(([key, label]) => `${label}: ${show(inputs[key])}`)
  ];
  return [SHARED_RULES, "FIRM INPUTS (unknown means unknown; do not infer it)", lines.join("\n"), master.text, OUTPUT_FORMAT].join("\n\n");
}

export function validateMatches(result, now) {
  const problems = [];
  const at = (iso) => { const t = Date.parse(iso); return isNaN(t) ? null : t; };
  const checked = at(now) ?? Date.now();
  if (!result || typeof result !== "object") return { problems: ["Paste the JSON object the prompt returns."], matches: [] };
  if (!["architect", "gc"].includes(result.preset)) problems.push('preset must be "architect" or "gc"');
  const list = Array.isArray(result.matches) ? result.matches : [];
  const required = ["opportunity", "owner", "municipality", "roleStage", "portfolioProof", "sourceUrl", "checkedAt", "nextAction"];
  const seen = new Set();
  const kept = [];
  list.forEach((m, i) => {
    const name = `match ${i + 1}${m && m.opportunity ? ` (${m.opportunity})` : ""}`;
    if (!m || typeof m !== "object") { problems.push(`${name} is not an object`); return; }
    if (!["now", "watch"].includes(m.lane)) { problems.push(`${name}: lane must be "now" or "watch"`); return; }
    const missing = required.filter((k) => !String(m[k] ?? "").trim());
    if (missing.length) { problems.push(`${name}: missing ${missing.join(", ")}`); return; }
    if (!/^https:\/\//i.test(String(m.sourceUrl))) { problems.push(`${name}: sourceUrl must be https`); return; }
    if (!m.gate || !String(m.gate.name ?? "").trim() || !String(m.gate.evidence ?? "").trim()) { problems.push(`${name}: needs a gate with evidence`); return; }
    const key = `${String(m.owner).trim().toLowerCase()}|${String(m.solicitation || m.opportunity).trim().toLowerCase()}`;
    if (seen.has(key)) { problems.push(`${name}: duplicate of an earlier match (same issuer and solicitation)`); return; }
    seen.add(key);
    if (m.lane === "now") {
      const closes = at(m.closesAt);
      if (m.status !== "open") { problems.push(`${name}: status is ${m.status || "unknown"}, so it cannot be actionable`); return; }
      if (m.eligibility !== "eligible") { problems.push(`${name}: eligibility is ${m.eligibility || "unknown"}, so it cannot be actionable`); return; }
      if (closes == null || closes <= checked) { problems.push(`${name}: closing time is ${closes == null ? "unknown" : "past"}, so it cannot be actionable`); return; }
      if (m.gate.status === "failed") { problems.push(`${name}: gate failed (${m.gate.name}), so it cannot be actionable`); return; }
    }
    kept.push({
      ...m,
      constructionBudget: String(m.constructionBudget ?? "").trim() || "unknown",
      designFee: String(m.designFee ?? "").trim() || "unknown",
      sourceGaps: Array.isArray(m.sourceGaps) ? m.sourceGaps.filter((g) => String(g).trim()) : []
    });
  });
  if (kept.filter((m) => m.lane === "now").length > 3) problems.push("At most 3 actionable matches: keep the 3 best and move or drop the rest.");
  if (kept.filter((m) => m.lane === "watch").length > 5) problems.push("At most 5 watchlist items.");
  return { problems, matches: problems.length ? [] : kept };
}

export const SYNTHETIC_CHECKED_AT = "2026-12-03T17:00:00-05:00";

export const SYNTHETIC_FIRMS = {
  architect: { business: "Synthetic Studio (test firm)", region: "Eastern Ontario", niche: "Occupied school renewal and library accessibility retrofits", portfolio: "Elm Street Public School occupied renewal, 2024 (public awards list)" },
  gc: { business: "Synthetic Builders (test firm)", region: "Eastern Ontario", niche: "Phased live-site municipal renovations", portfolio: "Westport Library phased live-site renovation, 2023 (public award notice)" }
};

export const SYNTHETIC_SET = [
  {
    id: "riverside-ps",
    title: "Riverside Public School accessibility and envelope retrofit",
    owner: "Synthetic District School Board",
    municipality: "Kingston",
    kind: "capital-plan",
    funded: "funded",
    designerSelected: false,
    sourceUrl: "https://example.org/synthetic/board-minutes-2026-11-18",
    evidence: "Board minutes, Nov 18: retrofit funded from the 2027 capital allocation; consultant selection not yet started.",
    nextMilestone: "Board facilities committee, Jan 2027, expected to approve a consultant RFP"
  },
  {
    id: "lakeview-library",
    title: "Lakeview Library renewal, general contract",
    owner: "Synthetic Township",
    municipality: "Belleville",
    kind: "construction-tender",
    solicitation: "ST-2026-041",
    architectAppointed: "Synthetic Architects Inc.",
    scope: "whole-building",
    access: "open",
    closesAt: "2026-12-18T14:00:00-05:00",
    addenda: 1,
    visit: { mandatory: true, at: "2026-12-09T10:00:00-05:00", registrationCutoff: "2026-12-08T16:00:00-05:00" },
    bonding: "10% bid bond and 50% performance and labour and material bonds",
    constructionBudget: "unknown",
    sourceUrl: "https://example.org/synthetic/st-2026-041"
  },
  {
    id: "northgate-arena",
    title: "Northgate Arena interior renovation",
    owner: "Synthetic City",
    municipality: "Brockville",
    kind: "construction-tender",
    solicitation: "SC-26-118",
    architectAppointed: "Synthetic Design Group",
    scope: "whole-building",
    access: "open",
    closesAt: "2026-12-12T14:00:00-05:00",
    addenda: 2,
    visit: { mandatory: true, at: "2026-11-28T10:00:00-05:00", registrationCutoff: "2026-11-27T16:00:00-05:00" },
    sourceUrl: "https://example.org/synthetic/sc-26-118"
  },
  {
    id: "harbourfront-cc",
    title: "Harbourfront Community Centre renewal",
    owner: "Synthetic Town",
    municipality: "Cobourg",
    kind: "design-award",
    designerSelected: true,
    architectAppointed: "Synthetic Studio North",
    sourceUrl: "https://example.org/synthetic/council-2026-10-07",
    evidence: "Council report, Oct 7: design awarded; contractor prequalification expected Q1 2027.",
    nextMilestone: "Contractor prequalification notice, expected Q1 2027"
  },
  {
    id: "elm-roof",
    title: "Elm Street PS roof replacement",
    owner: "Synthetic District School Board",
    municipality: "Kingston",
    kind: "construction-tender",
    solicitation: "SDSB-26-77",
    scope: "trade-only",
    access: "open",
    closesAt: "2026-12-16T14:00:00-05:00",
    sourceUrl: "https://example.org/synthetic/sdsb-26-77"
  }
];

const when = (iso) => new Date(iso).toLocaleString("en-CA", { timeZone: "America/Toronto", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function classifySynthetic(preset, records = SYNTHETIC_SET, checkedAt = SYNTHETIC_CHECKED_AT) {
  const firm = SYNTHETIC_FIRMS[preset];
  const now = Date.parse(checkedAt);
  const matches = [], excluded = [];
  const base = (r) => ({ opportunity: r.title, owner: r.owner, municipality: r.municipality, solicitation: r.solicitation || null, portfolioProof: firm.portfolio, sourceUrl: r.sourceUrl, checkedAt, constructionBudget: r.constructionBudget || "unknown", designFee: "unknown", sample: true });
  for (const r of records) {
    if (preset === "architect") {
      if (r.kind === "capital-plan" && !r.designerSelected) {
        matches.push({ ...base(r), lane: "watch", roleStage: "Lead design consultant, before a designer is chosen", status: "upcoming", closesAt: null, eligibility: "unknown", funded: r.funded, gate: { name: "Consultant RFP not yet issued", evidence: r.evidence, status: "pending" }, nextAction: "Watch for the consultant RFP and get on the board's vendor list now.", nextMilestone: r.nextMilestone, sourceGaps: ["Design fee and procurement route not yet published"] });
      } else if (r.architectAppointed) {
        excluded.push({ opportunity: r.title, reason: `${r.architectAppointed} is already the appointed architect, so this is not a new design commission.` });
      } else {
        excluded.push({ opportunity: r.title, reason: r.scope === "trade-only" ? "Trade-only construction package with no design role." : "No open design role." });
      }
      continue;
    }
    if (r.kind === "construction-tender") {
      if (r.scope === "trade-only") { excluded.push({ opportunity: r.title, reason: "Trade-only package; this preset covers whole-building and multi-trade work." }); continue; }
      if (Date.parse(r.closesAt) <= now) { excluded.push({ opportunity: r.title, reason: "Closed before the check." }); continue; }
      if (r.visit && r.visit.mandatory && Date.parse(r.visit.at) <= now) { excluded.push({ opportunity: r.title, reason: `Missed the mandatory site visit on ${when(r.visit.at)}: a hard stop even with good scope fit.` }); continue; }
      if (r.access !== "open") { excluded.push({ opportunity: r.title, reason: "Invitation-only or prequalified list the firm is not on." }); continue; }
      const visit = r.visit && r.visit.mandatory;
      matches.push({ ...base(r), lane: "now", roleStage: `General contractor, tender open (architect appointed: ${r.architectAppointed || "unknown"})`, status: "open", closesAt: r.closesAt, eligibility: "eligible", funded: "funded", gate: visit ? { name: "Mandatory site visit", evidence: `Visit ${when(r.visit.at)}; register by ${when(r.visit.registrationCutoff)}. Addenda issued: ${r.addenda}. Bonding: ${r.bonding || "not published"}.`, status: "pending" } : { name: "Open tender", evidence: `Closes ${when(r.closesAt)}`, status: "met" }, nextAction: visit ? `Register for the site visit before ${when(r.visit.registrationCutoff)}, then start the estimate.` : "Download the documents and start the estimate.", nextMilestone: `Closes ${when(r.closesAt)}`, sourceGaps: ["Construction budget not published"] });
      continue;
    }
    if (r.kind === "design-award") {
      matches.push({ ...base(r), lane: "watch", roleStage: "Design awarded, contractor procurement expected", status: "upcoming", closesAt: null, eligibility: "unknown", funded: "unknown", gate: { name: "Prequalification not yet issued", evidence: r.evidence, status: "pending" }, nextAction: "Prepare a prequalification package and watch the town's bid portal.", nextMilestone: r.nextMilestone, sourceGaps: ["Delivery method and bonding not yet published"] });
      continue;
    }
    excluded.push({ opportunity: r.title, reason: r.kind === "capital-plan" ? "Too early for a contractor: no designer chosen yet, so a tender is at least a design phase away." : "Not a bid call." });
  }
  return { preset, checkedAt, matches, excluded };
}
