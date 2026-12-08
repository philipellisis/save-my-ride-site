export const COMMON_MAKES = [
  'Toyota', 'Honda', 'Ford', 'Chevrolet', 'Nissan', 'Jeep', 'Ram', 'GMC', 'Hyundai', 'Kia',
  'Subaru', 'Volkswagen', 'BMW', 'Mercedes-Benz', 'Audi', 'Dodge', 'Chrysler', 'Buick',
  'Cadillac', 'Lincoln', 'Mazda', 'Mitsubishi', 'Acura', 'Lexus', 'Infiniti', 'Volvo', 'Tesla',
];

/** Next model year down to 1990, newest first. */
export function vehicleYears(): number[] {
  const newest = new Date().getFullYear() + 1;
  return Array.from({ length: newest - 1990 + 1 }, (_, i) => newest - i);
}

/** Comparison key for "is this the same car": case, punctuation and spacing don't matter. Identical to
 * vehicleKey() in backend/src/lib/membership.ts, so the quote and the booking agree on coverage. */
export function vehicleKey(year: number | string | undefined | null, make: string, model: string): string {
  return `${year ?? ''} ${make} ${model}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
