import type { APIGatewayProxyEventV2, APIGatewayProxyHandlerV2 } from 'aws-lambda';
import {
  COMMITMENTS,
  attachAgreement,
  createSubscriberRecord,
  currentVehiclesForCustomer,
  isValidEmail,
  isValidPhone,
  signupFee,
  signupFeeTax,
  vehicleKey,
  vehicleKeyOf,
} from '../lib/membership';
import {
  SquareApiError,
  chargeCardOnFile,
  createSubscription,
  findOrCreateCustomer,
  getShopLocationId,
  getSubscriptionPlan,
  refundPayment,
  saveCardOnFile,
  toE164,
  type CardPayment,
  type SquareSubscription,
  type SubscriptionPlan,
} from '../lib/square';
import { renderSignedAgreement, type AgreementValues } from '../lib/agreement';
import { notifyNewMember, notifyStaffAlert } from '../lib/discord';
import { isWithinHourlyLimit } from '../lib/rate-limiter';
import { isPreflight, jsonResponse, preflightResponse } from '../lib/http';
import type { MembershipSignupBody } from '../types/domain';

// Sign-up saves and charges cards, so it's throttled hard against card-testing bots. Real sign-ups at a
// one-location shop are a handful a day.
const SIGNUP_LIMIT_PER_IP_PER_HOUR = 5;
const SIGNUP_LIMIT_GLOBAL_PER_HOUR = 30;

const normalizeName = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();

function validate(body: Partial<MembershipSignupBody>): string | null {
  const required = ['firstName', 'lastName', 'email', 'phone', 'vehicleMake', 'vehicleModel', 'cardToken'] as const;
  const missing = required.filter((key) => !String(body[key] ?? '').trim());
  if (missing.length > 0) return `Missing required fields: ${missing.join(', ')}`;

  if (!isValidEmail(body.email!)) return 'Please enter a valid email address.';
  if (!isValidPhone(body.phone!)) return 'Please enter a 10-digit phone number.';

  const year = Number(body.vehicleYear);
  if (!Number.isInteger(year) || year < 1900 || year > 2100) return 'Vehicle year must be a valid 4-digit year.';
  if (body.vin && !/^[A-HJ-NPR-Z0-9]{11,17}$/i.test(body.vin.trim())) return 'VIN should be 11–17 letters and numbers.';
  if (body.mileage != null && (!Number.isFinite(body.mileage) || body.mileage < 0)) return 'Mileage must be a positive number.';

  if (body.option !== 'A' && body.option !== 'B') return 'Please choose enrollment Option A or B.';
  if (!/^[A-Za-z.\- ]{1,6}$/.test(body.initials?.trim() ?? '')) return 'Please enter your initials.';
  if (normalizeName(body.signatureName ?? '') !== normalizeName(`${body.firstName} ${body.lastName}`)) {
    return 'Your typed signature must match your first and last name.';
  }
  if (body.agreedToTerms !== true) return 'You must agree to the Membership Agreement.';
  if (body.authorizedRecurringCharges !== true) return 'You must authorize the recurring monthly charge.';
  return null;
}

function cardDeclined(event: APIGatewayProxyEventV2, err: SquareApiError) {
  const code = err.errors[0]?.code;
  return jsonResponse(event, 402, {
    message: `Your card was declined${code ? ` (${code.replace(/_/g, ' ').toLowerCase()})` : ''}. Please check the details or try a different card.`,
  });
}

