'use client';

import { PERMISSIONS } from '@mnm/shared-types';
import { BarChart3, Gavel, LayoutDashboard, LogOut, Menu, MessageSquareText, PanelLeftClose, PanelLeftOpen, ScrollText, Server, Settings, ShieldAlert, TerminalSquare, UserCog, Users, Wifi } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { type ReactNode, useEffect, useState } from 'react';
import { useRoleName } from '@/lib/use-role-name';
import { cn } from '@/lib/utils';
import { useAuth } from './auth-provider';
import { AccountAvatar, useOwnMinecraftLink } from './account-avatar';
import { useAppearance, useBrand } from './appearance-provider';
import { Logo } from './logo';
import { LanguageSwitcher, ThemeToggle } from './preference-controls';
import { Button } from './ui/primitives';
import { UpdateNotifier } from './update-notification';

type NavKey = 'dashboard' | 'players' | 'onlinePlayers' | 'statistics' | 'moderation' | 'anticheat' | 'chatLogs' | 'commandLogs' | 'servers' | 'auditLogs' | 'users' | 'settings';

type NavGroup = 'overview' | 'players' | 'moderation' | 'monitoring' | 'administration';

const NAV: { key: NavKey; group: NavGroup; href: string; icon: typeof Users; permission?: string | string[] }[] = [
  { key: 'dashboard', group: 'overview', href: '/', icon: LayoutDashboard },
  { key: 'players', group: 'players', href: '/players', icon: Users, permission: PERMISSIONS.PLAYERS_VIEW },
  { key: 'onlinePlayers', group: 'players', href: '/players/online', icon: Wifi, permission: PERMISSIONS.PLAYERS_VIEW },
  { key: 'statistics', group: 'players', href: '/statistics', icon: BarChart3, permission: PERMISSIONS.PLAYERS_VIEW_STATISTICS },
  { key: 'moderation', group: 'moderation', href: '/moderation', icon: Gavel, permission: PERMISSIONS.PUNISHMENTS_HISTORY },
  { key: 'anticheat', group: 'moderation', href: '/anticheat', icon: ShieldAlert, permission: PERMISSIONS.ANTICHEAT_VIEW },
  { key: 'chatLogs', group: 'monitoring', href: '/monitoring/chat', icon: MessageSquareText, permission: [PERMISSIONS.MONITORING_CHAT_VIEW, PERMISSIONS.MONITORING_CHAT_LIVE] },
  { key: 'commandLogs', group: 'monitoring', href: '/monitoring/commands', icon: TerminalSquare, permission: PERMISSIONS.MONITORING_COMMANDS_VIEW },
  { key: 'servers', group: 'administration', href: '/servers', icon: Server, permission: PERMISSIONS.SERVERS_VIEW },
  { key: 'auditLogs', group: 'administration', href: '/audit', icon: ScrollText, permission: PERMISSIONS.AUDIT_VIEW },
  { key: 'users', group: 'administration', href: '/users', icon: UserCog, permission: PERMISSIONS.USERS_VIEW },
  { key: 'settings', group: 'administration', href: '/settings', icon: Settings },
];

const COLLAPSED_KEY = 'mnm.sidebar-collapsed';
const WIDTH = { NARROW: 'lg:w-56', DEFAULT: 'lg:w-64', WIDE: 'lg:w-72' } as const;
const ACTIVE = {
  BAR: 'bg-accent font-medium text-foreground before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-sidebar-accent',
  FILL: 'bg-sidebar-accent font-medium text-sidebar-accent-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
  SUBTLE: 'bg-sidebar-accent/15 font-medium text-foreground hover:bg-sidebar-accent/20',
} as const;

