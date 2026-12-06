import { query } from '../db';
import { createNotification } from './notifications';
import { broadcastToCircle } from './broadcaster';
import { isGerman, pick, pickLang, textLang, type TextLang, type Lang } from './i18n';
import type { KioskSender } from '../middleware/kioskDevice';

/**
 * Visites declarees en mode Kiosk : arrivee, note de passage, depart.
 * Chaque arrivee ecrit une entree de journal de type "visit" au nom du
 * visiteur et previent les aidants (admin + famille), en leur langue.
 */

export const VISITOR_TYPES = ['family', 'friend', 'caregiver', 'nurse', 'doctor', 'other'] as const;
export type VisitorType = typeof VISITOR_TYPES[number];

/** Les professionnels peuvent laisser une note et confirmer les medicaments. */
export const PROFESSIONAL_VISITOR_TYPES: VisitorType[] = ['caregiver', 'nurse', 'doctor'];

const TYPE_LABELS: Record<TextLang, Record<VisitorType, string>> = {
    fr: { family: 'famille', friend: 'ami ou voisin', caregiver: 'aide à domicile', nurse: 'infirmier(ère)', doctor: 'médecin', other: 'visiteur' },
    en: { family: 'family', friend: 'friend or neighbor', caregiver: 'home aide', nurse: 'nurse', doctor: 'doctor', other: 'visitor' },
    es: { family: 'familia', friend: 'amigo o vecino', caregiver: 'auxiliar a domicilio', nurse: 'enfermero/a', doctor: 'médico', other: 'visitante' },
    de: { family: "Familie", friend: "Freund oder Nachbar", caregiver: "Haushilfe", nurse: "Pflegefachperson", doctor: "Arztpraxis", other: "Besucher" },
};

const fmtTime = (d: Date, lang: Lang): string => pick(lang, {
    fr: `${d.getHours()} h${d.getMinutes() > 0 ? ` ${String(d.getMinutes()).padStart(2, '0')}` : ''}`,
    en: d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
    es: `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`,
    de: d.toLocaleTimeString(lang === 'de-CH' ? 'de-CH' : 'de-DE', { hour: '2-digit', minute: '2-digit' }),
});

/** "a las 10:30", ou "a la 1:30" : l'article espagnol suit l'heure. */
const esAt = (d: Date): string => `a ${d.getHours() === 1 ? 'la' : 'las'} ${fmtTime(d, 'es')}`;

export const VISIT_COLUMNS = `id, circle_id, visitor_type, visitor_name, member_id, device_id,
    checked_in_at, checked_out_at, note, journal_entry_id, created_at`;

export interface VisitRow {
    id: string;
    circle_id: string;
    visitor_type: VisitorType;
    visitor_name: string;
    /** Tapped on the screen, never verified: not for rights or attribution. */
    member_id: string | null;
    device_id: string | null;
    checked_in_at: string;
    checked_out_at: string | null;
    note: string | null;
    journal_entry_id: string | null;
}

export function journalContent(visit: { visitor_name: string; visitor_type: VisitorType; checked_in_at: Date; checked_out_at?: Date | null }, lang: Lang, recipientName: string): string {
    const type = TYPE_LABELS[textLang(lang)][visit.visitor_type];
    const arrived = fmtTime(visit.checked_in_at, lang);
    if (lang === 'es') {
        const base = `${visit.visitor_name} (${type}) llegó ${esAt(visit.checked_in_at)}${recipientName ? ` a casa de ${recipientName}` : ''}`;
        return visit.checked_out_at ? `${base}, se fue ${esAt(visit.checked_out_at)}` : base;
    }
    if (isGerman(lang)) {
        const base = `${visit.visitor_name} (${type}) ist um ${arrived} Uhr${recipientName ? ` bei ${recipientName}` : ''} angekommen`;
        return visit.checked_out_at ? `${base} und um ${fmtTime(visit.checked_out_at, lang)} Uhr gegangen` : base;
    }
    if (lang === 'en') {
        const base = `${visit.visitor_name} (${type}) checked in at ${arrived}${recipientName ? ` to see ${recipientName}` : ''}`;
        return visit.checked_out_at ? `${base}, left at ${fmtTime(visit.checked_out_at, lang)}` : base;
    }
    const base = `${visit.visitor_name} (${type}) est arrivé(e) à ${arrived}${recipientName ? ` chez ${recipientName}` : ''}`;
    return visit.checked_out_at ? `${base}, reparti(e) à ${fmtTime(visit.checked_out_at, lang)}` : base;
}

