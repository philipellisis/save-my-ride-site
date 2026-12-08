import type { EnrollmentOption } from './models';

// Fills public/membership-agreement.html (synced from shared/), the same template the create-membership
// Lambda fills to store the signed copy, so what the customer reads is what gets recorded.

export interface AgreementPreviewValues {
  memberName: string;
  phone: string;
  email: string;
  vehicleYear: number | null;
  vehicleMakeModel: string;
  vin: string;
  mileage: number | null;
  startDate: Date;
  monthlyPrice: number;
  signupFee: number;
  option: EnrollmentOption;
  initials: string;
  version: string;
}

let templateRequest: Promise<string> | null = null;

export function loadAgreementTemplate(): Promise<string> {
  templateRequest ??= fetch('/membership-agreement.html', { cache: 'no-store' })
    .then((res) => {
      if (!res.ok) throw new Error(`Failed to load /membership-agreement.html (${res.status})`);
      return res.text();
    })
    .catch((err) => {
      templateRequest = null;
      throw err;
    });
  return templateRequest;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const currency = (amount: number) => amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const blank = '<span class="blank">&nbsp;</span>';

/** Fills the template for on-screen review. Anything not filled in yet shows as a blank line. */
export function fillAgreementPreview(template: string, values: AgreementPreviewValues): string {
  const text: Record<string, string> = {
    memberName: values.memberName,
    phone: values.phone,
    email: values.email,
    vehicleYear: values.vehicleYear ? String(values.vehicleYear) : '',
    vehicleMakeModel: values.vehicleMakeModel,
    vin: values.vin || '—',
    mileage: values.mileage != null ? values.mileage.toLocaleString('en-US') : '—',
    startDate: values.startDate.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
    monthlyPrice: currency(values.monthlyPrice),
    signupFee: currency(values.signupFee),
    option: values.option,
    optionABox: values.option === 'A' ? '☒' : '☐',
    optionBBox: values.option === 'B' ? '☒' : '☐',
    initials: values.initials,
    version: values.version,
  };

  return template
    .replace(/<!--[\s\S]*?-->\s*/, '')
    .replace(/\{\{(\w+)\}\}/g, (match, key: string) => {
      if (key === 'acceptance') {
        return '<p class="acceptance-note">Your electronic signature is added here when you sign up below.</p>';
      }
      if (!(key in text)) return match;
      return text[key].trim() ? escapeHtml(text[key]) : blank;
    });
}
