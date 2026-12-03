const LEGAL = new Set(["inc", "incorporated", "ltd", "limited", "llp", "lp", "corp", "corporation", "co", "company", "the", "ltee", "ltée", "group", "groupe", "canada", "ontario"]);

/** A company name reduced to the words that identify it: lower case, no punctuation, no legal suffix. "Smith Architects Inc." and "SMITH ARCHITECTS" both become "smith architects". */
export function companyKey(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((word) => word && !LEGAL.has(word))
    .join(" ");
}

export function domainKey(value: string): string {
  const text = value.trim().toLowerCase();
  if (!text) return "";
  try {
    const host = new URL(/^https?:\/\//.test(text) ? text : `https://${text}`).hostname;
    return host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** True when a blocklist entry (a company name or a website/domain) names this firm. Names match on their identifying words, so a suffix, case or punctuation difference still matches; a one-word entry must match the whole name, so "Smith" does not block "Smith Construction" unless the firm is just "Smith". */
export function blocklistMatch(entry: string, firm: { name: string; website?: string }): boolean {
  const raw = entry.trim();
  if (!raw) return false;
  const entryDomain = /\.[a-z]{2,}$/i.test(raw.replace(/\/.*$/, "")) ? domainKey(raw) : "";
  if (entryDomain) return Boolean(firm.website) && domainKey(firm.website ?? "") === entryDomain;
  const a = companyKey(raw);
  const b = companyKey(firm.name);
  if (!a || !b) return false;
  if (a === b) return true;
  const words = a.split(" ");
  if (words.length < 2) return false;
  return ` ${b} `.includes(` ${a} `) || (` ${a} `.includes(` ${b} `) && b.split(" ").length >= 2);
}
