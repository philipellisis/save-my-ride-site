import { randomUUID } from 'node:crypto';
import type { APIGatewayProxyEventV2, APIGatewayProxyHandlerV2 } from 'aws-lambda';
import { createWorkRecord } from '../lib/airtable-client';
import { putAppointment, queryFutureAppointments } from '../lib/dynamo';
import { DEFAULT_BUSINESS_HOURS, hasConflict } from '../lib/availability';
import { notifyNewBooking } from '../lib/discord';
import { resolveRepairs } from '../lib/repair-catalog';
import { isPreflight, jsonResponse, preflightResponse } from '../lib/http';
import { hasValidCredentials, vehicleKey, vehicleKeyOf, verifyMember } from '../lib/membership';
import type { BookingRequestBody, MemberCredentials, RepairEstimate } from '../types/domain';

const CONFLICT_CHECK_WINDOW_DAYS = 60;

export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  if (isPreflight(event)) return preflightResponse(event);

  try {
    const body = JSON.parse(event.body ?? '{}') as Partial<BookingRequestBody>;

    const missing = [
      'customerName',
      'customerContactInfo',
      'year',
      'make',
      'model',
      'scheduledWorkDate',
      'estimate',
    ].filter((key) => !(body as Record<string, unknown>)[key]);

    if (missing.length > 0) {
      return badRequest(event, `Missing required fields: ${missing.join(', ')}`);
    }
    if (!Array.isArray(body.repairKeys) || body.repairKeys.length === 0) {
      return badRequest(event, 'At least one repairKeys entry is required');
    }

    const resolved = resolveRepairs([...new Set(body.repairKeys)]);
    if ('unknownKey' in resolved) {
      return badRequest(event, `Unknown repair: ${resolved.unknownKey}`);
    }
    const { repairs } = resolved;

    // Airtable's Year is a number field and rejects strings, so normalize whatever the client sent.
    const year = Number(body.year);
    if (!Number.isInteger(year) || year < 1900 || year > 2100) {
      return badRequest(event, 'year must be a valid 4-digit year');
    }

    const estimatedHours = body.estimate!.estimatedHours;

    const earliestBookable = Date.now() + DEFAULT_BUSINESS_HOURS.minLeadHours * 3600 * 1000;
    if (new Date(body.scheduledWorkDate!).getTime() < earliestBookable) {
      return badRequest(
        event,
        `Appointments must be scheduled at least ${DEFAULT_BUSINESS_HOURS.minLeadHours} hours in advance.`
      );
    }

    const busyIntervals = await queryFutureAppointments(CONFLICT_CHECK_WINDOW_DAYS);
    if (hasConflict(body.scheduledWorkDate!, estimatedHours, busyIntervals)) {
      return jsonResponse(event, 409, { message: 'That time slot was just booked. Please pick another.' });
    }

    const estimate = body.estimate!;
    const membership = await checkMembership(body.member, vehicleKey(year, body.make!, body.model!));
    const isMember = membership.status === 'verified' && !!estimate.member;
    // Members are quoted parts only for covered labor; everyone else gets the standard total.
    const quotedTotalLow = isMember ? estimate.member.totalLow : estimate.totalLow;
    const quotedTotalHigh = isMember ? estimate.member.totalHigh : estimate.totalHigh;

    const details = body.freeformDescription?.trim();
    const isOther = repairs.some((r) => r.key === 'other');
    const requestedWork = repairs
      .filter((r) => r.key !== 'other')
      .map((r) => `- ${r.label}${isMember && !r.memberCovered ? ' (labor NOT covered by membership)' : ''}`);

    const notes = [
      ...membershipNotes(membership, estimate),
      'Requested work:',
      ...requestedWork,
      ...(isOther ? [`- Other: ${details || '(no description provided)'}`] : []),
      ...(!isOther && details ? ['', `Customer details: ${details}`] : []),
      '',
      '--- AI Estimate Reasoning ---',
      estimate.explanation,
      `Estimated: ${estimatedHours}h labor, parts $${estimate.partsCostLow}-$${estimate.partsCostHigh}, total $${estimate.totalLow}-$${estimate.totalHigh}`,
    ].join('\n');

    const quotedParts = Math.round(((estimate.partsCostLow + estimate.partsCostHigh) / 2) * 100) / 100;

    const recordId = await createWorkRecord({
      AutoWorkID: randomUUID(),
      CustomerName: body.customerName!,
      CustomerContactInfo: body.customerContactInfo!,
      CustomerAddress: body.customerAddress,
      Year: year,
      Make: body.make!,
      Model: body.model!,
      ScheduledWorkDate: body.scheduledWorkDate!,
      QuotedHours: estimatedHours,
      QuotedParts: quotedParts,
      QuotedAmount: Math.round(((quotedTotalLow + quotedTotalHigh) / 2) * 100) / 100,
      // Waived only when every selected service is fee-exempt (i.e. an oil change on its own).
      ShopFee: repairs.some((r) => r.shopFee),
      State: 'Pending',
      Notes: notes,
    });

    await putAppointment({
      recordId,
      scheduledWorkDate: body.scheduledWorkDate!,
      estimatedHours,
    });

    await notifyNewBooking({
      customerName: body.customerName!,
      customerContactInfo: body.customerContactInfo!,
      customerAddress: body.customerAddress,
      vehicle: `${year} ${body.make} ${body.model}`,
      services: repairs.map((r) => r.label),
      scheduledWorkDate: body.scheduledWorkDate!,
      estimatedHours,
      totalLow: quotedTotalLow,
      totalHigh: quotedTotalHigh,
      isMember,
    });

    return jsonResponse(event, 201, { recordId });
  } catch (err) {
    console.error('create-booking failed', err);
    return jsonResponse(event, 500, { message: 'Failed to create booking' });
  }
};

