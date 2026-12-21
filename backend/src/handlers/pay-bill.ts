import type { APIGatewayProxyHandlerV2 } from 'aws-lambda';
import { getPayableJob, recordOnlinePayment } from '../lib/bill-pay';
import { SquareApiError, chargeCardToken, getShopLocationId } from '../lib/square';
import { acquireLock, releaseLock } from '../lib/dynamo';
import { notifyOnlinePayment, notifyStaffAlert } from '../lib/discord';
import { isWithinHourlyLimit } from '../lib/rate-limiter';
import { isPreflight, jsonResponse, preflightResponse } from '../lib/http';

const PAY_LIMIT_PER_IP_PER_HOUR = 10;
/** Across everyone. Far more than the shop's real online payments, but it caps card testing from many IPs. */
const PAY_LIMIT_PER_HOUR = 30;
const LOCK_SECONDS = 120;

interface PayBillBody {
  recordId: string;
  /** The balance the customer was shown. If the job's balance changed since, nothing is charged. */
  expectedAmount: number;
  /** Single-use token from Square's Web Payments card form. */
  cardToken: string;
}

/**
 * POST /pay: charges the balance due on one job and records it on the Work record the way the portal's
 * Terminal payments are recorded. The amount is always computed here from a fresh read of the job in
 * Airtable, never taken from the browser.
 */
export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  if (isPreflight(event)) return preflightResponse(event);

  let body: Partial<PayBillBody>;
  try {
    body = JSON.parse(event.body ?? '{}') as Partial<PayBillBody>;
  } catch {
    return jsonResponse(event, 400, { message: 'Invalid request' });
  }
  if (typeof body.recordId !== 'string' || typeof body.cardToken !== 'string' || typeof body.expectedAmount !== 'number') {
    return jsonResponse(event, 400, { message: 'Missing payment details' });
  }

  const ip = event.requestContext?.http?.sourceIp ?? 'unknown';
  const lockName = `bill-pay#${body.recordId}`;
  let locked = false;
  try {
    if (
      !(await isWithinHourlyLimit(`bill-pay#${ip}`, PAY_LIMIT_PER_IP_PER_HOUR)) ||
      !(await isWithinHourlyLimit('bill-pay', PAY_LIMIT_PER_HOUR))
    ) {
      return jsonResponse(event, 429, { message: 'Too many payment attempts. Please try again later or call us.' });
    }

    // One payment attempt per job at a time, so a double click or a second tab can't charge twice.
    locked = await acquireLock(lockName, LOCK_SECONDS);
    if (!locked) {
      return jsonResponse(event, 409, { message: 'A payment for this job is already being processed. Please wait a moment.' });
    }

    const found = await getPayableJob(body.recordId);
    if (!found) {
      return jsonResponse(event, 404, { message: 'This bill is already paid or could not be found. Please call us.' });
    }
    const { job, customerName } = found;
    if (job.paymentInProgressAtShop) {
      return jsonResponse(event, 409, {
        message: 'A payment for this job is in progress at the shop right now. Please check with us before paying online.',
      });
    }
    if (Math.abs(job.balance - body.expectedAmount) > 0.005) {
      return jsonResponse(event, 409, {
        message: `The amount due changed to $${job.balance.toFixed(2)}. Please review it and try again.`,
        job,
      });
    }

    let payment;
    try {
      payment = await chargeCardToken(
        body.cardToken,
        await getShopLocationId(),
        job.balance,
        job.id,
        `${job.vehicle} - ${customerName} (paid online)`
      );
    } catch (err) {
      if (err instanceof SquareApiError && err.isCardError) {
        const code = err.errors[0]?.code;
        return jsonResponse(event, 402, {
          message: `Your card was declined${code ? ` (${code.replace(/_/g, ' ').toLowerCase()})` : ''}. Please check the details or try a different card.`,
        });
      }
      throw err;
    }

    // The customer has paid. From here on a failure is the shop's to fix by hand, never the customer's.
    let paidInFull = false;
    let remaining = 0;
    try {
      ({ paidInFull, remaining } = await recordOnlinePayment(job.id, job.balance, payment.id));
    } catch (err) {
      console.error(`pay-bill: payment ${payment.id} succeeded but Airtable update failed for ${job.id}`, err);
      paidInFull = true;
      await notifyStaffAlert(
        `${customerName} paid $${job.balance.toFixed(2)} online for their ${job.vehicle} ` +
          `(Square payment ${payment.id}, Airtable record ${job.id}), but updating Airtable failed: ` +
          `${err instanceof Error ? err.message : String(err)}. Record the payment on the job by hand.`
      );
    }

    await notifyOnlinePayment({
      customerName,
      vehicle: job.vehicle,
      amount: job.balance,
      paidInFull,
      remaining,
    });

    return jsonResponse(event, 200, {
      amountCharged: job.balance,
      paidInFull,
      remaining,
      receiptUrl: payment.receiptUrl,
    });
  } catch (err) {
    console.error('pay-bill failed', err);
    return jsonResponse(event, 500, {
      message: 'We could not process your payment, and your card was not charged. Please try again or call us.',
    });
  } finally {
    if (locked) await releaseLock(lockName).catch((err) => console.error('pay-bill: releasing lock failed', err));
  }
};