export function AppShell({ children, version }: { children: ReactNode; version: string }) {
  const t = useTranslations();
  const pathname = usePathname();
  const { user, can, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const roleName = useRoleName();
  const { sidebar, branding } = useAppearance().appearance;
  const brand = useBrand();
  // The network default applies until this browser's user collapses or expands the sidebar.
  const [choice, setChoice] = useState<boolean | null>(null);
  useEffect(() => {
    const stored = localStorage.getItem(COLLAPSED_KEY);
    if (stored) setChoice(stored === '1');
  }, []);
  const collapsed = choice ?? sidebar.collapsedByDefault;
  const toggleCollapsed = () => {
    localStorage.setItem(COLLAPSED_KEY, collapsed ? '0' : '1');
    setChoice(!collapsed);
  };
  // Only on large screens: the mobile drawer is always complete.
  const hidden = collapsed && 'lg:hidden';

  const isActive = (href: string) => (href === '/' ? pathname === '/' : pathname === href || (pathname.startsWith(`${href}/`) && href !== '/players'));
  const items = NAV.filter((item) => !item.permission || [item.permission].flat().some((p) => can(p)));

  const nav = (
    <nav className="flex flex-col gap-0.5 p-3" aria-label={brand.name}>
      {items.map(({ key, group, href, icon: Icon }, i) => (
        <div key={key}>
          {sidebar.grouped && group !== 'overview' && items[i - 1]?.group !== group && (
            <>
              <div className={cn('px-3 pb-1 pt-4 text-[11px] font-medium uppercase tracking-wide text-muted-foreground', hidden)}>{t(`nav.groups.${group}`)}</div>
              {collapsed && <div className="mx-2 my-2 hidden border-t lg:block" />}
            </>
          )}
          <Link
            href={href}
            onClick={() => setOpen(false)}
            aria-current={isActive(href) ? 'page' : undefined}
            title={collapsed ? t(`nav.${key}`) : undefined}
            className={cn(
              'relative flex items-center gap-3 rounded-md px-3 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground',
              sidebar.compact ? 'py-1.5' : 'py-2',
              collapsed && 'lg:justify-center lg:px-0',
              isActive(href) && ACTIVE[sidebar.accent],
            )}
          >
            <Icon className="size-4 shrink-0" aria-hidden />
            <span className={cn(collapsed && 'lg:sr-only')}>{t(`nav.${key}`)}</span>
          </Link>
        </div>
      ))}
    </nav>
  );

  return (
    <div className="flex min-h-dvh">
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-40 flex w-64 max-w-[85vw] flex-col border-r bg-sidebar transition-transform lg:sticky lg:top-0 lg:h-dvh lg:max-w-none lg:shrink-0 lg:translate-x-0',
          collapsed ? 'lg:w-16' : WIDTH[sidebar.width],
          open ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className={cn('flex h-16 shrink-0 items-center gap-3 border-b px-5', collapsed && 'lg:justify-center lg:px-0')}>
          {(sidebar.showLogo || collapsed) && <Logo kind="sidebar-logo" />}
          <div className={cn('min-w-0 leading-tight', hidden)}>
            <div className="truncate font-semibold tracking-tight">{brand.name}</div>
            <div className="truncate text-xs text-muted-foreground" title={brand.subtitle}>
              {brand.subtitle}
            </div>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto">{nav}</div>
        <div className={cn('grid gap-2 border-t p-3', collapsed && 'lg:justify-items-center lg:px-2')}>
          <div className={cn('grid gap-2', hidden)}>
            <LanguageSwitcher persist className="w-full [&_select]:w-full" />
            <div className="flex min-w-0 items-center justify-between gap-2">
              <span className="min-w-0 truncate pl-1 text-xs tabular-nums text-muted-foreground" title={`${t('common.appName')} ${version}`}>
                {sidebar.showVersion ? t('common.version', { version }) : null}
              </span>
              <ThemeToggle persist />
            </div>
          </div>
          <SidebarProfile roleName={roleName({ key: user.roleKey, name: user.roleKey })} onSignOut={() => void signOut()} collapsed={collapsed} />
          <Button variant="ghost" size="sm" className={cn('hidden text-muted-foreground lg:inline-flex', collapsed ? 'size-9 px-0' : 'justify-start')} aria-expanded={!collapsed} onClick={toggleCollapsed} title={collapsed ? t('nav.expand') : t('nav.collapse')}>
            {collapsed ? <PanelLeftOpen aria-hidden /> : <PanelLeftClose aria-hidden />}
            <span className={cn(collapsed && 'sr-only')}>{collapsed ? t('nav.expand') : t('nav.collapse')}</span>
          </Button>
        </div>
      </aside>
      {open && <button type="button" aria-label={t('common.close')} className="fixed inset-0 z-30 bg-black/50 lg:hidden" onClick={() => setOpen(false)} />}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b bg-background/80 px-4 backdrop-blur lg:px-8">
          <Button variant="ghost" size="icon" className="lg:hidden" onClick={() => setOpen(true)}>
            <Menu aria-hidden />
            <span className="sr-only">{t('nav.toggleSidebar')}</span>
          </Button>
          <div className="ml-auto flex items-center gap-2">
            <UpdateNotifier />
          </div>
        </header>
        <main className="flex-1 px-4 py-6 lg:px-8">{children}</main>
        {(branding.footerText || brand.customised) && (
          <footer className="flex flex-wrap justify-between gap-2 border-t px-4 py-3 text-xs text-muted-foreground lg:px-8">
            <span>{branding.footerText}</span>
            {brand.customised && <span>{t('common.poweredBy', { app: t('common.appName') })}</span>}
          </footer>
        )}
      </div>
    </div>
  );
}

/** Signed-in account: Minecraft head (when linked) or the default avatar, username, dashboard role, sign-out. */
function SidebarProfile({ roleName, onSignOut, collapsed }: { roleName: string; onSignOut: () => void; collapsed: boolean }) {
  const t = useTranslations();
  const { user } = useAuth();
  const minecraft = useOwnMinecraftLink();
  const link = minecraft?.link ?? null;
  return (
    <div className={cn('flex min-w-0 items-center gap-3 rounded-lg border bg-background/60 p-2', collapsed && 'lg:flex-col lg:gap-1 lg:border-0 lg:bg-transparent lg:p-0')}>
      <Link href="/settings" className="flex min-w-0 flex-1 items-center gap-3 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" title={link ? t('staff.linkedAs', { name: link.minecraftUsername }) : undefined}>
        <AccountAvatar username={user.username} minecraftUuid={link?.minecraftUuid} minecraftUsername={link?.minecraftUsername} size={36} />
        <span className={cn('min-w-0 flex-1 leading-tight', collapsed && 'lg:sr-only')}>
          <span className="block truncate text-sm font-medium">{user.username}</span>
          <span className="block truncate text-xs text-muted-foreground">{roleName}</span>
        </span>
      </Link>
      <Button variant="ghost" size="icon" className="size-8 shrink-0" onClick={onSignOut} title={t('common.signOut')}>
        <LogOut aria-hidden />
        <span className="sr-only">{t('common.signOut')}</span>
      </Button>
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      {actions}
    </div>
  );
}
