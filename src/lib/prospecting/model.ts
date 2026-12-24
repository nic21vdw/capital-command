import { z } from "zod";
import { addDays, todayLocal } from "@/lib/execution/dates";

/**
 * Client Discovery - Gojiberry's find-score-draft loop with the unsafe half
 * removed. The app finds and scores prospects and writes drafts; a person copies
 * each one and sends it from LinkedIn or their own mailbox. Nothing here sends,
 * posts or automates anything.
 *
 * Pure: schemas, defaults, keys and blocklist matching. No fs, no fetch.
 */

export const SIGNAL_TYPES = [
  "competitor-engagement",
  "topic-engagement",
  "buying-event",
  "tech-stack",
  "engaging-with-you",
  "website-visitor",
  "tender-or-rfp",
  "permit-filing",
  "project-announcement",
  "lookalike",
  "import"
] as const;
export type SignalType = (typeof SIGNAL_TYPES)[number];

export const STRICTNESS_MODES = ["high-precision", "broader", "skip"] as const;
export type Strictness = (typeof STRICTNESS_MODES)[number];

export const STEP_KINDS = ["linkedin-invite", "linkedin-message", "email"] as const;
export type StepKind = (typeof STEP_KINDS)[number];

export const PROSPECT_STATUSES = ["pending-review", "approved", "discarded", "stopped", "won"] as const;
export type ProspectStatus = (typeof PROSPECT_STATUSES)[number];

export const CONSENT_KINDS = ["conspicuous-publication", "existing-relationship", "referral", "express", "none"] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];

export const REPLY_CLASSES = ["interested", "question", "objection", "not-now", "not-interested", "unsubscribe"] as const;
export type ReplyClass = (typeof REPLY_CLASSES)[number];

export const TIERS = ["hot", "warm", "cold"] as const;
export type Tier = (typeof TIERS)[number];

export const INVITE_MAX_CHARS = 300;

const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");
const text = z.string().default("");
const list = z.array(z.string().trim().min(1)).default([]);

export const signalSchema = z.object({
  type: z.enum(SIGNAL_TYPES),
  note: text,
  at: z
    .string()
    .default("")
    .refine((value) => value === "" || /^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value.slice(0, 10))), "Signal date must be YYYY-MM-DD"),
  url: z.string().optional()
});
export type Signal = z.infer<typeof signalSchema>;

export const factsSchema = z.object({
  name: z.string().trim().min(1),
  title: text,
  company: text,
  companySize: text,
  industry: text,
  location: text,
  linkedinUrl: text,
  email: text,
  website: text,
  about: text
});
export type Facts = z.infer<typeof factsSchema>;

export const icpSchema = z.object({
  roles: list,
  industries: list,
  companySizes: list,
  locations: list,
  excludeServiceProviders: z.boolean().default(false),
  excludedKeywords: list,
  mandatoryKeywords: list,
  additionalCriteria: text
});
export type Icp = z.infer<typeof icpSchema>;

export const pitchSchema = z.object({
  valueProp: text,
  proofPoints: list,
  callToAction: text
});
export type Pitch = z.infer<typeof pitchSchema>;
export type AgentPreset = { oneLiner: string; offer: string; icp: Icp; pitch: Pitch; campaign: CampaignStep[] };

export const bestCustomerSchema = z.object({
  name: text,
  industry: text,
  companySize: text,
  title: text
});
export type BestCustomer = z.infer<typeof bestCustomerSchema>;

export const campaignStepSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(STEP_KINDS),
  delayDays: z.number().int().min(0).max(120).default(0),
  prompt: text
});
export type CampaignStep = z.infer<typeof campaignStepSchema>;

export function defaultCampaign(): CampaignStep[] {
  return [
    {
      id: "invite",
      kind: "linkedin-invite",
      delayDays: 0,
      prompt: "A short, human connection note. Mention what made you reach out only as 'I saw this' plus the project, tender or note by name. No pitch, no links."
    },
    {
      id: "message",
      kind: "linkedin-message",
      delayDays: 3,
      prompt: "A friendly first message after they accepted. Lead with their situation, then the offer as a low-pressure next step."
    },
    {
      id: "email",
      kind: "email",
      delayDays: 2,
      prompt: "A concise email. The why-now line names the project, tender or permit the signal refers to, and claims nothing about their compliance or business. Restate the value in one sentence and make the offer. No prices. One clear ask."
    },
    {
      id: "email-follow-up",
      kind: "email",
      delayDays: 5,
      prompt: "A brief follow-up that adds one new useful point and asks again for a 20 minute call. Easy to say no to."
    }
  ];
}