/** Cree la visite, son entree de journal et previent admin + famille. */
export async function checkIn(input: {
    circleId: string;
    visitorType: VisitorType;
    visitorName: string;
    memberId: string | null;
    sender: KioskSender;
    lang: Lang;
}): Promise<VisitRow> {
    const recipient = await query('SELECT first_name FROM care_recipients WHERE circle_id = $1', [input.circleId]);
    const recipientName: string = recipient.rows[0]?.first_name?.trim() || '';
    const now = new Date();

    const entry = await query(
        `INSERT INTO journal_entries (circle_id, author_name, type, content, data)
         VALUES ($1, $2, 'visit', $3, $4)
         RETURNING id`,
        [
            input.circleId,
            input.visitorName,
            journalContent({ visitor_name: input.visitorName, visitor_type: input.visitorType, checked_in_at: now }, input.lang, recipientName),
            JSON.stringify({ source: 'kiosk_visitor', visitor_type: input.visitorType, ...input.sender }),
        ]
    );

    const visit = await query(
        `INSERT INTO visits (circle_id, visitor_type, visitor_name, member_id, device_id, journal_entry_id)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING ${VISIT_COLUMNS}`,
        [input.circleId, input.visitorType, input.visitorName, input.memberId, input.sender.device_id, entry.rows[0].id]
    );
    const row = visit.rows[0] as VisitRow;
    await query('UPDATE journal_entries SET data = data || $2::jsonb WHERE id = $1', [entry.rows[0].id, JSON.stringify({ visit_id: row.id })]);

    // Les aidants savent qui est la, sans avoir a demander.
    const members = await query(
        `SELECT m.user_id, COALESCE(u.language, 'fr') AS language
         FROM circle_members m JOIN users u ON u.id = m.user_id
         WHERE m.circle_id = $1 AND m.role IN ('admin', 'family')`,
        [input.circleId]
    );
    await Promise.all((members.rows as Array<{ user_id: string; language: string }>).map((member) => {
        const lang = pickLang(member.language);
        const type = TYPE_LABELS[textLang(lang)][input.visitorType];
        return createNotification({
            userId: member.user_id,
            circleId: input.circleId,
            title: pick(lang, {
                fr: `${input.visitorName} est arrivé(e)`,
                en: `${input.visitorName} checked in`,
                es: `${input.visitorName} ha llegado`,
                de: `${input.visitorName} ist angekommen`,
            }),
            message: pick(lang, {
                fr: `${input.visitorName} (${type}) est arrivé(e) à ${fmtTime(now, 'fr')}${recipientName ? ` chez ${recipientName}` : ''}.`,
                en: `${input.visitorName} (${type}) checked in at ${fmtTime(now, 'en')}${recipientName ? ` to see ${recipientName}` : ''}.`,
                es: `${input.visitorName} (${type}) ha llegado ${esAt(now)}${recipientName ? ` a casa de ${recipientName}` : ''}.`,
                de: `${journalContent({ visitor_name: input.visitorName, visitor_type: input.visitorType, checked_in_at: now }, lang, recipientName)}.`,
            }),
            type: 'visitor_checkin',
            relatedId: row.id,
            url: '/visitors',
            tag: `visit-${row.id}`,
        });
    }));

    await broadcastToCircle(input.circleId, { type: 'update', entity: 'visits', action: 'created' });
    await broadcastToCircle(input.circleId, { type: 'update', entity: 'journal', action: 'created' });
    return row;
}

/** Depart : horodate la sortie et complete l'entree de journal. */
export async function checkOut(circleId: string, visitId: string, lang: Lang): Promise<VisitRow | null> {
    const result = await query(
        `UPDATE visits SET checked_out_at = NOW()
         WHERE id = $1 AND circle_id = $2 AND checked_out_at IS NULL
         RETURNING ${VISIT_COLUMNS}`,
        [visitId, circleId]
    );
    const row = result.rows[0] as VisitRow | undefined;
    if (!row) return null;
    if (row.journal_entry_id) {
        const recipient = await query('SELECT first_name FROM care_recipients WHERE circle_id = $1', [circleId]);
        await query('UPDATE journal_entries SET content = $2 WHERE id = $1', [
            row.journal_entry_id,
            journalContent(
                { visitor_name: row.visitor_name, visitor_type: row.visitor_type, checked_in_at: new Date(row.checked_in_at), checked_out_at: new Date(row.checked_out_at!) },
                lang,
                recipient.rows[0]?.first_name?.trim() || ''
            ),
        ]);
    }
    await broadcastToCircle(circleId, { type: 'update', entity: 'visits', action: 'updated' });
    await broadcastToCircle(circleId, { type: 'update', entity: 'journal', action: 'updated' });
    return row;
}

/** Note de passage d'un professionnel, pendant sa visite : une entree de journal a son nom. */
export async function addVisitNote(circleId: string, visitId: string, content: string, sender: KioskSender): Promise<VisitRow | null> {
    const current = await query(
        `SELECT ${VISIT_COLUMNS} FROM visits WHERE id = $1 AND circle_id = $2 AND checked_out_at IS NULL`,
        [visitId, circleId]
    );
    const visit = current.rows[0] as VisitRow | undefined;
    if (!visit) return null;
    await query(
        `INSERT INTO journal_entries (circle_id, author_name, type, content, data)
         VALUES ($1, $2, 'visit', $3, $4)`,
        [circleId, visit.visitor_name, content, JSON.stringify({ source: 'kiosk_visitor', visit_id: visit.id, visitor_type: visit.visitor_type, note: true, ...sender })]
    );
    const updated = await query(
        `UPDATE visits SET note = CASE WHEN note IS NULL OR note = '' THEN $3 ELSE note || E'\\n' || $3 END
         WHERE id = $1 AND circle_id = $2
         RETURNING ${VISIT_COLUMNS}`,
        [visitId, circleId, content]
    );
    await broadcastToCircle(circleId, { type: 'update', entity: 'visits', action: 'updated' });
    await broadcastToCircle(circleId, { type: 'update', entity: 'journal', action: 'created' });
    return updated.rows[0] as VisitRow;
}
