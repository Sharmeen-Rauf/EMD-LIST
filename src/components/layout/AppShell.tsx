import React from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  FileSpreadsheet,
  FileText,
  History,
  Layers,
  LayoutDashboard,
  LogOut,
  Moon,
  Plane,
  Search,
  Send,
  Settings,
  Sun,
  Users,
} from 'lucide-react';
import { DESK_LABELS, ROLE_LABELS, type ListFilter, type NavSection, type UserProfile } from '@/types/crm';
import { Badge } from '@/components/ui/primitives';
import { cn } from '@/utils/cn';
import { formatDate, getTodayISO } from '@/utils/date';

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  hideForBoss?: boolean;
}> = [
  { id: 'dashboard', label: 'Command Center', icon: LayoutDashboard },
  { id: 'daily-emd-update', label: 'Daily EMD Update', icon: ClipboardCheck, hideForBoss: true },
  { id: 'clusters', label: 'Clusters', icon: Layers },
  { id: 'agents', label: 'Agents', icon: Users },
  { id: 'emds', label: 'EMD Status', icon: FileText },
  { id: 'daily-post', label: 'Post Studio', icon: Send, hideForBoss: true },
  { id: 'post-history', label: 'Post Feed', icon: History },
  { id: 'import-export', label: 'Import / Export', icon: FileSpreadsheet },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const LIST_TABS: Array<{ id: ListFilter; label: string; dot?: string }> = [
  { id: 'IATA', label: 'IATA', dot: 'bg-blue-500' },
  { id: 'NON_IATA', label: 'Non-IATA', dot: 'bg-orange-500' },
  { id: 'CARGO', label: 'Cargo', dot: 'bg-emerald-500' },
  { id: 'ALL', label: 'All' },
];

export function Sidebar({
  active,
  onSelect,
  collapsed,
  onToggleCollapse,
  pendingTodayCount,
  isBoss,
  onSignOut,
}: {
  active: NavSection;
  onSelect: (nav: NavSection) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  pendingTodayCount: number;
  isBoss: boolean;
  onSignOut: () => void;
}) {
  const items = NAV_ITEMS.filter((item) => !(isBoss && item.hideForBoss));

  return (
    <aside
      className={cn(
        'no-print flex h-full shrink-0 flex-col border-r border-slate-200/80 bg-[#0b1b3a] text-slate-100 transition-all duration-200 dark:border-slate-800 dark:bg-[#061024]',
        collapsed ? 'w-[72px]' : 'w-60'
      )}
    >
      <div className="flex h-16 items-center justify-between border-b border-white/10 px-4">
        <div className="flex items-center gap-2.5 overflow-hidden">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-fuchsia-500 to-purple-700 shadow-md shadow-fuchsia-500/30">
            <Plane className="h-5 w-5 text-white -rotate-12" />
          </div>
          {!collapsed && (
            <div className="min-w-0">
              <p className="truncate text-sm font-extrabold tracking-tight text-white">
                AeroDesk <span className="text-fuchsia-400">CRM</span>
              </p>
              <p className="truncate text-[10px] font-medium text-slate-300/70">
                Boss Command Center
              </p>
            </div>
          )}
        </div>
        <button
          onClick={onToggleCollapse}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer"
        >
          {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
        </button>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto px-2.5 py-4">
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = active === item.id;
          return (
            <button
              key={item.id}
              onClick={() => onSelect(item.id)}
              title={collapsed ? item.label : undefined}
              className={cn(
                'group relative flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-all cursor-pointer',
                isActive
                  ? 'bg-fuchsia-500/20 text-white shadow-xs ring-1 ring-fuchsia-400/40'
                  : 'text-slate-300/90 hover:bg-white/8 hover:text-white',
                collapsed && 'justify-center px-0'
              )}
            >
              <Icon
                className={cn(
                  'h-[18px] w-[18px] shrink-0',
                  isActive ? 'text-fuchsia-400' : 'text-slate-400 group-hover:text-fuchsia-300'
                )}
              />
              {!collapsed && <span className="flex-1 truncate text-left">{item.label}</span>}
              {!collapsed && item.id === 'daily-post' && pendingTodayCount > 0 && (
                <span className="rounded-full bg-amber-400/20 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                  {pendingTodayCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="border-t border-white/10 p-3">
        <button
          onClick={onSignOut}
          title="Sign Out"
          className={cn(
            'flex w-full items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 transition-all hover:bg-rose-500/20 hover:text-rose-200 hover:border-rose-400/30 cursor-pointer',
            collapsed && 'px-0'
          )}
        >
          <LogOut className="h-4 w-4 shrink-0" />
          {!collapsed && <span>Sign Out</span>}
        </button>
      </div>
    </aside>
  );
}

export function TopBar({
  listFilter,
  onChangeList,
  onOpenSearch,
  theme,
  onToggleTheme,
  profile,
  realtimeConnected,
}: {
  listFilter: ListFilter;
  onChangeList: (list: ListFilter) => void;
  onOpenSearch: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  profile: UserProfile;
  realtimeConnected: boolean;
}) {
  const todayLabel = formatDate(getTodayISO());
  const initials = profile.fullName
    .split(' ')
    .map((s) => s[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const roleBadgeVariant =
    profile.role === 'admin' ? 'sky' : profile.role === 'staff' ? 'emerald' : 'purple';

  return (
    <header className="no-print flex h-16 shrink-0 items-center justify-between gap-3 border-b border-slate-200/80 bg-white/90 px-4 backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/90 lg:px-6">
      <button
        onClick={onOpenSearch}
        className="flex max-w-md flex-1 items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/80 px-3.5 py-2 text-left text-sm text-slate-500 transition-all hover:border-sky-300 hover:bg-white dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-400 dark:hover:border-sky-600 cursor-pointer"
      >
        <span className="flex items-center gap-2 truncate">
          <Search className="h-4 w-4 text-fuchsia-500 shrink-0" />
          <span className="truncate text-xs sm:text-sm">
            EMD FINDER — search EMD #, agent, code, email, phone...
          </span>
        </span>
        <kbd className="hidden sm:inline-flex shrink-0 items-center gap-0.5 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-400">
          Ctrl K
        </kbd>
      </button>

      <div className="flex items-center gap-2 sm:gap-3">
        {/* Live Realtime Indicator */}
        <div
          title={
            realtimeConnected
              ? 'Supabase Realtime active — updates stream live'
              : 'Connecting to Supabase Realtime...'
          }
          className={cn(
            'hidden sm:inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold',
            realtimeConnected
              ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
              : 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
          )}
        >
          <span
            className={cn(
              'h-2 w-2 rounded-full',
              realtimeConnected ? 'bg-emerald-500 animate-pulse' : 'bg-amber-400'
            )}
          />
          {realtimeConnected ? 'Live' : 'Syncing'}
        </div>

        {/* List Switcher */}
        <div
          className="inline-flex rounded-xl border border-slate-200 bg-slate-100/90 p-1 dark:border-slate-700 dark:bg-slate-800"
          role="group"
          aria-label="Agent list switcher"
        >
          {LIST_TABS.map((opt) => (
            <button
              key={opt.id}
              onClick={() => onChangeList(opt.id)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition-all cursor-pointer',
                listFilter === opt.id
                  ? 'bg-[#0b1b3a] text-white shadow-xs dark:bg-sky-500 dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              )}
            >
              {opt.dot && (
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    listFilter === opt.id ? 'bg-white' : opt.dot
                  )}
                />
              )}
              {opt.label}
            </button>
          ))}
        </div>

        {/* Date pill */}
        <div className="hidden xl:flex items-center rounded-xl border border-slate-200/80 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
          {todayLabel}
        </div>

        {/* Theme toggle */}
        <button
          onClick={onToggleTheme}
          title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          className="rounded-xl border border-slate-200 p-2 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
        >
          {theme === 'dark' ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4" />}
        </button>

        {/* Logged-in User & Role */}
        <div className="flex items-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50/80 py-1 pl-1.5 pr-2.5 dark:border-slate-700 dark:bg-slate-800/80">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-[#0b1b3a] to-sky-600 text-[11px] font-bold text-white">
            {initials}
          </div>
          <div className="hidden md:block leading-tight">
            <p className="max-w-[130px] truncate text-xs font-bold text-slate-800 dark:text-slate-100">
              {profile.fullName}
            </p>
            <div className="mt-0.5 flex items-center gap-1">
              <Badge variant={roleBadgeVariant} className="px-1.5 py-0 text-[9px]">
                {ROLE_LABELS[profile.role]}
              </Badge>
              {profile.desk && (
                <Badge
                  variant={profile.desk === 'CARGO' ? 'emerald' : 'purple'}
                  className="px-1.5 py-0 text-[9px]"
                >
                  {DESK_LABELS[profile.desk].replace(' Desk', '')}
                </Badge>
              )}
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}
