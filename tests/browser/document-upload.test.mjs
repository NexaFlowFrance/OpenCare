import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';

let server;
let browser;
let url;

before(async () => {
    process.env.VITE_DEMO = 'true';
    const root = fileURLToPath(new URL('../../client/', import.meta.url));
    process.chdir(root);
    server = await createServer({
        root,
        configFile: fileURLToPath(new URL('../../client/vite.config.ts', import.meta.url)),
        server: { host: '127.0.0.1', port: 0 },
    });
    await server.listen();
    const address = server.httpServer.address();
    url = `http://127.0.0.1:${address.port}/OpenCare/demo/#/documents`;
    browser = await chromium.launch({
        headless: true,
        executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
    });
});

after(async () => {
    await browser?.close();
    await server?.close();
});

async function openUpload() {
    const page = await browser.newPage();
    await page.addInitScript(() => {
        const pending = new Map();
        const read = FileReader.prototype.readAsDataURL;
        const NativeImage = window.Image;
        window.imageDecoded = new Promise((resolve) => {
            window.Image = function(...args) {
                const image = new NativeImage(...args);
                image.addEventListener('load', resolve, { once: true });
                return image;
            };
        });
        FileReader.prototype.readAsDataURL = function(file) {
            if (file.name.startsWith('slow')) pending.set(file.name, { reader: this, file });
            else read.call(this, file);
        };
        window.finishRead = async (name, fail = false) => {
            const { reader, file } = pending.get(name);
            if (fail) {
                reader.onerror?.call(reader, new ProgressEvent('error'));
            } else {
                await new Promise((resolve) => {
                    reader.addEventListener('loadend', resolve, { once: true });
                    read.call(reader, file);
                });
            }
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        };
    });
    await page.goto(url);
    await page.getByRole('button', { name: 'Déposer un document' }).first().click();
    return page;
}

async function selectPdf(page, name) {
    await page.locator('#document-file').setInputFiles({
        name,
        mimeType: 'application/pdf',
        buffer: Buffer.from(`%PDF ${name}`),
    });
}

test('only the most recent selection can change the prepared file or processing state', async () => {
    const page = await openUpload();
    try {
        await selectPdf(page, 'slow-old.pdf');
        await selectPdf(page, 'slow-new.pdf');
        const submit = page.locator('form button[type="submit"]');
        assert.equal(await submit.isDisabled(), true);
        await page.evaluate(() => window.finishRead('slow-old.pdf'));
        assert.equal(await submit.isDisabled(), true);
        await page.evaluate(() => window.finishRead('slow-new.pdf'));
        await page.getByText('Fichier prêt : slow-new.pdf').waitFor();
        assert.equal(await submit.isEnabled(), true);
    } finally {
        await page.close();
    }
});

test('a late read error cannot replace a newer file', async () => {
    const page = await openUpload();
    try {
        await selectPdf(page, 'slow-old.pdf');
        await selectPdf(page, 'new.pdf');
        await page.getByText('Fichier prêt : new.pdf').waitFor();
        await page.evaluate(() => window.finishRead('slow-old.pdf', true));
        assert.equal(await page.getByText('Fichier prêt : new.pdf').count(), 1);
        assert.equal(await page.getByText(/format non pris en charge/i).count(), 0);
    } finally {
        await page.close();
    }
});

test('a late image cannot replace a newer PDF', { timeout: 15000 }, async () => {
    const page = await openUpload();
    try {
        await page.locator('#document-file').setInputFiles({
            name: 'slow-old.png',
            mimeType: 'image/png',
            buffer: Buffer.from(
                'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
                'base64'
            ),
        });
        await selectPdf(page, 'new.pdf');
        await page.getByText('Fichier prêt : new.pdf').waitFor();
        await page.evaluate(async () => {
            await window.finishRead('slow-old.png');
            await window.imageDecoded;
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        });
        assert.equal(await page.getByText('Fichier prêt : new.pdf').count(), 1);
    } finally {
        await page.close();
    }
});

test('closing and reopening the dialog discards pending selections', async () => {
    const page = await openUpload();
    try {
        await selectPdf(page, 'slow-old.pdf');
        await page.getByRole('button', { name: 'Annuler' }).click();
        await page.getByRole('button', { name: 'Déposer un document' }).first().click();
        await page.evaluate(() => window.finishRead('slow-old.pdf'));
        assert.equal(await page.getByText('Fichier prêt : slow-old.pdf').count(), 0);
        assert.equal(await page.locator('form button[type="submit"]').isEnabled(), true);
    } finally {
        await page.close();
    }
});
