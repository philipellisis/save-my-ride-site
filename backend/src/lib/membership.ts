import {
  createRecord,
  listRecords,
  subscriptionsTable,
  uploadAttachment,
  type AirtableRecord,
} from './airtable-client';
import {
  getShopLocationId,
  getSubscription,
  getSubscriptionPlan,
  isSubscriptionCurrent,
  squareEnvironment,
} from './square';
import { AGREEMENT_VERSION } from './agreement';
import type { MemberCredentials, MemberVehicle, MembershipPlanResponse } from '../types/domain';

// Field names in the Subscriptions table. They must match the Auto Work Portal's
// SUBSCRIBER_FIELDS (app/airtable/fields.ts) exactly, since both apps write the same table.
export const SUBSCRIBER_FIELDS = {
  CUSTOMER_NAME: 'CustomerName',
  EMAIL: 'Email',
  PHONE: 'Phone',
  COMMITMENT: 'Commitment',
  SIGNUP_FEE: 'SignupFee',
  SIGNUP_FEE_PAYMENT_ID: 'SignupFeePaymentId',
  START_DATE: 'StartDate',
  SQUARE_CUSTOMER_ID: 'SquareCustomerId',
  SQUARE_SUBSCRIPTION_ID: 'SquareSubscriptionId',
  VEHICLE: 'Vehicle',
  VIN: 'VIN',
  MILEAGE: 'Mileage',
  AGREEMENT: 'Agreement',
} as const;

/** Paying the sign-up fee (Option A) buys month-to-month; waiving it (Option B) means a 12-month commitment. */
export const COMMITMENTS = { A: 'Month to Month', B: '12 Month' } as const;

export interface SubscriberFields {
  CustomerName: string;
  Email?: string;
  Phone?: string;
  Commitment: (typeof COMMITMENTS)[keyof typeof COMMITMENTS];
  SignupFee?: number;
  SignupFeePaymentId?: string;
  StartDate?: string;
  SquareCustomerId: string;
  SquareSubscriptionId: string;
  Vehicle?: string;
  VIN?: string;
  Mileage?: number;
}

export function signupFee(): number {
  const value = Number(process.env.SUBSCRIPTION_SIGNUP_FEE ?? '250');
  return Number.isFinite(value) ? value : 250;
}

/** Square's catalog tax covers the monthly bills (it's on the plan's item), but the sign-up fee is a
 * direct card charge with no tax settings of its own, so the shop's sales tax rate (a percent, e.g. 8)
 * is added here. Same math as the portal. */
export function signupFeeTax(): number {
  const rate = Number(process.env.SALES_TAX_RATE ?? '0');
  return Number.isFinite(rate) ? Math.round(signupFee() * rate) / 100 : 0;
}

export async function getMembershipPlan(): Promise<MembershipPlanResponse> {
  const applicationId = process.env.SQUARE_APPLICATION_ID;
  if (!applicationId) throw new Error('Missing SQUARE_APPLICATION_ID env var');

  const [plan, locationId] = await Promise.all([getSubscriptionPlan(), getShopLocationId()]);
  return {
    name: plan.name,
    monthlyPrice: plan.monthlyPrice,
    signupFee: signupFee(),
    signupFeeTax: signupFeeTax(),
    agreementVersion: AGREEMENT_VERSION,
    square: { applicationId, locationId, environment: squareEnvironment() },
  };
}

