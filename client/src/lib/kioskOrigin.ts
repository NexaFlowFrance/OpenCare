import type { TFunction } from 'i18next';

/**
 * A kiosk entry is signed with the name typed or picked on the shared screen: a claim,
 * not an account. Same sources as the weekly digest (server/src/lib/digestScheduler.ts).
 */
const KIOSK_SOURCES = ['kiosk_visitor', 'kiosk', 'phone'];

export interface KioskOriginData {
    source?: unknown;
    /** The member whose own login opened the kiosk, when it was not a paired screen */
    entered_by?: { name?: unknown } | null;
}

/** "at the kiosk", or "at the kiosk, from Ned's account"; null for a member's own entry. */
export function kioskOriginLabel(t: TFunction, data: KioskOriginData | null | undefined): string | null {
    if (!data || typeof data.source !== 'string' || !KIOSK_SOURCES.includes(data.source)) return null;
    const name = typeof data.entered_by?.name === 'string' ? data.entered_by.name.trim() : '';
    return name ? t('common:kioskOrigin.fromAccount', { name }) : t('common:kioskOrigin.atKiosk');
}
