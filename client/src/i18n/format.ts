import type { Locale } from 'date-fns';
import { enUS, fr, es, de, it, pt, nl } from 'date-fns/locale';
import i18n from './index';
import { formatClockIn } from '../lib/clock';
import { formatDayRangeIn } from '../lib/dateRange';

// date-fns locales for the languages we may ship. Adding a new app language
// only needs an extra entry here (falls back to English otherwise).
const DATE_LOCALES: Record<string, Locale> = { en: enUS, fr, es, de, it, pt, nl };
// BCP-47 tags for Intl.* : falls back to the bare language code.
const INTL_TAGS: Record<string, string> = { en: 'en-US', fr: 'fr-FR', es: 'es-ES', de: 'de-DE' };

const lang = () => (i18n.language || 'en').split('-')[0];

/** date-fns locale matching the active UI language. */
export function dateLocale(): Locale {
    return DATE_LOCALES[lang()] || enUS;
}

/** BCP-47 tag matching the active UI language, for Intl.* APIs. */
export function intlLocale(): string {
    const l = i18n.resolvedLanguage || lang();
    return INTL_TAGS[l] || l;
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
    return new Intl.NumberFormat(intlLocale(), options).format(value);
}

/** Wall-clock time in the UI locale: "17:30" in French, "5:30 PM" in English. */
export function formatClock(value: Date | string | null | undefined): string {
    return formatClockIn(intlLocale(), value);
}

/** Range of days in the UI locale: "Nov 23 – 29, 2026" in English, "23–29 nov. 2026" in French. */
export function formatDayRange(start: Date, end: Date): string {
    return formatDayRangeIn(intlLocale(), start, end);
}
