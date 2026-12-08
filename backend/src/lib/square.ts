import { randomUUID } from 'node:crypto';

// Ported from the Auto Work Portal (app/square/*), which enrolls members in person with a Square
// Terminal. The site uses the same Square account, plan, and flow. The only difference is that the card
// arrives as a Web Payments SDK token instead of a Terminal SAVE_CARD action.

const SQUARE_VERSION = '2025-01-23';

const API_ROOTS = {
  production: 'https://connect.squareup.com',
  sandbox: 'https://connect.squareupsandbox.com',
} as const;

export type SquareEnvironment = keyof typeof API_ROOTS;

export function squareEnvironment(): SquareEnvironment {
  return process.env.SQUARE_ENVIRONMENT === 'sandbox' ? 'sandbox' : 'production';
}

/** Square's error body, kept so callers can tell a declined card from an outage. */
export class SquareApiError extends Error {
  constructor(
    readonly status: number,
    readonly errors: Array<{ code?: string; detail?: string; category?: string }>
  ) {
    super(`Square API error (${status}): ${JSON.stringify(errors)}`);
  }

  /** True when the problem is the customer's card (declined, bad CVV, etc.) rather than our side. */
  get isCardError(): boolean {
    return this.errors.some((e) => e.category === 'PAYMENT_METHOD_ERROR');
  }
}

