// Synced from ../../../shared/repair-catalog.json by scripts/sync-shared.js — do not edit
// directly, edit the copy in shared/ instead (see backend/scripts/sync-shared.js for why).
import catalog from './repair-catalog.json';
import type { RepairCatalog, RepairCatalogEntry } from '../types/domain';

export const repairCatalog = catalog as RepairCatalog;

export function findRepair(repairKey: string) {
  return repairCatalog.repairs.find((r) => r.key === repairKey);
}

/** Resolves every key to its catalog entry; returns the first unknown key instead if any is invalid. */
export function resolveRepairs(
  repairKeys: string[]
): { repairs: RepairCatalogEntry[] } | { unknownKey: string } {
  const repairs: RepairCatalogEntry[] = [];
  for (const key of repairKeys) {
    const repair = findRepair(key);
    if (!repair) return { unknownKey: key };
    repairs.push(repair);
  }
  return { repairs };
}