type MembershipCheck =
  | { status: 'none' }
  | { status: 'verified'; customerName: string }
  | { status: 'other-vehicle'; customerName: string; coveredVehicles: string[] }
  | { status: 'unverified'; identifier: string };

/** The site's member flag comes from the browser, so it's re-checked against Airtable/Square here, and
 * member pricing only applies to a vehicle that's on the membership. A failed check never blocks the
 * booking: it's booked at standard pricing and flagged for staff. */
async function checkMembership(member: MemberCredentials | undefined, bookedVehicle: string): Promise<MembershipCheck> {
  if (!hasValidCredentials(member)) return { status: 'none' };
  const identifier = [member.email, member.phone].filter(Boolean).join(' / ');
  try {
    const result = await verifyMember(member);
    if (result.active) {
      const customerName = result.customerName ?? identifier;
      return result.vehicles.some((v) => vehicleKeyOf(v) === bookedVehicle)
        ? { status: 'verified', customerName }
        : { status: 'other-vehicle', customerName, coveredVehicles: result.vehicles.map((v) => v.label) };
    }
  } catch (err) {
    console.error('create-booking membership check failed', err);
  }
  return { status: 'unverified', identifier };
}

function membershipNotes(membership: MembershipCheck, estimate: RepairEstimate): string[] {
  switch (membership.status) {
    case 'verified':
      return [
        estimate.member
          ? `*** MEMBER: ${membership.customerName}. Quoted parts only for covered labor ` +
            `(member total $${estimate.member.totalLow}-$${estimate.member.totalHigh}, ` +
            `standard $${estimate.totalLow}-$${estimate.totalHigh}). ***`
          : `*** MEMBER: ${membership.customerName}. Quoted at standard pricing; apply covered labor at the shop. ***`,
        '',
      ];
    case 'other-vehicle':
      return [
        `*** ${membership.customerName} is a member, but this vehicle isn't on their membership ` +
          `(covered: ${membership.coveredVehicles.join(', ') || 'none listed'}), so it was quoted at standard ` +
          'pricing. ***',
        '',
      ];
    case 'unverified':
      return [
        `*** Customer said they're a member (${membership.identifier}) but it couldn't be verified, so this ` +
          'was quoted at standard pricing. Check before starting work. ***',
        '',
      ];
    default:
      return [];
  }
}

function badRequest(event: APIGatewayProxyEventV2, message: string) {
  return jsonResponse(event, 400, { message });
}
