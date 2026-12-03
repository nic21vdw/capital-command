"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Copy, Loader2, Telescope } from "lucide-react";
import { toast } from "sonner";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useColateralSurface } from "@/lib/colateral/useSurface";
import { todayLocal } from "@/lib/execution/dates";
import { dueToday } from "@/lib/prospecting/campaign";
import { promisesSample, sampleProblem, sampleText } from "@/lib/prospecting/sample-shared";
import {
  CONSENT_KINDS,
  BUILDING_DESIGN_PRESET,
  SIGNAL_TYPES,
  STEP_KINDS,
  STRICTNESS_MODES,
  defaultCampaign,
  type Agent,
  type ChainLink,
  type ConsentKind,
  MAX_CHAIN_LINKS,
  type DiscoveryStore,
  type Prospect,
  type ProspectStatus,
  type SignalType,
  type StepDraft
} from "@/lib/prospecting/model";

const labelClass = "text-xs font-medium uppercase tracking-wider text-[var(--muted-foreground)]";

const TIER_TONE: Record<string, BadgeTone> = { hot: "accent", warm: "warning", cold: "neutral" };
const STATUS_TONE: Record<ProspectStatus, BadgeTone> = { "pending-review": "info", approved: "success", discarded: "neutral", stopped: "warning", won: "accent" };
const STRICTNESS_LABELS: Record<string, string> = { "high-precision": "High Precision", broader: "Broader", skip: "Skip ICP Filtering & Scoring" };
const CONSENT_LABELS: Record<ConsentKind, string> = {
  "conspicuous-publication": "Address published publicly (conspicuous publication)",
  "existing-relationship": "Existing relationship",
  referral: "Referral",
  express: "Express consent",
  none: "None recorded"
};

type CrmStatus = { hubspot: boolean; pipedrive: boolean };
type ApiBody = Partial<DiscoveryStore> & { error?: string; added?: number; merged?: number; discarded?: number; skipped?: { index: number; reason: string }[]; draft?: StepDraft; agentId?: string; reply?: { class: string; draft: string }; outcomes?: { prospectId: string; id?: string; error?: string }[] };

async function call(method: "POST" | "PATCH", url: string, body: unknown): Promise<ApiBody> {
  const response = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = (await response.json().catch(() => ({}))) as ApiBody;
  if (!response.ok) throw new Error(json.error ?? `HTTP ${response.status}`);
  return json;
}

function copyToClipboard(label: string, text: string) {
  void navigator.clipboard
    .writeText(text)
    .then(() => toast.success(`${label} copied`))
    .catch(() => toast.error("Could not copy to clipboard"));
}

const splitList = (value: string) => value.split(/[,\n]/).map((item) => item.trim()).filter(Boolean);
const joinList = (items: readonly string[]) => items.join(", ");

type AgentForm = {
  id?: string;
  name: string;
  website: string;
  oneLiner: string;
  offer: string;
  onBehalfOf: string;
  roles: string;
  industries: string;
  companySizes: string;
  locations: string;
  excludeServiceProviders: boolean;
  excludedKeywords: string;
  mandatoryKeywords: string;
  additionalCriteria: string;
  valueProp: string;
  proofPoints: string;
  callToAction: string;
  competitors: string;
  topicKeywords: string;
  bestCustomers: string;
  strictness: Agent["strictness"];
  reviewMode: boolean;
  campaign: Agent["campaign"];
};

const EMPTY_AGENT: AgentForm = {
  name: "",
  website: "",
  oneLiner: "",
  offer: "",
  onBehalfOf: "",
  roles: "",
  industries: "",
  companySizes: "",
  locations: "",
  excludeServiceProviders: false,
  excludedKeywords: "",
  mandatoryKeywords: "",
  additionalCriteria: "",
  valueProp: "",
  proofPoints: "",
  callToAction: "",
  competitors: "",
  topicKeywords: "",
  bestCustomers: "",
  strictness: "broader",
  reviewMode: true,
  campaign: defaultCampaign()
};

function formFromAgent(agent: Agent): AgentForm {
  return {
    id: agent.id,
    name: agent.name,
    website: agent.website,
    oneLiner: agent.oneLiner,
    offer: agent.offer,
    onBehalfOf: agent.onBehalfOf ?? "",
    roles: joinList(agent.icp.roles),
    industries: joinList(agent.icp.industries),
    companySizes: joinList(agent.icp.companySizes),
    locations: joinList(agent.icp.locations),
    excludeServiceProviders: agent.icp.excludeServiceProviders,
    excludedKeywords: joinList(agent.icp.excludedKeywords),
    mandatoryKeywords: joinList(agent.icp.mandatoryKeywords),
    additionalCriteria: agent.icp.additionalCriteria,
    valueProp: agent.pitch.valueProp,
    proofPoints: agent.pitch.proofPoints.join("\n"),
    callToAction: agent.pitch.callToAction,
    competitors: joinList(agent.competitors),
    topicKeywords: joinList(agent.topicKeywords),
    bestCustomers: agent.bestCustomers.map((customer) => [customer.name, customer.industry, customer.companySize, customer.title].join(" | ")).join("\n"),
    strictness: agent.strictness,
    reviewMode: agent.reviewMode,
    campaign: agent.campaign
  };
}

function agentFromForm(form: AgentForm) {
  return {
    name: form.name.trim(),
    website: form.website.trim(),
    oneLiner: form.oneLiner.trim(),
    offer: form.offer.trim(),
    onBehalfOf: form.onBehalfOf.trim() || undefined,
    icp: {
      roles: splitList(form.roles),
      industries: splitList(form.industries),
      companySizes: splitList(form.companySizes),
      locations: splitList(form.locations),
      excludeServiceProviders: form.excludeServiceProviders,
      excludedKeywords: splitList(form.excludedKeywords),
      mandatoryKeywords: splitList(form.mandatoryKeywords),
      additionalCriteria: form.additionalCriteria.trim()
    },
    pitch: { valueProp: form.valueProp.trim(), proofPoints: form.proofPoints.split("\n").map((line) => line.trim()).filter(Boolean), callToAction: form.callToAction.trim() },
    competitors: splitList(form.competitors),
    topicKeywords: splitList(form.topicKeywords),
    bestCustomers: form.bestCustomers
      .split("\n")
      .map((line) => line.split("|").map((part) => part.trim()))
      .filter((parts) => parts.some(Boolean))
      .map(([name = "", industry = "", companySize = "", title = ""]) => ({ name, industry, companySize, title })),
    strictness: form.strictness,
    reviewMode: form.reviewMode,
    campaign: form.campaign
  };
}

