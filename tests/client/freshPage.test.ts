import { describe, it, expect } from 'vitest';
import { scriptOf } from '../../client/src/hooks/useFreshPage';

describe('scriptOf', () => {
    it('finds the script whose name changes with every version', () => {
        expect(scriptOf('<head><script type="module" crossorigin src="/assets/index-DHUdTWWL.js"></script></head>')).toBe('/assets/index-DHUdTWWL.js');
    });
    it('knows nothing while developing, or from an error page', () => {
        expect(scriptOf('<script type="module" src="/src/main.tsx"></script>')).toBeNull();
        expect(scriptOf('<script src="/registerSW.js"></script><h1>502</h1>')).toBeNull();
    });
});
