import { Pool, types } from 'pg';
import fs from 'fs';
import path from 'path';
import { loadEnv } from './config/loadEnv';
import logger from './lib/logger';
import { nodeTimeZone, pgTimeZoneOptions } from './lib/dbTimeZone';
import { CIRCLE_ROLES, TASK_ROLES, VISITOR_TYPES } from './lib/roles';

loadEnv();

// Return DATE columns as plain 'YYYY-MM-DD' strings instead of JavaScript Date objects.
// This prevents timezone-related date shifts (e.g. '2026-03-09' → '2026-03-08T23:00:00.000Z').
types.setTypeParser(1082, (val: string) => val);

// Return TIMESTAMP (without time zone, OID 1114) columns as naive local ISO strings
// ('YYYY-MM-DDTHH:mm:ss', no 'Z', fractional seconds stripped) instead of JS Date
// objects. pg would otherwise build a Date in server-local time that serializes to a
// UTC ISO string in JSON, shifting appointment times by the server's UTC offset.
types.setTypeParser(1114, (val: string) => val.replace(' ', 'T').replace(/\.\d+$/, ''));

if (!process.env.POSTGRES_PASSWORD) {
    if (process.env.NODE_ENV === 'production') {
        logger.error('db.missing_password', {
            message: 'POSTGRES_PASSWORD is not set. Refusing to start in production with the default password : set it in your .env file.',
        });
        process.exit(1);
    }
    logger.warn('db.missing_password', {
        message: 'POSTGRES_PASSWORD is not set : falling back to default (development only). Set it in your .env file.',
    });
}

// Keep CURRENT_TIMESTAMP defaults in the same zone as the Date parameters node-pg
// sends, whatever TimeZone the database was initialized with (see lib/dbTimeZone).
const sessionTimeZone = nodeTimeZone();
const timeZoneOptions = pgTimeZoneOptions(sessionTimeZone);
if (!timeZoneOptions) {
    logger.warn('db.timezone_not_applied', {
        message: `Time zone "${sessionTimeZone}" was not passed to PostgreSQL : stored times follow the database default.`,
    });
}

const pool = new Pool({
    options: timeZoneOptions,
    host: process.env.POSTGRES_HOST || 'localhost',
    port: parseInt(process.env.POSTGRES_PORT || '5432'),
    database: process.env.POSTGRES_DB || 'opencare',
    user: process.env.POSTGRES_USER || 'opencare',
    password: process.env.POSTGRES_PASSWORD || 'changeme',
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 2000,
});

pool.on('error', (err) => {
    logger.error('db.pool_error', {
        error: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error && process.env.NODE_ENV !== 'production' ? err.stack : undefined,
    });
    process.exit(-1);
});

export const query = async (text: string, params?: any[]) => {
    const start = Date.now();
    const operation = text.trim().split(/\s+/)[0]?.toUpperCase() || 'UNKNOWN';

    try {
        const res = await pool.query(text, params);
        const duration = Date.now() - start;
        logger.debug('db.query', {
            operation,
            durationMs: duration,
            rows: res.rowCount ?? 0,
            hasParams: Array.isArray(params) && params.length > 0,
        });
        return res;
    } catch (error) {
        logger.error('db.query_error', {
            operation,
            error: error instanceof Error ? error.message : String(error),
            stack: error instanceof Error && process.env.NODE_ENV !== 'production' ? error.stack : undefined,
        });
        throw error;
    }
};

export const getClient = async () => {
    const client = await pool.connect();
    const query = client.query.bind(client);
    const release = client.release.bind(client);

    // Set a timeout of 5 seconds, after which we will log this client's last query
    const timeout = setTimeout(() => {
        logger.warn('db.client_checkout_timeout', { timeoutMs: 5000 });
    }, 5000);

    // Monkey patch the query method to keep track of the last query executed
    client.query = ((...args: Parameters<typeof query>) => {
        return query(...args);
    }) as typeof client.query;

    client.release = () => {
        clearTimeout(timeout);
        return release();
    };

    return client;
};

/**
 * Bootstrap: on a fresh database, apply schema.sql in one shot.
 * Detection is based on the core table care_circles.
 */
