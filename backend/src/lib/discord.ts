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
}

/**
 * Posts a "new job" message to the Discord channel behind DISCORD_WEBHOOK_URL.
 * Never throws: a notification failure must not fail the booking. No-ops if the webhook isn't configured.
 */
export async function notifyNewBooking(b: BookingNotification): Promise<void> {
  const url = process.env.DISCORD_WEBHOOK_URL;
  if (!url) return;

  try {
    const when = new Date(b.scheduledWorkDate);
    const whenText = Number.isNaN(when.getTime())
      ? b.scheduledWorkDate
      : when.toLocaleString('en-US', {
          timeZone: SHOP_TIME_ZONE,
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        });

    const lines = [
      '**New job scheduled**',
      `**When:** ${whenText} (~${b.estimatedHours}h)`,
      `**Vehicle:** ${b.vehicle}`,
      `**Work:** ${b.services.join(', ')}`,
      `**Customer:** ${b.customerName} — ${b.customerContactInfo}`,
      ...(b.customerAddress ? [`**Address:** ${b.customerAddress}`] : []),
      `**Estimate:** $${b.totalLow}-$${b.totalHigh}`,
    ];

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Customer-supplied text is in the message, so block @everyone/@role pings.
      body: JSON.stringify({ content: lines.join('\n').slice(0, 2000), allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) console.error('Discord webhook failed', res.status, await res.text());
  } catch (err) {
    console.error('Discord webhook error', err);
  }
}
