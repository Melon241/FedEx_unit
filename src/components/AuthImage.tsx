import React, { useEffect, useState } from 'react';
import { apiFetchBlob } from '../api/client';
import { loadPhoto } from '../utils/guideCache';

const objectUrls = new Map<string, string>();

type Props = Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src'> & { src: string };

/** Shows an image. Photos under /api/files need the login, so they are fetched with it first. */
export function AuthImage({ src, alt, ...rest }: Props) {
  const protectedFile = src.startsWith('/api/files/') || src.startsWith('/api/plans/');
  const [shown, setShown] = useState<string | null>(
    protectedFile ? (objectUrls.get(src) ?? null) : src
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (!protectedFile) {
      setShown(src);
      return;
    }
    const cached = objectUrls.get(src);
    if (cached) {
      setShown(cached);
      return;
    }
    setShown(null);
    let cancelled = false;
    loadPhoto(src)
      .then((saved) => saved ?? apiFetchBlob(src))
      .then((blob) => {
        const url = URL.createObjectURL(blob);
        objectUrls.set(src, url);
        if (!cancelled) setShown(url);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [protectedFile, src]);

  if (failed) return <div className="photo-failed">Photo unavailable</div>;
  if (!shown) return <div className="photo-loading" aria-label="Loading photo" />;
  return <img src={shown} alt={alt} {...rest} />;
}
