'use client';

import { PERMISSIONS } from '@mnm/shared-types';
import { useTranslations } from 'next-intl';
import { CommandLogs } from '@/components/activity-logs';
import { PageHeader } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { Alert } from '@/components/ui/primitives';

export default function CommandLogsPage() {
  const t = useTranslations();
  const { can } = useAuth();
  return (
    <>
      <PageHeader title={t('logs.commandsTitle')} subtitle={t('logs.commandsSubtitle')} />
      {can(PERMISSIONS.MONITORING_COMMANDS_VIEW) ? <CommandLogs /> : <Alert variant="destructive">{t('errors.forbidden')}</Alert>}
    </>
  );
}
