import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const OWNER_ONLY_PATTERN = /VB&S|vbs|clause\s*3\.2|clause32|\bNic\b|\bEIT\b|P\.?\s?Eng\b|\blawyer\b|london|Engineer-in-Training|licensed|\bstamp|\bseal\b/i;
const PROFILE_PATTERN = /VB&S|vbs|clause\s*3\.2|clause32|\bEIT\b|P\.?\s?Eng\b|\blawyer\b|Engineer-in-Training|licensed/i;
export const REQUIRED_PROFILE = ["clientId", "business", "niche", "region", "keywords"];
const PROFILE_SLOT = "/*PROFILE*/null";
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

export function buildClientCopy(template, profile, options = {}) {
  const problems = validateProfile(profile);
  if (problems.length) throw new Error(problems.join("; "));
  const shared = sharedPack(profile, options.registry, options);
  const out = template.replace(/\r\n/g, "\n");
  if (/OWNER_ONLY_|CLIENT_ONLY|\bOWN\(/.test(out)) throw new Error("The Lead Magnet template must not carry owner markers");
  const leaked = out.match(OWNER_ONLY_PATTERN);
  if (leaked) throw new Error(`Owner-only text would ship to the client: ${leaked[0]}`);
  if (out.split(PROFILE_SLOT).length !== 2) throw new Error("Profile slot not found exactly once");
  const safe = JSON.stringify({ ...profile, sharedWith: shared }).replace(/</g, "\\u003c");
  return out.replace(PROFILE_SLOT, () => safe);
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
    console.error("usage: node tools/lead-app/build-client-copy.mjs <profile.json> <out.html> [registry.json] [--disclosed]");
    process.exit(1);
  }
  const template = await readFile(path.join(here, "lead-magnet.html"), "utf8");
  const profile = JSON.parse(await readFile(profilePath, "utf8"));
  const registry = registryPath ? JSON.parse(await readFile(registryPath, "utf8")) : [];
  await writeFile(outPath, buildClientCopy(template, profile, { registry, disclosed: process.argv.includes("--disclosed") }));
  console.log(`wrote ${outPath}`);
}
