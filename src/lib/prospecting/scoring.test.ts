import { describe, expect, it } from "vitest";
import { makeAgent, makeFacts } from "@/lib/prospecting/testkit";
import { isLookalike, matchesPhrase, scoreFit, scoreIntent, scoreProspect, sizesOverlap, strongestSignal } from "@/lib/prospecting/scoring";

const TODAY = "2026-12-02";
const icp = { roles: ["operations manager", "COO"], industries: ["logistics"], companySizes: ["11-50"], locations: ["Canada"], excludeServiceProviders: true, excludedKeywords: ["crypto"], mandatoryKeywords: [] };

describe("matching", () => {
  it("matches whole words and phrases, case-insensitively", () => {
    expect(matchesPhrase("VP of Operations Manager", "operations manager")).toBe(true);
    expect(matchesPhrase("Scooter", "coo")).toBe(false);
    expect(matchesPhrase("anything", "")).toBe(false);
  });
  it("compares size bands by overlap", () => {
    expect(sizesOverlap("11-50", "20-100")).toBe(true);
    expect(sizesOverlap("5", "11-50")).toBe(false);
    expect(sizesOverlap("500", "200+")).toBe(true);
    expect(sizesOverlap("", "11-50")).toBe(false);
  });
});

describe("fit", () => {
  it("scores 100 for a full match and lists why", () => {
    const result = scoreFit(makeFacts(), makeAgent({ icp: { ...icp, additionalCriteria: "" } }));
    expect(result.fit).toBe(100);
    expect(result.reasons.length).toBe(4);
  });
  it("gives full credit for criteria the agent left empty", () => {
    expect(scoreFit(makeFacts(), makeAgent()).fit).toBe(100);
  });
  it("loses the weight of each miss", () => {
    const agent = makeAgent({ icp: { ...icp, additionalCriteria: "" } });
    expect(scoreFit(makeFacts({ title: "Intern" }), agent).fit).toBe(65);
    expect(scoreFit(makeFacts({ industry: "Retail" }), agent).fit).toBe(75);
    expect(scoreFit(makeFacts({ companySize: "5000" }), agent).fit).toBe(80);
    expect(scoreFit(makeFacts({ location: "France" }), agent).fit).toBe(90);
  });
  it("scores mandatory keywords in proportion", () => {
    const agent = makeAgent({ icp: { ...icp, mandatoryKeywords: ["automation", "ops"], additionalCriteria: "" } });
    const result = scoreFit(makeFacts({ about: "We love automation" }), agent);
    expect(result.fit).toBe(95);
    expect(result.allMandatory).toBe(false);
  });
});

describe("intent", () => {
  it("weights signals and decays them with a 30 day half-life", () => {
    expect(scoreIntent([{ type: "buying-event", note: "", at: TODAY }], false, TODAY).intent).toBe(40);
    expect(scoreIntent([{ type: "buying-event", note: "", at: "2026-11-02" }], false, TODAY).intent).toBe(20);
  });
  it("caps at 100 and adds the lookalike bonus once", () => {
    const many = Array.from({ length: 5 }, () => ({ type: "buying-event" as const, note: "", at: TODAY }));
    expect(scoreIntent(many, true, TODAY).intent).toBe(100);
    expect(scoreIntent([], true, TODAY).intent).toBe(15);
  });
  it("picks the strongest recent signal", () => {
    const strongest = strongestSignal(
      [
        { type: "tech-stack", note: "a", at: TODAY },
        { type: "competitor-engagement", note: "b", at: TODAY }
      ],
      TODAY
    );
    expect(strongest?.note).toBe("b");
  });
});

describe("public project record signals", () => {
  it.each([
    ["tender-or-rfp", 40],
    ["permit-filing", 35],
    ["project-announcement", 30]
  ] as const)("%s weighs %i", (type, weight) => {
    expect(scoreIntent([{ type, note: "", at: TODAY }], false, TODAY).intent).toBe(weight);
  });
});

describe("lookalike", () => {
  const agent = makeAgent({ bestCustomers: [{ name: "Contoso", industry: "Logistics", companySize: "11-50", title: "Operations Manager" }] });
  it("needs industry, size and role to match", () => {
    expect(isLookalike(makeFacts(), agent)).toBe(true);
    expect(isLookalike(makeFacts({ industry: "Retail" }), agent)).toBe(false);
    expect(isLookalike(makeFacts({ companySize: "900" }), agent)).toBe(false);
  });
});

describe("scoreProspect", () => {
  const agent = makeAgent({ icp: { ...icp, additionalCriteria: "" }, strictness: "high-precision" });
  it("combines 60% fit and 40% intent and sets the tier", () => {
    const outcome = scoreProspect(makeFacts(), [{ type: "buying-event", note: "", at: TODAY }], agent, [], TODAY);
    expect(outcome.score.total).toBe(76);
    expect(outcome.score.tier).toBe("hot");
    expect(outcome.isLead).toBe(true);
  });
  it("discards a blocklisted person, an excluded keyword and a service provider", () => {
    expect(scoreProspect(makeFacts({ email: "a@b.com" }), [], agent, ["A@B.com"], TODAY).discardReason).toBe("blocklisted");
    expect(scoreProspect(makeFacts({ about: "crypto fund" }), [], agent, [], TODAY).discardReason).toContain("crypto");
    expect(scoreProspect(makeFacts({ title: "Freelance consultant" }), [], agent, [], TODAY).discardReason).toContain("consultant");
  });
  it("applies strictness modes to fit", () => {
    const weak = makeFacts({ title: "Intern", industry: "Retail" });
    expect(scoreProspect(weak, [], agent, [], TODAY).isLead).toBe(false);
    expect(scoreProspect(weak, [], { ...agent, strictness: "broader" }, [], TODAY).isLead).toBe(true);
    const unfit = makeFacts({ title: "Intern", industry: "Retail", companySize: "5000", location: "France" });
    expect(scoreProspect(unfit, [], { ...agent, strictness: "broader" }, [], TODAY).isLead).toBe(false);
    expect(scoreProspect(unfit, [], { ...agent, strictness: "skip" }, [], TODAY).isLead).toBe(true);
  });
  it("requires every mandatory keyword under High Precision", () => {
    const strict = { ...agent, icp: { ...agent.icp, mandatoryKeywords: ["automation"] } };
    expect(scoreProspect(makeFacts(), [], strict, [], TODAY).isLead).toBe(false);
    expect(scoreProspect(makeFacts({ about: "automation" }), [], strict, [], TODAY).isLead).toBe(true);
  });
  it("still honours the blocklist when strictness is skip", () => {
    const skip = { ...agent, strictness: "skip" as const };
    expect(scoreProspect(makeFacts({ company: "Northwind" }), [], skip, ["northwind"], TODAY).isLead).toBe(false);
    expect(scoreProspect(makeFacts({ about: "crypto" }), [], skip, [], TODAY).isLead).toBe(true);
  });
});
