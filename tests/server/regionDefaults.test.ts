import { describe, it, expect } from 'vitest';
import { regionDefaults } from '../../server/src/lib/regionDefaults';
import { publicSettings, validateSettingsPatch } from '../../server/src/lib/circleSettings';

describe('regionDefaults', () => {
    it('starts a circle in Canada with 911, Canadian dollars and a Sunday week', () => {
        const ca = regionDefaults('CA');
        expect(ca?.currency).toBe('CAD');
        expect(publicSettings(ca?.settings)).toMatchObject({ emergency_numbers: '911', unit_system: 'metric', week_start: 'sunday' });
    });

    it('only holds values the settings page would accept', () => {
        expect(validateSettingsPatch(regionDefaults('ca')!.settings, 'en')).not.toHaveProperty('error');
    });

    it('changes nothing when the region is unset or unknown', () => {
        expect(regionDefaults('')).toBeNull();
        expect(regionDefaults('ZZ')).toBeNull();
    });

    it('gives each circle its own copy', () => {
        regionDefaults('CA')!.settings.emergency_numbers = 'changed';
        expect(regionDefaults('CA')!.settings.emergency_numbers).toBe('911');
    });
});
