// The wording of the Settings → Licence section. Pure: no DOM, no window.idx.
import { isProState, MAX_DEVICES, type LicenseResult, type LicenseView } from '../../shared/license';

const WIB_OFFSET = 7 * 3600;

/** Unix seconds → the WIB (UTC+7) calendar date as `YYYY-MM-DD`, whatever the PC's own time zone and locale. */
export function unixToIso(s: number): string {
  return new Date((s + WIB_OFFSET) * 1000).toISOString().slice(0, 10);
}

const FREE = 'Free: charts, the daily and weekly Scanner, Screener, Sectors and Broker flow.';

/** Under the Buy buttons: what the price is for. */
export const PRO_PAYS_FOR = "Pro pays for Chartwizard's analysis features, not for market data: every plan downloads from the data provider you choose, under your own agreement with it.";

/** One line saying what the licence gives. A state that needs a date the view lacks reads as free. */
export function stateLine(v: LicenseView): string {
  const { state, plan, paidUntil, validUntil } = v;
  switch (state) {
    case 'active':
      return paidUntil === null
        ? FREE
        : plan === 'developer'
          ? `Developer plan: every Pro feature until ${unixToIso(paidUntil)}.`
          : `Pro (${plan ?? 'monthly'}) until ${unixToIso(paidUntil)}.`;
    case 'grace':
      return paidUntil === null || validUntil === null ? FREE : `Pro ended on ${unixToIso(paidUntil)}. Renew before ${unixToIso(validUntil)} to keep it.`;
    case 'expired':
      return paidUntil === null ? FREE : `Pro ended on ${unixToIso(paidUntil)}.`;
    case 'clock':
      return "Your PC's clock looks wrong. Correct it, then choose Refresh.";
    case 'none':
    case 'invalid':
      return FREE;
  }
}

/** The message for a failed activate, release or refresh. */
export function errorLine(r: Extract<LicenseResult, { ok: false }>): string {
  switch (r.error) {
    case 'key_not_found':
      return "That licence key wasn't found. Check it, or activate with the email and order ID from your Lynk receipt.";
    case 'order_not_found':
      return "No paid order matches that email and order ID. Copy both from your Lynk receipt; if you've just paid, wait a minute and try again.";
    case 'revoked':
      return 'This licence has been cancelled. Contact support.';
    case 'device_limit':
      return `This licence is active on ${MAX_DEVICES} PCs. Release one to use it here.`;
    case 'swap_limit':
      return r.retryAt === undefined ? 'Swap limit reached. Try again later.' : `Swap limit reached. Try again on ${unixToIso(r.retryAt)}.`;
    case 'unknown_device':
      return 'This device is no longer on the licence. Activate this PC again.';
    case 'rate_limited':
      return 'Too many attempts. Wait a few minutes and try again.';
    case 'bad_request':
      return 'Enter the email and order ID from your Lynk receipt, or a licence key.';
    case 'developer_closed':
      return 'The developer plan is closed right now. Buy a licence, or ask for a key.';
    case 'network_error':
      return isProState(r.license.state) && r.license.validUntil !== null
        ? `Can't reach the licence server. Pro keeps working until ${unixToIso(r.license.validUntil)}.`
        : "Can't reach the licence server. Check your internet connection and try again.";
    case 'bad_token':
      return "The licence server sent a licence this app can't verify. Update Chartwizard or contact support.";
  }
}
