const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SCALES = ["", " thousand", " million", " billion"];
const SUFFIX_SCALE: Record<string, string> = { k: "thousand", m: "million", b: "billion" };
const YEAR_LEAD = /\b(in|since|by|until|till|from|of|year|before|after|circa|during)\s+$/i;

function underHundred(n: number): string {
  if (n < 20) return ONES[n];
  const tens = TENS[Math.floor(n / 10)];
  return n % 10 === 0 ? tens : `${tens} ${ONES[n % 10]}`;
}

function underThousand(n: number): string {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  if (hundreds === 0) return underHundred(rest);
  return rest === 0 ? `${ONES[hundreds]} hundred` : `${ONES[hundreds]} hundred ${underHundred(rest)}`;
}

export function integerToWords(n: number): string | null {
  if (!Number.isInteger(n) || n < 0 || n > 999_999_999_999) return null;
  if (n === 0) return "zero";
  const groups: string[] = [];
  let rest = n;
  for (let scale = 0; rest > 0; scale += 1) {
    const chunk = rest % 1000;
    if (chunk > 0) groups.unshift(`${underThousand(chunk)}${SCALES[scale]}`);
    rest = Math.floor(rest / 1000);
  }
  return groups.join(" ");
}

function yearToWords(year: number): string {
  if (year === 2000) return "two thousand";
  if (year > 2000 && year < 2010) return `two thousand ${ONES[year - 2000]}`;
  const lead = underHundred(Math.floor(year / 100));
  const tail = year % 100;
  if (tail === 0) return `${lead} hundred`;
  return `${lead} ${tail < 10 ? `oh ${ONES[tail]}` : underHundred(tail)}`;
}

function decimalToWords(parts: string[]): string | null {
  const [head, ...rest] = parts;
  if (head.length > 1 && head.startsWith("0")) return null;
  const headWords = integerToWords(Number(head));
  if (!headWords) return null;
  const tails = rest.map((part) => part.split("").map((digit) => ONES[Number(digit)]).join(" "));
  return [headWords, ...tails].join(" point ");
}

const NUMBER_TOKEN = /(?<![\w.\-/:,])(\$)?(\d+(?:,\d{3})*(?:\.\d+)*)(%|[kKmMbB](?!\w))?(?![\w\-/:])(?!\.\d)/g;

function convert(match: string, dollar: string | undefined, raw: string, suffix: string | undefined, offset: number, source: string): string {
  const hasCommas = raw.includes(",");
  const parts = raw.replace(/,/g, "").split(".");
  if (hasCommas && parts.length > 2) return match;
  if (parts.length > 3) return match;
  if (parts.length === 3 && parts[2].length === 4) return match;

  if (dollar) {
    const scale = suffix && suffix !== "%" ? SUFFIX_SCALE[suffix.toLowerCase()] : undefined;
    if (suffix === "%") return match;
    if (scale) {
      const spoken = decimalToWords(parts);
      return spoken && parts.length <= 2 ? `${spoken} ${scale} dollars` : match;
    }
    if (parts.length > 2) return match;
    const dollars = integerToWords(Number(parts[0]));
    if (!dollars || (parts[0].length > 1 && parts[0].startsWith("0"))) return match;
    const unit = Number(parts[0]) === 1 ? "dollar" : "dollars";
    if (parts.length === 1) return `${dollars} ${unit}`;
    if (parts[1].length !== 2) return match;
    const cents = Number(parts[1]);
    if (cents === 0) return `${dollars} ${unit}`;
    return `${dollars} ${unit} and ${integerToWords(cents)} ${cents === 1 ? "cent" : "cents"}`;
  }

  if (suffix === "%") {
    if (hasCommas) return match;
    const spoken = parts.length === 1 ? integerToWords(Number(parts[0])) : decimalToWords(parts);
    return spoken ? `${spoken} percent` : match;
  }
  if (suffix) return match;

  if (parts.length >= 2) {
    if (hasCommas) return match;
    const spoken = decimalToWords(parts);
    return spoken ?? match;
  }

  if (!hasCommas && /^(19|20)\d{2}$/.test(raw) && YEAR_LEAD.test(source.slice(Math.max(0, offset - 12), offset))) {
    return yearToWords(Number(raw));
  }
  return match;
}

export function spellOutNumbers(text: string): string {
  return text.replace(NUMBER_TOKEN, convert);
}