export const BUILDING_DESIGN_PRESET: AgentPreset = {
  oneLiner: "I work in building design in London, and I build tools for architecture and GC firms.",
  offer: "A free sample of new project leads in your area, plus a quick diagnosis of your website and SEO",
  icp: {
    roles: ["principal", "partner", "project architect", "BIM manager", "design technology lead", "director of operations", "preconstruction manager", "estimator", "project manager", "VP operations"],
    industries: ["architecture", "architectural services", "general contracting", "construction management", "design-build"],
    companySizes: [],
    locations: [],
    excludeServiceProviders: false,
    excludedKeywords: ["structural engineer", "structural engineering", "MEP", "mechanical engineering", "electrical engineering"],
    mandatoryKeywords: [],
    additionalCriteria: "Frame code compliance as tracking and organising work the design professional owns, never as the tool determining compliance. The free lead sample is the hook: never offer the ongoing lead system, a website fix or dashboard work for free, and the website and SEO diagnosis is a teaser only. Everything free is built from the outside, from public information. Looking inside their files, tools or invoices is the paid operations audit, done only with their consent: never offer it free. The free outside-in work is named the Free Discovery Audit only on the call and in the written offer, never in these messages, which follow the script. No prices."
  },
  pitch: {
    valueProp: "I made something that finds new project leads in your area (public tenders, RFPs, permit filings and project announcements) and pulls them into one place. I'm giving a few firms a free sample of leads, plus a quick diagnosis of your website and SEO to go with it. If the leads look good, I can also map out, from the outside, how a dashboard inside the tools you already use could keep your fee and invoice tracking up to date.",
    proofPoints: [],
    callToAction: "Worth a 15 minute call this week to see the sample?"
  },
  campaign: [
    {
      id: "invite",
      kind: "linkedin-invite",
      delayDays: 0,
      prompt: "A short connection note: who you are in one line from the business one-liner. Mention the project, tender or permit only as 'I saw this' plus its name. No pitch, no links."
    },
    {
      id: "message",
      kind: "linkedin-message",
      delayDays: 3,
      prompt: "Follow this order: who you are in one line; the free sample of new project leads in their area (public tenders, RFPs, permit filings and project announcements) pulled into one place, plus a quick website and SEO diagnosis; if the leads look good, a map drawn from the outside of how a dashboard inside the tools they already use could keep their fee and invoice tracking up to date. Never offer a free audit or free work inside their files. End by asking for a 15 minute call this week to see the sample. No prices."
    },
    {
      id: "email",
      kind: "email",
      delayDays: 2,
      prompt: "Same order as the message: who you are, the free lead sample plus the website and SEO diagnosis, then, if the leads look good, the outside-in map of a fee and invoice tracking dashboard inside their own tools. Never offer a free audit or free work inside their files. The why-now line names the project, tender or permit the signal refers to and claims nothing about their business. One ask: a 15 minute call this week to see the sample. No prices."
    },
    {
      id: "email-follow-up",
      kind: "email",
      delayDays: 5,
      prompt: "A brief follow-up with one new useful point about the lead sample, such as the kind of tenders or permit filings it picks up in their area, then ask again for a 15 minute call to see the sample. Easy to say no to. No prices."
    }
  ]
};

export const agentSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1),
  website: text,
  oneLiner: text,
  offer: text,
  onBehalfOf: z.string().optional(),
  icp: icpSchema.default({
    roles: [],
    industries: [],
    companySizes: [],
    locations: [],
    excludeServiceProviders: false,
    excludedKeywords: [],
    mandatoryKeywords: [],
    additionalCriteria: ""
  }),
  pitch: pitchSchema.default({ valueProp: "", proofPoints: [], callToAction: "" }),
  competitors: list,
  topicKeywords: list,
  bestCustomers: z.array(bestCustomerSchema).default([]),
  strictness: z.enum(STRICTNESS_MODES).default("broader"),
  reviewMode: z.boolean().default(true),
  campaign: z.array(campaignStepSchema).default(defaultCampaign),
  createdAt: z.string(),
  updatedAt: z.string()
});
export type Agent = z.infer<typeof agentSchema>;

