import { query } from '../db';
import { broadcastToCircle } from './broadcaster';
import logger from './logger';

/**
 * Journal des modifications : chaque changement fait dans l'agenda, les
 * medicaments, les taches, les courses ou les contacts laisse une entree de
 * type 'log' au journal, signee par le membre qui l'a fait.
 */

export type ChangeSource = 'agenda' | 'medications' | 'prescriptions' | 'tasks' | 'shopping' | 'contacts';

/** Sources que le role neighbor ne lit pas ailleurs (donnees medicales, docs/SPEC.md). */
export const NEIGHBOR_HIDDEN_LOG_SOURCES: ChangeSource[] = ['medications', 'prescriptions'];

/** Champs qui different entre deux versions d'un meme enregistrement (dates, tableaux et JSONB compris). */
export const changedFields = (before: Record<string, unknown>, after: Record<string, unknown>, fields: string[]): string[] =>
    fields.filter((f) => JSON.stringify(before[f] ?? null) !== JSON.stringify(after[f] ?? null));

/**
 * Action a journaliser pour une modification : une bascule (fait, achete)
 * prime sur le reste ; null quand rien de visible n'a change.
 */
export const editAction = (
    before: Record<string, unknown>,
    after: Record<string, unknown>,
    fields: string[],
    toggle?: { field: string; on: string; off: string }
): string | null => {
    if (toggle && Boolean(before[toggle.field]) !== Boolean(after[toggle.field])) {
        return after[toggle.field] ? toggle.on : toggle.off;
    }
    return changedFields(before, after, fields).length > 0 ? 'updated' : null;
};

/**
 * Ecrit le changement au journal, au nom du membre connecte. Le changement est
 * deja enregistre : un echec ici ne doit pas le faire passer pour rate.
 */
export const logChange = async (
    circleId: string,
    userId: string | undefined,
    data: { source: ChangeSource; action: string; title: unknown; [key: string]: unknown }
): Promise<void> => {
    try {
        await query(
            `INSERT INTO journal_entries (circle_id, author_user_id, author_name, type, data)
             SELECT $1, u.id, LEFT(u.name, 100), 'log', $3::jsonb FROM users u WHERE u.id = $2`,
            [circleId, userId, JSON.stringify(data)]
        );
        await broadcastToCircle(circleId, { type: 'update', entity: 'journal', action: 'created' });
    } catch (error) {
        // The error code only: a Postgres error's detail repeats the row, medication name included.
        logger.error('journal.change_log_failed', {
            source: data.source,
            code: (error as { code?: string } | null)?.code ?? 'unknown',
        });
    }
};
