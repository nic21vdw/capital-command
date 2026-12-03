import { describe, expect, it } from "vitest";
import { applyReply, approveProspect, dueToday, markStepSent, recordDraft } from "@/lib/prospecting/campaign";
import { MAX_CSV_ROWS, addProspects, csvToInputs } from "@/lib/prospecting/intake";
import { BUILDING_DESIGN_PRESET, defaultDiscoveryStore, prospectKey } from "@/lib/prospecting/model";
import { makeAgent, makeFacts } from "@/lib/prospecting/testkit";

const TODAY = "2026-12-02";
const NOW = "2026-12-02T10:00:00.000Z";
const agent = makeAgent();
const input = (patch = {}) => ({ facts: makeFacts(patch), signal: { type: "buying-event" as const, note: "hiring", at: TODAY } });

describe("addProspects", () => {
  it("holds new leads for review when Review Mode is on", () => {
    const result = addProspects(defaultDiscoveryStore, agent, [input()], NOW, TODAY);
    expect(result.added).toBe(1);
    expect(result.store.prospects[0].status).toBe("pending-review");
    expect(result.store.prospects[0].consentBasis.kind).toBe("none");
  });
  it("approves straight away with Review Mode off and starts the campaign", () => {
    const result = addProspects(defaultDiscoveryStore, makeAgent({ reviewMode: false }), [input()], NOW, TODAY);
    expect(result.store.prospects[0].status).toBe("approved");
    expect(result.store.prospects[0].campaign.nextDueAt).toBe(TODAY);
  });
  it("keeps a discarded prospect with its reason", () => {
    const store = { ...defaultDiscoveryStore, blocklist: ["northwind"] };
    const result = addProspects(store, agent, [input()], NOW, TODAY);
    expect(result.store.prospects[0]).toMatchObject({ status: "discarded", discardReason: "blocklisted" });
    expect(result.discarded).toBe(1);
  });
  it("dedupes by LinkedIn URL, then email, then name and company, and merges the signal", () => {
    const first = addProspects(defaultDiscoveryStore, agent, [input({ linkedinUrl: "https://www.linkedin.com/in/jane/?x=1" })], NOW, TODAY);
    const second = addProspects(first.store, agent, [{ facts: makeFacts({ name: "J Doe", linkedinUrl: "linkedin.com/in/jane" }), signal: { type: "tech-stack", note: "uses X", at: TODAY } }], NOW, TODAY);
    expect(second.store.prospects).toHaveLength(1);
    expect(second.merged).toBe(1);
    expect(second.store.prospects[0].signals).toHaveLength(2);
    expect(prospectKey(makeFacts({ email: "A@B.com" }))).toBe("em:a@b.com");
    expect(prospectKey(makeFacts())).toBe("nc:jane doe|northwind");
  });
});

describe("csvToInputs", () => {
  it("maps columns, defaults the signal to import and reports bad rows", () => {
    const csv = "name,title,company,signalType,signalNote,signalAt\nAda,CTO,Acme,buying-event,raised,2026-11-30\nBob,,,,,\n,x,y,,,\nEve,,,nonsense,,";
    const { inputs, skipped } = csvToInputs(csv);
    expect(inputs).toHaveLength(2);
    expect(inputs[0].signal).toMatchObject({ type: "buying-event", note: "raised" });
    expect(inputs[1].signal?.type).toBe("import");
    expect(skipped).toHaveLength(2);
  });
});

