import { afterEach, describe, expect, it } from 'vitest';
import i18n, { SUPPORTED_LANGUAGES } from '../../client/src/i18n';
import { intlLocale } from '../../client/src/i18n/format';

afterEach(async () => {
    await i18n.changeLanguage('en');
});

describe('regional German locales', () => {
    it('uses German spelling and formats for Germany', async () => {
        await i18n.changeLanguage('de-DE');
        expect(SUPPORTED_LANGUAGES).toContain('de');
        expect(i18n.resolvedLanguage).toBe('de');
        expect(intlLocale()).toBe('de-DE');
        expect(i18n.t('actions.close')).toBe('Schließen');
    });

    it('uses Swiss spelling and formats, and inherits untranslated overrides from de', async () => {
        await i18n.changeLanguage('de-CH');
        expect(SUPPORTED_LANGUAGES).toContain('de-CH');
        expect(i18n.resolvedLanguage).toBe('de-CH');
        expect(intlLocale()).toBe('de-CH');
        expect(i18n.t('actions.close')).toBe('Schliessen');
        expect(i18n.t('actions.save')).toBe('Speichern');
        expect(i18n.t('tasks:title')).toBe(i18n.getResource('de', 'tasks', 'title'));
    });
});
