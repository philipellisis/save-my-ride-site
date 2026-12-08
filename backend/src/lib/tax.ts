/** The shop's sales tax as a percent (e.g. 8 for 8%), the same value as the portal's "Sales Tax Rate"
 * setting. Square's tax settings don't apply to API charges, so the site adds tax itself. */
export function salesTaxRate(): number {
  const rate = Number(process.env.SALES_TAX_RATE ?? '0');
  return Number.isFinite(rate) ? rate : 0;
}