describe("campaign", () => {
  const base = addProspects(defaultDiscoveryStore, agent, [input({ email: "jane@northwind.com" })], NOW, TODAY).store;
  const approved = approveProspect(base.prospects[0], agent, NOW, TODAY);

  it("is due on approval day and advances by the next step's delay when sent", () => {
    expect(dueToday([approved], TODAY)).toHaveLength(1);
    const sent = markStepSent(approved, agent, NOW, TODAY);
    expect(sent.campaign.currentStep).toBe(1);
    expect(sent.campaign.nextDueAt).toBe("2026-12-05");
    expect(dueToday([sent], TODAY)).toHaveLength(0);
    expect(dueToday([sent], "2026-12-05")).toHaveLength(1);
  });
  it("completes after the last step", () => {
    let current = approved;
    for (let index = 0; index < agent.campaign.length; index += 1) current = markStepSent(current, agent, NOW, TODAY);
    expect(current.campaign.completed).toBe(true);
    expect(current.campaign.nextDueAt).toBeUndefined();
  });
  it("records a draft against its step", () => {
    const drafted = recordDraft(approved, agent, 0, { body: "hi", draftedBy: "template" }, NOW);
    expect(drafted.campaign.history[0]).toMatchObject({ stepId: "invite", draft: { body: "hi" } });
  });
  it("stops on not-interested, and blocklists on unsubscribe", () => {
    const store = { ...base, prospects: [approved] };
    const record = { id: "r", at: NOW, incoming: "no", class: "not-interested" as const, draft: "ok", draftedBy: "template" as const };
    const stopped = applyReply(store, approved.id, record, NOW);
    expect(stopped.prospects[0].status).toBe("stopped");
    expect(stopped.blocklist).toEqual([]);
    const unsub = applyReply(store, approved.id, { ...record, class: "unsubscribe" }, NOW);
    expect(unsub.prospects[0].status).toBe("stopped");
    expect(unsub.blocklist).toContain("jane@northwind.com");
    const interested = applyReply(store, approved.id, { ...record, class: "interested" }, NOW);
    expect(interested.prospects[0].status).toBe("approved");
  });
});