const bootstrapSchema = async () => {
    const check = await pool.query("SELECT to_regclass('public.care_circles') AS t");
    if (check.rows[0]?.t) return false;

    // Dev/Docker: server/schema.sql a cote de src|dist. Installateur Windows:
    // schema.sql a la racine de l'app (un niveau au-dessus du dossier server).
    const candidates = [
        path.resolve(__dirname, '..', 'schema.sql'),
        path.resolve(__dirname, '..', '..', 'schema.sql'),
    ];
    const schemaPath = candidates.find((p) => fs.existsSync(p));
    if (!schemaPath) {
        throw new Error(`schema.sql introuvable (cherche: ${candidates.join(', ')})`);
    }
    const sql = fs.readFileSync(schemaPath, 'utf-8');
    logger.info('db.bootstrap_start', { schemaPath });
    await pool.query(sql);
    logger.info('db.bootstrap_complete');
    return true;
};

/**
 * Keeps a CHECK (column IN (...)) constraint equal to a list from the code (lib/roles).
 * It is recreated only while a value is missing, so it runs once per new value. A value
 * removed from the list stays allowed: removing one needs its own data migration first.
 */
export const syncInCheck = (table: string, column: string, values: readonly string[]) => {
    if (!values.every((v) => /^[a-z_]+$/.test(v))) throw new Error(`syncInCheck: unexpected value in ${values.join(',')}`);
    const name = `${table}_${column}_check`;
    const quoted = values.map((v) => `'${v}'`);
    return `DO $$ BEGIN
        IF NOT EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = '${name}'
              AND pg_get_constraintdef(oid) LIKE ALL (ARRAY[${values.map((v) => `'%''${v}''%'`).join(', ')}])
        ) THEN
            ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${name};
            ALTER TABLE ${table} ADD CONSTRAINT ${name} CHECK (${column} IN (${quoted.join(', ')}));
        END IF;
    END $$;`;
};

