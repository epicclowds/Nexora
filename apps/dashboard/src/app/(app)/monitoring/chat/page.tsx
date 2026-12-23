'use client';

import { PERMISSIONS } from '@mnm/shared-types';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ChatLogs, LiveChat } from '@/components/activity-logs';
import { PageHeader } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { Alert } from '@/components/ui/primitives';
import { cn } from '@/lib/utils';

export default function ChatLogsPage() {
  const t = useTranslations();
  const { can } = useAuth();
  const views = [...(can(PERMISSIONS.MONITORING_CHAT_VIEW) ? (['history'] as const) : []), ...(can(PERMISSIONS.MONITORING_CHAT_LIVE) ? (['live'] as const) : [])];
  const [choice, setView] = useState<'history' | 'live'>('history');
  const view = views.includes(choice as never) ? choice : views[0];

  return (
    <>
      <PageHeader title={t('logs.chatTitle')} subtitle={t('logs.chatSubtitle')} />
      {!view && <Alert variant="destructive">{t('errors.forbidden')}</Alert>}
      {views.length > 1 && (
        <nav aria-label={t('logs.chatTitle')} className="mb-6 flex gap-1 border-b">
          {views.map((key) => (
            <button
              key={key}
              type="button"
              aria-current={view === key ? 'page' : undefined}
              onClick={() => setView(key)}
              className={cn('-mb-px border-b-2 px-3 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground', view === key ? 'border-primary font-medium text-foreground' : 'border-transparent')}
            >
              {t(`logs.views.${key}`)}
            </button>
          ))}
        </nav>
      )}
      {view === 'history' && <ChatLogs />}
      {view === 'live' && <LiveChat />}
    </>
  );
}