export const agentInputSchema = agentSchema.omit({ id: true, createdAt: true, updatedAt: true });
export type AgentInput = z.infer<typeof agentInputSchema>;

export const senderSchema = z.object({
  name: text,
  business: text,
  mailingAddress: text,
  email: text
});
export type Sender = z.infer<typeof senderSchema>;

export const scoreSchema = z.object({
  fit: z.number(),
  intent: z.number(),
  total: z.number(),
  tier: z.enum(TIERS),
  lookalike: z.boolean().default(false),
  reasons: z.array(z.string()).default([])
});
export type Score = z.infer<typeof scoreSchema>;

export const stepDraftSchema = z.object({
  subject: z.string().optional(),
  body: z.string(),
  draftedBy: z.enum(["ai", "template"])
});
export type StepDraft = z.infer<typeof stepDraftSchema>;

export const historyEntrySchema = z.object({
  stepId: z.string(),
  kind: z.enum(STEP_KINDS),
  draft: stepDraftSchema.optional(),
  draftedAt: z.string().optional(),
  markedSentAt: z.string().optional()
});
export type HistoryEntry = z.infer<typeof historyEntrySchema>;

export const campaignStateSchema = z.object({
  currentStep: z.number().int().min(0).default(0),
  history: z.array(historyEntrySchema).default([]),
  nextDueAt: localDate.optional(),
  completed: z.boolean().default(false)
});
export type CampaignState = z.infer<typeof campaignStateSchema>;

export const replyRecordSchema = z.object({
  id: z.string(),
  at: z.string(),
  incoming: z.string(),
  class: z.enum(REPLY_CLASSES),
  draft: z.string(),
  draftedBy: z.enum(["ai", "template"])
});
export type ReplyRecord = z.infer<typeof replyRecordSchema>;

const crmPushSchema = z.object({ id: z.string(), pushedAt: z.string(), noteHash: z.string().optional() });
export const crmStateSchema = z.object({
  hubspot: crmPushSchema.optional(),
  pipedrive: crmPushSchema.optional(),
  lastError: z.string().optional()
});
export type CrmState = z.infer<typeof crmStateSchema>;

export const consentBasisSchema = z.object({
  kind: z.enum(CONSENT_KINDS).default("none"),
  source: z.string().optional(),
  note: z.string().optional()
});
export type ConsentBasis = z.infer<typeof consentBasisSchema>;

export const CHAIN_SOURCES = ["ai", "template", "manual"] as const;
export const MAX_CHAIN_LINKS = 3;

export const chainLinkSchema = z.object({
  problem: z.string().trim().min(1).max(300),
  fix: z.string().trim().max(300).default("")
});
export type ChainLink = z.infer<typeof chainLinkSchema>;

export const problemChainSchema = z.object({
  links: z.array(chainLinkSchema).min(1).max(MAX_CHAIN_LINKS),
  source: z.enum(CHAIN_SOURCES),
  updatedAt: z.string()
});
export type ProblemChain = z.infer<typeof problemChainSchema>;

export const SAMPLE_KINDS = ["tender", "permit", "announcement"] as const;
export type SampleKind = (typeof SAMPLE_KINDS)[number];
export const MAX_SAMPLE_ITEMS = 10;

export const sampleItemSchema = z.object({
  kind: z.enum(SAMPLE_KINDS),
  title: z.string().trim().min(1),
  buyer: text,
  area: text,
  publishedAt: text,
  closesAt: text,
  url: text,
  reference: text,
  source: z.string().trim().min(1)
});
export type SampleItem = z.infer<typeof sampleItemSchema>;

export const leadSampleSchema = z.object({
  area: text,
  builtAt: z.string(),
  items: z.array(sampleItemSchema).max(MAX_SAMPLE_ITEMS),
  sources: z.array(z.object({ name: z.string(), count: z.number().int().min(0), note: z.string().optional() })).default([])
});
export type LeadSample = z.infer<typeof leadSampleSchema>;

