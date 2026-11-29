import i18n from '../i18n';

/**
 * Profile photo as a 256 px square JPEG data URL (cover crop), small enough for
 * the server's size cap. Used by Settings (own photo) and the Circle page
 * (an administrator setting a member's photo).
 */
export async function avatarDataUrl(file: File): Promise<string> {
    if (!file.type.startsWith('image/')) throw new Error(i18n.t('settings:errors.avatarImage'));
    const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(new Error(i18n.t('settings:errors.avatarRead')));
        reader.readAsDataURL(file);
    });
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error(i18n.t('settings:errors.avatarInvalid')));
        image.src = dataUrl;
    });
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(i18n.t('settings:errors.avatarCanvas'));
    // Cover-crop to a square.
    const min = Math.min(img.width, img.height);
    const sx = (img.width - min) / 2;
    const sy = (img.height - min) / 2;
    ctx.drawImage(img, sx, sy, min, min, 0, 0, size, size);
    return canvas.toDataURL('image/jpeg', 0.85);
}
