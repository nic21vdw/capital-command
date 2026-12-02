import { describe, expect, it } from "vitest";
import { applyReply, approveProspect, dueToday, markStepSent, recordDraft } from "@/lib/prospecting/campaign";
import { addProspects, csvToInputs } from "@/lib/prospecting/intake";
import { defaultDiscoveryStore, prospectKey } from "@/lib/prospecting/model";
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
