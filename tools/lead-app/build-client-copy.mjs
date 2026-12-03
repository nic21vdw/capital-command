import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const OWNER_ONLY_PATTERN = /VB&S|vbs|clause\s*3\.2|clause32|\bNic\b|\bEIT\b|P\.?\s?Eng\b|\blawyer\b|london|Engineer-in-Training|licensed|\bstamp|\bseal\b/i;
const PROFILE_PATTERN = /VB&S|vbs|clause\s*3\.2|clause32|\bEIT\b|P\.?\s?Eng\b|\blawyer\b|Engineer-in-Training|licensed/i;
export const REQUIRED_PROFILE = ["clientId", "business", "niche", "region", "keywords"];
const PROFILE_SLOT = "/*PROFILE*/null";

export function validateProfile(profile) {
  const problems = [];
  for (const key of REQUIRED_PROFILE) if (!String(profile?.[key] ?? "").trim()) problems.push(`profile.${key} is required`);
  if (profile?.role && !["gc", "architect", "owner"].includes(profile.role)) problems.push("profile.role must be gc, architect or owner");
  for (const key of ["business", "niche", "keywords"]) {
    if (profile?.[key] && PROFILE_PATTERN.test(profile[key])) problems.push(`profile.${key} mentions owner-only wording`);
  }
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
  const [profilePath, outPath, registryPath] = args;
  if (!profilePath || !outPath) {
    console.error("usage: node tools/lead-app/build-client-copy.mjs <profile.json> <out.html> [registry.json] [--disclosed]");
    process.exit(1);
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const template = await readFile(path.join(here, "lead-magnet.html"), "utf8");
  const profile = JSON.parse(await readFile(profilePath, "utf8"));
  const registry = registryPath ? JSON.parse(await readFile(registryPath, "utf8")) : [];
  await writeFile(outPath, buildClientCopy(template, profile, { registry, disclosed: process.argv.includes("--disclosed") }));
  console.log(`wrote ${outPath}`);
}
