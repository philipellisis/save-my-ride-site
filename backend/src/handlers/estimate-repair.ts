import type { APIGatewayProxyEventV2, APIGatewayProxyHandlerV2 } from 'aws-lambda';
import { getAiRepairEstimate } from '../lib/bedrock';
import { repairCatalog, resolveRepairs } from '../lib/repair-catalog';
import { computeEstimate, fallbackEstimate } from '../lib/estimate-math';
import { getCachedQuote, saveQuote, type QuoteCacheKey } from '../lib/quote-cache';
import { isWithinAiRateLimit } from '../lib/rate-limiter';
import { isPreflight, jsonResponse, preflightResponse } from '../lib/http';
import type { EstimateRequestBody, RawRepairEstimate, RepairCatalogEntry } from '../types/domain';

const MAX_DETAILS_LENGTH = 500;
const MAX_REPAIRS_PER_QUOTE = 15;

export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  if (isPreflight(event)) return preflightResponse(event);

  try {
    const body = JSON.parse(event.body ?? '{}') as Partial<EstimateRequestBody>;

    if (!body.year || !body.make || !body.model || !Array.isArray(body.repairKeys) || body.repairKeys.length === 0) {
      return badRequest(event, 'year, make, model, and at least one repairKeys entry are required');
    }
    if (body.repairKeys.length > MAX_REPAIRS_PER_QUOTE) {
      return badRequest(event, `No more than ${MAX_REPAIRS_PER_QUOTE} services can be quoted at once`);
    }

    const repairKeys = [...new Set(body.repairKeys)];
    const resolved = resolveRepairs(repairKeys);
    if ('unknownKey' in resolved) {
      return badRequest(event, `Unknown repair: ${resolved.unknownKey}`);
    }
    const { repairs } = resolved;

    const details = body.freeformDescription?.trim() || undefined;
    if (repairKeys.includes('other') && !details) {
      return badRequest(event, 'A description is required when the repair is "other"');
    }
    if ((details?.length ?? 0) > MAX_DETAILS_LENGTH) {
      return badRequest(event, `Description must be ${MAX_DETAILS_LENGTH} characters or fewer`);
    }

    const quoteKey: QuoteCacheKey = {
      year: body.year,
      make: body.make,
      model: body.model,
      repairKeys,
      freeformDescription: details,
    };

    const raw = await getRawEstimate(quoteKey, repairs);
    const estimate = computeEstimate(raw, repairCatalog.shopRatePerHour, repairs);

    return jsonResponse(event, 200, estimate);
  } catch (err) {
    console.error('estimate-repair failed', err);
    return jsonResponse(event, 500, { message: 'Failed to generate estimate' });
  }
};

async function getRawEstimate(quoteKey: QuoteCacheKey, repairs: RepairCatalogEntry[]): Promise<RawRepairEstimate> {
  const cached = await getCachedQuote(quoteKey);
  if (cached) {
    return cached;
  }

  let raw: RawRepairEstimate;

  const withinBudget = await isWithinAiRateLimit();
  if (!withinBudget) {
    console.warn('Hourly AI rate limit reached, using standard shop pricing instead');
    raw = fallbackEstimate(repairs);
  } else {
    try {
      // "Other" can be ticked alongside catalog services. When it is, the description IS that other work;
      // otherwise it's optional extra detail about the services that were ticked.
      const hasOther = quoteKey.repairKeys.includes('other');
      raw = await getAiRepairEstimate({
        year: quoteKey.year,
        make: quoteKey.make,
        model: quoteKey.model,
        repairs: repairs
          .filter((r) => r.key !== 'other')
          .map((r) => ({ label: r.label, baselineHours: r.baselineHours })),
        otherWork: hasOther ? quoteKey.freeformDescription : undefined,
        additionalDetails: hasOther ? undefined : quoteKey.freeformDescription,
        shopRatePerHour: repairCatalog.shopRatePerHour,
      });
    } catch (err) {
      console.error('Bedrock estimate failed, using standard shop pricing instead', err);
      raw = fallbackEstimate(repairs);
    }
  }

  await saveQuote(quoteKey, raw);
  return raw;
}

function badRequest(event: APIGatewayProxyEventV2, message: string) {
  return jsonResponse(event, 400, { message });
}