describe("intake rules", () => {
  it("defaults a missing signal date to today and rejects a malformed one", () => {
    const result = addProspects(defaultDiscoveryStore, agent, [{ facts: makeFacts(), signal: { type: "buying-event", note: "x", at: "" } }, { facts: makeFacts({ name: "Bad" }), signal: { type: "buying-event", note: "x", at: "yesterday" } }], NOW, TODAY);
    expect(result.store.prospects[0].signals[0].at).toBe(TODAY);
    expect(result.skipped).toHaveLength(1);
    const csv = csvToInputs("name,signalType,signalAt\nAda,buying-event,soon\nBob,buying-event,");
    expect(csv.skipped).toHaveLength(1);
    expect(csv.inputs[0].signal?.at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
  it("caps a CSV import and reports the overflow", () => {
    const rows = Array.from({ length: MAX_CSV_ROWS + 25 }, (_, index) => `P${index}`).join("\n");
    const { inputs, capped } = csvToInputs(`name\n${rows}`);
    expect(inputs).toHaveLength(MAX_CSV_ROWS);
    expect(capped).toBe(25);
  });
  it("sends a prospect with no title or industry to review with a note, even with Review Mode off", () => {
    const open = makeAgent({ reviewMode: false, strictness: "high-precision", icp: { ...agent.icp, roles: ["COO"] } });
    const thin = addProspects(defaultDiscoveryStore, open, [{ facts: { ...makeFacts(), title: "", industry: "" } }], NOW, TODAY).store.prospects[0];
    expect(thin.status).toBe("pending-review");
    expect(thin.reviewNote).toMatch(/Not enough facts/);
  });
  it("still applies the blocklist and excluded keywords to a thin prospect", () => {
    const strict = makeAgent({ icp: { ...agent.icp, excludedKeywords: ["crypto"] } });
    const out = addProspects({ ...defaultDiscoveryStore, blocklist: ["northwind"] }, strict, [{ facts: { ...makeFacts(), title: "", industry: "" } }, { facts: { ...makeFacts({ name: "B", company: "Other" }), title: "", industry: "", about: "crypto" } }], NOW, TODAY);
    expect(out.store.prospects.map((prospect) => prospect.status)).toEqual(["discarded", "discarded"]);
  });
});

describe("approve and mark sent", () => {
  const base = addProspects(defaultDiscoveryStore, agent, [input({ email: "jane@northwind.com" })], NOW, TODAY).store;
  it("approving twice keeps the campaign history", () => {
    const first = approveProspect(base.prospects[0], agent, NOW, TODAY);
    const sent = markStepSent(first, agent, NOW, TODAY);
    expect(approveProspect(sent, agent, NOW, TODAY)).toBe(sent);
    expect(approveProspect(sent, agent, NOW, TODAY).campaign.history).toHaveLength(1);
  });
  it("does not approve a stopped lead", () => {
    const stopped = { ...base.prospects[0], status: "stopped" as const };
    expect(approveProspect(stopped, agent, NOW, TODAY).status).toBe("stopped");
  });
});

describe("unsubscribe reaches every agent", () => {
  it("stops the same person under another agent and keeps them out of Due today", () => {
    const other = makeAgent({ id: "agent-2", name: "Client", reviewMode: false });
    const one = addProspects(defaultDiscoveryStore, makeAgent({ reviewMode: false }), [input({ email: "jane@northwind.com" })], NOW, TODAY).store;
    const both = addProspects(one, other, [input({ email: "jane@northwind.com" })], NOW, TODAY).store;
    expect(both.prospects).toHaveLength(2);
    const record = { id: "r", at: NOW, incoming: "unsubscribe", class: "unsubscribe" as const, draft: "ok", draftedBy: "template" as const };
    const after = applyReply(both, both.prospects[0].id, record, NOW);
    expect(after.prospects.map((prospect) => prospect.status)).toEqual(["stopped", "stopped"]);
    expect(dueToday(both.prospects, TODAY, after.blocklist)).toHaveLength(0);
    expect(dueToday(both.prospects, TODAY)).toHaveLength(2);
  });
});

describe("building design preset", () => {
  it("does not discard a typical architect under High Precision, and never fires the service-provider exclusion", () => {
    const preset = makeAgent({ strictness: "high-precision", icp: { ...BUILDING_DESIGN_PRESET.icp, mandatoryKeywords: [] }, pitch: BUILDING_DESIGN_PRESET.pitch });
    const architect = makeFacts({ name: "Sam Lee", title: "Principal Architect", company: "Lee Architectural Services", companySize: "11-50", industry: "Architectural services", about: "An architecture practice delivering schools and housing." });
    const result = addProspects(defaultDiscoveryStore, preset, [{ facts: architect }], NOW, TODAY);
    expect(result.store.prospects[0].status).toBe("pending-review");
    expect(result.store.prospects[0].discardReason).toBeUndefined();
    expect(BUILDING_DESIGN_PRESET.icp.excludeServiceProviders).toBe(false);
  });
  it("follows the outreach script: free lead sample and website teaser, then the outside-in dashboard map, never a free audit, no prices", () => {
    const { offer, pitch, campaign } = BUILDING_DESIGN_PRESET;
    const copy = [offer, pitch.valueProp, pitch.callToAction, ...campaign.map((step) => step.prompt)].join(" ");
    expect(offer).toContain("free sample of new project leads");
    expect(offer).toContain("website and SEO");
    expect(pitch.valueProp).toMatch(/tenders, RFPs, permit filings and project announcements/);
    expect(pitch.valueProp).toContain("from the outside");
    expect(`${offer} ${pitch.valueProp} ${pitch.callToAction}`).not.toMatch(/audit/i);
    expect(pitch.valueProp).toContain("fee and invoice tracking");
    expect(pitch.callToAction).toBe("Worth a 15 minute call this week to see the sample?");
    expect(campaign.map((step) => step.kind)).toEqual(["linkedin-invite", "linkedin-message", "email", "email"]);
    expect(copy).not.toMatch(/\$\d/);
  });
  it("discards a structural engineering or MEP firm", () => {
    const preset = makeAgent({ icp: BUILDING_DESIGN_PRESET.icp });
    const firm = makeFacts({ title: "Principal", industry: "Architecture", about: "Structural engineering for towers" });
    expect(addProspects(defaultDiscoveryStore, preset, [{ facts: firm }], NOW, TODAY).store.prospects[0].status).toBe("discarded");
  });
});