function presetFields(): Partial<AgentForm> {
  const { oneLiner, offer, icp, pitch, campaign } = BUILDING_DESIGN_PRESET;
  return {
    oneLiner,
    offer,
    campaign: campaign.map((step) => ({ ...step })),
    roles: joinList(icp.roles),
    industries: joinList(icp.industries),
    companySizes: joinList(icp.companySizes),
    locations: joinList(icp.locations),
    excludeServiceProviders: icp.excludeServiceProviders,
    excludedKeywords: joinList(icp.excludedKeywords),
    mandatoryKeywords: joinList(icp.mandatoryKeywords),
    additionalCriteria: icp.additionalCriteria,
    valueProp: pitch.valueProp,
    proofPoints: pitch.proofPoints.join("\n"),
    callToAction: pitch.callToAction
  };
}

const EMPTY_PROSPECT = { name: "", title: "", company: "", companySize: "", industry: "", location: "", linkedinUrl: "", email: "", website: "", about: "", signalType: "topic-engagement" as SignalType, signalNote: "", signalAt: "", consentKind: "none" as ConsentKind, consentSource: "" };

export function DiscoveryPage() {
  const [store, setStore] = useState<DiscoveryStore | null>(null);
  const [crm, setCrm] = useState<CrmStatus>({ hubspot: false, pipedrive: false });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [agentId, setAgentId] = useState("");
  const [form, setForm] = useState<AgentForm | null>(null);
  const [siteUrl, setSiteUrl] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [senderForm, setSenderForm] = useState<DiscoveryStore["sender"] | null>(null);
  const [blocklistAdd, setBlocklistAdd] = useState("");
  const [prospectForm, setProspectForm] = useState(EMPTY_PROSPECT);
  const [csv, setCsv] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [lastDraft, setLastDraft] = useState<{ prospectId: string; draft: StepDraft } | null>(null);
  const [replyText, setReplyText] = useState("");
  const [lastReply, setLastReply] = useState<{ prospectId: string; draft: string; kind: string } | null>(null);
  const [basis, setBasis] = useState<{ kind: ConsentKind; source: string } | null>(null);
  const [chainEdit, setChainEdit] = useState<{ prospectId: string; links: ChainLink[] } | null>(null);

  const apply = useCallback((json: ApiBody) => {
    if (json.agents && json.prospects) setStore(json as DiscoveryStore);
  }, []);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/discovery", { cache: "no-store" });
      const json = (await response.json()) as DiscoveryStore & { error?: string };
      if (!response.ok) throw new Error(json.error ?? `HTTP ${response.status}`);
      setStore(json);
      setLoadError(null);
      const status = await fetch("/api/discovery/crm", { cache: "no-store" }).then((r) => r.json() as Promise<CrmStatus>).catch(() => null);
      if (status) setCrm(status);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    }
  }, []);

  useEffect(() => {
    let live = true;
    fetch("/api/discovery", { cache: "no-store" })
      .then(async (response) => {
        const json = (await response.json()) as DiscoveryStore & { error?: string };
        if (!response.ok) throw new Error(json.error ?? `HTTP ${response.status}`);
        if (live) setStore(json);
      })
      .catch((error: unknown) => {
        if (live) setLoadError(error instanceof Error ? error.message : String(error));
      });
    fetch("/api/discovery/crm", { cache: "no-store" })
      .then((response) => response.json() as Promise<CrmStatus>)
      .then((status) => {
        if (live) setCrm(status);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const agents = store?.agents ?? [];
  const activeAgentId = agents.some((agent) => agent.id === agentId) ? agentId : (agents[0]?.id ?? "");
  const agent = agents.find((entry) => entry.id === activeAgentId) ?? null;
  const prospects = useMemo(
    () => (store?.prospects ?? []).filter((prospect) => prospect.agentId === activeAgentId).sort((a, b) => b.score.total - a.score.total),
    [store, activeAgentId]
  );
  const pending = prospects.filter((prospect) => prospect.status === "pending-review");
  const due = dueToday(prospects, todayLocal(), store?.blocklist ?? []);
  const selected = prospects.find((prospect) => prospect.id === selectedId) ?? null;
  const approvedLeads = prospects.filter((prospect) => prospect.status === "approved");
  const approvedCount = approvedLeads.length;
  const sampleOffer = agent ? promisesSample(agent) : false;

  async function run<T>(label: string, task: () => Promise<T>): Promise<T | undefined> {
    setBusy(label);
    try {
      return await task();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      return undefined;
    } finally {
      setBusy(null);
    }
  }

  const learn = () =>
    run("learn", async () => {
      const response = await call("POST", "/api/discovery/agents/learn", { url: siteUrl });
      const { website, draft } = response as unknown as { website: string; draft: { businessName: string; oneLiner: string; offer: string; icp: Agent["icp"]; pitch: Agent["pitch"]; competitors: string[]; topicKeywords: string[]; draftedBy: string } };
      setForm(
        formFromAgent({
          ...({} as Agent),
          id: "",
          name: draft.businessName,
          website,
          oneLiner: draft.oneLiner,
          offer: draft.offer,
          icp: draft.icp,
          pitch: draft.pitch,
          competitors: draft.competitors,
          topicKeywords: draft.topicKeywords,
          bestCustomers: [],
          strictness: "broader",
          reviewMode: true,
          campaign: defaultCampaign()
        })
      );
      toast.success(draft.draftedBy === "ai" ? "Drafted from the website. Edit, then save." : "The model did not answer, so this is a bare draft. Fill it in, then save.");
    });

  const saveAgent = () =>
    run("save-agent", async () => {
      if (!form) return;
      const body = agentFromForm(form);
      const json = form.id ? await call("PATCH", "/api/discovery/agents", { id: form.id, patch: body }) : await call("POST", "/api/discovery/agents", { agent: body });
      apply(json);
      if (json.agentId) setAgentId(json.agentId);
      setForm(null);
      toast.success("Agent saved");
    });

  const saveSender = () =>
    run("sender", async () => {
      if (!senderForm) return;
      apply(await call("PATCH", "/api/discovery", { sender: senderForm }));
      toast.success("Sender identity saved");
    });

  const changeBlocklist = (change: { add?: string[]; remove?: string[] }) =>
    run("blocklist", async () => {
      apply(await call("PATCH", "/api/discovery", change));
      setBlocklistAdd("");
    });

  const addProspect = () =>
    run("add", async () => {
      if (!agent) return;
      const f = prospectForm;
      const json = await call("POST", "/api/discovery/prospects", {
        agentId: agent.id,
        prospect: {
          facts: { name: f.name, title: f.title, company: f.company, companySize: f.companySize, industry: f.industry, location: f.location, linkedinUrl: f.linkedinUrl, email: f.email, website: f.website, about: f.about },
          signal: f.signalNote.trim() || f.signalAt ? { type: f.signalType, note: f.signalNote.trim(), at: f.signalAt || todayLocal() } : undefined,
          consentBasis: { kind: f.consentKind, source: f.consentSource.trim() || undefined }
        }
      });
      apply(json);
      setProspectForm(EMPTY_PROSPECT);
      toast.success(json.added ? "Prospect added" : "Already known: the signal was added to them");
    });

  const importCsv = () =>
    run("import", async () => {
      if (!agent) return;
      const json = await call("POST", "/api/discovery/import", { agentId: agent.id, csv });
      apply(json);
      setCsv("");
      toast.success(`${json.added ?? 0} added, ${json.merged ?? 0} merged, ${json.skipped?.length ?? 0} skipped`);
    });

  const pullListening = () =>
    run("listening", async () => {
      if (!agent) return;
      const json = await call("POST", "/api/discovery/from-listening", { agentId: agent.id });
      apply(json);
      toast.success(`${json.added ?? 0} prospects from Listening`);
    });

  const act = (prospectId: string, action: "approve" | "discard" | "stop" | "won", reason?: string) =>
    run(`${action}-${prospectId}`, async () => apply(await call("PATCH", "/api/discovery/prospects", { id: prospectId, action, reason })));

  const saveBasis = (prospectId: string) =>
    run("basis", async () => {
      if (!basis) return;
      apply(await call("PATCH", "/api/discovery/prospects", { id: prospectId, action: "edit", patch: { consentBasis: { kind: basis.kind, source: basis.source.trim() || undefined } } }));
      setBasis(null);
      toast.success("Consent basis saved");
    });

  const proposeChain = (prospectId: string) =>
    run(`chain-${prospectId}`, async () => {
      apply(await call("POST", "/api/discovery/chain", { prospectId }));
      setChainEdit(null);
      toast.success("Problem chain proposed");
    });

  const saveChain = () =>
    run("chain-save", async () => {
      if (!chainEdit) return;
      const links = chainEdit.links.map((link) => ({ problem: link.problem.trim(), fix: link.fix.trim() })).filter((link) => link.problem);
      apply(await call("PATCH", "/api/discovery/prospects", { id: chainEdit.prospectId, action: "edit", patch: { problemChain: links.length ? { links } : null } }));
      setChainEdit(null);
      toast.success("Problem chain saved");
    });

  const buildSample = (prospectId: string) =>
    run(`sample-${prospectId}`, async () => {
      const json = (await call("POST", "/api/discovery/sample", { prospectId })) as ApiBody & { leadSample?: Prospect["leadSample"] };
      apply(json);
      toast.success(`Lead sample built: ${json.leadSample?.items.length ?? 0} leads`);
    });

  const draftFor = (prospectId: string) =>
    run(`draft-${prospectId}`, async () => {
      const json = await call("POST", "/api/discovery/draft", { prospectId });
      apply(json);
      if (json.draft) setLastDraft({ prospectId, draft: json.draft });
    });

  const sent = (prospectId: string) =>
    run(`sent-${prospectId}`, async () => {
      apply(await call("POST", "/api/discovery/mark-sent", { prospectId, expectedStep: prospects.find((entry) => entry.id === prospectId)?.campaign.currentStep ?? 0 }));
      setLastDraft(null);
    });

  const draftReply = () =>
    run("reply", async () => {
      if (!selected) return;
      const json = await call("POST", "/api/discovery/reply", { prospectId: selected.id, text: replyText });
      apply(json);
      if (json.reply) setLastReply({ prospectId: selected.id, draft: json.reply.draft, kind: json.reply.class });
      setReplyText("");
    });

  const push = (target: "hubspot" | "pipedrive", ids: string[] | "all") =>
    run(`crm-${target}`, async () => {
      if (ids === "all" && !window.confirm(`Push every approved lead for this agent to ${target === "hubspot" ? "HubSpot" : "Pipedrive"}?`)) return;
      const json = await call("POST", "/api/discovery/crm", ids === "all" ? { target, all: true, confirm: true } : { target, prospectIds: ids });
      apply(json);
      const failed = json.outcomes?.filter((outcome) => outcome.error) ?? [];
      if (failed.length) toast.error(failed[0].error ?? "Push failed");
      else toast.success("Pushed");
    });

  useColateralSurface({
    route: "/discovery",
    title: "Client Discovery",
    summary: "Find, score and draft outreach to prospective clients. It writes drafts for a person to copy and send; nothing is sent or automated.",
    fields: [],
    controls: [{ id: "refresh", label: "Reload", group: "Page" }],
    readings: [
      { label: "Agents", value: String(agents.length) },
      { label: "Prospects for this agent", value: String(prospects.length) },
      { label: "Waiting for review", value: String(pending.length) },
      { label: "Due today", value: String(due.length) }
    ],
    setField: () => false,
    click: (id) => {
      if (id !== "refresh") return false;
      void load();
      return true;
    }
  });

  if (!store && !loadError) {
    return (
      <div className="flex h-64 items-center justify-center text-[var(--muted-foreground)]">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  const sender = senderForm ?? store?.sender ?? { name: "", business: "", mailingAddress: "", email: "" };
  const setAgentField = <K extends keyof AgentForm>(key: K, value: AgentForm[K]) => setForm((current) => (current ? { ...current, [key]: value } : current));
  const setProspectField = <K extends keyof typeof EMPTY_PROSPECT>(key: K, value: (typeof EMPTY_PROSPECT)[K]) => setProspectForm((current) => ({ ...current, [key]: value }));
  const textField = (label: string, key: keyof AgentForm, placeholder = "") => (
    <label className="block">
      <span className={labelClass}>{label}</span>
      <Input className="mt-1.5" placeholder={placeholder} value={String(form?.[key] ?? "")} onChange={(event) => setAgentField(key, event.target.value as never)} />
    </label>
  );
  const areaField = (label: string, key: keyof AgentForm, placeholder = "") => (
    <label className="block">
      <span className={labelClass}>{label}</span>
      <Textarea className="mt-1.5 min-h-20" placeholder={placeholder} value={String(form?.[key] ?? "")} onChange={(event) => setAgentField(key, event.target.value as never)} />
    </label>
  );
  const stepName = (prospect: Prospect) => agent?.campaign[prospect.campaign.currentStep]?.kind ?? "done";

  return (
    <div>
      <PageHeader
        title="Client Discovery"
        description="Find and score prospective clients for CoLateral and for each client you run it for, then write the outreach. Nothing here sends anything. Copy each draft and send it yourself from LinkedIn or your mailbox."
      />
      {loadError ? <p className="mb-4 text-sm tone-danger tone-text">{loadError}</p> : null}

      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <label className="block min-w-56">
            <span className={labelClass}>Agent</span>
            <Select className="mt-1.5" value={activeAgentId} onChange={(event) => setAgentId(event.target.value)} aria-label="Agent">
              {agents.length === 0 ? <option value="">No agents yet</option> : null}
              {agents.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </Select>
          </label>
          {agent ? <Button variant="secondary" onClick={() => setForm(formFromAgent(agent))}>Edit agent</Button> : null}
          <Button variant="secondary" onClick={() => setForm({ ...EMPTY_AGENT })}>New blank agent</Button>
          <Button variant="secondary" onClick={() => setForm({ ...EMPTY_AGENT, ...presetFields() })}>Start from the building design preset</Button>
          <label className="block min-w-64 flex-1">
            <span className={labelClass}>New agent from website</span>
            <Input className="mt-1.5" placeholder="https://client-site.com" value={siteUrl} onChange={(event) => setSiteUrl(event.target.value)} />
          </label>
          <Button onClick={() => void learn()} disabled={!siteUrl.trim() || busy === "learn"}>
            {busy === "learn" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Telescope className="mr-2 h-4 w-4" />}
            Learn the business
          </Button>
        </div>
      </Card>

      {form ? (
        <Card className="mt-5">
          <h2 className="text-lg font-semibold text-white">{form.id ? "Edit agent" : "New agent (a draft: nothing is saved until you save)"}</h2>
          <div className="mt-4 grid gap-4 lg:grid-cols-3">
            {textField("Name", "name")}
            {textField("Website", "website")}
            {textField("On behalf of (a client's business name; empty for your own agent)", "onBehalfOf")}
            {textField("One-liner", "oneLiner")}
            {textField("Offer", "offer", "A free sample of project leads in your area")}
            <label className="block">
              <span className={labelClass}>Scoring strictness</span>
              <Select className="mt-1.5" value={form.strictness} onChange={(event) => setAgentField("strictness", event.target.value as AgentForm["strictness"])}>
                {STRICTNESS_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {STRICTNESS_LABELS[mode]}
                  </option>
                ))}
              </Select>
            </label>
          </div>
          <h3 className="mt-5 text-sm font-semibold text-white">Ideal customer (comma separated)</h3>
          <div className="mt-2 grid gap-4 lg:grid-cols-3">
            {textField("Job roles", "roles")}
            {textField("Industries", "industries")}
            {textField("Company sizes", "companySizes", "11-50, 51-200")}
            {textField("Locations", "locations")}
            {textField("Excluded keywords", "excludedKeywords")}
            {textField("Mandatory keywords", "mandatoryKeywords")}
          </div>
          <div className="mt-4 flex flex-wrap gap-6 text-sm text-white">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={form.excludeServiceProviders} onChange={(event) => setAgentField("excludeServiceProviders", event.target.checked)} />
              Exclude agencies, freelancers and consultants
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={form.reviewMode} onChange={(event) => setAgentField("reviewMode", event.target.checked)} />
              Review Mode: hold new leads until I approve them
            </label>
          </div>
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            {areaField("Additional criteria", "additionalCriteria")}
            {areaField("Value proposition", "valueProp")}
            {areaField("Proof points (one per line)", "proofPoints")}
            {textField("Call to action", "callToAction")}
            {textField("Competitors (signals when their people are seen)", "competitors")}
            {textField("Topic keywords", "topicKeywords")}
          </div>
          <div className="mt-4">{areaField("Best customers for lookalike scoring (one per line: name | industry | size | title)", "bestCustomers")}</div>
          <h3 className="mt-5 text-sm font-semibold text-white">Campaign steps (delay is days after the previous step is marked sent)</h3>
          <div className="mt-2 space-y-3">
            {form.campaign.map((step, index) => (
              <div key={step.id} className="grid gap-3 lg:grid-cols-[10rem_6rem_1fr]">
                <Select value={step.kind} aria-label={`Step ${index + 1} kind`} onChange={(event) => setAgentField("campaign", form.campaign.map((item, at) => (at === index ? { ...item, kind: event.target.value as (typeof STEP_KINDS)[number] } : item)))}>
                  {STEP_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {kind}
                    </option>
                  ))}
                </Select>
                <Input type="number" min={0} aria-label={`Step ${index + 1} delay in days`} value={step.delayDays} onChange={(event) => setAgentField("campaign", form.campaign.map((item, at) => (at === index ? { ...item, delayDays: Math.max(0, Number(event.target.value) || 0) } : item)))} />
                <Textarea className="min-h-16" aria-label={`Step ${index + 1} prompt`} value={step.prompt} onChange={(event) => setAgentField("campaign", form.campaign.map((item, at) => (at === index ? { ...item, prompt: event.target.value } : item)))} />
              </div>
            ))}
          </div>
          <div className="mt-4 flex gap-2">
            <Button onClick={() => void saveAgent()} disabled={!form.name.trim() || busy === "save-agent"}>Save agent</Button>
            <Button variant="ghost" onClick={() => setForm(null)}>Cancel</Button>
          </div>
        </Card>
      ) : null}

      {!agent ? (
        <Card className="mt-5">
          <p className="text-sm text-[var(--muted-foreground)]">Make an agent first: paste a website above and let it learn the business, or start from a blank one.</p>
        </Card>
      ) : (
        <>
          <Card className="mt-5">
            <h2 className="text-lg font-semibold text-white">How a lead moves</h2>
            <ol className="mt-3 grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-6">
              {[
                ["Find", `${prospects.length} leads`, "Add one by hand, import a CSV (the weekly Lead Radar list) or pull from Listening, at the bottom of the page."],
                ["Review", `${pending.length} waiting`, "Scored on fit and intent. Approve the ones that fit; only approved leads get drafts."],
                ["Chain", `${approvedLeads.filter((entry) => entry.problemChain).length} of ${approvedCount} approved`, "Each lead's own problem chain. Open the lead in Prospects. Proposed on the first draft if missing."],
                [
                  "Sample",
                  sampleOffer ? `${approvedLeads.filter((entry) => entry.leadSample?.items.length).length} of ${approvedCount} approved` : "not in this offer",
                  sampleOffer ? "The free lead sample the message promises, from public tenders and the signals you record. Built on the first draft if missing." : "This agent's offer does not promise a lead sample."
                ],
                ["Draft", `${due.length} due today`, "Draft, read and edit it in Due today. It follows the lead's chain and sample."],
                ["Send", "you send it", "Copy it, send it yourself from LinkedIn or your mailbox, then Mark sent. Nothing here sends."]
              ].map(([name, count, help], index) => (
                <li key={name} className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3">
                  <p className="font-medium text-white">{index + 1}. {name}</p>
                  <p className="text-xs text-[var(--muted-foreground)]">{count}</p>
                  <p className="mt-1 text-xs text-[var(--muted-foreground)]">{help}</p>
                </li>
              ))}
            </ol>
          </Card>

          <Card className="mt-5">
            <h2 className="text-lg font-semibold text-white">Review queue <span className="text-[var(--muted-foreground)]">{pending.length}</span></h2>
            {pending.length === 0 ? (
              <p className="mt-2 text-sm text-[var(--muted-foreground)]">Nothing waiting. New leads that fit this agent&apos;s ICP wait here until you approve them.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {pending.map((prospect) => (
                  <li key={prospect.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-2">
                    <button type="button" className="text-left" onClick={() => setSelectedId(prospect.id)}>
                      <span className="font-medium text-white">{prospect.facts.name}</span>
                      <span className="ml-2 text-sm text-[var(--muted-foreground)]">{[prospect.facts.title, prospect.facts.company].filter(Boolean).join(" at ")}</span>
                      <Badge className="ml-2" tone={TIER_TONE[prospect.score.tier]}>{prospect.score.tier} {prospect.score.total}</Badge>
                      {prospect.reviewNote ? <span className="mt-0.5 block text-xs text-[var(--muted-foreground)]">{prospect.reviewNote}</span> : null}
                    </button>
                    <span className="flex gap-2">
                      <Button onClick={() => void act(prospect.id, "approve")}>Approve</Button>
                      <Button variant="ghost" onClick={() => void act(prospect.id, "discard", "discarded in review")}>Discard</Button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="mt-5">
            <h2 className="text-lg font-semibold text-white">Due today <span className="text-[var(--muted-foreground)]">{due.length}</span></h2>
            {due.length === 0 ? (
              <p className="mt-2 text-sm text-[var(--muted-foreground)]">No approved lead has a step due.</p>
            ) : (
              <ul className="mt-3 space-y-3">
                {due.map((prospect) => {
                  const current = lastDraft?.prospectId === prospect.id ? lastDraft.draft : prospect.campaign.history.find((entry) => entry.stepId === agent.campaign[prospect.campaign.currentStep]?.id)?.draft;
                  const text = current ? [current.subject ? `Subject: ${current.subject}` : "", current.body].filter(Boolean).join("\n\n") : "";
                  return (
                    <li key={prospect.id} className="border-t border-[var(--border)] pt-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>
                          <span className="font-medium text-white">{prospect.facts.name}</span>
                          <Badge className="ml-2">{stepName(prospect)}</Badge>
                        </span>
                        <span className="flex gap-2">
                          <Button variant="secondary" onClick={() => void draftFor(prospect.id)} disabled={busy === `draft-${prospect.id}`}>{current ? "Redraft" : "Draft"}</Button>
                          <Button variant="secondary" onClick={() => copyToClipboard("Draft", text)} disabled={!text}><Copy className="mr-1 h-4 w-4" />Copy</Button>
                          <Button onClick={() => void sent(prospect.id)}>Mark sent</Button>
                        </span>
                      </div>
                      {sampleProblem(prospect, agent, agent.campaign[prospect.campaign.currentStep]) ? <p className="mt-2 text-xs tone-warning tone-text">This step promises a free lead sample and this lead has none yet. Open the lead in Prospects and build its sample before you send.</p> : null}
                      {text ? <pre className="mt-2 whitespace-pre-wrap rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3 text-sm text-white">{text}</pre> : null}
                      {current ? <p className="mt-1 text-xs text-[var(--muted-foreground)]">Written {current.draftedBy === "ai" ? "by the model" : "from a plain template (no model answered)"}. You send it yourself.</p> : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          <Card className="mt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold text-white">Prospects <span className="text-[var(--muted-foreground)]">{prospects.length}</span></h2>
              {(crm.hubspot || crm.pipedrive) && approvedCount > 0 ? (
                <span className="flex gap-2">
                  {crm.hubspot ? <Button variant="secondary" onClick={() => void push("hubspot", "all")}>Push approved to HubSpot</Button> : null}
                  {crm.pipedrive ? <Button variant="secondary" onClick={() => void push("pipedrive", "all")}>Push approved to Pipedrive</Button> : null}
                </span>
              ) : null}
            </div>
            {prospects.length === 0 ? (
              <p className="mt-3 text-sm text-[var(--muted-foreground)]">No prospects yet. Add one, import a CSV or pull from Listening.</p>
            ) : (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[820px] text-left text-sm">
                  <thead className="text-xs uppercase tracking-wider text-[var(--muted-foreground)]">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Prospect</th>
                      <th className="py-2 pr-3 font-medium">Tier</th>
                      <th className="py-2 pr-3 font-medium">Fit</th>
                      <th className="py-2 pr-3 font-medium">Intent</th>
                      <th className="py-2 pr-3 font-medium">Status</th>
                      <th className="py-2 font-medium">Email basis</th>
                    </tr>
                  </thead>
                  <tbody>
                    {prospects.map((prospect) => (
                      <tr key={prospect.id} onClick={() => { setSelectedId(prospect.id); setBasis(null); }} className={`cursor-pointer border-t border-[var(--border)] align-top ${selected?.id === prospect.id ? "bg-white/5" : "hover:bg-white/[0.03]"}`}>
                        <td className="py-2.5 pr-3">
                          <p className="font-medium text-white">{prospect.facts.name}</p>
                          <p className="text-xs text-[var(--muted-foreground)]">{[prospect.facts.title, prospect.facts.company].filter(Boolean).join(" at ") || "-"}</p>
                        </td>
                        <td className="py-2.5 pr-3"><Badge tone={TIER_TONE[prospect.score.tier]}>{prospect.score.tier} {prospect.score.total}</Badge></td>
                        <td className="py-2.5 pr-3">{prospect.score.fit}</td>
                        <td className="py-2.5 pr-3">{prospect.score.intent}</td>
                        <td className="py-2.5 pr-3">
                          <Badge tone={STATUS_TONE[prospect.status]}>{prospect.status}</Badge>
                          {prospect.discardReason ? <p className="mt-1 text-xs text-[var(--muted-foreground)]">{prospect.discardReason}</p> : null}
                        </td>
                        <td className="py-2.5 text-[var(--muted-foreground)]">{CONSENT_LABELS[prospect.consentBasis.kind]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {selected ? (
            <Card className="mt-5">
              <h2 className="text-lg font-semibold text-white">{selected.facts.name}</h2>
              <p className="text-sm text-[var(--muted-foreground)]">{[selected.facts.title, selected.facts.company, selected.facts.location].filter(Boolean).join(" · ")}</p>
              <h3 className="mt-4 text-sm font-semibold text-white">Why this score</h3>
              <ul className="mt-1 list-disc pl-5 text-sm text-[var(--muted-foreground)]">
                {selected.score.reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
              <h3 className="mt-4 text-sm font-semibold text-white">Problem chain</h3>
              <p className="text-xs text-[var(--muted-foreground)]">
                This lead&apos;s own chain: the first problem the free offer solves, then the new problem that fix opens up, and the one after it. Drafts and replies follow it, and it goes into the CRM note.
                {selected.problemChain ? ` ${selected.problemChain.source === "ai" ? "Proposed from this lead's signals and website" : selected.problemChain.source === "manual" ? "Edited by you" : "Starter from the signal type only, so edit it for this lead"}.` : " None yet: one is proposed when you first draft for this lead."}
              </p>
              {(() => {
                const links = chainEdit?.prospectId === selected.id ? chainEdit.links : (selected.problemChain?.links ?? []);
                const change = (index: number, key: keyof ChainLink, value: string) =>
                  setChainEdit({ prospectId: selected.id, links: links.map((link, at) => (at === index ? { ...link, [key]: value } : link)) });
                return (
                  <>
                    <ol className="mt-2 space-y-2">
                      {links.map((link, index) => (
                        <li key={index} className="grid gap-2 lg:grid-cols-[2rem_1fr_1fr]">
                          <span className="pt-2 text-sm text-[var(--muted-foreground)]">{index + 1}.</span>
                          <Input aria-label={`Problem ${index + 1}`} placeholder="Problem they are stuck on" value={link.problem} onChange={(event) => change(index, "problem", event.target.value)} />
                          <Input aria-label={`Fix ${index + 1}`} placeholder="What we deliver for it" value={link.fix} onChange={(event) => change(index, "fix", event.target.value)} />
                        </li>
                      ))}
                    </ol>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button variant="secondary" onClick={() => void proposeChain(selected.id)} disabled={busy === `chain-${selected.id}`}>{selected.problemChain ? "Propose again" : "Propose chain"}</Button>
                      {links.length < MAX_CHAIN_LINKS ? <Button variant="ghost" onClick={() => setChainEdit({ prospectId: selected.id, links: [...links, { problem: "", fix: "" }] })}>Add a link</Button> : null}
                      <Button variant="secondary" onClick={() => void saveChain()} disabled={chainEdit?.prospectId !== selected.id || busy === "chain-save"}>Save chain</Button>
                    </div>
                  </>
                );
              })()}
              {sampleOffer ? (
                <>
                  <h3 className="mt-5 text-sm font-semibold text-white">Free lead sample</h3>
                  <p className="text-xs text-[var(--muted-foreground)]">
                    What the message promises: public project leads in this lead&apos;s area, from open CanadaBuys tenders (federal, refreshed daily) and the tender, permit and announcement signals you recorded on other firms nearby. Check each one before you show it. Message steps cannot be marked sent until this lead has one.
                  </p>
                  {selected.leadSample ? (
                    <>
                      <p className="mt-2 text-xs text-[var(--muted-foreground)]">{selected.leadSample.items.length} leads for {selected.leadSample.area || "no area"}, built {selected.leadSample.builtAt.slice(0, 10)}.</p>
                      {selected.leadSample.items.length ? (
                        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-white">
                          {selected.leadSample.items.map((item, index) => (
                            <li key={`${item.title}-${index}`}>
                              <Badge className="mr-2">{item.kind}</Badge>
                              {item.url ? <a className="underline" href={item.url} target="_blank" rel="noreferrer noopener">{item.title}</a> : item.title}
                              <span className="ml-2 text-xs text-[var(--muted-foreground)]">{[item.buyer, item.closesAt ? `closes ${item.closesAt.slice(0, 10)}` : item.publishedAt ? `recorded ${item.publishedAt}` : "", item.source].filter(Boolean).join(" · ")}</span>
                            </li>
                          ))}
                        </ol>
                      ) : null}
                      <ul className="mt-2 text-xs text-[var(--muted-foreground)]">
                        {selected.leadSample.sources.map((source) => (
                          <li key={source.name}>{source.name}: {source.count}{source.note ? `. ${source.note}` : ""}</li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <p className="mt-2 text-xs text-[var(--muted-foreground)]">None yet. One is built when you first draft a message for this lead, or build it now.</p>
                  )}
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button variant="secondary" onClick={() => void buildSample(selected.id)} disabled={busy === `sample-${selected.id}`}>{selected.leadSample ? "Rebuild sample" : "Build sample"}</Button>
                    <Button variant="secondary" onClick={() => selected.leadSample && copyToClipboard("Lead sample", sampleText(selected.leadSample, selected))} disabled={!selected.leadSample?.items.length}><Copy className="mr-1 h-4 w-4" />Copy sample</Button>
                  </div>
                </>
              ) : null}
              <div className="mt-4 flex flex-wrap gap-2">
                {selected.status === "pending-review" || selected.status === "discarded" ? <Button onClick={() => void act(selected.id, "approve")}>Approve</Button> : null}
                {selected.status !== "discarded" ? <Button variant="ghost" onClick={() => void act(selected.id, "discard", "discarded by hand")}>Discard</Button> : null}
                {selected.status === "approved" ? <Button variant="ghost" onClick={() => void act(selected.id, "stop")}>Stop campaign</Button> : null}
                {selected.status !== "won" ? <Button variant="secondary" onClick={() => void act(selected.id, "won")}>Mark won</Button> : null}
                {crm.hubspot ? <Button variant="secondary" onClick={() => void push("hubspot", [selected.id])}>Push to HubSpot</Button> : null}
                {crm.pipedrive ? <Button variant="secondary" onClick={() => void push("pipedrive", [selected.id])}>Push to Pipedrive</Button> : null}
              </div>
              {selected.crm.hubspot || selected.crm.pipedrive || selected.crm.lastError ? (
                <p className="mt-2 text-xs text-[var(--muted-foreground)]">
                  {selected.crm.hubspot ? `HubSpot ${selected.crm.hubspot.pushedAt.slice(0, 10)}. ` : ""}
                  {selected.crm.pipedrive ? `Pipedrive ${selected.crm.pipedrive.pushedAt.slice(0, 10)}. ` : ""}
                  {selected.crm.lastError ?? ""}
                </p>
              ) : null}

              <h3 className="mt-5 text-sm font-semibold text-white">Email consent basis (CASL)</h3>
              <p className="text-xs text-[var(--muted-foreground)]">An email will not draft until this is set. LinkedIn steps do not need it.</p>
              <div className="mt-2 flex flex-wrap items-end gap-3">
                <Select className="w-80" aria-label="Consent basis" value={(basis ?? selected.consentBasis).kind} onChange={(event) => setBasis({ kind: event.target.value as ConsentKind, source: basis?.source ?? selected.consentBasis.source ?? "" })}>
                  {CONSENT_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {CONSENT_LABELS[kind]}
                    </option>
                  ))}
                </Select>
                {(basis?.kind ?? selected.consentBasis.kind) === "conspicuous-publication" || (basis?.kind ?? selected.consentBasis.kind) === "referral" ? (
                  <Input className="w-80" aria-label="Consent source" placeholder={(basis?.kind ?? selected.consentBasis.kind) === "referral" ? "Referred by" : "URL where the address is published"} value={basis?.source ?? selected.consentBasis.source ?? ""} onChange={(event) => setBasis({ kind: basis?.kind ?? selected.consentBasis.kind, source: event.target.value })} />
                ) : null}
                <Button variant="secondary" disabled={!basis} onClick={() => void saveBasis(selected.id)}>Save basis</Button>
              </div>

              <h3 className="mt-5 text-sm font-semibold text-white">Reply</h3>
              <p className="text-xs text-[var(--muted-foreground)]">Paste what they wrote back. You get a drafted answer to copy. Not interested and unsubscribe stop the campaign; unsubscribe also blocklists them.</p>
              <Textarea className="mt-2 min-h-20" value={replyText} onChange={(event) => setReplyText(event.target.value)} />
              <Button className="mt-2" variant="secondary" onClick={() => void draftReply()} disabled={!replyText.trim() || busy === "reply"}>Draft reply</Button>
              {lastReply?.prospectId === selected.id ? (
                <div className="mt-3">
                  <Badge>{lastReply.kind}</Badge>
                  <pre className="mt-2 whitespace-pre-wrap rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3 text-sm text-white">{lastReply.draft}</pre>
                  <Button className="mt-2" variant="secondary" onClick={() => copyToClipboard("Reply", lastReply.draft)}><Copy className="mr-1 h-4 w-4" />Copy reply</Button>
                </div>
              ) : null}
            </Card>
          ) : null}
          <details className="mt-8 rounded-xl border border-[var(--border)] p-4" open={prospects.length === 0}>
            <summary className="cursor-pointer text-lg font-semibold text-white">Setup: sender identity, blocklist, add prospects, import</summary>
      <Card className="mt-4">
        <h2 className="text-lg font-semibold text-white">Sender identity and blocklist</h2>
        <p className="mt-1 text-sm text-[var(--muted-foreground)]">
          Every email draft ends with this identity and an unsubscribe line (CASL and CAN-SPAM), and will not draft without all four fields. People who unsubscribe are added to the blocklist and never contacted.
        </p>
        <div className="mt-4 grid gap-4 lg:grid-cols-4">
          {(["name", "business", "mailingAddress", "email"] as const).map((key) => (
            <label key={key} className="block">
              <span className={labelClass}>{key === "mailingAddress" ? "Mailing address" : key}</span>
              <Input className="mt-1.5" value={sender[key]} onChange={(event) => setSenderForm({ ...sender, [key]: event.target.value })} />
            </label>
          ))}
        </div>
        <Button className="mt-3" variant="secondary" onClick={() => void saveSender()} disabled={!senderForm}>Save sender</Button>
        <div className="mt-5">
          <span className={labelClass}>Blocklist (never contacted, under any agent)</span>
          <ul className="mt-2 flex flex-wrap gap-2">
            {(store?.blocklist ?? []).map((entry) => (
              <li key={entry} className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-white/5 px-3 py-1 text-xs text-white">
                {entry}
                <button type="button" aria-label={`Remove ${entry} from the blocklist`} className="ml-1 text-[var(--muted-foreground)] hover:text-white" onClick={() => void changeBlocklist({ remove: [entry] })}>
                  x
                </button>
              </li>
            ))}
            {(store?.blocklist ?? []).length === 0 ? <li className="text-xs text-[var(--muted-foreground)]">Nobody yet.</li> : null}
          </ul>
          <Textarea className="mt-2 min-h-16" placeholder="Add entries, one per line: an email, LinkedIn URL, domain or company" value={blocklistAdd} onChange={(event) => setBlocklistAdd(event.target.value)} />
          <Button className="mt-2" variant="secondary" disabled={!blocklistAdd.trim()} onClick={() => void changeBlocklist({ add: blocklistAdd.split("\n").map((line) => line.trim()).filter(Boolean) })}>
            Add to blocklist
          </Button>
        </div>
      </Card>

          <Card className="mt-4">
            <h2 className="text-lg font-semibold text-white">Add prospects</h2>
            <p className="mt-1 text-sm text-[var(--muted-foreground)]">Paste a prospect and the signal you saw yourself, for example LinkedIn activity. Nothing is read from LinkedIn by software.</p>
            <div className="mt-4 grid gap-3 lg:grid-cols-4">
              {(
                [
                  ["name", "Name"],
                  ["title", "Title"],
                  ["company", "Company"],
                  ["companySize", "Company size"],
                  ["industry", "Industry"],
                  ["location", "Location"],
                  ["linkedinUrl", "LinkedIn URL"],
                  ["email", "Email (optional)"],
                  ["website", "Website"]
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="block">
                  <span className={labelClass}>{label}</span>
                  <Input className="mt-1.5" value={prospectForm[key]} onChange={(event) => setProspectField(key, event.target.value)} />
                </label>
              ))}
              <label className="block">
                <span className={labelClass}>Signal</span>
                <Select className="mt-1.5" value={prospectForm.signalType} onChange={(event) => setProspectField("signalType", event.target.value as SignalType)}>
                  {SIGNAL_TYPES.filter((type) => type !== "lookalike").map((type) => (
                    <option key={type} value={type}>
                      {type}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="block">
                <span className={labelClass}>What you saw</span>
                <Input className="mt-1.5" value={prospectForm.signalNote} onChange={(event) => setProspectField("signalNote", event.target.value)} />
              </label>
              <label className="block">
                <span className={labelClass}>Date seen</span>
                <Input className="mt-1.5" type="date" value={prospectForm.signalAt} onChange={(event) => setProspectField("signalAt", event.target.value)} />
              </label>
              <label className="block">
                <span className={labelClass}>Email consent basis</span>
                <Select className="mt-1.5" value={prospectForm.consentKind} onChange={(event) => setProspectField("consentKind", event.target.value as ConsentKind)}>
                  {CONSENT_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {CONSENT_LABELS[kind]}
                    </option>
                  ))}
                </Select>
              </label>
              {prospectForm.consentKind === "conspicuous-publication" || prospectForm.consentKind === "referral" ? (
                <label className="block">
                  <span className={labelClass}>{prospectForm.consentKind === "referral" ? "Referred by" : "Where it was published (URL)"}</span>
                  <Input className="mt-1.5" value={prospectForm.consentSource} onChange={(event) => setProspectField("consentSource", event.target.value)} />
                </label>
              ) : null}
            </div>
            <label className="mt-3 block">
              <span className={labelClass}>About (their headline or company description)</span>
              <Textarea className="mt-1.5 min-h-16" value={prospectForm.about} onChange={(event) => setProspectField("about", event.target.value)} />
            </label>
            <Button className="mt-3" onClick={() => void addProspect()} disabled={!prospectForm.name.trim() || busy === "add"}>Add prospect</Button>

            <div className="mt-6 grid gap-4 lg:grid-cols-2">
              <div>
                <span className={labelClass}>CSV import</span>
                <code className="mt-1 block break-all rounded-md bg-white/5 p-2 text-[11px] leading-relaxed text-[var(--muted-foreground)]">name, title, company, companySize, industry, location, linkedinUrl, email, website, about, signalType, signalNote, signalAt (up to 500 rows)</code>
                <Textarea className="mt-1.5 min-h-24 font-mono text-xs" value={csv} onChange={(event) => setCsv(event.target.value)} />
                <Button className="mt-2" variant="secondary" onClick={() => void importCsv()} disabled={!csv.trim() || busy === "import"}>Import CSV</Button>
              </div>
              <div>
                <span className={labelClass}>From Listening</span>
                <p className="mt-1 text-xs text-[var(--muted-foreground)]">Files the Listening hits that mention this agent&apos;s competitors or topic keywords as prospects. Listening itself is only read.</p>
                <Button className="mt-2" variant="secondary" onClick={() => void pullListening()} disabled={busy === "listening"}>Pull from Listening</Button>
              </div>
            </div>
          </Card>

          </details>
        </>
      )}
    </div>
  );
}