// ---------- Verification ----------

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Last 10 digits, so "+1 (440) 555-0100" and "440.555.0100" compare equal. */
export function phoneDigits(phone: string): string {
  return phone.replace(/\D/g, '').slice(-10);
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export function isValidPhone(phone: string): boolean {
  return phoneDigits(phone).length === 10;
}

/** True when at least one usable identifier was given. Whichever is given must be valid. */
export function hasValidCredentials(c: Partial<MemberCredentials> | undefined): c is MemberCredentials {
  if (!c?.email && !c?.phone) return false;
  if (c.email && !isValidEmail(c.email)) return false;
  if (c.phone && !isValidPhone(c.phone)) return false;
  return true;
}

// ---------- Vehicles ----------

// Makes whose names are two words, so "2012 Land Rover LR4" splits into make "Land Rover" + model "LR4".
const MULTI_WORD_MAKES = ['land rover', 'alfa romeo', 'aston martin', 'rolls royce', 'mercedes benz'];

/** Splits a Vehicle label ("2015 Honda Civic", written by this site or typed in the portal) into parts. */
export function parseVehicle(label: string): MemberVehicle {
  const words = label.trim().split(/\s+/);
  const year = /^(19|20)\d{2}$/.test(words[0] ?? '') ? Number(words.shift()) : undefined;
  const twoWords = words.slice(0, 2).join(' ').toLowerCase().replace(/-/g, ' ');
  const makeWordCount = MULTI_WORD_MAKES.includes(twoWords) ? 2 : 1;
  return {
    year,
    make: words.slice(0, makeWordCount).join(' '),
    model: words.slice(makeWordCount).join(' '),
    label: label.trim(),
  };
}

/** Comparison key for "is this the same car": case, punctuation and spacing don't matter. The browser has
 * an identical copy (frontend/src/app/core/vehicles.ts), so the quote and the booking agree. */
export function vehicleKey(year: number | string | undefined, make: string, model: string): string {
  return `${year ?? ''} ${make} ${model}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function vehicleKeyOf(vehicle: MemberVehicle): string {
  return vehicleKey(vehicle.year, vehicle.make, vehicle.model);
}

// ---------- Lookup ----------

export interface MemberStatus {
  active: boolean;
  vehicles: MemberVehicle[];
  /** For staff-facing notes only. Never sent to the browser. */
  customerName?: string;
}

/** Escapes a value for use inside a single-quoted Airtable formula string. */
function formulaString(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/** Rows whose email OR phone matches. Phones are compared by their last 10 digits, since the portal stores
 * them as typed and the site stores E.164. */
async function findSubscribers(credentials: MemberCredentials) {
  const conditions: string[] = [];
  if (credentials.email) {
    conditions.push(`LOWER(TRIM({${SUBSCRIBER_FIELDS.EMAIL}} & '')) = ${formulaString(normalizeEmail(credentials.email))}`);
  }
  if (credentials.phone) {
    conditions.push(
      `RIGHT(REGEX_REPLACE({${SUBSCRIBER_FIELDS.PHONE}} & '', '[^0-9]', ''), 10) = ${formulaString(phoneDigits(credentials.phone))}`
    );
  }

  const { baseId, tableId } = subscriptionsTable();
  const params = new URLSearchParams();
  params.set('filterByFormula', conditions.length === 1 ? conditions[0] : `OR(${conditions.join(', ')})`);
  return listRecords<SubscriberFields>(baseId, tableId, params);
}

/** Keeps only rows whose Square subscription still entitles them to benefits today. Airtable says who's
 * enrolled. Square has the live billing status, the same split the portal uses. */
async function withCurrentSubscriptions(records: AirtableRecord<SubscriberFields>[]) {
  const current: AirtableRecord<SubscriberFields>[] = [];
  for (const record of records) {
    const subscription = record.fields.SquareSubscriptionId
      ? await getSubscription(record.fields.SquareSubscriptionId)
      : null;
    if (subscription && isSubscriptionCurrent(subscription)) current.push(record);
  }
  return current;
}

/**
 * Looks a member up by email OR phone. This is deliberately not a secure login: all it reveals is which
 * vehicles (year/make/model) are on an active membership, and all it unlocks is member pricing on a quote
 * for one of those vehicles. Staff see the membership on the booking before any work is done, and anything
 * that costs money (signing up a car) still needs the customer's card.
 */
export async function verifyMember(credentials: MemberCredentials): Promise<MemberStatus> {
  const current = await withCurrentSubscriptions(await findSubscribers(credentials));
  if (current.length === 0) return { active: false, vehicles: [] };
  return {
    active: true,
    vehicles: current
      .map((r) => r.fields.Vehicle?.trim())
      .filter((v): v is string => !!v)
      .map(parseVehicle),
    customerName: current[0].fields.CustomerName,
  };
}

/** Vehicles this Square customer already has an active membership for, to stop the same car being
 * enrolled twice (e.g. a double-clicked sign-up). */
export async function currentVehiclesForCustomer(squareCustomerId: string): Promise<MemberVehicle[]> {
  const { baseId, tableId } = subscriptionsTable();
  const params = new URLSearchParams();
  params.set('filterByFormula', `{${SUBSCRIBER_FIELDS.SQUARE_CUSTOMER_ID}} = ${formulaString(squareCustomerId)}`);
  const current = await withCurrentSubscriptions(await listRecords<SubscriberFields>(baseId, tableId, params));
  return current
    .map((r) => r.fields.Vehicle?.trim())
    .filter((v): v is string => !!v)
    .map(parseVehicle);
}

// ---------- Enrollment records ----------

export async function createSubscriberRecord(fields: SubscriberFields): Promise<string> {
  const { baseId, tableId } = subscriptionsTable();
  const record = await createRecord(baseId, tableId, fields);
  return record.id;
}

export async function attachAgreement(recordId: string, html: string, subscriptionId: string): Promise<void> {
  const { baseId } = subscriptionsTable();
  await uploadAttachment(
    baseId,
    recordId,
    SUBSCRIBER_FIELDS.AGREEMENT,
    Buffer.from(html, 'utf8'),
    'text/html',
    `membership-agreement-${subscriptionId}.html`
  );
}
