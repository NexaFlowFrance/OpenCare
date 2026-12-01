import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const SALT = 'opencare-integrations-v1';
// Minimal length required for a dedicated integrations encryption key.
const MIN_DEDICATED_KEY_LENGTH = 32;

/**
 * Dedicated key (recommended in production): INTEGRATIONS_ENCRYPTION_KEY keeps the
 * credential-encryption key independent from the JWT signing secret. Derived from the
 * trimmed value when it is long enough. The CHANGE_ME value of .env.production.example
 * is published, so it counts as unset.
 */
function dedicatedKey(): Buffer | null {
    const dedicated = process.env.INTEGRATIONS_ENCRYPTION_KEY?.trim();
    if (!dedicated || dedicated.length < MIN_DEDICATED_KEY_LENGTH || dedicated.startsWith('CHANGE_ME')) {
        return null;
    }
    return scryptSync(dedicated, SALT, 32);
}

/**
 * Fallback key derived from JWT_SECRET. It MUST stay derived from the raw (untrimmed)
 * JWT_SECRET with this exact salt/length, otherwise existing encrypted credentials
 * become undecryptable.
 */
function jwtKey(): Buffer {
    const secret = process.env.JWT_SECRET;
    if (!secret) {
        throw new Error('JWT_SECRET is required to encrypt/decrypt integration credentials. Set it in your .env file.');
    }
    return scryptSync(secret, SALT, 32);
}

export function encryptCredentials(data: Record<string, string>): string {
    const key = dedicatedKey() ?? jwtKey();
    const iv = randomBytes(16);
    const cipher = createCipheriv(ALGORITHM, key, iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return JSON.stringify({
        iv: iv.toString('hex'),
        tag: tag.toString('hex'),
        data: encrypted.toString('hex'),
    });
}

function decryptWith(key: Buffer, encryptedJson: string): Record<string, string> {
    const { iv, tag, data } = JSON.parse(encryptedJson) as { iv: string; tag: string; data: string };
    const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(iv, 'hex'));
    decipher.setAuthTag(Buffer.from(tag, 'hex'));
    const decrypted = decipher.update(Buffer.from(data, 'hex')).toString('utf8') + decipher.final('utf8');
    return JSON.parse(decrypted) as Record<string, string>;
}

export function decryptCredentials(encryptedJson: string): Record<string, string> {
    const dedicated = dedicatedKey();
    if (!dedicated) return decryptWith(jwtKey(), encryptedJson);
    try {
        return decryptWith(dedicated, encryptedJson);
    } catch (error) {
        // Secrets stored before the dedicated key reached the server (Docker installs
        // ignored it until docker-compose read .env) are under the JWT-derived key.
        try {
            return decryptWith(jwtKey(), encryptedJson);
        } catch {
            throw error;
        }
    }
}
