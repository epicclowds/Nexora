import type { Metadata, Viewport } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { AppearanceProvider } from '@/components/appearance-provider';
import { Providers } from '@/components/providers';
import { loadAppearance } from '@/lib/appearance-server';
import './globals.css';

export async function generateMetadata(): Promise<Metadata> {
  const [t, { branding, network, assets }] = await Promise.all([getTranslations('common'), loadAppearance()]);
  const name = branding.appName || t('appName');
  return {
    title: { default: branding.pageTitle || (branding.appName ? name : `${name} · ${t('appSubtitle')}`), template: `%s · ${name}` },
    description: network?.description || t('appSubtitle'),
    applicationName: name,
    icons: { icon: assets.favicon ?? '/default-icon.svg' },
    robots: { index: false, follow: false },
  };
}

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#16171b' },
    { media: '(prefers-color-scheme: light)', color: '#fafafb' },
  ],
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const [locale, appearance] = await Promise.all([getLocale(), loadAppearance()]);
  return (
    <html lang={locale} className="dark" suppressHydrationWarning>
      <body className="min-h-dvh">
        <NextIntlClientProvider>
          <AppearanceProvider initial={appearance}>
            <Providers>{children}</Providers>
          </AppearanceProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
