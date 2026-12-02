import { describe, expect, it, vi } from "vitest";
import { consentProblem, draftStep, emailFooter } from "@/lib/prospecting/drafts";
import { defaultCampaign, type Sender } from "@/lib/prospecting/model";
import { makeAgent, makeFacts, makeProspect } from "@/lib/prospecting/testkit";

const sender: Sender = { name: "Nic V", business: "CoLateral", mailingAddress: "1 Main St, Toronto ON", email: "nic@example.com" };
const [invite, message, email] = defaultCampaign();
const agent = makeAgent();
const withConsent = (consentBasis: object) => makeProspect({ consentBasis: consentBasis as never, signals: [{ type: "buying-event", note: "hiring two analysts", at: "2026-12-01" }] });
const ai = (body: string, subject = "Hello") => vi.fn(async () => ({ text: JSON.stringify({ subject, body }), refused: false }));

describe("LinkedIn invite", () => {
  it("is trimmed to 300 characters at a word boundary with links removed", async () => {
    const long = `Hi Jane see https://evil.example/x ${"word ".repeat(100)}`;
    const draft = await draftStep(makeProspect(), invite, agent, sender, { runAi: ai(long) });
    expect(draft.body.length).toBeLessThanOrEqual(300);
    expect(draft.body).not.toMatch(/https?:|www\./);
    expect(draft.body.endsWith("word")).toBe(true);
    expect(draft.draftedBy).toBe("ai");
  });
  it("needs no consent basis and no sender identity", async () => {
    const draft = await draftStep(makeProspect(), invite, agent, { name: "", business: "", mailingAddress: "", email: "" }, { runAi: async () => null });
    expect(draft.draftedBy).toBe("template");
    expect(draft.body).toContain("Jane");
  });
  it("offline template mentions the why-now signal", async () => {
    const draft = await draftStep(withConsent({ kind: "none" }), invite, agent, sender, { runAi: async () => null });
    expect(draft.body).toContain("hiring two analysts");
    expect(draft.body.length).toBeLessThanOrEqual(300);
  });
});

describe("email gates", () => {
  const ask = ai("Body text");
  it("refuses without a complete sender identity", async () => {
    await expect(draftStep(withConsent({ kind: "express" }), email, agent, { ...sender, mailingAddress: "" }, { runAi: ask })).rejects.toThrow(/mailing address/);
    expect(ask).not.toHaveBeenCalled();
  });
  it("refuses when the consent basis is none", async () => {
    await expect(draftStep(withConsent({ kind: "none" }), email, agent, sender, { runAi: ask })).rejects.toThrow(/consent basis/);
    expect(ask).not.toHaveBeenCalled();
  });
  it("refuses conspicuous publication without a source URL and referral without a referrer", async () => {
    expect(consentProblem(withConsent({ kind: "conspicuous-publication" }))).toMatch(/URL/);
    expect(consentProblem(withConsent({ kind: "referral" }))).toMatch(/referred/);
    await expect(draftStep(withConsent({ kind: "referral", source: " " }), email, agent, sender, { runAi: ask })).rejects.toThrow();
  });
  it("accepts every valid basis", () => {
    expect(consentProblem(withConsent({ kind: "conspicuous-publication", source: "https://northwind.com/team" }))).toBeNull();
    expect(consentProblem(withConsent({ kind: "existing-relationship" }))).toBeNull();
    expect(consentProblem(withConsent({ kind: "express" }))).toBeNull();
  });
});

describe("email footer", () => {
  it("appends sender, address and the unsubscribe line", async () => {
    const draft = await draftStep(withConsent({ kind: "express" }), email, agent, sender, { runAi: ai("Body text") });
    expect(draft.subject).toBe("Hello");
    expect(draft.body.startsWith("Body text")).toBe(true);
    expect(draft.body).toContain("Sent by Nic V, CoLateral.");
    expect(draft.body).toContain("1 Main St, Toronto ON");
    expect(draft.body.endsWith("Reply 'unsubscribe' and I won't contact you again.")).toBe(true);
  });
  it("names the client when sending on their behalf", async () => {
    const onBehalf = makeAgent({ onBehalfOf: "Northwind Logistics" });
    expect(emailFooter(sender, onBehalf)).toContain("Sent by Nic V, CoLateral, on behalf of Northwind Logistics.");
    const draft = await draftStep(withConsent({ kind: "express" }), email, onBehalf, sender, { runAi: async () => null });
    expect(draft.body).toContain("on behalf of Northwind Logistics.");
    expect(draft.draftedBy).toBe("template");
  });
  it("states the referral in the body", async () => {
    const draft = await draftStep(withConsent({ kind: "referral", source: "Priya Shah" }), email, agent, sender, { runAi: ai("Hello Jane") });
    expect(draft.body).toContain("Priya Shah suggested I get in touch");
    const once = await draftStep(withConsent({ kind: "referral", source: "Priya Shah" }), email, agent, sender, { runAi: ai("Priya Shah suggested I write.") });
    expect(once.body.match(/Priya Shah/g)).toHaveLength(1);
  });
});

describe("LinkedIn message", () => {
  it("does not carry the email footer", async () => {
    const draft = await draftStep(makeProspect({ facts: makeFacts() }), message, agent, sender, { runAi: ai("Thanks for connecting") });
    expect(draft.body).toBe("Thanks for connecting");
  });
});
