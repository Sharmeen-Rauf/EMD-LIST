import React, { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { ToastProvider, useToast } from '@/context/ToastContext';
import { listAllProfiles } from '@/repositories/authRepo';
import {
  fetchDashboardBundle,
  subscribeToLiveUpdates,
  type DashboardBundle,
} from '@/repositories/dashboardRepo';
import {
  DEFAULT_APP_SETTINGS,
  fetchAppSettings,
  getStoredTheme,
  setStoredTheme,
} from '@/repositories/settingsRepo';
import {
  getPoolForList,
  type AppSettings,
  type DrilldownFilter,
  type ListFilter,
  type NavSection,
  type RepostDraft,
  type UserProfile,
} from '@/types/crm';
import { Sidebar, TopBar } from '@/components/layout/AppShell';
import { GlobalSearchModal } from '@/components/layout/GlobalSearchModal';
import { LoginPage } from '@/pages/LoginPage';
import { DashboardPage } from '@/pages/DashboardPage';
import { DailyEmdUpdatePage } from '@/pages/DailyEmdUpdatePage';
import { ClustersPage } from '@/pages/ClustersPage';
import { AgentsPage } from '@/pages/AgentsPage';
import { EmdStatusPage } from '@/pages/EmdStatusPage';
import { DailyPostPage } from '@/pages/DailyPostPage';
import { PostHistoryPage } from '@/pages/PostHistoryPage';
import { ImportExportPage } from '@/pages/ImportExportPage';
import { SettingsPage } from '@/pages/SettingsPage';

function AuthenticatedWorkspace() {
  const { profile, isBoss, signOut } = useAuth();
  const { toast } = useToast();

  const [activeNav, setActiveNav] = useState<NavSection>('dashboard');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1024 : false
  );
  const [listFilter, setListFilter] = useState<ListFilter>('ALL');
  const [searchOpen, setSearchOpen] = useState(false);
  const [finderQuery, setFinderQuery] = useState('');
  const [repostDraft, setRepostDraft] = useState<RepostDraft | null>(null);
  const [drilldown, setDrilldown] = useState<DrilldownFilter | undefined>(undefined);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => getStoredTheme());

  const [bundle, setBundle] = useState<DashboardBundle | null>(null);
  const [bundleLoading, setBundleLoading] = useState(true);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [profiles, setProfiles] = useState<UserProfile[]>([]);
  const [realtimeConnected, setRealtimeConnected] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    setStoredTheme(theme);
  }, [theme]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setFinderQuery('');
        setSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const refreshCoreData = useCallback(async () => {
    setBundleLoading(true);
    try {
      const [b, s, p] = await Promise.all([
        fetchDashboardBundle(),
        fetchAppSettings(),
        listAllProfiles(),
      ]);
      setBundle(b);
      setSettings(s);
      setProfiles(p);
    } catch (err) {
      toast({
        title: 'Sync error',
        description: err instanceof Error ? err.message : 'Failed to reach Supabase',
        variant: 'error',
      });
    } finally {
      setBundleLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    refreshCoreData();
    const unsub = subscribeToLiveUpdates(
      () => {
        fetchDashboardBundle()
          .then(setBundle)
          .catch(() => { });
      },
      (connected) => setRealtimeConnected(connected)
    );
    return () => unsub();
  }, [refreshCoreData]);

  const handleNavigate = useCallback(
    (section: NavSection, nextDrilldown?: DrilldownFilter) => {
      if (isBoss && section === 'daily-emd-update') {
        setActiveNav('emds');
      } else if (isBoss && section === 'daily-post') {
        setActiveNav('post-history');
      } else {
        setActiveNav(section);
      }
      setDrilldown(nextDrilldown);
    },
    [isBoss]
  );

  const handleConsumeDrilldown = useCallback(() => setDrilldown(undefined), []);
  const handleConsumeRepost = useCallback(() => setRepostDraft(null), []);

  const handleOpenFinder = useCallback((initial = '') => {
    setFinderQuery(initial);
    setSearchOpen(true);
  }, []);

  const handleRepost = useCallback((draft: RepostDraft) => {
    setRepostDraft(draft);
    setActiveNav('daily-post');
  }, []);

  const clusters = bundle?.clusterStats ?? [];
  const activePoolFilter = listFilter === 'ALL' ? 'ALL' : getPoolForList(listFilter);
  const pendingTodayCount = clusters.filter(
    (c) => (activePoolFilter === 'ALL' || c.pool === activePoolFilter) && c.todayStatus !== 'Sent'
  ).length;

  if (!profile) return null;

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#f4f7fb] text-slate-900 dark:bg-[#070d1a] dark:text-slate-100">
      <Sidebar
        active={activeNav}
        onSelect={(nav) => handleNavigate(nav)}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        pendingTodayCount={pendingTodayCount}
        isBoss={isBoss}
        onSignOut={signOut}
      />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TopBar
          listFilter={listFilter}
          onChangeList={setListFilter}
          onOpenSearch={() => handleOpenFinder('')}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          profile={profile}
          realtimeConnected={realtimeConnected}
        />

        <main className="flex-1 overflow-y-auto p-3 lg:p-4">
          <div className="mx-auto max-w-[1680px]">
            {activeNav === 'dashboard' && (
              <DashboardPage
                bundle={bundle}
                profiles={profiles}
                loading={bundleLoading}
                realtimeConnected={realtimeConnected}
                settings={settings}
                listFilter={listFilter}
                onRefresh={refreshCoreData}
                onOpenFinder={handleOpenFinder}
                onNavigate={handleNavigate}
              />
            )}
            {activeNav === 'daily-emd-update' && !isBoss && (
              <DailyEmdUpdatePage
                todayUpdates={bundle?.todayDailyUpdates ?? []}
                expiryWarnDays={settings.expiryWarnDays}
                drilldown={drilldown}
                onConsumeDrilldown={handleConsumeDrilldown}
                onGlobalRefresh={refreshCoreData}
              />
            )}
            {activeNav === 'clusters' && (
              <ClustersPage
                settings={settings}
                profiles={profiles}
                listFilter={listFilter}
                drilldown={drilldown}
                onConsumeDrilldown={handleConsumeDrilldown}
                onOpenAgent={(agentId) => handleNavigate('agents', { openAgentId: agentId })}
                onGlobalRefresh={refreshCoreData}
              />
            )}
            {activeNav === 'agents' && (
              <AgentsPage
                clusters={clusters}
                crossListDuplicates={bundle?.crossListDuplicates ?? []}
                expiryWarnDays={settings.expiryWarnDays}
                listFilter={listFilter}
                drilldown={drilldown}
                onConsumeDrilldown={handleConsumeDrilldown}
                onChangeList={setListFilter}
                onGlobalRefresh={refreshCoreData}
              />
            )}
            {activeNav === 'emds' && (
              <EmdStatusPage
                clusters={clusters}
                expiryWarnDays={settings.expiryWarnDays}
                listFilter={listFilter}
                drilldown={drilldown}
                onConsumeDrilldown={handleConsumeDrilldown}
                onGlobalRefresh={refreshCoreData}
              />
            )}
            {activeNav === 'daily-post' && !isBoss && (
              <DailyPostPage
                clusters={clusters}
                todayActivePosts={bundle?.todayActivePosts ?? []}
                airlines={bundle?.airlines ?? []}
                settings={settings}
                listFilter={listFilter}
                repostDraft={repostDraft}
                onConsumeRepost={handleConsumeRepost}
                drilldown={drilldown}
                onConsumeDrilldown={handleConsumeDrilldown}
                onGlobalRefresh={refreshCoreData}
              />
            )}
            {activeNav === 'post-history' && (
              <PostHistoryPage
                clusters={clusters}
                airlines={bundle?.airlines ?? []}
                listFilter={listFilter}
                onRepost={!isBoss ? handleRepost : undefined}
                onGlobalRefresh={refreshCoreData}
              />
            )}
            {activeNav === 'import-export' && (
              <ImportExportPage
                settings={settings}
                profiles={profiles}
                onGlobalRefresh={refreshCoreData}
              />
            )}
            {activeNav === 'settings' && (
              <SettingsPage
                settings={settings}
                profiles={profiles}
                airlines={bundle?.airlines ?? []}
                poolSummaries={bundle?.poolSummaries ?? []}
                theme={theme}
                onChangeTheme={setTheme}
                onGlobalRefresh={refreshCoreData}
              />
            )}
          </div>
        </main>
      </div>

      <GlobalSearchModal
        open={searchOpen}
        initialQuery={finderQuery}
        onClose={() => setSearchOpen(false)}
        expiryWarnDays={settings.expiryWarnDays}
        onSelectAgent={(agent) => handleNavigate('agents', { openAgentId: agent.id })}
        onSelectClusterId={(clusterId) => handleNavigate('clusters', { openClusterId: clusterId })}
        onSelectEmdNumber={(emdNumber) => handleNavigate('emds', { search: emdNumber })}
      />
    </div>
  );
}

function AuthGate() {
  const { loading, configured, profile } = useAuth();

  if (loading) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#0b1b3a] text-white">
        <Loader2 className="h-7 w-7 animate-spin text-fuchsia-400 mr-3" />
        <span className="text-sm font-semibold">Connecting to AeroDesk Command Center...</span>
      </div>
    );
  }

  if (!configured || !profile) {
    return <LoginPage />;
  }

  return <AuthenticatedWorkspace />;
}

export default function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <AuthGate />
      </AuthProvider>
    </ToastProvider>
  );
}
