import { Lang, t } from './i18n';
import { relayAdminIds, type Membership } from './resetRelay';

/**
 * Le nom et la photo sont ceux du compte : ils changent dans TOUS les cercles
 * de la personne. L'admin d'un seul cercle partage ne doit pas pouvoir la
 * renommer, ou lui donner le visage de quelqu'un d'autre, dans des cercles ou
 * il n'a aucun role. Meme regle que pour relayer un lien de reinitialisation
 * (lib/resetRelay) : il faut etre admin de chacun de ses cercles.
 * `memberships` : les adhesions de tous les cercles dont la personne est membre.
 */
export function canEditMemberProfile(memberships: Membership[], requesterId: string, targetUserId: string): boolean {
    return requesterId !== targetUserId && relayAdminIds(memberships, targetUserId).includes(requesterId);
}

/**
 * Nom et photo d'un compte, tels qu'une requete les change. Partage par
 * PUT /api/auth/profile (la personne elle-meme) et
 * PUT /api/circles/:circleId/members/:memberId/profile (un administrateur du
 * cercle) : les deux suivent les memes regles. Renvoie les morceaux de
 * "UPDATE users SET ..." (parametres $1, $2...) ou le message d'erreur 400.
 * `self` : la personne elle-meme. Elle seule choisit de partager son telephone
 * (share_phone) ; un administrateur peut le saisir, pas le rendre visible.
 */
export function profileUpdate(body: unknown, lang: Lang, self = false): { fields: string[]; values: unknown[] } | { error: string } {
    const { name, avatar_url, phone, share_phone } = (body ?? {}) as { name?: unknown; avatar_url?: unknown; phone?: unknown; share_phone?: unknown };

    const fields: string[] = [];
    const values: unknown[] = [];
    let idx = 1;

    if (typeof name === 'string') {
        const cleaned = name.trim();
        if (cleaned.length === 0 || cleaned.length > 255) {
            return { error: 'Invalid name' };
        }
        fields.push(`name = $${idx++}`);
        values.push(cleaned);
    }

    if (avatar_url === null) {
        fields.push(`avatar_url = $${idx++}`);
        values.push(null);
    } else if (typeof avatar_url === 'string') {
        // Accept only data-URL images and cap the size (~1.5 MB of base64).
        if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,/.test(avatar_url)) {
            return { error: 'Invalid image format' };
        }
        if (avatar_url.length > 1_500_000) {
            return { error: t(lang, 'auth.imageTooLarge') };
        }
        fields.push(`avatar_url = $${idx++}`);
        values.push(avatar_url);
    }

    // Optional; null or "" clears it. Same length as a contact's phone (VARCHAR(30)).
    if (phone === null || typeof phone === 'string') {
        const cleaned = typeof phone === 'string' ? phone.trim() : '';
        if (cleaned.length > 30 || /[\u0000-\u001f\u007f]/.test(cleaned)) {
            return { error: 'Invalid phone' };
        }
        fields.push(`phone = $${idx++}`);
        values.push(cleaned || null);
    }

    if (self && typeof share_phone === 'boolean') {
        fields.push(`share_phone = $${idx++}`);
        values.push(share_phone);
    }

    if (fields.length === 0) {
        return { error: 'No changes provided' };
    }

    return { fields, values };
}
