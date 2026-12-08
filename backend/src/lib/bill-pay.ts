import { getRecord, listRecords, updateRecord, workTable, type AirtableRecord } from './airtable-client';
import { salesTaxRate } from './tax';

// Online bill pay for jobs in the Work table. The money math is the Auto Work Portal's (app/ipc.ts,
// job-board.component.ts) so a job reads the same in both places:
//   - QuotedAmount is the customer's all-inclusive price BEFORE tax (parts and shop fee are folded in).
//   - Total due = QuotedAmount + sales tax. Square's tax settings don't apply to API payments, so tax is
//     added here.
//   - Every charge is split back into subtotal + tax and ADDED to AmountPaid / TaxesPaid, so online
//     payments, split payments and Terminal payments all accumulate on the same job.
//   - Once the running total reaches the total due (within 2¢), Paid is checked and the job is archived,
//     exactly like the portal's recordPayment().

const FULLY_PAID_TOLERANCE = 0.02;
const TERMINAL_BUSY_STATUSES = new Set(['PENDING', 'IN_PROGRESS', 'CANCEL_REQUESTED']);

export interface WorkPaymentFields {
  CustomerName?: string;
  Year?: number;
  Make?: string;
  Model?: string;
  ScheduledWorkDate?: string;
  State?: string;
  QuotedAmount?: number;
  AmountPaid?: number;
  TaxesPaid?: number;
  Paid?: boolean;
  Archived?: boolean;
  SquareCheckoutStatus?: string;
  Notes?: string;
}

/** What the customer sees for one job. Deliberately just a masked name, the car and the money: no contact
 * info, notes or address, since the search is open to anyone. */
export interface PayableJob {
  id: string;
  /** First name and last initial ("Phil E."), so people can tell their job from someone else's. */
  customerLabel: string;
  vehicle: string;
  scheduledWorkDate?: string;
  subtotal: number;
  tax: number;
  total: number;
  alreadyPaid: number;
  balance: number;
  /** A Terminal checkout is waiting at the shop; paying online now could charge twice. */
  paymentInProgressAtShop: boolean;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

const normalize = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Filler words people type that would otherwise match half the list ("my car", "the civic"). */
const IGNORED_WORDS = new Set(['my', 'the', 'and', 'car', 'truck', 'van', 'for', 'of', 'a', 'an']);

export function vehicleLabel(f: WorkPaymentFields): string {
  return [f.Year, f.Make, f.Model].filter(Boolean).join(' ');
}

export function maskName(name: string | undefined): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'Customer';
  if (words.length === 1) return words[0];
  return `${words[0]} ${words[words.length - 1][0].toUpperCase()}.`;
}

export function jobAmounts(f: WorkPaymentFields) {
  const subtotal = round2(f.QuotedAmount ?? 0);
  const tax = round2(subtotal * (salesTaxRate() / 100));
  const total = round2(subtotal + tax);
  const alreadyPaid = round2((f.AmountPaid ?? 0) + (f.TaxesPaid ?? 0));
  return { subtotal, tax, total, alreadyPaid, balance: Math.max(0, round2(total - alreadyPaid)) };
}

/** The words of a search worth matching on: 2+ characters, filler dropped. */
export function searchWords(query: string): string[] {
  return [...new Set(normalize(query).split(' '))].filter((w) => w.length >= 2 && !IGNORED_WORDS.has(w));
}

/**
 * How well a job matches the search: each search word found anywhere in the name, year, make or model
 * scores 2 if it starts a word ("civ" in "civic", "phil" in "phil ellis") and 1 if it's elsewhere inside one
 * ("lli" in "ellis"). Any one hit is enough to be listed, so a partial name, a make, a model, a year or any
 * mix of them works; the best matches sort first.
 */
function matchScore(f: WorkPaymentFields, words: string[]): number {
  const haystack = ` ${normalize(`${f.CustomerName ?? ''} ${vehicleLabel(f)}`)}`;
  let score = 0;
  for (const word of words) {
    if (haystack.includes(` ${word}`)) score += 2;
    else if (haystack.includes(word)) score += 1;
  }
  return score;
}

