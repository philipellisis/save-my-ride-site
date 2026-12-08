const AIRTABLE_API_BASE = 'https://api.airtable.com/v0';
// Attachment uploads use a different host and take the file as base64 in the body (no public URL needed).
const AIRTABLE_CONTENT_API_BASE = 'https://content.airtable.com/v0';

export interface AirtableRecord<T> {
  id: string;
  createdTime: string;
  fields: T;
}

interface AirtableListResponse<T> {
  records: AirtableRecord<T>[];
  offset?: string;
}

function getConfig() {
  const apiKey = process.env.AIRTABLE_API_KEY;
  const baseId = process.env.AIRTABLE_AUTOWORK_BASE_ID;
  const tableId = process.env.AIRTABLE_AUTOWORK_TABLE_ID;
  if (!apiKey || !baseId || !tableId) {
    throw new Error('Missing AIRTABLE_API_KEY, AIRTABLE_AUTOWORK_BASE_ID, or AIRTABLE_AUTOWORK_TABLE_ID');
  }
  return { apiKey, baseId, tableId };
}

/** The Subscriptions table the Auto Work Portal enrolls members into. It's in the same base as Work. */
export function subscriptionsTable(): { baseId: string; tableId: string } {
  const { baseId } = getConfig();
  const tableId = process.env.AIRTABLE_SUBSCRIPTIONS_TABLE_ID;
  if (!tableId) throw new Error('Missing AIRTABLE_SUBSCRIPTIONS_TABLE_ID');
  return { baseId, tableId };
}

async function airtableFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const { apiKey } = getConfig();
  const res = await fetch(path, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Airtable API error ${res.status}: ${body}`);
  }
  return (await res.json()) as T;
}

export async function listRecords<T>(
  baseId: string,
  tableId: string,
  params: URLSearchParams
): Promise<AirtableRecord<T>[]> {
  const records: AirtableRecord<T>[] = [];
  let offset: string | undefined;

  do {
    if (offset) params.set('offset', offset);
    const data = await airtableFetch<AirtableListResponse<T>>(
      `${AIRTABLE_API_BASE}/${baseId}/${tableId}?${params.toString()}`
    );
    records.push(...data.records);
    offset = data.offset;
  } while (offset);

  return records;
}

export async function createRecord<T>(baseId: string, tableId: string, fields: T): Promise<AirtableRecord<T>> {
  return airtableFetch<AirtableRecord<T>>(`${AIRTABLE_API_BASE}/${baseId}/${tableId}`, {
    method: 'POST',
    body: JSON.stringify({ fields }),
  });
}

/** The Work table: one record per car/job, shared with the Auto Work Portal. */
export function workTable(): { baseId: string; tableId: string } {
  const { baseId, tableId } = getConfig();
  return { baseId, tableId };
}

export async function getRecord<T>(baseId: string, tableId: string, recordId: string): Promise<AirtableRecord<T>> {
  return airtableFetch<AirtableRecord<T>>(
    `${AIRTABLE_API_BASE}/${baseId}/${tableId}/${encodeURIComponent(recordId)}`
  );
}

export async function updateRecord<T>(
  baseId: string,
  tableId: string,
  recordId: string,
  fields: Partial<T>
): Promise<AirtableRecord<T>> {
  return airtableFetch<AirtableRecord<T>>(
    `${AIRTABLE_API_BASE}/${baseId}/${tableId}/${encodeURIComponent(recordId)}`,
    { method: 'PATCH', body: JSON.stringify({ fields }) }
  );
}

export async function uploadAttachment(
  baseId: string,
  recordId: string,
  fieldName: string,
  content: Buffer,
  contentType: string,
  filename: string
): Promise<void> {
  await airtableFetch<unknown>(
    `${AIRTABLE_CONTENT_API_BASE}/${baseId}/${recordId}/${encodeURIComponent(fieldName)}/uploadAttachment`,
    {
      method: 'POST',
      body: JSON.stringify({ contentType, file: content.toString('base64'), filename }),
    }
  );
}

export interface FutureWorkFields {
  ScheduledWorkDate?: string;
  QuotedHours?: number;
  State?: string;
}

/** Fetches every Work record scheduled at or after now, paging through results. */
export async function listFutureWorkRecords(): Promise<AirtableRecord<FutureWorkFields>[]> {
  const { baseId, tableId } = getConfig();
  const params = new URLSearchParams();
  params.set('filterByFormula', 'IS_AFTER({ScheduledWorkDate}, NOW())');
  params.append('fields[]', 'ScheduledWorkDate');
  params.append('fields[]', 'QuotedHours');
  params.append('fields[]', 'State');
  return listRecords<FutureWorkFields>(baseId, tableId, params);
}

export interface CreateWorkFields {
  AutoWorkID: string;
  CustomerName: string;
  CustomerContactInfo: string;
  CustomerAddress?: string;
  Year: number;
  Make: string;
  Model: string;
  ScheduledWorkDate: string;
  QuotedHours: number;
  QuotedParts: number;
  QuotedAmount: number;
  ShopFee: boolean;
  State: 'Pending';
  Notes: string;
}

export async function createWorkRecord(fields: CreateWorkFields): Promise<string> {
  const { baseId, tableId } = getConfig();
  const record = await createRecord(baseId, tableId, fields);
  return record.id;
}
