import { createHash } from 'node:crypto';
import { GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { client, tableName } from './dynamo';
import type { RawRepairEstimate } from '../types/domain';

const QUOTE_TTL_SECONDS = 60 * 60 * 24 * 90; // 90 days — repair pricing drifts, don't cache forever

export interface QuoteCacheKey {
  year: number;
  make: string;
  model: string;
  repairKeys: string[];
  freeformDescription?: string;
}

function buildCacheKey(key: QuoteCacheKey): string {
  // Customer details can change the estimate, so they're part of the key — but blank details
  // (the common case) normalize to '' so those requests still share one cache entry.
  const freeform = (key.freeformDescription ?? '').trim().toLowerCase();
  // Order of selection shouldn't matter, so the same set of repairs always hashes the same.
  const repairs = [...new Set(key.repairKeys)].sort().join(',');
  const normalized = [key.year, key.make.trim().toLowerCase(), key.model.trim().toLowerCase(), repairs, freeform].join(
    '|'
  );
  return createHash('sha256').update(normalized).digest('hex');
}

export async function getCachedQuote(key: QuoteCacheKey): Promise<RawRepairEstimate | undefined> {
  const hash = buildCacheKey(key);
  const res = await client.send(
    new GetCommand({ TableName: tableName(), Key: { PK: `QUOTE#${hash}`, SK: `QUOTE#${hash}` } })
  );
  if (!res.Item) return undefined;

  return {
    estimatedHours: res.Item.estimatedHours,
    partsCostLow: res.Item.partsCostLow,
    partsCostHigh: res.Item.partsCostHigh,
    explanation: res.Item.explanation,
  };
}

export async function saveQuote(key: QuoteCacheKey, quote: RawRepairEstimate): Promise<void> {
  const hash = buildCacheKey(key);
  await client.send(
    new PutCommand({
      TableName: tableName(),
      Item: {
        PK: `QUOTE#${hash}`,
        SK: `QUOTE#${hash}`,
        year: key.year,
        make: key.make,
        model: key.model,
        repairKeys: key.repairKeys,
        freeformDescription: key.freeformDescription ?? null,
        estimatedHours: quote.estimatedHours,
        partsCostLow: quote.partsCostLow,
        partsCostHigh: quote.partsCostHigh,
        explanation: quote.explanation,
        createdAt: new Date().toISOString(),
        expiresAt: Math.floor(Date.now() / 1000) + QUOTE_TTL_SECONDS,
      },
    })
  );
}
