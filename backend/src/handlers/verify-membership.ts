import type { APIGatewayProxyHandlerV2 } from 'aws-lambda';
import { hasValidCredentials, verifyMember } from '../lib/membership';
import { isWithinHourlyLimit } from '../lib/rate-limiter';
import { isPreflight, jsonResponse, preflightResponse } from '../lib/http';
import type { MemberCredentials, MemberLookupResponse } from '../types/domain';

const VERIFY_LIMIT_PER_IP_PER_HOUR = 15;

/**
 * POST /membership/verify: member "log in" with an email OR a phone number. The response is deliberately
 * limited to whether there's an active membership and the year/make/model of each covered vehicle. No
 * name, contact details, VIN or billing info, so this doesn't need to be a secure login.
 */
export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  if (isPreflight(event)) return preflightResponse(event);

  try {
    const body = JSON.parse(event.body ?? '{}') as Partial<MemberCredentials>;
    const credentials = {
      email: body.email?.trim() || undefined,
      phone: body.phone?.trim() || undefined,
    };
    if (!hasValidCredentials(credentials)) {
      return jsonResponse(event, 400, { message: 'Enter a valid email address or 10-digit phone number' });
    }

    // Slows down anyone trying to probe who's a member.
    const ip = event.requestContext?.http?.sourceIp ?? 'unknown';
    if (!(await isWithinHourlyLimit(`member-verify#${ip}`, VERIFY_LIMIT_PER_IP_PER_HOUR))) {
      return jsonResponse(event, 429, { message: 'Too many attempts. Please try again later or call us.' });
    }

    const status = await verifyMember(credentials);
    const response: MemberLookupResponse = { active: status.active, vehicles: status.vehicles };
    return jsonResponse(event, 200, response);
  } catch (err) {
    console.error('verify-membership failed', err);
    return jsonResponse(event, 500, { message: 'Failed to check membership' });
  }
};
