import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { loadSources, ontarioPipeline } from "./ontario.mjs";
import { buildPrompt, classifySynthetic, INPUT_FIELDS, MASTER_PROMPTS, PRESET_IDS, validateMatches } from "./presets.mjs";

export const OWNER_ONLY_PATTERN = /VB&S|vbs|clause\s*3\.2|clause32|\bNic\b|\bEIT\b|P\.?\s?Eng\b|\blawyer\b|london|Engineer-in-Training|licensed|\bstamp|\bseal\b/i;
const PROFILE_PATTERN = /VB&S|vbs|clause\s*3\.2|clause32|\bEIT\b|P\.?\s?Eng\b|\blawyer\b|Engineer-in-Training|licensed/i;
export const REQUIRED_PROFILE = ["clientId", "business", "niche", "region", "keywords"];
const PROFILE_SLOT = "/*PROFILE*/null";
export const RECIPIENT_FIELDS = ["business", "role", "niche", "region", "keywords", "auditUrl"];
const OPERATOR_SLOT = "/*OPERATOR_DATA*/null";
const ONTARIO_SLOT = "/*ONTARIO*/null";
export const ONTARIO_LIMIT = 12;
const ONTARIO_FIELDS = ["id", "kind", "title", "owner", "place", "stage", "budget", "why", "sourceUrl"];
const OPERATOR_VALIDATE_SLOT = "/*OPERATOR_VALIDATE*/";
const OPERATOR_BLOCKS = [/<!--OPERATOR_START-->[\s\S]*?<!--OPERATOR_END-->/g, /\/\*OPERATOR_START\*\/[\s\S]*?\/\*OPERATOR_END\*\//g];
export const OPERATOR_TRACE = /OPERATOR_|MASTER PROMPT|pursuit researcher|preconstruction lead|SHARED INPUTS AND RULES|validateMatches|isOwner|Owner tools|registry|sharedWith/i;
const AUDIT_SLOT = "/*AUDIT*/null";
const PRICE_PATTERN = /\$\s?\d[\d,.]*\s*k?\s*(?:\/|per)\s*(?:mo|month|year|yr|hour|hr)\b|\bretainer\b|\bper month\b|\bmonthly fee\b|\b(?:normally|usually|regularly|fee|fees|price|priced|cost|costs|charge|charges|pay)\b[^.$]{0,30}\$\s?\d|\$\s?\d[\d,.]*\s*k?\s*(?:fee|value|off|discount)\b/i;
export const DISCOVERY_VALUE_LINE = "Normally $1,500, free for the first few firms.";
const AUDIT_PATTERN = new RegExp(`${PROFILE_PATTERN.source}|\\bstamp|\\bseal(?:ed|s)?\\b|\\bNic\\b`, "i");
export const REQUIRED_AUDIT = ["clientId", "business", "preparedAt", "summary", "sections", "beyond"];

export function validateProfile(profile) {
  const problems = [];
  for (const key of REQUIRED_PROFILE) if (!String(profile?.[key] ?? "").trim()) problems.push(`profile.${key} is required`);
  if (profile?.role && !["gc", "architect", "owner"].includes(profile.role)) problems.push("profile.role must be gc, architect or owner");
  for (const key of ["business", "niche", "keywords"]) {
    if (profile?.[key] && PROFILE_PATTERN.test(profile[key])) problems.push(`profile.${key} mentions owner-only wording`);
  }
  if (profile?.auditUrl != null && !/^https:\/\//i.test(String(profile.auditUrl))) problems.push("profile.auditUrl must be an https link");
  if (profile?.operator != null && (typeof profile.operator !== "object" || Array.isArray(profile.operator))) problems.push("profile.operator must be an object of owner-entered inputs");
  return problems;
}

export function sharedPack(profile, registry, { disclosed = false } = {}) {
  const key = (p) => `${String(p.niche).trim().toLowerCase()}|${String(p.region).trim().toLowerCase()}`;
  const clash = (registry ?? []).filter((other) => other.clientId !== profile.clientId && key(other) === key(profile));
  if (clash.length && !disclosed) {
    throw new Error(`${clash.map((c) => c.clientId).join(", ")} already has the ${profile.niche} pack for ${profile.region}. Pass disclosed: true only after both clients were told.`);
  }
  return clash.map((c) => c.clientId);
}

export function recipientProfile(profile, shared = []) {
  const out = {};
  for (const key of RECIPIENT_FIELDS) if (profile[key] != null && String(profile[key]).trim()) out[key] = profile[key];
  out.viewKey = createHash("sha256").update(String(profile.clientId)).digest("hex").slice(0, 12);
  if (shared.length) out.shared = true;
  return out;
}

export function operatorData(profile) {
  const firm = { business: profile.business, region: profile.region, niche: profile.niche };
  const inputs = profile.operator || {};
  return {
    defaultPreset: profile.role === "architect" ? "architect" : "gc",
    inputFields: INPUT_FIELDS,
    inputs,
    presets: Object.fromEntries(PRESET_IDS.map((id) => [id, { label: MASTER_PROMPTS[id].label, nowLabel: MASTER_PROMPTS[id].nowLabel, question: MASTER_PROMPTS[id].question, prompt: buildPrompt(id, firm, inputs), sample: classifySynthetic(id) }]))
  };
}

const json = (value) => JSON.stringify(value).replace(/</g, "\\u003c");
export const VERSION_TITLES = { architect: "Lead Magnet for Architects", gc: "Lead Magnet for Contractors", owner: "Lead Magnet for Owners", internal: "Lead Magnet Internal" };
const TITLE_TAG = "<title>Lead Magnet</title>";

export function ontarioForProfile(profile, sources, now) {
  if (!sources || profile.role === "owner") return [];
  return ontarioPipeline(profile.role === "architect" ? "architect" : "gc", sources, { now, region: String(profile.operator?.workLocation || ""), radiusKm: Number(profile.operator?.travelRadiusKm) || 0, jobBand: String(profile.operator?.jobBand || "") })
    .filter((item) => !OWNER_ONLY_PATTERN.test(Object.values(item).join(" ")))
    .slice(0, ONTARIO_LIMIT)
    .map((item) => Object.fromEntries(ONTARIO_FIELDS.map((key) => [key, item[key] ?? ""])));
}

export function buildClientCopy(template, profile, options = {}) {
  const problems = validateProfile(profile);
  if (problems.length) throw new Error(problems.join("; "));
  const shared = sharedPack(profile, options.registry, options);
  let out = template.replace(/\r\n/g, "\n");
  if (/OWNER_ONLY_|CLIENT_ONLY|\bOWN\(/.test(out)) throw new Error("The Lead Magnet template must not carry owner markers");
  for (const kind of ["<!--OPERATOR_", "/*OPERATOR_"]) {
    if (out.split(`${kind}START`).length !== out.split(`${kind}END`).length) throw new Error(`Unbalanced ${kind}START/END markers`);
  }
  if (options.operator) {
    if (out.split(OPERATOR_SLOT).length !== 2 || out.split(OPERATOR_VALIDATE_SLOT).length !== 2) throw new Error("Operator slots not found exactly once");
  } else {
    for (const block of OPERATOR_BLOCKS) out = out.replace(block, "");
    const trace = out.match(OPERATOR_TRACE);
    if (trace) throw new Error(`Owner tooling would ship to the client: ${trace[0]}`);
  }
  const leaked = out.match(OWNER_ONLY_PATTERN);
  if (leaked) throw new Error(`Owner-only text would ship to the client: ${leaked[0]}`);
  if (out.split(PROFILE_SLOT).length !== 2) throw new Error("Profile slot not found exactly once");
  out = out.replace(PROFILE_SLOT, () => json(recipientProfile(profile, shared)));
  if (out.split(ONTARIO_SLOT).length === 2) out = out.replace(ONTARIO_SLOT, () => json(ontarioForProfile(profile, options.ontario, options.now)));
  if (out.split(TITLE_TAG).length === 2) out = out.replace(TITLE_TAG, () => `<title>${options.operator ? VERSION_TITLES.internal : VERSION_TITLES[profile.role] || VERSION_TITLES.gc}</title>`);
  if (options.operator) {
    out = out.replace(OPERATOR_SLOT, () => json(operatorData(profile)));
    out = out.replace(OPERATOR_VALIDATE_SLOT, () => `const validateMatches = ${validateMatches.toString()};`);
  }
  return out;
}

const textOf = (value) => (value == null ? "" : typeof value === "object" ? Object.values(value).map(textOf).join(" ") : String(value));

export function validateAudit(audit) {
  const problems = [];
  for (const key of REQUIRED_AUDIT) {
    const v = audit?.[key];
    if (v == null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.length)) problems.push(`audit.${key} is required`);
  }
  const sections = Array.isArray(audit?.sections) ? audit.sections : [];
  const ids = new Set();
  sections.forEach((s, i) => {
    if (!/^[a-z][a-z0-9-]*$/.test(String(s?.id ?? ""))) problems.push(`audit.sections[${i}].id must be lowercase letters, digits and hyphens`);
    if (["short", "market", "map", "plan", "beyond"].includes(s?.id) || ids.has(s?.id)) problems.push(`audit.sections[${i}].id "${s?.id}" is taken`);
    ids.add(s?.id);
    if (!String(s?.title ?? "").trim()) problems.push(`audit.sections[${i}].title is required`);
    (Array.isArray(s?.findings) ? s.findings : []).forEach((f, j) => {
      if (!String(f?.title ?? "").trim()) problems.push(`audit.sections[${i}].findings[${j}].title is required`);
      if (!String(f?.basis ?? "").trim()) problems.push(`audit.sections[${i}].findings[${j}] needs a basis: say where it was seen`);
    });
  });
  if (audit?.valueLine != null && audit.valueLine !== DISCOVERY_VALUE_LINE) problems.push(`audit.valueLine must be exactly "${DISCOVERY_VALUE_LINE}"`);
  const text = textOf({ ...audit, valueLine: undefined });
  const leak = text.match(AUDIT_PATTERN);
  if (leak) problems.push(`audit mentions owner-only wording: ${leak[0]}`);
  const price = text.match(PRICE_PATTERN);
  if (price) problems.push(`audit states a price: ${price[0]}`);
  if (!/paid/i.test(textOf(audit?.beyond)) || !/consent/i.test(textOf(audit?.beyond))) problems.push("audit.beyond must say the operations audit is paid and needs consent");
  for (const url of text.match(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi) ?? []) if (!/^https:\/\//i.test(url)) problems.push(`audit links must be https: ${url}`);
  return problems;
}

export function buildDiscoveryAudit(template, audit) {
  const problems = validateAudit(audit);
  if (problems.length) throw new Error(problems.join("; "));
  const out = template.replace(/\r\n/g, "\n");
  const leaked = out.match(OWNER_ONLY_PATTERN);
  if (leaked) throw new Error(`Owner-only text would ship to the client: ${leaked[0]}`);
  if (out.split(AUDIT_SLOT).length !== 2) throw new Error("Audit slot not found exactly once");
  const safe = JSON.stringify(audit).replace(/</g, "\\u003c");
  return out.replace(AUDIT_SLOT, () => safe);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
  const here = path.dirname(fileURLToPath(import.meta.url));
  if (process.argv.includes("--audit")) {
    const [auditPath, auditOut] = args;
    if (!auditPath || !auditOut) {
      console.error("usage: node tools/lead-app/build-client-copy.mjs --audit <audit.json> <out.html>");
      process.exit(1);
    }
    const template = await readFile(path.join(here, "discovery-audit.html"), "utf8");
    await writeFile(auditOut, buildDiscoveryAudit(template, JSON.parse(await readFile(auditPath, "utf8"))));
    console.log(`wrote ${auditOut}`);
    process.exit(0);
  }
  const [profilePath, outPath, registryPath] = args;
  if (!profilePath || !outPath) {
    console.error("usage: node tools/lead-app/build-client-copy.mjs <profile.json> <out.html> [registry.json] [--disclosed] [--operator]");
    process.exit(1);
  }
  const template = await readFile(path.join(here, "lead-magnet.html"), "utf8");
  const profile = JSON.parse(await readFile(profilePath, "utf8"));
  const registry = registryPath ? JSON.parse(await readFile(registryPath, "utf8")) : [];
  const ontario = process.argv.includes("--no-ontario") ? null : await loadSources();
  await writeFile(outPath, buildClientCopy(template, profile, { registry, ontario, disclosed: process.argv.includes("--disclosed"), operator: process.argv.includes("--operator") }));
  console.log(`wrote ${outPath}`);
}
