import type { Fetcher } from './flow';
import type { AccountFeature } from './providers';

/**
 * iCloud as a household account.
 *
 * Apple offers no approval screen for calendar, contacts or mail. They are
 * reached with an app-specific password that the person creates in their Apple
 * Account and can withdraw there at any time. Reminders are not offered this
 * way, so tasks stay in OpenCare.
 */
export const ICLOUD_FEATURES: AccountFeature[] = ['calendar', 'contacts', 'mail_read', 'mail_send'];

/** "abcd-efgh-ijkl-mnop", the only form Apple hands out. Refuses the real Apple password. */
export function cleanAppPassword(input: unknown): string | null {
    if (typeof input !== 'string') return null;
    const compact = input.trim().toLowerCase().replace(/[\s-]/g, '');
    return /^[a-z]{16}$/.test(compact) ? compact.replace(/(.{4})(?=.)/g, '$1-') : null;
}

/** Asks iCloud Calendar who this is: true when accepted, false when refused. */
export async function checkICloud(email: string, appPassword: string, fetcher: Fetcher = fetch): Promise<boolean> {
    const response = await fetcher('https://caldav.icloud.com/', {
        method: 'PROPFIND',
        headers: {
            Authorization: `Basic ${Buffer.from(`${email}:${appPassword}`).toString('base64')}`,
            Depth: '0',
            'Content-Type': 'application/xml; charset=utf-8',
        },
        body: '<?xml version="1.0"?><propfind xmlns="DAV:"><prop><current-user-principal/></prop></propfind>',
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 207) return true;
    if (response.status === 401 || response.status === 403) return false;
    throw new Error(`iCloud answered ${response.status}`);
}
