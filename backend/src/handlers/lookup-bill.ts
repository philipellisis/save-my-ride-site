import type { APIGatewayProxyHandlerV2 } from 'aws-lambda';
import { findPayableJobs, searchWords } from '../lib/bill-pay';
import { getSquareWebConfig } from '../lib/square';
import { salesTaxRate } from '../lib/tax';
import { isWithinHourlyLimit } from '../lib/rate-limiter';
import { isPreflight, jsonResponse, preflightResponse } from '../lib/http';

const LOOKUP_LIMIT_PER_IP_PER_HOUR = 40;

/** POST /pay/lookup: finds unpaid jobs matching any part of a name or car ("phil", "civic", "2015 honda").
 * Returns only a masked name, the car and the amounts, plus the public IDs for the card form. */
export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  if (isPreflight(event)) return preflightResponse(event);

  try {
    const body = JSON.parse(event.body ?? '{}') as { query?: unknown };
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (query.length > 100 || searchWords(query).length === 0) {
      return jsonResponse(event, 400, { message: 'Type part of your name or your car (like “Civic” or “2015 Honda”).' });
    }

    const ip = event.requestContext?.http?.sourceIp ?? 'unknown';
    if (!(await isWithinHourlyLimit(`bill-lookup#${ip}`, LOOKUP_LIMIT_PER_IP_PER_HOUR))) {
      return jsonResponse(event, 429, { message: 'Too many searches. Please try again later or call us.' });
    }

    const jobs = await findPayableJobs(query);
    return jsonResponse(event, 200, {
      jobs,
      taxRate: salesTaxRate(),
      // The card form is only needed once something was found.
      square: jobs.length > 0 ? await getSquareWebConfig() : null,
    });
  } catch (err) {
    console.error('lookup-bill failed', err);
    return jsonResponse(event, 500, { message: 'Failed to look up your bill' });
  }
};
