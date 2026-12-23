import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { formatClock } from '../../i18n/format';
import { firstName, weekday } from './shared';

/** A family photo, fetched with the tablet's own key, or null while it loads. */
export function useTabletPhoto(id: string | null): string | null {
    const [photo, setPhoto] = useState<{ id: string; url: string } | null>(null);
    useEffect(() => {
        if (!id) return;
        let url: string | null = null;
        let gone = false;
        api.getBlob(`/api/kiosk/day-book/messages/${id}/photo`)
            .then((blob) => {
                if (gone) return;
                url = URL.createObjectURL(blob);
                setPhoto({ id, url });
            })
            .catch(() => { /* the words are still there */ });
        return () => { gone = true; if (url) URL.revokeObjectURL(url); };
    }, [id]);
    return photo && photo.id === id ? photo.url : null;
}

export const MessagePhoto: React.FC<{ id: string }> = ({ id }) => {
    const url = useTabletPhoto(id);
    return <div className="db-photo-big">{url && <img src={url} alt="" />}</div>;
};

const NEXT_PHOTO_MS = 30_000;

/** Family photos when nobody has touched the tablet for a while. The day and time stay in view. */
export const PhotoFrame: React.FC<{ photos: { id: string; author_name: string }[]; now: Date; next: string; onClose: () => void }> = ({ photos, now, next, onClose }) => {
    const { t } = useTranslation('daybook');
    const [at, setAt] = useState(0);
    useEffect(() => {
        const id = setInterval(() => setAt((n) => n + 1), NEXT_PHOTO_MS);
        return () => clearInterval(id);
    }, []);
    const photo = photos[at % photos.length];
    const url = useTabletPhoto(photo?.id ?? null);
    return (
        <button type="button" className="db-frame" onClick={onClose} aria-label={t('daybook:frame.close')}>
            {url && <img src={url} alt="" />}
            <span className="db-frame-bar">
                <strong>{weekday(now)}, {formatClock(now)}</strong>
                <span>{next}</span>
                <span style={{ marginLeft: 'auto' }}>{photo && t('daybook:frame.from', { name: firstName(photo.author_name) })}</span>
            </span>
        </button>
    );
};
