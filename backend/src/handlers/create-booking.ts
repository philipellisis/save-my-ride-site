import { randomUUID } from 'node:crypto';
import type { APIGatewayProxyEventV2, APIGatewayProxyHandlerV2 } from 'aws-lambda';
import { createWorkRecord } from '../lib/airtable-client';
import { putAppointment, queryFutureAppointments } from '../lib/dynamo';
import { DEFAULT_BUSINESS_HOURS, hasConflict } from '../lib/availability';
import { notifyNewBooking } from '../lib/discord';
import { resolveRepairs } from '../lib/repair-catalog';
import { isPreflight, jsonResponse, preflightResponse } from '../lib/http';
import type { BookingRequestBody } from '../types/domain';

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

    const details = body.freeformDescription?.trim();
    const isOther = repairs.some((r) => r.key === 'other');
    const requestedWork = repairs
      .filter((r) => r.key !== 'other')
      .map((r) => `- ${r.label}`);

    const notes = [
      'Requested work:',
      ...requestedWork,
      ...(isOther ? [`- Other: ${details || '(no description provided)'}`] : []),
      ...(!isOther && details ? ['', `Customer details: ${details}`] : []),
      '',
      '--- AI Estimate Reasoning ---',
      body.estimate!.explanation,
      `Estimated: ${estimatedHours}h labor, parts $${body.estimate!.partsCostLow}-$${body.estimate!.partsCostHigh}, total $${body.estimate!.totalLow}-$${body.estimate!.totalHigh}`,
    ].join('\n');

    const quotedParts =
      Math.round(((body.estimate!.partsCostLow + body.estimate!.partsCostHigh) / 2) * 100) / 100;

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
      QuotedAmount: Math.round(((body.estimate!.totalLow + body.estimate!.totalHigh) / 2) * 100) / 100,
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
      totalLow: body.estimate!.totalLow,
      totalHigh: body.estimate!.totalHigh,
    });

    return jsonResponse(event, 201, { recordId });
  } catch (err) {
    console.error('create-booking failed', err);
    return jsonResponse(event, 500, { message: 'Failed to create booking' });
  }
};

function badRequest(event: APIGatewayProxyEventV2, message: string) {
  return jsonResponse(event, 400, { message });
}
