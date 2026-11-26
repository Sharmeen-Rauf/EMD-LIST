import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Image as ImageIcon, X } from 'lucide-react';
import { cn } from '@/utils/cn';

export interface AlbumImage {
  id: string;
  url: string;
  fileName: string;
}

/**
 * WhatsApp-style flyer album grid (1, 2, 3, or 2x2 with "+N" overflow tile)
 * + full-size Lightbox with keyboard arrows & touch swipe!
 */
export function FlyerAlbum({
  images,
  compact = false,
  emptyLabel = 'No flyer images attached',
}: {
  images: AlbumImage[];
  compact?: boolean;
  emptyLabel?: string;
}) {
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const touchStartX = useRef<number | null>(null);

  useEffect(() => {
    if (lightboxIdx === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxIdx(null);
      else if (e.key === 'ArrowRight') {
        setLightboxIdx((i) => (i === null ? null : (i + 1) % images.length));
      } else if (e.key === 'ArrowLeft') {
        setLightboxIdx((i) => (i === null ? null : (i - 1 + images.length) % images.length));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxIdx, images.length]);

  if (images.length === 0) {
    return (
      <div
        className={cn(
          'flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70 text-slate-400 dark:border-slate-700 dark:bg-slate-900/50',
          compact ? 'h-24 text-[11px]' : 'h-36 text-xs'
        )}
      >
        <ImageIcon className="h-5 w-5 mb-1 opacity-60" />
        <span>{emptyLabel}</span>
      </div>
    );
  }

  const visible = images.slice(0, 4);
  const overflow = images.length > 4 ? images.length - 4 : 0;

  return (
    <>
      <div
        className={cn(
          'grid gap-1 overflow-hidden rounded-xl border border-slate-200/80 bg-slate-100 dark:border-slate-800 dark:bg-slate-950',
          visible.length === 1 && 'grid-cols-1',
          visible.length === 2 && 'grid-cols-2',
          visible.length >= 3 && 'grid-cols-2'
        )}
      >
        {visible.map((img, idx) => {
          const isOverflowTile = idx === 3 && overflow > 0;
          const spanFull = visible.length === 3 && idx === 0;
          return (
            <button
              key={img.id}
              type="button"
              onClick={() => setLightboxIdx(idx)}
              className={cn(
                'group relative overflow-hidden bg-slate-900/5 focus:outline-none cursor-pointer',
                spanFull && 'col-span-2',
                compact
                  ? visible.length === 1
                    ? 'h-32'
                    : 'h-20'
                  : visible.length === 1
                    ? 'h-56'
                    : 'h-32'
              )}
            >
              <img
                src={img.url}
                alt={img.fileName}
                className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
              />
              {isOverflowTile && (
                <div className="absolute inset-0 flex items-center justify-center bg-slate-950/65 backdrop-blur-[1px]">
                  <span className="text-2xl font-extrabold text-white tracking-tight">
                    +{overflow}
                  </span>
                </div>
              )}
            </button>
          );
        })}
      </div>

      {/* Full-size Swipe Lightbox */}
      {lightboxIdx !== null && images[lightboxIdx] && (
        <div
          className="no-print fixed inset-0 z-[120] flex flex-col items-center justify-center bg-slate-950/92 p-4 backdrop-blur-sm"
          onClick={() => setLightboxIdx(null)}
          onTouchStart={(e) => {
            touchStartX.current = e.touches[0]?.clientX ?? null;
          }}
          onTouchEnd={(e) => {
            if (touchStartX.current === null) return;
            const delta = (e.changedTouches[0]?.clientX ?? 0) - touchStartX.current;
            if (Math.abs(delta) > 45) {
              if (delta < 0) setLightboxIdx((lightboxIdx + 1) % images.length);
              else setLightboxIdx((lightboxIdx - 1 + images.length) % images.length);
            }
            touchStartX.current = null;
          }}
        >
          <div
            className="flex w-full max-w-5xl items-center justify-between pb-3 text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 text-xs">
              <span className="rounded-full bg-fuchsia-600 px-2.5 py-0.5 font-bold">
                {lightboxIdx + 1} / {images.length}
              </span>
              <span className="truncate max-w-xs sm:max-w-md font-medium text-slate-200">
                {images[lightboxIdx].fileName}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <a
                href={images[lightboxIdx].url}
                download={images[lightboxIdx].fileName}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/20"
              >
                <Download className="h-3.5 w-3.5" /> Download
              </a>
              <button
                onClick={() => setLightboxIdx(null)}
                className="rounded-lg bg-white/10 p-1.5 text-white hover:bg-white/20 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          <div
            className="relative flex max-h-[80vh] w-full max-w-5xl items-center justify-center"
            onClick={(e) => e.stopPropagation()}
          >
            {images.length > 1 && (
              <button
                onClick={() => setLightboxIdx((lightboxIdx - 1 + images.length) % images.length)}
                className="absolute left-2 z-10 rounded-full bg-black/60 p-2.5 text-white hover:bg-fuchsia-600 transition-colors cursor-pointer"
                aria-label="Previous flyer"
              >
                <ChevronLeft className="h-6 w-6" />
              </button>
            )}

            <img
              src={images[lightboxIdx].url}
              alt={images[lightboxIdx].fileName}
              className="max-h-[78vh] max-w-full rounded-xl object-contain shadow-2xl"
            />

            {images.length > 1 && (
              <button
                onClick={() => setLightboxIdx((lightboxIdx + 1) % images.length)}
                className="absolute right-2 z-10 rounded-full bg-black/60 p-2.5 text-white hover:bg-fuchsia-600 transition-colors cursor-pointer"
                aria-label="Next flyer"
              >
                <ChevronRight className="h-6 w-6" />
              </button>
            )}
          </div>

          {images.length > 1 && (
            <div
              className="mt-3 flex gap-2 overflow-x-auto max-w-3xl py-1"
              onClick={(e) => e.stopPropagation()}
            >
              {images.map((im, i) => (
                <button
                  key={im.id}
                  onClick={() => setLightboxIdx(i)}
                  className={cn(
                    'h-12 w-12 shrink-0 overflow-hidden rounded-lg border-2 transition-all cursor-pointer',
                    i === lightboxIdx
                      ? 'border-fuchsia-500 scale-105'
                      : 'border-transparent opacity-60 hover:opacity-100'
                  )}
                >
                  <img src={im.url} alt={im.fileName} className="h-full w-full object-cover" />
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}