/** POST /membership: enrolls a new member online, the same way the portal does in the shop. */
export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  if (isPreflight(event)) return preflightResponse(event);

  let body: Partial<MembershipSignupBody>;
  try {
    body = JSON.parse(event.body ?? '{}') as Partial<MembershipSignupBody>;
  } catch {
    return jsonResponse(event, 400, { message: 'Invalid request' });
  }

  const problem = validate(body);
  if (problem) return jsonResponse(event, 400, { message: problem });
  const input = body as MembershipSignupBody;

  const ip = event.requestContext?.http?.sourceIp ?? 'unknown';
  try {
    const withinLimits =
      (await isWithinHourlyLimit(`member-signup#${ip}`, SIGNUP_LIMIT_PER_IP_PER_HOUR)) &&
      (await isWithinHourlyLimit('member-signup', SIGNUP_LIMIT_GLOBAL_PER_HOUR));
    if (!withinLimits) {
      return jsonResponse(event, 429, {
        message: 'Too many sign-up attempts right now. Please try again later or call us at (440) 336-3788.',
      });
    }
  } catch (err) {
    console.error('create-membership rate limit check failed', err);
    return jsonResponse(event, 500, { message: 'Something went wrong. Please try again.' });
  }

  const firstName = input.firstName.trim();
  const lastName = input.lastName.trim();
  const customerName = `${firstName} ${lastName}`;
  const email = input.email.trim();
  const phone = toE164(input.phone);
  const vehicleMakeModel = `${input.vehicleMake.trim()} ${input.vehicleModel.trim()}`;
  const vehicle = `${input.vehicleYear} ${vehicleMakeModel}`;
  const commitment = COMMITMENTS[input.option];
  const chargeFee = input.option === 'A' && signupFee() > 0;
  const feeTotal = signupFee() + signupFeeTax();

  // ---- Square: customer, card, fee, subscription. Nothing is recorded until all of it succeeds. ----
  let plan: SubscriptionPlan;
  let customerId: string;
  let feePayment: CardPayment | null = null;
  let subscription: SquareSubscription;
  let additionalVehicle = false;
  try {
    let locationId: string;
    [plan, locationId] = await Promise.all([getSubscriptionPlan(), getShopLocationId()]);
    customerId = await findOrCreateCustomer({ firstName, lastName, email, phone });

    // Each vehicle is its own membership, so a member adding a car is just another sign-up. The only thing
    // refused is enrolling the same car twice, e.g. a double-clicked submit.
    const enrolledVehicles = await currentVehiclesForCustomer(customerId);
    const thisVehicle = vehicleKey(input.vehicleYear, input.vehicleMake, input.vehicleModel);
    if (enrolledVehicles.some((v) => vehicleKeyOf(v) === thisVehicle)) {
      return jsonResponse(event, 409, {
        message: `Your ${vehicle} already has an active membership. Call us at (440) 336-3788 if that's not right.`,
      });
    }
    additionalVehicle = enrolledVehicles.length > 0;

    const cardId = await saveCardOnFile(customerId, input.cardToken, customerName);

    // The fee goes first so a declined card stops sign-up before anyone is enrolled.
    if (chargeFee) {
      feePayment = await chargeCardOnFile(
        cardId,
        customerId,
        locationId,
        feeTotal,
        'subscription-signup-fee',
        `${plan.name} sign-up fee (online)`
      );
    }

    try {
      subscription = await createSubscription(plan, locationId, customerId, cardId);
    } catch (err) {
      if (feePayment) await refundFee(feePayment, feeTotal, customerName, err);
      throw err;
    }
  } catch (err) {
    if (err instanceof SquareApiError && err.isCardError) return cardDeclined(event, err);
    console.error('create-membership Square enrollment failed', err);
    return jsonResponse(event, 502, {
      message:
        'We could not complete your membership sign-up, so you have not been enrolled. Any sign-up fee charged ' +
        'will be refunded. Please try again or call us at (440) 336-3788.',
    });
  }

  // ---- Paperwork. The customer is enrolled and billed now, so from here on failures are the shop's to
  // fix by hand. Staff get alerted with everything they need, and the customer still gets a success. ----
  const signedAt = new Date();
  const agreementValues: AgreementValues = {
    memberName: customerName,
    phone,
    email,
    vehicleYear: Number(input.vehicleYear),
    vehicleMakeModel,
    vin: input.vin?.trim().toUpperCase() || undefined,
    mileage: input.mileage ?? null,
    startDate: signedAt,
    monthlyPrice: plan.monthlyPrice,
    signupFee: signupFee(),
    option: input.option,
    initials: input.initials.trim().toUpperCase(),
  };
  const agreementHtml = renderSignedAgreement(agreementValues, {
    signatureName: input.signatureName.trim(),
    signedAt,
    ipAddress: ip,
    userAgent: event.requestContext?.http?.userAgent,
    squareCustomerId: customerId,
    squareSubscriptionId: subscription.id,
    signupFeePaymentId: feePayment?.id,
  });
  const agreementFile = {
    name: `membership-agreement-${subscription.id}.html`,
    contentType: 'text/html',
    body: agreementHtml,
  };

  let recordId: string | null = null;
  try {
    recordId = await createSubscriberRecord({
      CustomerName: customerName,
      Email: email,
      Phone: phone,
      Commitment: commitment,
      SignupFee: feePayment ? signupFee() : 0,
      SignupFeePaymentId: feePayment?.id,
      StartDate: subscription.startDate,
      SquareCustomerId: customerId,
      SquareSubscriptionId: subscription.id,
      Vehicle: vehicle,
      VIN: agreementValues.vin,
      Mileage: input.mileage ?? undefined,
    });
  } catch (err) {
    console.error(`create-membership: subscription ${subscription.id} created but Airtable save failed`, err);
    await notifyStaffAlert(
      `${customerName} (${email}, ${phone}) signed up online and is subscribed in Square ` +
        `(subscription ${subscription.id}, ${commitment}), but saving them to Airtable failed: ${errorText(err)}. ` +
        `Add their Subscriptions row by hand and attach the signed agreement below. Don't sign them up again.`,
      agreementFile
    );
  }

  if (recordId) {
    try {
      await attachAgreement(recordId, agreementHtml, subscription.id);
    } catch (err) {
      console.error(`create-membership: agreement upload failed for ${recordId}`, err);
      await notifyStaffAlert(
        `${customerName} is subscribed, but uploading their signed agreement to Airtable failed: ${errorText(err)}. ` +
          `Attach the file below to their Subscriptions row by hand.`,
        agreementFile
      );
    }
  }

  await notifyNewMember({
    additionalVehicle,
    customerName,
    email,
    phone,
    vehicle,
    commitment,
    signupFeeCharged: feePayment ? feeTotal : 0,
  });

  return jsonResponse(event, 201, {
    firstName,
    commitment,
    startDate: subscription.startDate,
    signupFeeCharged: feePayment ? feeTotal : 0,
    agreementHtml,
  });
};

/** The fee was charged but the subscription couldn't be created, so give the money back. If even the
 * refund fails, a person has to do it. */
async function refundFee(payment: CardPayment, amount: number, customerName: string, cause: unknown) {
  try {
    await refundPayment(payment.id, amount, 'Membership sign-up could not be completed');
  } catch (refundErr) {
    console.error(`create-membership: refund of ${payment.id} failed`, refundErr);
    await notifyStaffAlert(
      `${customerName}'s online sign-up fee was charged (Square payment ${payment.id}, $${amount.toFixed(2)}) ` +
        `but creating the subscription failed (${errorText(cause)}) and the automatic refund also failed ` +
        `(${errorText(refundErr)}). Refund it in the Square Dashboard.`
    );
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
