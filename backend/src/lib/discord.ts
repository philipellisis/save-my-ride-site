const SHOP_TIME_ZONE = 'America/New_York';

export interface BookingNotification {
  customerName: string;
  customerContactInfo: string;
  customerAddress?: string;
  vehicle: string;
  services: string[];
  scheduledWorkDate: string;
  estimatedHours: number;
  totalLow: number;
  totalHigh: number;
  isMember: boolean;
}

export interface MemberNotification {
  /** They already had a membership on another car. */
  additionalVehicle: boolean;
  customerName: string;
  email: string;
  phone: string;
  vehicle: string;
  commitment: string;
  signupFeeCharged: number;
}

interface DiscordFile {
  name: string;
  contentType: string;
  body: string;
}

/**
 * Posts to the Discord channel behind DISCORD_WEBHOOK_URL, optionally with a file attached.
 * Never throws: a notification failure must not fail what the customer was doing. No-ops if the webhook
 * isn't configured.
 */
async function postToDiscord(content: string, file?: DiscordFile): Promise<void> {
  const url = process.env.DISCORD_WEBHOOK_URL;
  if (!url) return;

  try {
    // Customer-supplied text is in the message, so block @everyone/@role pings.
    const payload = JSON.stringify({ content: content.slice(0, 2000), allowed_mentions: { parse: [] } });
    let init: RequestInit;
    if (file) {
      const form = new FormData();
      form.append('payload_json', payload);
      form.append('files[0]', new Blob([file.body], { type: file.contentType }), file.name);
      init = { method: 'POST', body: form };
    } else {
      init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload };
    }

    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(5000) });
    if (!res.ok) console.error('Discord webhook failed', res.status, await res.text());
  } catch (err) {
    console.error('Discord webhook error', err);
  }
}

function shopTime(iso: string): string {
  const when = new Date(iso);
  return Number.isNaN(when.getTime())
    ? iso
    : when.toLocaleString('en-US', {
        timeZone: SHOP_TIME_ZONE,
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
}

/** Posts a "new job" message for a booking. */
export async function notifyNewBooking(b: BookingNotification): Promise<void> {
  const lines = [
    b.isMember ? '**New job scheduled (MEMBER)**' : '**New job scheduled**',
    `**When:** ${shopTime(b.scheduledWorkDate)} (~${b.estimatedHours}h)`,
    `**Vehicle:** ${b.vehicle}`,
    `**Work:** ${b.services.join(', ')}`,
    `**Customer:** ${b.customerName} — ${b.customerContactInfo}`,
    ...(b.customerAddress ? [`**Address:** ${b.customerAddress}`] : []),
    `**Estimate:** $${b.totalLow}-$${b.totalHigh}${b.isMember ? ' (member price)' : ''}`,
  ];
  await postToDiscord(lines.join('\n'));
}

/** Posts a "new member" message after an online sign-up completes. */
export async function notifyNewMember(m: MemberNotification): Promise<void> {
  const fee = m.signupFeeCharged > 0 ? ` (sign-up fee $${m.signupFeeCharged.toFixed(2)} charged)` : '';
  const lines = [
    m.additionalVehicle ? '**Member added another vehicle online**' : '**New member signed up online**',
    `**Member:** ${m.customerName} — ${m.phone} — ${m.email}`,
    `**Vehicle:** ${m.vehicle}`,
    `**Commitment:** ${m.commitment}${fee}`,
  ];
  await postToDiscord(lines.join('\n'));
}

export interface PaymentNotification {
  customerName: string;
  vehicle: string;
  amount: number;
  paidInFull: boolean;
  remaining: number;
}

/** Posts a "payment received" message after a customer pays a bill online. */
export async function notifyOnlinePayment(p: PaymentNotification): Promise<void> {
  const status = p.paidInFull ? 'paid in full' : `$${p.remaining.toFixed(2)} still due`;
  await postToDiscord(
    `**💳 Online payment received**\n**Customer:** ${p.customerName}\n**Vehicle:** ${p.vehicle}\n` +
      `**Amount:** $${p.amount.toFixed(2)} (${status})`
  );
}

/** Something needs a person to fix it by hand, e.g. a member was enrolled in Square but Airtable rejected
 * the record. The signed agreement can ride along as a file so it's never lost. */
export async function notifyStaffAlert(message: string, attachment?: DiscordFile): Promise<void> {
  await postToDiscord(`**⚠️ Needs attention**\n${message}`, attachment);
}
