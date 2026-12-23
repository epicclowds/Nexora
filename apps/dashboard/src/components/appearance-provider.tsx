'use client';

import { appearanceCss } from '@mnm/shared-types';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { api, type Appearance } from '@/lib/api';
import { useLiveRefresh } from './realtime-provider';

interface AppearanceContextValue {
  appearance: Appearance;
  setAppearance: (next: Appearance) => void;
}

const AppearanceContext = createContext<AppearanceContextValue | null>(null);

export function useAppearance(): AppearanceContextValue {
  const ctx = useContext(AppearanceContext);
  if (!ctx) throw new Error('useAppearance must be used inside <AppearanceProvider>');
  return ctx;
}

/** Network branding: colours as CSS variables (validated #RRGGBB only), names and images through the context. */
export function AppearanceProvider({ initial, children }: { initial: Appearance; children: ReactNode }) {
  const [appearance, setAppearance] = useState(initial);
  // A server refresh brings newer values.
  useEffect(() => setAppearance(initial), [initial]);
  const css = appearanceCss(appearance.colors);
  return (
    <AppearanceContext.Provider value={{ appearance, setAppearance }}>
      {css && <style>{css}</style>}
      {children}
    </AppearanceContext.Provider>
  );
}

/** Applies changes made by another administrator without a reload. */
export function AppearanceSync() {
  const { setAppearance } = useAppearance();
  const router = useRouter();
  const load = useCallback(() => {
    void api<Appearance>('/appearance')
      .then((next) => {
        setAppearance(next);
        // Title and favicon are server-rendered (cached there for a second).
        setTimeout(() => router.refresh(), 1_500);
      })
      .catch(() => undefined);
  }, [setAppearance, router]);
  useLiveRefresh(['appearance.updated'], load, 24 * 3_600_000);
  return null;
}

/** Names shown in the shell. Nexora stays visible as the underlying software. */
export function useBrand() {
  const t = useTranslations('common');
  const { appearance } = useAppearance();
  const custom = appearance.branding.appName;
  const network = appearance.network?.name ?? null;
  return {
    name: custom || t('appName'),
    subtitle: custom ? (network && network !== custom ? network : t('poweredBy', { app: t('appName') })) : t('appSubtitle'),
    customised: Boolean(custom),
  };
}