async function squareFetch<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const accessToken = process.env.SQUARE_ACCESS_TOKEN;
  if (!accessToken) throw new Error('Missing SQUARE_ACCESS_TOKEN env var');

  const res = await fetch(`${API_ROOTS[squareEnvironment()]}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'Square-Version': SQUARE_VERSION,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text();
    let errors: SquareApiError['errors'] = [{ detail: text }];
    try {
      errors = (JSON.parse(text) as { errors?: SquareApiError['errors'] }).errors ?? errors;
    } catch {
      // Not JSON; keep the raw text.
    }
    throw new SquareApiError(res.status, errors);
  }
  return (await res.json()) as T;
}

const squareGet = <T>(path: string) => squareFetch<T>('GET', path);
const squarePost = <T>(path: string, body: unknown) => squareFetch<T>('POST', path, body);

// ---------- Plan ----------

export interface SubscriptionPlan {
  name: string;
  planVariationId: string;
  monthlyPrice: number; // dollars, before tax
  /** Set when the plan takes its price from an item (RELATIVE pricing). Each subscription then needs a
   * draft order of that item as its order template. */
  itemVariationId?: string;
}

interface Money {
  amount: number;
  currency: string;
}

interface RawCatalogObject {
  subscription_plan_data?: {
    name: string;
    eligible_item_ids?: string[];
    subscription_plan_variations?: {
      id: string;
      is_deleted?: boolean;
      subscription_plan_variation_data: {
        phases: { ordinal: number; pricing?: { type: 'STATIC' | 'RELATIVE'; price_money?: Money } }[];
      };
    }[];
  };
  item_data?: {
    variations?: { id: string; is_deleted?: boolean; item_variation_data: { price_money?: Money } }[];
  };
}

async function getCatalogObject(id: string): Promise<RawCatalogObject> {
  const res = await squareGet<{ object: RawCatalogObject }>(`/v2/catalog/object/${encodeURIComponent(id)}`);
  return res.object;
}

// The plan rarely changes, so it's looked up once per warm Lambda container.
let planCache: Promise<SubscriptionPlan> | null = null;

export function getSubscriptionPlan(): Promise<SubscriptionPlan> {
  planCache ??= loadSubscriptionPlan().catch((err) => {
    planCache = null;
    throw err;
  });
  return planCache;
}

async function loadSubscriptionPlan(): Promise<SubscriptionPlan> {
  const planId = process.env.SQUARE_SUBSCRIPTION_PLAN_ID;
  if (!planId) throw new Error('Missing SQUARE_SUBSCRIPTION_PLAN_ID env var');

  const plan = (await getCatalogObject(planId)).subscription_plan_data;
  const variation = plan?.subscription_plan_variations?.find((v) => !v.is_deleted);
  const firstPhase = variation?.subscription_plan_variation_data.phases.find((p) => p.ordinal === 0);
  if (!plan || !variation || !firstPhase) {
    throw new Error(`Square catalog object ${planId} is not a subscription plan with a variation.`);
  }

  if (firstPhase.pricing?.type !== 'RELATIVE') {
    return {
      name: plan.name,
      planVariationId: variation.id,
      monthlyPrice: (firstPhase.pricing?.price_money?.amount ?? 0) / 100,
    };
  }

  const itemId = plan.eligible_item_ids?.[0];
  const itemVariation = itemId
    ? (await getCatalogObject(itemId)).item_data?.variations?.find((v) => !v.is_deleted)
    : undefined;
  if (!itemVariation) {
    throw new Error(`Subscription plan "${plan.name}" has no item attached in Square to take its price from.`);
  }

  return {
    name: plan.name,
    planVariationId: variation.id,
    itemVariationId: itemVariation.id,
    monthlyPrice: (itemVariation.item_variation_data.price_money?.amount ?? 0) / 100,
  };
}

// ---------- Location ----------

let locationCache: Promise<string> | null = null;

/** Single-shop setup: subscriptions belong to the account's one active location. */
export function getShopLocationId(): Promise<string> {
  locationCache ??= squareGet<{ locations?: { id: string; status: string }[] }>('/v2/locations')
    .then((res) => {
      const location = res.locations?.find((l) => l.status === 'ACTIVE');
      if (!location) throw new Error('No active Square location found.');
      return location.id;
    })
    .catch((err) => {
      locationCache = null;
      throw err;
    });
  return locationCache;
}

/** The public values the browser's Web Payments card form needs. */
export interface SquareWebConfig {
  applicationId: string;
  locationId: string;
  environment: SquareEnvironment;
}

export async function getSquareWebConfig(): Promise<SquareWebConfig> {
  const applicationId = process.env.SQUARE_APPLICATION_ID;
  if (!applicationId) throw new Error('Missing SQUARE_APPLICATION_ID env var');
  return { applicationId, locationId: await getShopLocationId(), environment: squareEnvironment() };
}

// ---------- Customers ----------

export interface NewCustomerInput {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
}

/** Square stores and matches phone numbers in E.164. Anything that isn't a plain US number is passed
 * through as typed and left for Square to validate. */
export function toE164(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return phone.trim();
}

async function searchCustomer(filter: Record<string, unknown>): Promise<string | undefined> {
  const res = await squarePost<{ customers?: { id: string }[] }>('/v2/customers/search', {
    limit: 1,
    query: { filter },
  });
  return res.customers?.[0]?.id;
}

/** Reuses an existing Square customer when the email (or, failing that, phone) already matches one, so
 * someone who's paid at the shop before doesn't get a duplicate record. */
export async function findOrCreateCustomer(input: NewCustomerInput): Promise<string> {
  const email = input.email.trim();
  const phone = toE164(input.phone);

  const existing =
    (await searchCustomer({ email_address: { exact: email } })) ??
    (await searchCustomer({ phone_number: { exact: phone } }));
  if (existing) return existing;

  const res = await squarePost<{ customer: { id: string } }>('/v2/customers', {
    idempotency_key: randomUUID(),
    given_name: input.firstName.trim(),
    family_name: input.lastName.trim(),
    email_address: email,
    phone_number: phone,
  });
  return res.customer.id;
}

// ---------- Cards & payments ----------

/** Turns a single-use Web Payments SDK token into a card on file for the customer. */
export async function saveCardOnFile(customerId: string, cardToken: string, cardholderName: string): Promise<string> {
  const res = await squarePost<{ card: { id: string } }>('/v2/cards', {
    idempotency_key: randomUUID(),
    source_id: cardToken,
    card: { customer_id: customerId, cardholder_name: cardholderName },
  });
  return res.card.id;
}

export interface CardPayment {
  id: string;
  status: string;
}

/** Charges a saved card directly. A declined card comes back from Square as an error, which is thrown. */
export async function chargeCardOnFile(
  cardId: string,
  customerId: string,
  locationId: string,
  amountDollars: number,
  referenceId: string,
  note: string
): Promise<CardPayment> {
  const res = await squarePost<{ payment: CardPayment }>('/v2/payments', {
    idempotency_key: randomUUID(),
    source_id: cardId,
    customer_id: customerId,
    location_id: locationId,
    amount_money: { amount: Math.round(amountDollars * 100), currency: 'USD' },
    reference_id: referenceId,
    note,
    autocomplete: true,
  });
  return { id: res.payment.id, status: res.payment.status };
}

export interface TokenPayment extends CardPayment {
  receiptUrl?: string;
}

/** A one-time charge to a card entered in the Web Payments form. Nothing is saved on file. Square's tax
 * settings don't apply to API payments, so `amountDollars` must already include tax. */
export async function chargeCardToken(
  cardToken: string,
  locationId: string,
  amountDollars: number,
  referenceId: string,
  note: string
): Promise<TokenPayment> {
  const res = await squarePost<{ payment: { id: string; status: string; receipt_url?: string } }>('/v2/payments', {
    idempotency_key: randomUUID(),
    source_id: cardToken,
    location_id: locationId,
    amount_money: { amount: Math.round(amountDollars * 100), currency: 'USD' },
    reference_id: referenceId,
    note: note.slice(0, 500),
    autocomplete: true,
  });
  return { id: res.payment.id, status: res.payment.status, receiptUrl: res.payment.receipt_url };
}

export async function refundPayment(paymentId: string, amountDollars: number, reason: string): Promise<string> {
  const res = await squarePost<{ refund: { id: string } }>('/v2/refunds', {
    idempotency_key: randomUUID(),
    payment_id: paymentId,
    amount_money: { amount: Math.round(amountDollars * 100), currency: 'USD' },
    reason,
  });
  return res.refund.id;
}

// ---------- Subscriptions ----------

export interface SquareSubscription {
  id: string;
  customerId: string;
  planVariationId?: string;
  status: string; // PENDING | ACTIVE | CANCELED | DEACTIVATED | PAUSED
  startDate?: string;
  chargedThroughDate?: string;
  canceledDate?: string;
}

interface RawSubscription {
  id: string;
  customer_id: string;
  plan_variation_id?: string;
  status: string;
  start_date?: string;
  charged_through_date?: string;
  canceled_date?: string;
}

function toSquareSubscription(raw: RawSubscription): SquareSubscription {
  return {
    id: raw.id,
    customerId: raw.customer_id,
    planVariationId: raw.plan_variation_id,
    status: raw.status,
    startDate: raw.start_date,
    chargedThroughDate: raw.charged_through_date,
    canceledDate: raw.canceled_date,
  };
}

/** Catalog taxes on the item (e.g. sales tax) are applied to every monthly bill. */
async function createOrderTemplate(locationId: string, customerId: string, itemVariationId: string): Promise<string> {
  const res = await squarePost<{ order: { id: string } }>('/v2/orders', {
    idempotency_key: randomUUID(),
    order: {
      location_id: locationId,
      customer_id: customerId,
      state: 'DRAFT',
      line_items: [{ catalog_object_id: itemVariationId, quantity: '1' }],
      pricing_options: { auto_apply_taxes: true },
    },
  });
  return res.order.id;
}

/** Starts today. Square bills the first month immediately and every month after to the card on file. */
export async function createSubscription(
  plan: SubscriptionPlan,
  locationId: string,
  customerId: string,
  cardId: string
): Promise<SquareSubscription> {
  const phases = plan.itemVariationId
    ? [{ ordinal: 0, order_template_id: await createOrderTemplate(locationId, customerId, plan.itemVariationId) }]
    : undefined;

  const res = await squarePost<{ subscription: RawSubscription }>('/v2/subscriptions', {
    idempotency_key: randomUUID(),
    location_id: locationId,
    plan_variation_id: plan.planVariationId,
    customer_id: customerId,
    card_id: cardId,
    phases,
  });
  return toSquareSubscription(res.subscription);
}

export async function getSubscription(subscriptionId: string): Promise<SquareSubscription | null> {
  try {
    const res = await squareGet<{ subscription: RawSubscription }>(
      `/v2/subscriptions/${encodeURIComponent(subscriptionId)}`
    );
    return toSquareSubscription(res.subscription);
  } catch (err) {
    if (err instanceof SquareApiError && err.status === 404) return null;
    throw err;
  }
}

/** A subscription that still entitles the member to benefits today. Canceling keeps it ACTIVE until the
 * end of the period already paid for (canceled_date), so that date is respected too. */
export function isSubscriptionCurrent(subscription: SquareSubscription, today = todayInShopTimeZone()): boolean {
  if (subscription.status !== 'ACTIVE' && subscription.status !== 'PENDING') return false;
  return !subscription.canceledDate || subscription.canceledDate >= today;
}

/** YYYY-MM-DD in the shop's time zone, to compare against Square's plain dates. */
export function todayInShopTimeZone(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
}
