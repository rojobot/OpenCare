import i18n from '../i18n';

const MAX_SIDE = 1280;

/** A photo small enough to send and big enough for a tablet: 1280 px at most, as JPEG. */
export async function photoDataUrl(file: File): Promise<string> {
    if (!file.type.startsWith('image/')) throw new Error(i18n.t('settings:errors.avatarImage'));
    const url = URL.createObjectURL(file);
    try {
        const image = await new Promise<HTMLImageElement>((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error(i18n.t('settings:errors.avatarInvalid')));
            img.src = url;
        });
        const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(image.width * scale);
        canvas.height = Math.round(image.height * scale);
        const context = canvas.getContext('2d');
        if (!context) throw new Error(i18n.t('settings:errors.avatarCanvas'));
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/jpeg', 0.82);
    } finally {
        URL.revokeObjectURL(url);
    }
}
