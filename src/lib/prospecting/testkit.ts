import { agentSchema, factsSchema, prospectSchema, type Agent, type Facts, type Prospect } from "@/lib/prospecting/model";

export function makeAgent(patch: Partial<Agent> = {}): Agent {
  return agentSchema.parse({
    id: "agent-1",
    name: "Acme AI",
    oneLiner: "We automate back offices.",
    pitch: { valueProp: "Cut admin time in half", proofPoints: ["40 clients"], callToAction: "Book the free audit?" },
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...patch
  });
}

export function makeFacts(patch: Partial<Facts> = {}): Facts {
  return factsSchema.parse({ name: "Jane Doe", title: "Operations Manager", company: "Northwind", companySize: "11-50", industry: "Logistics", location: "Toronto, Canada", ...patch });
}

export function makeProspect(patch: Partial<Prospect> = {}): Prospect {
  return prospectSchema.parse({
    id: "prospect-1",
    agentId: "agent-1",
    facts: makeFacts(),
    score: { fit: 80, intent: 40, total: 64, tier: "warm", reasons: [] },
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...patch
  });
}