export const prospectSchema = z.object({
  id: z.string().min(1),
  agentId: z.string().min(1),
  facts: factsSchema,
  signals: z.array(signalSchema).default([]),
  consentBasis: consentBasisSchema.default({ kind: "none" }),
  status: z.enum(PROSPECT_STATUSES).default("pending-review"),
  discardReason: z.string().optional(),
  reviewNote: z.string().optional(),
  score: scoreSchema,
  campaign: campaignStateSchema.default({ currentStep: 0, history: [], completed: false }),
  replies: z.array(replyRecordSchema).default([]),
  crm: crmStateSchema.default({}),
  problemChain: problemChainSchema.optional(),
  leadSample: leadSampleSchema.optional(),
  createdAt: z.string(),
  updatedAt: z.string()
});
export type Prospect = z.infer<typeof prospectSchema>;

export const prospectInputSchema = z.object({
  facts: factsSchema,
  signal: signalSchema.optional(),
  consentBasis: consentBasisSchema.optional()
});
export type ProspectInput = z.infer<typeof prospectInputSchema>;

export const discoveryStoreSchema = z.object({
  version: z.literal(1).default(1),
  sender: senderSchema.default({ name: "", business: "", mailingAddress: "", email: "" }),
  blocklist: z.array(z.string()).default([]),
  agents: z.array(agentSchema).default([]),
  prospects: z.array(prospectSchema).default([])
});
export type DiscoveryStore = z.infer<typeof discoveryStoreSchema>;

export const defaultDiscoveryStore: DiscoveryStore = {
  version: 1,
  sender: { name: "", business: "", mailingAddress: "", email: "" },
  blocklist: [],
  agents: [],
  prospects: []
};

export function makeId(prefix: string): string {
  return `${prefix}-${globalThis.crypto.randomUUID()}`;
}

export function normalizeLinkedinUrl(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "");
}

export function normalizeDomain(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[/?#].*$/, "");
}

export function prospectKey(facts: Facts): string {
  const linkedin = normalizeLinkedinUrl(facts.linkedinUrl);
  if (linkedin) return `li:${linkedin}`;
  const email = facts.email.trim().toLowerCase();
  if (email) return `em:${email}`;
  return `nc:${facts.name.trim().toLowerCase()}|${facts.company.trim().toLowerCase()}`;
}

/** What goes on the blocklist for a person: whichever of email and LinkedIn URL they have. */
export function blocklistEntriesFor(facts: Facts): string[] {
  const entries: string[] = [];
  const email = facts.email.trim().toLowerCase();
  if (email) entries.push(email);
  const linkedin = normalizeLinkedinUrl(facts.linkedinUrl);
  if (linkedin) entries.push(linkedin);
  return entries;
}

export function normalizeBlocklistEntry(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return "";
  if (trimmed.includes("@") && !trimmed.includes("/")) return trimmed;
  if (trimmed.includes("linkedin.com")) return normalizeLinkedinUrl(trimmed);
  if (/^https?:\/\//.test(trimmed) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/.test(trimmed)) return normalizeDomain(trimmed);
  return trimmed;
}

export function isBlocklisted(facts: Facts, blocklist: readonly string[]): boolean {
  if (blocklist.length === 0) return false;
  const entries = new Set(blocklist.map(normalizeBlocklistEntry).filter(Boolean));
  const email = facts.email.trim().toLowerCase();
  const linkedin = normalizeLinkedinUrl(facts.linkedinUrl);
  const company = facts.company.trim().toLowerCase();
  const domain = normalizeDomain(facts.website);
  const emailDomain = email.includes("@") ? email.split("@")[1] : "";
  return (
    (email !== "" && entries.has(email)) ||
    (linkedin !== "" && entries.has(linkedin)) ||
    (company !== "" && entries.has(company)) ||
    (domain !== "" && entries.has(domain)) ||
    (emailDomain !== "" && entries.has(emailDomain))
  );
}

export function emptyCampaign(): CampaignState {
  return { currentStep: 0, history: [], completed: false };
}

export function startCampaign(agent: Agent, today = todayLocal()): CampaignState {
  const first = agent.campaign[0];
  if (!first) return { currentStep: 0, history: [], completed: true };
  return { currentStep: 0, history: [], nextDueAt: addDays(today, first.delayDays), completed: false };
}
