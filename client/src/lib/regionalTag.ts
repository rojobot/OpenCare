/**
 * The reader's own variant of the interface language, for dates and times.
 *
 * The app ships "en" and "fr", but a reader in Canada expects the local date
 * forms and "10:52 a.m.", not the United States or France forms. The device
 * already says which variant it uses, so follow it when the language matches,
 * and keep the app's own default otherwise.
 */
export function regionalTag(language: string, fallback: string, deviceLanguages: readonly string[]): string {
    const base = language.toLowerCase();
    const match = deviceLanguages.find((tag) => tag.toLowerCase().startsWith(`${base}-`));
    if (!match) return fallback;
    try {
        return Intl.getCanonicalLocales(match)[0] ?? fallback;
    } catch {
        return fallback;
    }
}
