/**
 * Regional defaults for a new care circle.
 *
 * Without them a circle starts with euros, a Monday week and no emergency
 * number, and a French-speaking circle prints the numbers of France on its
 * emergency poster. A wrong number there is worse than none, so a server that
 * knows its country sets DEFAULT_REGION once and every new circle starts right.
 * The circle can still change each value in Settings.
 */

import type { PublicCircleSettings } from './circleSettings';

export interface RegionDefaults {
    currency: string;
    settings: Partial<PublicCircleSettings>;
}

const REGIONS: Record<string, RegionDefaults> = {
    CA: {
        currency: 'CAD',
        settings: { unit_system: 'metric', week_start: 'sunday', emergency_numbers: '911' },
    },
};

/** The defaults for a region code, or null when it is unset or unknown. */
export function regionDefaults(region: string | undefined = process.env.DEFAULT_REGION): RegionDefaults | null {
    const found = REGIONS[(region ?? '').trim().toUpperCase()];
    return found ? { currency: found.currency, settings: { ...found.settings } } : null;
}
