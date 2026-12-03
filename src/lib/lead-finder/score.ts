import type { Firm, Role } from "@/lib/lead-finder/awards";

/**
 * Bigger-ticket firms only (Nic, 2026-12-03): a lead must be a firm that can pay $2,000 a month and
 * get more than that back. Public award value is the size signal we can read. Architects are paid
 * fees and GCs are paid the build, so the bars differ. A firm whose awards carry no values is kept
 * only on a track record of several wins, and is flagged.
 */

export const SIZE_BAR: Record<Role, { total: number; largest: number }> = {
  architect: { total: 250_000, largest: 100_000 },
  gc: { total: 2_000_000, largest: 1_000_000 }
};
export const UNKNOWN_VALUE_MIN_AWARDS = 3;

export type Size = { keep: boolean; known: boolean; reason: string };

const dollars = (value: number) => `$${Math.round(value).toLocaleString("en-CA")}`;

export function sizeOf(firm: Firm): Size {
  const bar = SIZE_BAR[firm.role];
  const known = firm.totalValue > 0;
  const wins = `${firm.awardCount} public win${firm.awardCount === 1 ? "" : "s"}`;
  if (!known) {
    return firm.awardCount >= UNKNOWN_VALUE_MIN_AWARDS
      ? { keep: true, known, reason: `${wins}, values not published` }
      : { keep: false, known, reason: "too few wins and no published values" };
  }
  if (firm.totalValue >= bar.total || firm.largestValue >= bar.largest) return { keep: true, known, reason: `${dollars(firm.totalValue)} won across ${wins}` };
  return { keep: false, known, reason: `under the size bar (${dollars(firm.totalValue)} won)` };
}

/** 0-100. Size (60): won value against the role's bar, log scale, full marks at 10x the bar. Track record (25): wins, full at 5. Open work (15): sample items, full at 10. Freshness is not scored. */
export function fitScore(firm: Firm, sampleItems: number): number {
  const bar = SIZE_BAR[firm.role].total;
  const size = firm.totalValue > 0 ? Math.min(1, Math.max(0, Math.log10(firm.totalValue / (bar / 10)) / 2)) : 0.35;
  const record = Math.min(1, firm.awardCount / 5);
  const open = Math.min(1, sampleItems / 10);
  return Math.round(60 * size + 25 * record + 15 * open);
}
