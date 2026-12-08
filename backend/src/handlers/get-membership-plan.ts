import type { APIGatewayProxyHandlerV2 } from 'aws-lambda';
import { getMembershipPlan } from '../lib/membership';
import { isPreflight, jsonResponse, preflightResponse } from '../lib/http';

/** GET /membership: the plan's price and sign-up fee (live from Square), plus the public Square IDs the
 * browser needs to show the card form. */
export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  if (isPreflight(event)) return preflightResponse(event);

  try {
    return jsonResponse(event, 200, await getMembershipPlan());
  } catch (err) {
    console.error('get-membership-plan failed', err);
    return jsonResponse(event, 500, { message: 'Failed to load membership details' });
  }
};