function toPayableJob(record: AirtableRecord<WorkPaymentFields>): PayableJob {
  return {
    id: record.id,
    customerLabel: maskName(record.fields.CustomerName),
    vehicle: vehicleLabel(record.fields) || 'Vehicle',
    scheduledWorkDate: record.fields.ScheduledWorkDate,
    ...jobAmounts(record.fields),
    paymentInProgressAtShop: TERMINAL_BUSY_STATUSES.has(record.fields.SquareCheckoutStatus ?? ''),
  };
}

const isOpen = (f: WorkPaymentFields) => !f.Paid && !f.Archived && (f.QuotedAmount ?? 0) > 0;

/** Search results are capped so a one-letter-ish search can't list the whole shop. */
const MAX_RESULTS = 15;

/** Unpaid, unarchived jobs with something left to pay that match any part of the search, best match first.
 * The shop only has a handful open at a time, so they're matched here rather than in an Airtable formula. */
export async function findPayableJobs(query: string): Promise<PayableJob[]> {
  const words = searchWords(query);
  if (words.length === 0) return [];

  const { baseId, tableId } = workTable();
  const params = new URLSearchParams();
  params.set('filterByFormula', 'AND(NOT({Paid}), NOT({Archived}), {QuotedAmount} > 0)');
  for (const field of [
    'CustomerName',
    'Year',
    'Make',
    'Model',
    'ScheduledWorkDate',
    'QuotedAmount',
    'AmountPaid',
    'TaxesPaid',
    'SquareCheckoutStatus',
  ]) {
    params.append('fields[]', field);
  }
  params.set('sort[0][field]', 'ScheduledWorkDate');
  params.set('sort[0][direction]', 'asc');

  const records = await listRecords<WorkPaymentFields>(baseId, tableId, params);
  return records
    .map((record, order) => ({ record, order, score: matchScore(record.fields, words) }))
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .map((m) => toPayableJob(m.record))
    .filter((job) => job.balance > 0.005)
    .slice(0, MAX_RESULTS);
}

const RECORD_ID = /^rec[A-Za-z0-9]{14}$/;

/** One job by id, fresh from Airtable, or null if it's paid, archived, has nothing due or doesn't exist.
 * The customer's name comes back for the shop's records only; it never goes to the browser. */
export async function getPayableJob(recordId: string): Promise<{ job: PayableJob; customerName: string } | null> {
  if (!RECORD_ID.test(recordId)) return null;
  const { baseId, tableId } = workTable();
  let record: AirtableRecord<WorkPaymentFields>;
  try {
    record = await getRecord<WorkPaymentFields>(baseId, tableId, recordId);
  } catch (err) {
    if (err instanceof Error && /error 404/.test(err.message)) return null;
    throw err;
  }
  if (!isOpen(record.fields)) return null;
  const job = toPayableJob(record);
  if (job.balance <= 0.005) return null;
  return { job, customerName: record.fields.CustomerName?.trim() || 'A customer' };
}

export interface RecordedPayment {
  paidInFull: boolean;
  remaining: number;
}

/** Adds an online charge onto the job, reading the record fresh so a Terminal payment that landed meanwhile
 * isn't overwritten. */
export async function recordOnlinePayment(
  recordId: string,
  charged: number,
  squarePaymentId: string
): Promise<RecordedPayment> {
  const { baseId, tableId } = workTable();
  const before = (await getRecord<WorkPaymentFields>(baseId, tableId, recordId)).fields;

  const subtotal = round2(charged / (1 + salesTaxRate() / 100));
  const tax = round2(charged - subtotal);
  const amountPaid = round2((before.AmountPaid ?? 0) + subtotal);
  const taxesPaid = round2((before.TaxesPaid ?? 0) + tax);
  const { total } = jobAmounts(before);
  const paidInFull = amountPaid + taxesPaid >= total - FULLY_PAID_TOLERANCE;

  const when = new Date().toLocaleString('en-US', { timeZone: 'America/New_York' });
  const note = `Paid online: $${charged.toFixed(2)} on ${when} (Square payment ${squarePaymentId}).`;

  await updateRecord<WorkPaymentFields>(baseId, tableId, recordId, {
    AmountPaid: amountPaid,
    TaxesPaid: taxesPaid,
    Paid: paidInFull,
    // Fully paid jobs leave the portal's job board by being archived; a partial payment stays active.
    ...(paidInFull ? { Archived: true } : {}),
    Notes: before.Notes ? `${before.Notes}\n\n${note}` : note,
  });

  return { paidInFull, remaining: Math.max(0, round2(total - amountPaid - taxesPaid)) };
}