export const runMigrations = async () => {
    // Keep migrations idempotent so startup works on existing installations.
    logger.info('db.migrations_start');

    await bootstrapSchema();

    // OpenCare repart d'un schema neuf (schema.sql). Les migrations futures
    // s'ajoutent ici, idempotentes, dans l'ordre chronologique.
    const migrations: string[] = [
        // Mot de passe oublie : jetons de reinitialisation (hache SHA-256 pour la
        // verification, copie chiffree uniquement en remise par un admin du cercle)
        // et horodatage du dernier changement pour invalider les sessions ouvertes.
        `CREATE TABLE IF NOT EXISTS password_resets (
            id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
            user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            token_hash VARCHAR(64) NOT NULL UNIQUE,
            token_encrypted TEXT,
            delivery VARCHAR(20) NOT NULL DEFAULT 'email'
                CHECK (delivery IN ('email', 'admin')),
            expires_at TIMESTAMP NOT NULL,
            used_at TIMESTAMP,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );`,
        `CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id);`,
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMP;`,
        // Medicaments pour l'experience patient (cf. schema.sql) : quantite et unite
        // par horaire, medicaments "si besoin", repas, motif, aspect, source de
        // confirmation. Les prises existantes recuperent la quantite de leur horaire.
        `ALTER TABLE medications ADD COLUMN IF NOT EXISTS prn BOOLEAN NOT NULL DEFAULT FALSE;`,
        `ALTER TABLE medications ADD COLUMN IF NOT EXISTS with_food VARCHAR(10);`,
        `ALTER TABLE medications ADD COLUMN IF NOT EXISTS reason TEXT;`,
        `ALTER TABLE medications ADD COLUMN IF NOT EXISTS appearance TEXT;`,
        `DO $$ BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'medications_with_food_check') THEN
                ALTER TABLE medications ADD CONSTRAINT medications_with_food_check
                    CHECK (with_food IN ('with', 'without', 'any'));
            END IF;
        END $$;`,
        `ALTER TABLE medication_schedules ADD COLUMN IF NOT EXISTS quantity NUMERIC(6,2) NOT NULL DEFAULT 1;`,
        `ALTER TABLE medication_schedules ADD COLUMN IF NOT EXISTS unit VARCHAR(20);`,
        `ALTER TABLE medication_intakes ADD COLUMN IF NOT EXISTS confirmed_source VARCHAR(20);`,
        `ALTER TABLE medication_intakes ADD COLUMN IF NOT EXISTS quantity NUMERIC(6,2);`,
        `ALTER TABLE medication_intakes ADD COLUMN IF NOT EXISTS unit VARCHAR(20);`,
        `DO $$ BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'medication_intakes_confirmed_source_check') THEN
                ALTER TABLE medication_intakes ADD CONSTRAINT medication_intakes_confirmed_source_check
                    CHECK (confirmed_source IN ('caregiver', 'kiosk', 'phone', 'link'));
            END IF;
        END $$;`,
        `UPDATE medication_intakes i SET quantity = s.quantity, unit = s.unit
         FROM medication_schedules s
         WHERE i.schedule_id = s.id AND i.quantity IS NULL;`,
        // Appareils patient (kiosk ou telephone) avec identite propre, et codes
        // d'appairage a usage unique (cf. schema.sql).
        `ALTER TABLE kiosk_devices ADD COLUMN IF NOT EXISTS kind VARCHAR(10) NOT NULL DEFAULT 'kiosk';`,
        `ALTER TABLE kiosk_devices ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES users(id) ON DELETE SET NULL;`,
        `ALTER TABLE kiosk_devices ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMP;`,
        `DO $$ BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'kiosk_devices_kind_check') THEN
                ALTER TABLE kiosk_devices ADD CONSTRAINT kiosk_devices_kind_check CHECK (kind IN ('kiosk', 'phone'));
            END IF;
        END $$;`,
        `CREATE TABLE IF NOT EXISTS kiosk_pairings (
            id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
            circle_id UUID NOT NULL REFERENCES care_circles(id) ON DELETE CASCADE,
            code VARCHAR(8) UNIQUE NOT NULL,
            kind VARCHAR(10) NOT NULL DEFAULT 'kiosk' CHECK (kind IN ('kiosk', 'phone')),
            name VARCHAR(100) NOT NULL,
            created_by UUID REFERENCES users(id) ON DELETE SET NULL,
            expires_at TIMESTAMP NOT NULL,
            consumed_at TIMESTAMP,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );`,
        `CREATE INDEX IF NOT EXISTS idx_kiosk_pairings_circle ON kiosk_pairings(circle_id);`,
        // Visites declarees depuis le mode Kiosk (bouton "Visiteur", cf. schema.sql).
        `CREATE TABLE IF NOT EXISTS visits (
            id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
            circle_id UUID NOT NULL REFERENCES care_circles(id) ON DELETE CASCADE,
            visitor_type VARCHAR(20) NOT NULL DEFAULT 'other'
                CHECK (visitor_type IN ('family', 'friend', 'caregiver', 'nurse', 'doctor', 'other')),
            visitor_name VARCHAR(100) NOT NULL,
            member_id UUID REFERENCES circle_members(id) ON DELETE SET NULL,
            device_id UUID REFERENCES kiosk_devices(id) ON DELETE SET NULL,
            checked_in_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            checked_out_at TIMESTAMP,
            note TEXT,
            journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE SET NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );`,
        `CREATE INDEX IF NOT EXISTS idx_visits_circle_in ON visits(circle_id, checked_in_at DESC);`,
        // Exceptions d'occurrence des evenements recurrents (cf. schema.sql).
        `ALTER TABLE events ADD COLUMN IF NOT EXISTS exceptions JSONB NOT NULL DEFAULT '[]'::jsonb;`,
        // Stock de medicaments et seuil de renouvellement.
        `ALTER TABLE medications ADD COLUMN IF NOT EXISTS stock_quantity NUMERIC(8, 2);`,
        `ALTER TABLE medications ADD COLUMN IF NOT EXISTS stock_alert_threshold NUMERIC(8, 2);`,
        `ALTER TABLE medications ADD COLUMN IF NOT EXISTS stock_updated_at TIMESTAMP;`,
        // Seuils d'alerte sur les constantes.
        `CREATE TABLE IF NOT EXISTS vital_thresholds (
            id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
            circle_id UUID NOT NULL REFERENCES care_circles(id) ON DELETE CASCADE,
            type VARCHAR(20) NOT NULL
                CHECK (type IN ('weight', 'bp', 'pain', 'mood', 'temperature', 'glucose', 'spo2', 'heart_rate')),
            min_value NUMERIC(8, 2),
            max_value NUMERIC(8, 2),
            min_value2 NUMERIC(8, 2),
            max_value2 NUMERIC(8, 2),
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_vital_thresholds_circle_type ON vital_thresholds(circle_id, type);`,
        // Suivi de lecture des messages.
        `CREATE TABLE IF NOT EXISTS message_reads (
            id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
            circle_id UUID NOT NULL REFERENCES care_circles(id) ON DELETE CASCADE,
            user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            peer_user_id UUID REFERENCES users(id) ON DELETE CASCADE,
            last_read_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        );`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_message_reads_circle_thread ON message_reads(circle_id, user_id, COALESCE(peer_user_id, '00000000-0000-0000-0000-000000000000'::uuid));`,
        // Escalade des alertes (cf. schema.sql).
        `ALTER TABLE medication_intakes ADD COLUMN IF NOT EXISTS reminded_patient_at TIMESTAMP;`,
        `ALTER TABLE medication_intakes ADD COLUMN IF NOT EXISTS escalated_primary_at TIMESTAMP;`,
        `ALTER TABLE medication_intakes ADD COLUMN IF NOT EXISTS escalated_secondary_at TIMESTAMP;`,
        `CREATE TABLE IF NOT EXISTS escalation_rules (
            circle_id UUID PRIMARY KEY REFERENCES care_circles(id) ON DELETE CASCADE,
            enabled BOOLEAN NOT NULL DEFAULT FALSE,
            med_patient_min INTEGER NOT NULL DEFAULT 15,
            med_primary_min INTEGER NOT NULL DEFAULT 30,
            med_secondary_min INTEGER NOT NULL DEFAULT 60,
            help_ack_min INTEGER NOT NULL DEFAULT 10,
            primary_member_ids JSONB NOT NULL DEFAULT '[]',
            secondary_member_ids JSONB NOT NULL DEFAULT '[]',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );`,
        `CREATE TABLE IF NOT EXISTS help_requests (
            id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
            circle_id UUID NOT NULL REFERENCES care_circles(id) ON DELETE CASCADE,
            journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE SET NULL,
            source VARCHAR(20) NOT NULL DEFAULT 'kiosk',
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            acknowledged_at TIMESTAMP,
            acknowledged_by UUID REFERENCES users(id) ON DELETE SET NULL,
            escalated_at TIMESTAMP
        );`,
        `CREATE INDEX IF NOT EXISTS idx_help_requests_circle_open ON help_requests(circle_id, created_at DESC);`,
        // Plan de soins (consignes de la famille, cf. schema.sql).
        `CREATE TABLE IF NOT EXISTS care_plans (
            circle_id UUID PRIMARY KEY REFERENCES care_circles(id) ON DELETE CASCADE,
            sections JSONB NOT NULL DEFAULT '{}',
            updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );`,
        // Suivi canicule / fortes chaleurs (cf. schema.sql). Idempotent: la table
        // existe deja sur une installation neuve (bootstrapSchema), absente sur
        // une mise a jour. Le trigger est garde par une recherche pg_trigger.
        `CREATE TABLE IF NOT EXISTS heatwave_settings (
            id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
            circle_id UUID UNIQUE NOT NULL REFERENCES care_circles(id) ON DELETE CASCADE,
            enabled BOOLEAN NOT NULL DEFAULT FALSE,
            active BOOLEAN NOT NULL DEFAULT FALSE,
            level VARCHAR(10) NOT NULL DEFAULT 'orange' CHECK (level IN ('orange', 'red')),
            reminder_times JSONB NOT NULL DEFAULT '["10:00","14:00","17:00"]',
            activated_at TIMESTAMP,
            activated_by UUID REFERENCES users(id) ON DELETE SET NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );`,
        `DO $$ BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'update_heatwave_settings_updated_at') THEN
                CREATE TRIGGER update_heatwave_settings_updated_at BEFORE UPDATE ON heatwave_settings
                    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
            END IF;
        END $$;`,
        // Compagnon de conversation: drapeau distinct de ai_settings.enabled (cf. schema.sql).
        `ALTER TABLE ai_settings ADD COLUMN IF NOT EXISTS companion_enabled BOOLEAN NOT NULL DEFAULT false;`,
        // Foyer (couple): regroupement de cercles par household_id partage (cf. schema.sql).
        `ALTER TABLE care_circles ADD COLUMN IF NOT EXISTS household_id UUID;`,
        `CREATE INDEX IF NOT EXISTS idx_care_circles_household ON care_circles(household_id) WHERE household_id IS NOT NULL;`,
        // Nom de foyer editable (cf. schema.sql). household_id reference households.id.
        `CREATE TABLE IF NOT EXISTS households (
            id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
            name VARCHAR(255),
            created_by UUID REFERENCES users(id) ON DELETE SET NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );`,
        `DO $$ BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'update_households_updated_at') THEN
                CREATE TRIGGER update_households_updated_at BEFORE UPDATE ON households
                    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
            END IF;
        END $$;`,
        // Types d'aides propres a chaque cercle (settings.aid_types) : le type
        // d'une aide devient un texte libre, valide par le serveur, et non plus
        // un des quatre types francais.
        `ALTER TABLE aid_records DROP CONSTRAINT IF EXISTS aid_records_type_check;`,
        `ALTER TABLE aid_records ALTER COLUMN type TYPE VARCHAR(40);`,
        // Telephone du compte, montre dans les Contacts quand le cercle y affiche ses membres.
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(30);`,
        // Le telephone ne sort que si la personne l'a choisi (jamais un admin pour elle).
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS share_phone BOOLEAN NOT NULL DEFAULT FALSE;`,
        // Saturation en oxygene (spo2) et pouls (heart_rate) : CREATE TABLE IF NOT EXISTS ne touche pas
        // les bases existantes, on y remplace donc la liste des types autorises.
        // Le test sur le dernier type ajoute evite de reverifier la table a chaque demarrage.
        ...['vitals', 'vital_thresholds'].map((table) => `DO $$ BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint
                WHERE conname = '${table}_type_check' AND pg_get_constraintdef(oid) LIKE '%heart_rate%'
            ) THEN
                ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${table}_type_check;
                ALTER TABLE ${table} ADD CONSTRAINT ${table}_type_check
                    CHECK (type IN ('weight', 'bp', 'pain', 'mood', 'temperature', 'glucose', 'spo2', 'heart_rate'));
            END IF;
        END $$;`),
        // Synthese hebdomadaire: son propre drapeau, off par defaut (cf. schema.sql).
        // Une seule fois, a l'ajout de la colonne: les cercles sur Ollama la gardent
        // (rien ne sort du serveur), ceux sur un fournisseur cloud doivent la rallumer.
        `DO $$ BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_name = 'ai_settings' AND column_name = 'digest_enabled'
            ) THEN
                ALTER TABLE ai_settings ADD COLUMN digest_enabled BOOLEAN NOT NULL DEFAULT false;
                UPDATE ai_settings SET digest_enabled = TRUE WHERE provider = 'ollama';
            END IF;
        END $$;`,
        // Journal des modifications (type 'log', lib/changeLog) : meme remplacement de la liste.
        `DO $$ BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint
                WHERE conname = 'journal_entries_type_check' AND pg_get_constraintdef(oid) LIKE '%''log''%'
            ) THEN
                ALTER TABLE journal_entries DROP CONSTRAINT IF EXISTS journal_entries_type_check;
                ALTER TABLE journal_entries ADD CONSTRAINT journal_entries_type_check
                    CHECK (type IN ('visit', 'note', 'vital', 'medication', 'incident', 'mood', 'log'));
            END IF;
        END $$;`,
        // Le role professional devient un metier : nurse ou helper (aide a domicile), memes droits.
        // Les professionnels existants deviennent nurse avec role_review : le tableau de bord
        // des admins demande de confirmer nurse ou helper (lib/attention roles_to_review).
        // Le test sur 'helper' dans la contrainte evite de refaire le travail a chaque demarrage.
        `ALTER TABLE circle_members ADD COLUMN IF NOT EXISTS role_review BOOLEAN NOT NULL DEFAULT FALSE;`,
        ...['circle_members', 'circle_invites'].map((table) => `DO $$ BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint
                WHERE conname = '${table}_role_check' AND pg_get_constraintdef(oid) LIKE '%helper%'
            ) THEN
                ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${table}_role_check;
                UPDATE ${table} SET role = 'nurse'${table === 'circle_members' ? ', role_review = TRUE' : ''} WHERE role = 'professional';
                ALTER TABLE ${table} ADD CONSTRAINT ${table}_role_check
                    CHECK (role IN (${CIRCLE_ROLES.map((role) => `'${role}'`).join(', ')}));
            END IF;
        END $$;`),
        // Taches confiees a un role (lib/roles), en plus ou a la place de personnes.
        `ALTER TABLE tasks ADD COLUMN IF NOT EXISTS assigned_role VARCHAR(20);`,
        // Roles et types de visiteur : toujours les listes de lib/roles. Un role ajoute la-bas
        // elargit ces contraintes au demarrage suivant (docs/ADDING_A_ROLE.md). Ces lignes
        // restent apres les anciennes migrations de roles (professional ci-dessus).
        syncInCheck('circle_members', 'role', CIRCLE_ROLES),
        syncInCheck('circle_invites', 'role', CIRCLE_ROLES),
        syncInCheck('tasks', 'assigned_role', TASK_ROLES),
        syncInCheck('visits', 'visitor_type', VISITOR_TYPES),
    ];

    for (const migration of migrations) {
        await pool.query(migration);
    }

    logger.info('db.migrations_complete', { count: migrations.length });
};

export default pool;
