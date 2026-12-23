import { describe, it, expect } from 'vitest';
import { regionalTag } from '../../client/src/lib/regionalTag';

describe('regionalTag', () => {
    it('follows the device variant of the interface language', () => {
        expect(regionalTag('en', 'en-US', ['en-CA', 'en'])).toBe('en-CA');
        expect(regionalTag('fr', 'fr-FR', ['en-CA', 'fr-CA'])).toBe('fr-CA');
    });

    it('keeps the default when the device speaks another language or names no country', () => {
        expect(regionalTag('en', 'en-US', ['fr-CA', 'en'])).toBe('en-US');
        expect(regionalTag('en', 'en-US', [])).toBe('en-US');
    });

    it('ignores a malformed tag', () => {
        expect(regionalTag('en', 'en-US', ['en-!!'])).toBe('en-US');
    });
});
