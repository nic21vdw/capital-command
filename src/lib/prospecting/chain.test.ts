import { describe, expect, it, vi } from "vitest";
import { chainNote, chainPromptLines, parseChain, proposeProblemChain, templateChain } from "@/lib/prospecting/chain";
import { noteText } from "@/lib/prospecting/crm";
import { draftStep } from "@/lib/prospecting/drafts";
import { defaultCampaign, type ProblemChain } from "@/lib/prospecting/model";
import { makeAgent, makeProspect } from "@/lib/prospecting/testkit";

const NOW = "2026-12-02T12:00:00.000Z";
const agent = makeAgent({ offer: "A free sample of project leads" });
const tender = makeProspect({ signals: [{ type: "tender-or-rfp", note: "Library renovation RFP, closes Dec 20", at: "2026-12-01" }] });
const permit = makeProspect({ signals: [{ type: "permit-filing", note: "6-storey mixed use, 120 Dundas", at: "2026-12-01" }] });
const chain: ProblemChain = { links: [{ problem: "Missing tenders that fit", fix: "A free sample of tenders" }, { problem: "Fees tracked in scattered spreadsheets", fix: "A fee and invoice dashboard" }], source: "manual", updatedAt: NOW };

describe("templateChain", () => {
  it("differs by signal and carries the lead's own note, so no two leads share one fixed chain", () => {
    const a = templateChain(tender, agent, NOW);
    const b = templateChain(permit, agent, NOW);
    expect(a.links[0].problem).toContain("Library renovation RFP");
    expect(b.links[0].problem).toContain("120 Dundas");
    expect(a.links[0].problem).not.toBe(b.links[0].problem);
    expect(a.source).toBe("template");
  });
  it("falls back to the agent's offer and asks to confirm on the call when there is no building signal", () => {
    const generic = templateChain(makeProspect({ signals: [{ type: "topic-engagement", note: "asked about invoicing", at: "" }] }), agent, NOW);
    expect(generic.links[0].problem).toContain("asked about invoicing");
    expect(generic.links[0].fix).toBe("A free sample of project leads");
    expect(generic.links[1].problem).toContain("confirm on the call");
  });
});

describe("parseChain", () => {
  it("keeps 2 or 3 valid links and drops blanks", () => {
    expect(parseChain('{"chain":[{"problem":"A","fix":"x"},{"problem":"","fix":"y"},{"problem":"B","fix":""},{"problem":"C"},{"problem":"D"}]}')).toEqual([
      { problem: "A", fix: "x" },
      { problem: "B", fix: "" },
      { problem: "C", fix: "" }
    ]);
    expect(parseChain('{"chain":[{"problem":"only one"}]}')).toBeNull();
    expect(parseChain("not json")).toBeNull();
  });
});

describe("proposeProblemChain", () => {
  it("asks the model with this lead's signals and website, and saves its chain", async () => {
    const runAi = vi.fn(async () => ({ text: '{"chain":[{"problem":"P1","fix":"F1"},{"problem":"P2","fix":"F2"}]}', refused: false }));
    const readSite = vi.fn(async () => ({ url: "https://firm.example", title: "Firm", description: "Schools and libraries", text: "We design public libraries." }));
    const out = await proposeProblemChain(makeProspect({ ...tender, facts: { ...tender.facts, website: "https://firm.example" } }), agent, NOW, { runAi: runAi as never, readSite });
    expect(out).toEqual({ links: [{ problem: "P1", fix: "F1" }, { problem: "P2", fix: "F2" }], source: "ai", updatedAt: NOW });
    const prompt = JSON.stringify((runAi.mock.calls[0] as unknown[])[0]);
    expect(prompt).toContain("Library renovation RFP");
    expect(prompt).toContain("We design public libraries.");
  });
  it("uses the starter when the model or the site fails", async () => {
    const out = await proposeProblemChain(makeProspect({ ...tender, facts: { ...tender.facts, website: "https://down.example" } }), agent, NOW, { runAi: async () => null, readSite: async () => { throw new Error("down"); } });
    expect(out.source).toBe("template");
    expect(out.links[0].problem).toContain("Library renovation RFP");
  });
});

describe("the chain reaches drafts and the CRM note", () => {
  it("puts the chain in the draft prompt and opens the offline draft with problem 1", async () => {
    const runAi = vi.fn(async () => null);
    const lead = makeProspect({ problemChain: chain });
    const draft = await draftStep(lead, defaultCampaign()[1], agent, { name: "", business: "", mailingAddress: "", email: "" }, { runAi: runAi as never });
    expect(JSON.stringify((runAi.mock.calls[0] as unknown[])[0])).toContain("1. Missing tenders that fit -> we deliver: A free sample of tenders");
    expect(draft.body).toContain("The first thing I'd help with: missing tenders that fit.");
    expect(chainPromptLines(undefined)).toContain("none recorded");
  });
  it("adds the chain to the CRM note", () => {
    expect(chainNote(chain)).toBe("Problem chain: 1. Missing tenders that fit (fix: A free sample of tenders) -> 2. Fees tracked in scattered spreadsheets (fix: A fee and invoice dashboard)");
    expect(noteText(makeProspect({ problemChain: chain }))).toContain("Problem chain: 1. Missing tenders");
  });
});
