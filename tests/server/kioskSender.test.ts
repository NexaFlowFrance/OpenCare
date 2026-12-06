import { describe, it, expect } from 'vitest';
import { kioskSender, KioskRequest } from '../../server/src/middleware/kioskDevice';

/**
 * Sur un ecran appaire, l'expediteur est l'appareil, jamais un compte : le nom
 * choisi a l'ecran reste une declaration. (La branche session de membre lit le
 * nom en base : verifiee de bout en bout.)
 */

describe('kioskSender', () => {
    it("un ecran appaire signe par l'appareil", async () => {
        const req = { kioskDevice: { id: 'd-1', circle_id: 'c-1', name: 'Salon', kind: 'kiosk', settings: {} } } as KioskRequest;
        expect(await kioskSender(req)).toEqual({ device_id: 'd-1', entered_by: null });
    });

    it("l'appareil l'emporte meme si un userId trainait sur la requete", async () => {
        const req = { userId: 'u-1', kioskDevice: { id: 'd-2', circle_id: 'c-1', name: 'Tel', kind: 'phone', settings: {} } } as KioskRequest;
        expect(await kioskSender(req)).toEqual({ device_id: 'd-2', entered_by: null });
    });
});
