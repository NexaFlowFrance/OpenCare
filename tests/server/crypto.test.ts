import { afterEach, describe, it, expect } from 'vitest';
import { encryptCredentials, decryptCredentials } from '../../server/src/utils/crypto';

/**
 * Les installations Docker ignoraient INTEGRATIONS_ENCRYPTION_KEY : leurs cles
 * IA et identifiants d'integration sont chiffres avec la cle derivee du
 * JWT_SECRET. Quand la cle dediee arrive enfin au serveur, ils doivent rester
 * lisibles.
 */

const JWT = 'a'.repeat(40);
const DEDICATED = 'b'.repeat(64);

afterEach(() => {
    delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
});

describe('decryptCredentials', () => {
    it('relit un secret chiffre avant l arrivee de la cle dediee', () => {
        process.env.JWT_SECRET = JWT;
        const legacy = encryptCredentials({ api_key: 'sk-old' });
        process.env.INTEGRATIONS_ENCRYPTION_KEY = DEDICATED;
        expect(decryptCredentials(legacy)).toEqual({ api_key: 'sk-old' });
    });

    it('chiffre les nouveaux secrets avec la cle dediee', () => {
        process.env.JWT_SECRET = JWT;
        process.env.INTEGRATIONS_ENCRYPTION_KEY = DEDICATED;
        const fresh = encryptCredentials({ api_key: 'sk-new' });
        expect(decryptCredentials(fresh)).toEqual({ api_key: 'sk-new' });
        delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
        expect(() => decryptCredentials(fresh)).toThrow();
    });

    it('ignore la valeur CHANGE_ME publiee dans .env.production.example', () => {
        process.env.JWT_SECRET = JWT;
        process.env.INTEGRATIONS_ENCRYPTION_KEY = 'CHANGE_ME_DEDICATED_ENCRYPTION_KEY_HEX_32';
        const stored = encryptCredentials({ api_key: 'sk-placeholder' });
        delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
        expect(decryptCredentials(stored)).toEqual({ api_key: 'sk-placeholder' });
    });
});
