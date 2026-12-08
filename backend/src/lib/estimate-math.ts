import type { MemberPricing, RawRepairEstimate, RepairCatalogEntry, RepairEstimate } from '../types/domain';

/** Applies the CURRENT shop rate to a raw (hours + parts) estimate — used identically whether the
 * raw estimate just came from Bedrock, a fallback, or a cached quote, so a later shop-rate change
 * never retroactively changes what a past quote said, while still using today's rate for math. */
export function computeEstimate(
  raw: RawRepairEstimate,
  shopRatePerHour: number,
  repairs: RepairCatalogEntry[]
): RepairEstimate {
  const laborCost = round2(raw.estimatedHours * shopRatePerHour);
  const partsCostLow = round2(raw.partsCostLow);
  const partsCostHigh = round2(raw.partsCostHigh);

  return {
    estimatedHours: raw.estimatedHours,
    partsCostLow,
    partsCostHigh,
    laborCost,
    totalLow: round2(laborCost + partsCostLow),
    totalHigh: round2(laborCost + partsCostHigh),
    explanation: raw.explanation,
    member: memberPricing(laborCost, partsCostLow, partsCostHigh, repairs),
  };
}

/** Members pay parts only for covered work. The estimate gives one labor figure for the whole visit, so a
 * quote that mixes covered and uncovered jobs splits that labor by each job's share of the baseline hours. */
function memberPricing(
  laborCost: number,
  partsCostLow: number,
  partsCostHigh: number,
  repairs: RepairCatalogEntry[]
): MemberPricing {
  const totalBaseline = repairs.reduce((sum, r) => sum + r.baselineHours, 0);
  const coveredBaseline = repairs.filter((r) => r.memberCovered).reduce((sum, r) => sum + r.baselineHours, 0);
  const coveredShare = totalBaseline > 0 ? coveredBaseline / totalBaseline : 0;

  const memberLabor = round2(laborCost * (1 - coveredShare));
  return {
    coverage: coveredShare >= 1 ? 'all' : coveredShare <= 0 ? 'none' : 'partial',
    laborCost: memberLabor,
    totalLow: round2(memberLabor + partsCostLow),
    totalHigh: round2(memberLabor + partsCostHigh),
  };
}

/** Used when Bedrock is unavailable or the hourly AI call budget is used up: a straightforward
 * quote from the shop's own standard baseline numbers (summed across everything selected)
 * instead of an AI-generated one. */
export function fallbackEstimate(repairs: RepairCatalogEntry[]): RawRepairEstimate {
  return {
    estimatedHours: round2(repairs.reduce((sum, r) => sum + r.baselineHours, 0)),
    partsCostLow: repairs.reduce((sum, r) => sum + r.defaultPartsCostLow, 0),
    partsCostHigh: repairs.reduce((sum, r) => sum + r.defaultPartsCostHigh, 0),
    explanation:
      'This estimate uses our standard shop pricing for the work you selected. Final pricing will be confirmed at the shop.',
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
