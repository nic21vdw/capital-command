import { describe, expect, it } from "vitest";
import { classifyReply, draftReply, offerPhrase } from "@/lib/prospecting/replies";
import { BUILDING_DESIGN_PRESET } from "@/lib/prospecting/model";
import { makeAgent, makeProspect } from "@/lib/prospecting/testkit";

describe("classifyReply", () => {
  it.each([
    ["Please unsubscribe me", "unsubscribe"],
    ["Not interested, thanks", "not-interested"],
    ["Maybe later, circle back next quarter", "not-now"],
    ["We already use a tool for that", "objection"],
    ["Sounds good, let's book a call", "interested"],
    ["What does it involve?", "question"]
  ])("%s -> %s", (text, expected) => expect(classifyReply(text)).toBe(expected));
});

describe("draftReply", () => {
  const prospect = makeProspect();
  const agent = makeAgent();
  it("uses the model's class and reply when valid", async () => {
    const out = await draftReply("Tell me more", prospect, agent, { runAi: async () => ({ text: '{"class":"interested","reply":"Great, Thursday?"}', refused: false }) });
    expect(out).toEqual({ class: "interested", body: "Great, Thursday?", draftedBy: "ai" });
  });
  it("falls back to regex and a template offline, pointing at the free audit", async () => {
    const out = await draftReply("Sounds good", prospect, agent, { runAi: async () => null });
    expect(out.class).toBe("interested");
    expect(out.draftedBy).toBe("template");
    expect(out.body).toContain("free");
  });
  it("lets the text's not-interested beat a model that says interested", async () => {
    const out = await draftReply("Not interested, thanks", prospect, agent, { runAi: async () => ({ text: '{"class":"interested","reply":"Great!"}', refused: false }) });
    expect(out.class).toBe("not-interested");
    expect(out.body).not.toContain("Great");
  });
  it("takes the model's stop when the text alone looks harmless", async () => {
    const out = await draftReply("Hmm ok", prospect, agent, { runAi: async () => ({ text: '{"class":"unsubscribe","reply":"x"}', refused: false }) });
    expect(out.class).toBe("unsubscribe");
  });
  it("never lets the model soften an unsubscribe", async () => {
    const out = await draftReply("unsubscribe", prospect, agent, { runAi: async () => ({ text: '{"class":"question","reply":"But wait!"}', refused: false }) });
    expect(out.class).toBe("unsubscribe");
    expect(out.body).not.toContain("But wait");
  });
});

describe("offerPhrase", () => {
  it("uses the agent's offer, so the building design preset points at the free lead sample", async () => {
    expect(offerPhrase(BUILDING_DESIGN_PRESET.offer)).toBe("a free sample of new project leads in your area, plus a quick diagnosis of your website and SEO");
    const out = await draftReply("Sounds good", makeProspect(), makeAgent({ offer: BUILDING_DESIGN_PRESET.offer }), { runAi: async () => null });
    expect(out.body).toContain("free sample of new project leads");
  });
  it("adds an article and falls back to a free outside-in offer, never a free audit", () => {
    expect(offerPhrase("Free workflow review.")).toBe("a free workflow review");
    expect(offerPhrase("  ")).toContain("free outside-in look");
    expect(offerPhrase("  ")).not.toMatch(/audit/);
  });
});

describe("EIT rule in replies", () => {
  it("swaps a model answer that says Nic can seal drawings for the template", async () => {
    const out = await draftReply("Can you check our drawings?", makeProspect(), makeAgent(), { runAi: async () => ({ text: '{"class":"question","reply":"Yes, I can seal your drawings too."}', refused: false }) });
    expect(out.draftedBy).toBe("template");
    expect(out.body).not.toMatch(/seal/i);
  });
});
