// Synced from ../../../shared/membership-agreement.html by scripts/sync-shared.js. Edit the shared copy.
import template from './membership-agreement.json';
import type { EnrollmentOption } from '../types/domain';

/** Same terms as the portal's in-person agreement (version 3.0). Only the way it's signed differs. */
export const AGREEMENT_VERSION = '3.0 — November 2026 (online)';

const SHOP_TIME_ZONE = 'America/New_York';

export interface AgreementValues {
  memberName: string;
  phone: string;
  email: string;
  vehicleYear: number;
  vehicleMakeModel: string;
  vin?: string;
  mileage?: number | null;
  startDate: Date;
  monthlyPrice: number;
  signupFee: number;
  option: EnrollmentOption;
  initials: string;
}

export interface Acceptance {
  signatureName: string;
  signedAt: Date;
  ipAddress?: string;
  userAgent?: string;
  squareCustomerId: string;
  squareSubscriptionId: string;
  signupFeePaymentId?: string;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const currency = (amount: number) => amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

const shopDate = (date: Date, withTime = false) =>
  date.toLocaleString('en-US', {
    timeZone: SHOP_TIME_ZONE,
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    ...(withTime ? { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' } : {}),
  });

function fillTemplate(values: AgreementValues, acceptanceHtml: string): string {
  const text: Record<string, string> = {
    memberName: values.memberName,
    phone: values.phone || '—',
    email: values.email || '—',
    vehicleYear: String(values.vehicleYear),
    vehicleMakeModel: values.vehicleMakeModel || '—',
    vin: values.vin || '—',
    mileage: values.mileage != null ? values.mileage.toLocaleString('en-US') : '—',
    startDate: shopDate(values.startDate),
    monthlyPrice: currency(values.monthlyPrice),
    signupFee: currency(values.signupFee),
    option: values.option,
    optionABox: values.option === 'A' ? '☒' : '☐',
    optionBBox: values.option === 'B' ? '☒' : '☐',
    initials: values.initials,
    version: AGREEMENT_VERSION,
  };

  return template.html
    .replace(/<!--[\s\S]*?-->\s*/, '') // the maintainer comment at the top
    .replace(/\{\{(\w+)\}\}/g, (match, key: string) => {
      if (key === 'acceptance') return acceptanceHtml;
      return key in text ? escapeHtml(text[key]) : match;
    });
}

/** The signed agreement as a standalone HTML document, stored as the Subscriptions row's Agreement. */
export function renderSignedAgreement(values: AgreementValues, acceptance: Acceptance): string {
  const row = (label: string, value: string | undefined) =>
    value ? `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>` : '';

  const acceptanceHtml = `
    <div class="acceptance">
      <p><strong>Member Initials:</strong> ${escapeHtml(values.initials)}</p>
      <p><strong>Member Signature:</strong> <span class="signature">/${escapeHtml(acceptance.signatureName)}/</span></p>
      <p class="muted">
        Signed electronically on save-my-ride.com. The Member typed their name as their signature, checked
        "I have read and agree to this Membership Agreement and agree to sign it electronically", and separately
        authorized recurring monthly charges of ${escapeHtml(currency(values.monthlyPrice))} plus applicable taxes to
        the card they entered.
      </p>
      <dl class="fields">
        ${row('Printed Name:', values.memberName)}
        ${row('Date:', shopDate(acceptance.signedAt, true))}
        ${row('IP Address:', acceptance.ipAddress)}
        ${row('Browser:', acceptance.userAgent)}
        ${row('Square Customer:', acceptance.squareCustomerId)}
        ${row('Square Subscription:', acceptance.squareSubscriptionId)}
        ${row('Enrollment Fee Payment:', acceptance.signupFeePaymentId)}
      </dl>
      <p><strong>Save My Ride Representative:</strong> Online enrollment, no representative present.</p>
    </div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Vehicle Care Membership Agreement: ${escapeHtml(values.memberName)}</title>
<style>
  body { font-family: Georgia, 'Times New Roman', serif; color: #111; max-width: 8in; margin: 0.5in auto; line-height: 1.45; font-size: 11pt; }
  h1, h2 { text-align: center; margin: 0.2em 0; }
  h3 { margin-top: 1.4em; border-bottom: 1px solid #999; }
  h4 { margin: 0.8em 0 0.2em; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 0.2em 1em; }
  dt { font-weight: bold; }
  dd { margin: 0; }
  .columns { columns: 2; column-gap: 2em; }
  .columns > div { break-inside: avoid; }
  .option { border: 1px solid #ccc; padding: 0.5em 1em; margin: 0.5em 0; }
  .signature { font-family: 'Brush Script MT', cursive; font-size: 1.6em; }
  .muted { color: #555; font-size: 0.9em; }
  .acceptance { border: 2px solid #333; padding: 0.75em 1em; margin-top: 1em; }
  .agreement-footer { margin-top: 2em; text-align: center; }
  .agreement-footer p { margin: 0.1em 0; }
</style>
</head>
<body>
${fillTemplate(values, acceptanceHtml)}
</body>
</html>
`;
}
