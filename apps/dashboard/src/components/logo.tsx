'use client';

import type { BrandingAssetKind } from '@mnm/shared-types';
import { cn } from '@/lib/utils';
import { useAppearance } from './appearance-provider';

/** Nexora mark: a rounded square with a geometric "N". */
export function NexoraMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn('size-8 shrink-0', className)} aria-hidden>
      <rect width="32" height="32" rx="8" className="fill-primary" />
      <path d="M10 22V10h2.6l6.8 7.9V10H22v12h-2.6l-6.8-7.9V22z" className="fill-primary-foreground" />
    </svg>
  );
}

/** The network's logo, or the Nexora mark. Decorative (the name is always next to it). */
export function Logo({ className, kind = 'logo' }: { className?: string; kind?: Extract<BrandingAssetKind, 'logo' | 'sidebar-logo' | 'login-logo'> }) {
  const { assets } = useAppearance().appearance;
  const src = assets[kind] ?? assets.logo;
  if (!src) return <NexoraMark className={className} />;
  return <img src={src} alt="" className={cn('size-8 shrink-0 object-contain', className)} />;
}
