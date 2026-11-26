import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Ban,
  BarChart3,
  Check,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  Filter,
  Grid3X3,
  Image as ImageIcon,
  Layers,
  Loader2,
  Mail,
  Package,
  Plane,
  Printer,
  Radio,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { fetchClusterDetail, type ClusterDetailData } from '@/repositories/clustersRepo';
import type { DashboardBundle } from '@/repositories/dashboardRepo';
import {
  exportAirlineAnalyticsExcel,
  exportBossPoolWorkbooks,
  exportDailyDeliveryReportExcel,
} from '@/repositories/exportRepo';
import {
  bulkMarkMatrixCellsSent,
  cancelPostBatch,
  markAllPostsSentForCluster,
  undoDeliveriesSent,
} from '@/repositories/postsRepo';
import {
  isPoolAllowedInChannel,
  type ActivityLogItem,
  type AgentList,
  type AppSettings,
  type ClusterStat,
  type DeskFilter,
  type DrilldownFilter,
  type EmdStatus,
  type ListFilter,
  type MatrixCell,
  type NavSection,
  type PostBatch,
  type UserProfile,
} from '@/types/crm';
import {
  AirlineChip,
  Badge,
  Button,
  Card,
  Drawer,
  EmptyState,
  FinalStatusBadge,
  ListBadge,
  Modal,
  OwnerAvatar,
  PoolBadge,
  Select,
} from '@/components/ui/primitives';
import { FlyerAlbum } from '@/components/post/FlyerAlbum';
import { formatDate, formatDateTime, getTodayISO } from '@/utils/date';
import {
  buildSmartDeliveryAlerts,
  computeAirlineAnalyticsFromBatches,
  computeDailyMultiPostSummary,
  computeDeskScoreboard,
} from '@/utils/multiPostUtils';
import { cn } from '@/utils/cn';

const EMD_STATUS_COLORS: Record<EmdStatus, string> = {
  Active: '#0ea5e9',
  Used: '#10b981',
  Expired: '#f43f5e',
  Refunded: '#c026d3',
  Cancelled: '#94a3b8',
};

type MatrixFilterMode = 'ALL' | 'PENDING' | 'PASSENGER' | 'CARGO';

interface DashboardPageProps {
  bundle: DashboardBundle | null;
  profiles: UserProfile[];
  loading: boolean;
  realtimeConnected: boolean;
  settings: AppSettings;
  listFilter: ListFilter;
  onRefresh: () => void;
  onOpenFinder: (initialQuery?: string) => void;
  onNavigate: (section: NavSection, drilldown?: DrilldownFilter) => void;
}

export function DashboardPage({
  bundle,
  profiles,
  loading,
  realtimeConnected,
  settings,
  onRefresh,
  onOpenFinder,
  onNavigate,
}: DashboardPageProps) {
  const { userId, role, userDesk, canEdit, canPostToChannel } = useAuth();
  const { toast, confirm } = useToast();
  const today = getTodayISO();

  const [finderDraft, setFinderDraft] = useState('');
  const [exporting, setExporting] = useState<'daily' | 'pools' | null>(null);

  // Command Center Global Filters: Desk + Airline + Matrix Status/Cluster/Post
  const [deskFilter, setDeskFilter] = useState<DeskFilter>('ALL');
  const [airlineFilter, setAirlineFilter] = useState<string>('ALL');
  const [matrixFilter, setMatrixFilter] = useState<MatrixFilterMode>('ALL');
  const [selectedPostFilter, setSelectedPostFilter] = useState<string>('ALL');
  const [selectedClusterFilter, setSelectedClusterFilter] = useState<string>('ALL');

  // Bulk Matrix Selection (Admin / Staff only)
  const [checkedPostIds, setCheckedPostIds] = useState<Set<string>>(new Set());
  const [checkedClusterIds, setCheckedClusterIds] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

  // Modals / Drawers
  const [inspectPost, setInspectPost] = useState<PostBatch | null>(null);
  const [drawerClusterId, setDrawerClusterId] = useState<string | null>(null);
  const [drawerDetail, setDrawerDetail] = useState<ClusterDetailData | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);

  const openClusterDrawer = async (clusterId: string) => {
    setDrawerClusterId(clusterId);
    setDrawerDetail(null);
    setDrawerLoading(true);
    try {
      const d = await fetchClusterDetail(clusterId, settings.expiryWarnDays);
      setDrawerDetail(d);
    } catch {
      toast({ title: 'Could not load cluster details', variant: 'error' });
    } finally {
      setDrawerLoading(false);
    }
  };

  const allTodayPosts = bundle?.todayActivePosts ?? [];
  const allClusters = bundle?.clusterStats ?? [];
  const matrixCells = bundle?.matrixCells ?? [];
  const airlines = bundle?.airlines ?? [];

  // Global Command Center Desk & Airline filtering
  const filteredTodayPosts = useMemo(() => {
    return allTodayPosts.filter((p) => {
      if (deskFilter !== 'ALL' && p.channel !== deskFilter) return false;
      if (airlineFilter !== 'ALL' && p.airlineId !== airlineFilter && p.airlineName !== airlineFilter)
        return false;
      return true;
    });
  }, [allTodayPosts, deskFilter, airlineFilter]);

  const filteredClusters = useMemo(() => {
    if (deskFilter === 'ALL') return allClusters;
    return allClusters.filter((c) => c.pool === deskFilter);
  }, [allClusters, deskFilter]);

  const deskScorecards = useMemo(
    () => computeDeskScoreboard(allTodayPosts, allClusters, profiles),
    [allTodayPosts, allClusters, profiles]
  );

  const multiSummary = useMemo(
    () => computeDailyMultiPostSummary(filteredTodayPosts, filteredClusters),
    [filteredTodayPosts, filteredClusters]
  );

  const smartAlerts = useMemo(
    () => buildSmartDeliveryAlerts(filteredTodayPosts, filteredClusters, matrixCells),
    [filteredTodayPosts, filteredClusters, matrixCells]
  );

  // Airline Analytics (uses SQL view v_airline_analytics; falls back to client computation from today's posts)
  const airlineAnalyticsRows = useMemo(() => {
    const base =
      bundle?.airlineAnalytics && bundle.airlineAnalytics.length > 0
        ? bundle.airlineAnalytics
        : computeAirlineAnalyticsFromBatches(allTodayPosts, airlines, today);
    if (airlineFilter === 'ALL') return base;
    return base.filter((r) => r.airlineId === airlineFilter || r.airlineName === airlineFilter);
  }, [bundle?.airlineAnalytics, allTodayPosts, airlines, today, airlineFilter]);

  // Fast cell lookup map: `${clusterId}::${postId}` -> MatrixCell
  const cellLookup = useMemo(() => {
    const map = new Map<string, MatrixCell>();
    for (const c of matrixCells) {
      map.set(`${c.clusterId}::${c.postId}`, c);
    }
    if (map.size === 0) {
      for (const p of allTodayPosts) {
        for (const d of p.deliveries ?? []) {
          map.set(`${d.clusterId}::${p.id}`, {
            postId: p.id,
            postDate: p.date,
            postTitle: p.title,
            campaign: p.campaign,
            postChannel: p.channel,
            airlineId: p.airlineId,
            airlineName: p.airlineName,
            airlineCode: p.airlineCode,
            airlineColor: p.airlineColor,
            createdBy: p.createdBy,
            createdByName: p.createdByName,
            ownerDesk: p.ownerDesk,
            scheduledTime: p.scheduledTime,
            sortOrder: p.sortOrder,
            clusterId: d.clusterId,
            clusterName: d.clusterName,
            clusterPool: d.pool,
            applicable: p.channel === d.pool,
            deliveryId: d.id,
            status: d.status,
            deliveryMethod: d.deliveryMethod,
            recipientsCount: d.recipientsCount,
            excludedDead: d.excludedDead,
            excludedDoubtful: d.excludedDoubtful,
            sentAt: d.sentAt,
            sentBy: null,
            sentByName: d.sentBy,
          });
        }
      }
    }
    return map;
  }, [matrixCells, allTodayPosts]);

  const metrics = useMemo(() => {
    const paxClusters = filteredClusters
      .filter((c) => c.pool === 'PASSENGER')
      .sort((a, b) => a.name.localeCompare(b.name));
    const cgoClusters = filteredClusters
      .filter((c) => c.pool === 'CARGO')
      .sort((a, b) => a.name.localeCompare(b.name));

    const paxPool = bundle?.poolSummaries.find((p) => p.pool === 'PASSENGER');
    const cgoPool = bundle?.poolSummaries.find((p) => p.pool === 'CARGO');
    const sums = bundle?.listSummaries ?? [];
    const iata = sums.find((s) => s.list === 'IATA');
    const niata = sums.find((s) => s.list === 'NON_IATA');
    const cargo = sums.find((s) => s.list === 'CARGO');

    const paxEmails =
      paxPool?.totalEmails ?? (iata?.activeContacts ?? 0) + (niata?.activeContacts ?? 0);
    const iataEmails = paxPool?.iataEmails ?? iata?.activeContacts ?? 0;
    const nonIataEmails = paxPool?.nonIataEmails ?? niata?.activeContacts ?? 0;
    const cargoEmails = cgoPool?.totalEmails ?? cargo?.activeContacts ?? 0;

    const updates = bundle?.todayDailyUpdates ?? [];
    const paxUpdate =
      updates
        .filter((u) => u.list === 'IATA' || u.list === 'NON_IATA')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
    const cgoUpdate = updates.find((u) => u.list === 'CARGO') ?? null;

    return {
      paxClusters,
      cgoClusters,
      paxEmails,
      iataEmails,
      nonIataEmails,
      cargoEmails,
      cargoCompanies: cargo?.activeAgents ?? 0,
      activeEmds: sums.reduce((s, r) => s + r.activeEmds, 0),
      expiring7d: sums.reduce((s, r) => s + r.expiring7d, 0),
      expiredEmds: sums.reduce((s, r) => s + r.expiredEmds, 0),
      paxUpdate,
      cgoUpdate,
      latestEv: bundle?.latestActivity?.[0] ?? null,
    };
  }, [bundle, filteredClusters]);

  const isCellApplicable = (post: PostBatch, cluster: ClusterStat): boolean => {
    if (!isPoolAllowedInChannel(cluster.pool, post.channel)) return false;
    const cell = cellLookup.get(`${cluster.id}::${post.id}`);
    if (cell) return cell.applicable;
    if (post.deliveries && post.deliveries.length > 0) {
      return post.deliveries.some((d) => d.clusterId === cluster.id);
    }
    return true;
  };

  // Filtered Matrix columns (posts) and rows (clusters)
  const visibleMatrixPosts = useMemo(() => {
    return filteredTodayPosts.filter((p) => {
      if (selectedPostFilter !== 'ALL' && p.id !== selectedPostFilter) return false;
      if (matrixFilter === 'PASSENGER' && p.channel !== 'PASSENGER') return false;
      if (matrixFilter === 'CARGO' && p.channel !== 'CARGO') return false;
      return true;
    });
  }, [filteredTodayPosts, selectedPostFilter, matrixFilter]);

  const visibleMatrixClusters = useMemo(() => {
    return [...metrics.paxClusters, ...metrics.cgoClusters].filter((c) => {
      if (selectedClusterFilter !== 'ALL' && c.id !== selectedClusterFilter) return false;
      if (matrixFilter === 'PASSENGER' && c.pool !== 'PASSENGER') return false;
      if (matrixFilter === 'CARGO' && c.pool !== 'CARGO') return false;
      if (matrixFilter === 'PENDING') {
        return visibleMatrixPosts.some((p) => {
          if (!isCellApplicable(p, c)) return false;
          return cellLookup.get(`${c.id}::${p.id}`)?.status !== 'Sent';
        });
      }
      return true;
    });
  }, [
    metrics.paxClusters,
    metrics.cgoClusters,
    selectedClusterFilter,
    matrixFilter,
    visibleMatrixPosts,
    cellLookup,
  ]);

  const emdSplitData = useMemo(() => {
    const statuses: EmdStatus[] = ['Active', 'Used', 'Expired', 'Refunded', 'Cancelled'];
    const map = new Map<EmdStatus, number>();
    for (const s of statuses) map.set(s, 0);
    for (const row of bundle?.emdSplit ?? []) {
      map.set(row.status, (map.get(row.status) ?? 0) + row.count);
    }
    return statuses.map((name) => ({
      name,
      value: map.get(name) ?? 0,
      color: EMD_STATUS_COLORS[name],
    }));
  }, [bundle]);

  const chart30d = useMemo(
    () =>
      (bundle?.dailyStats30d ?? []).map((s) => ({
        date: formatDate(s.postDate).slice(0, 6),
        posts: s.postsCount,
        completionPct: s.completionPct,
        sent: s.deliveriesSent,
      })),
    [bundle?.dailyStats30d]
  );

  const todayStaffPerf = useMemo(
    () => (bundle?.staffPerformance ?? []).filter((r) => r.postDate === today),
    [bundle?.staffPerformance, today]
  );

  // Single cell click in Delivery Matrix (Desk-enforced!)
  const handleMatrixCellClick = async (post: PostBatch, cluster: ClusterStat) => {
    if (!isCellApplicable(post, cluster)) return;
    const cell = cellLookup.get(`${cluster.id}::${post.id}`);

    if (!canEdit || !userId || !canPostToChannel(post.channel)) {
      if (canEdit && !canPostToChannel(post.channel)) {
        toast({
          title: `Locked to ${userDesk} Desk`,
          description: `Only ${post.channel} desk operators or Admin can mark ${post.channel} posts.`,
          variant: 'warning',
        });
      }
      setInspectPost(post);
      return;
    }

    if (cell?.status === 'Sent' && cell.deliveryId) {
      const ok = await confirm({
        title: `Reset ${cluster.name} for "${post.title}" to Pending?`,
        message: `Marked sent${cell.sentByName ? ` by ${cell.sentByName}` : ''}. Click confirm to undo back to Pending.`,
        confirmLabel: 'Reset to Pending',
      });
      if (!ok) return;
      await undoDeliveriesSent([cell.deliveryId]);
      onRefresh();
      toast({ title: `Reset ${cluster.name} → Pending`, variant: 'info' });
      return;
    }

    try {
      const { deliveryIds } = await bulkMarkMatrixCellsSent({
        pairs: [{ post, cluster }],
        userId,
        actorRole: role,
        actorDesk: userDesk,
      });
      onRefresh();
      toast({
        title: `${cluster.name} marked Sent for "${post.title}"`,
        variant: 'success',
        action: {
          label: 'Undo',
          onClick: async () => {
            await undoDeliveriesSent(deliveryIds);
            onRefresh();
          },
        },
      });
    } catch (err) {
      toast({
        title: 'Update failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleBulkMatrixMarkSent = async () => {
    if (!canEdit || !userId) return;
    const targetPosts =
      checkedPostIds.size > 0
        ? visibleMatrixPosts.filter((p) => checkedPostIds.has(p.id))
        : visibleMatrixPosts;
    const targetClusters =
      checkedClusterIds.size > 0
        ? visibleMatrixClusters.filter((c) => checkedClusterIds.has(c.id))
        : visibleMatrixClusters;

    const pairs: Array<{ post: PostBatch; cluster: ClusterStat }> = [];
    for (const post of targetPosts) {
      if (!canPostToChannel(post.channel)) continue;
      for (const cluster of targetClusters) {
        if (isCellApplicable(post, cluster)) {
          pairs.push({ post, cluster });
        }
      }
    }
    if (pairs.length === 0) {
      toast({ title: 'No matching allowed post × cluster cells selected', variant: 'warning' });
      return;
    }
    setBulkBusy(true);
    try {
      const { deliveryIds, count } = await bulkMarkMatrixCellsSent({
        pairs,
        userId,
        actorRole: role,
        actorDesk: userDesk,
      });
      setCheckedPostIds(new Set());
      setCheckedClusterIds(new Set());
      onRefresh();
      toast({
        title: `Marked ${count} deliveries Sent`,
        variant: 'success',
        action: {
          label: 'Undo',
          onClick: async () => {
            await undoDeliveriesSent(deliveryIds);
            onRefresh();
          },
        },
      });
    } catch (err) {
      toast({
        title: 'Bulk mark failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setBulkBusy(false);
    }
  };

  const handleMarkAllForCluster = async (cluster: ClusterStat) => {
    if (!canEdit || !userId || !canPostToChannel(cluster.pool)) {
      toast({ title: `Locked to ${userDesk} Desk`, variant: 'warning' });
      return;
    }
    try {
      const { deliveryIds, count } = await markAllPostsSentForCluster({
        cluster,
        posts: allTodayPosts,
        userId,
        actorRole: role,
        actorDesk: userDesk,
      });
      onRefresh();
      openClusterDrawer(cluster.id);
      toast({
        title: `Marked all ${count} applicable posts Sent for ${cluster.name}`,
        variant: 'success',
        action: {
          label: 'Undo',
          onClick: async () => {
            await undoDeliveriesSent(deliveryIds);
            onRefresh();
            openClusterDrawer(cluster.id);
          },
        },
      });
    } catch (err) {
      toast({
        title: 'Mark all failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleCancelPost = async (post: PostBatch) => {
    if (!canEdit || !userId || !canPostToChannel(post.channel)) return;
    const ok = await confirm({
      title: `Cancel "${post.title}"?`,
      message:
        'Cancelling excludes this post from today’s delivery totals while preserving its complete history in the Post Feed.',
      confirmLabel: 'Cancel Post',
      destructive: true,
    });
    if (!ok) return;
    try {
      await cancelPostBatch(post.id, userId);
      setInspectPost(null);
      onRefresh();
      toast({ title: `Cancelled "${post.title}" (history preserved)`, variant: 'info' });
    } catch (err) {
      toast({
        title: 'Cancel failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleActivityClick = (ev: ActivityLogItem) => {
    if (ev.entityType === 'emds') onNavigate('emds');
    else if (ev.entityType === 'clusters' && ev.entityId) openClusterDrawer(ev.entityId);
    else if (ev.entityType === 'agents' && ev.entityId)
      onNavigate('agents', { openAgentId: ev.entityId });
    else onNavigate('post-history');
  };

  const hasGlobalFilter = deskFilter !== 'ALL' || airlineFilter !== 'ALL';

  if (!loading && bundle && metrics.paxEmails === 0 && metrics.cargoEmails === 0 && allClusters.length === 0) {
    return (
      <div className="mx-auto max-w-4xl py-8">
        <EmptyState
          icon={<Sparkles className="h-7 w-7 text-fuchsia-600" />}
          title="Command Center Ready — Import Your Agent & Cluster Sheets"
          description="Your Supabase database is online with RLS, Desks, Airlines, and Multi-Post Matrix views. Import your BSP-PK, TAAP, and ACAAP sheets to activate the 22-cluster Command Center."
          actions={
            canEdit ? (
              <Button size="lg" variant="primary" onClick={() => onNavigate('import-export')}>
                <FileSpreadsheet className="h-4 w-4" /> Import Excel Files
              </Button>
            ) : (
              <Badge variant="purple">Waiting for Admin/Staff to import data</Badge>
            )
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-3.5">
      {/* 1. CONTROL ROOM HEADER + ALWAYS-VISIBLE EMD FINDER + BOSS REPORT & EXCEL */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl bg-[#0b1b3a] px-4 py-3 text-white shadow-sm dark:bg-[#081329] dark:border dark:border-slate-800">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-extrabold tracking-tight text-white">Command Center</h1>
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wider',
                realtimeConnected
                  ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40'
                  : 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/40'
              )}
            >
              <span
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  realtimeConnected ? 'bg-emerald-400 animate-pulse' : 'bg-amber-300'
                )}
              />
              {realtimeConnected ? 'LIVE' : 'SYNC'}
            </span>
          </div>
          <p className="text-[11px] text-slate-300/85">
            {metrics.latestEv
              ? `Last updated by ${metrics.latestEv.userName} at ${formatDateTime(metrics.latestEv.at).slice(-5)}`
              : `Multi-Post Operations · ${formatDate(today)}`}
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            onOpenFinder(finderDraft);
          }}
          className="no-print flex flex-1 max-w-md items-center gap-2 rounded-xl border border-white/15 bg-white/10 px-3 py-1.5 focus-within:border-fuchsia-400"
        >
          <Search className="h-4 w-4 text-fuchsia-300 shrink-0" />
          <input
            value={finderDraft}
            onChange={(e) => setFinderDraft(e.target.value)}
            onFocus={() => {
              if (!finderDraft) onOpenFinder('');
            }}
            placeholder="EMD FINDER: EMD #, agent, code, email, phone..."
            className="w-full bg-transparent text-xs text-white placeholder:text-slate-300/75 focus:outline-none"
          />
          <kbd className="hidden sm:inline rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-slate-200">
            Ctrl K
          </kbd>
        </form>

        <div className="no-print flex flex-wrap items-center gap-1.5">
          <button
            onClick={onRefresh}
            disabled={loading}
            className="rounded-xl bg-white/10 p-2 text-slate-200 hover:bg-white/20 cursor-pointer"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          </button>
          <Button
            size="xs"
            variant="outline"
            onClick={() => window.print()}
            className="border-white/20 bg-white/10 text-white hover:bg-white/20"
          >
            <Printer className="h-3.5 w-3.5 text-fuchsia-300" /> Boss Report
          </Button>
          <Button
            size="xs"
            disabled={exporting !== null}
            onClick={async () => {
              setExporting('daily');
              try {
                await exportDailyDeliveryReportExcel();
                toast({
                  title: 'Downloaded Daily Delivery Report (.xlsx)',
                  description: 'Includes Today Matrix, Posts, Deliveries, Pending, By Desk & By Airline sheets.',
                  variant: 'success',
                });
              } catch (err) {
                toast({
                  title: 'Export failed',
                  description: err instanceof Error ? err.message : 'Error',
                  variant: 'error',
                });
              } finally {
                setExporting(null);
              }
            }}
            className="bg-fuchsia-600 text-white hover:bg-fuchsia-500"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            {exporting === 'daily' ? 'Exporting...' : 'Daily Report'}
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={exporting !== null}
            onClick={async () => {
              setExporting('pools');
              try {
                await exportBossPoolWorkbooks();
                toast({ title: 'Downloaded Passenger & Cargo Excel workbooks', variant: 'success' });
              } finally {
                setExporting(null);
              }
            }}
            className="border-white/20 bg-white/10 text-white hover:bg-white/20"
          >
            {exporting === 'pools' ? '...' : 'Pool Excel'}
          </Button>
        </div>
      </div>

      {/* 1b. GLOBAL COMMAND CENTER FILTER BAR (Desk & Airline filters entire dashboard) */}
      <Card className="no-print px-3.5 py-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 text-[11px] font-extrabold uppercase tracking-wide text-slate-500">
            <Filter className="h-3.5 w-3.5 text-fuchsia-600" /> Command Filter:
          </span>

          {/* Desk Filter Pills */}
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100/80 p-0.5 dark:border-slate-700 dark:bg-slate-800">
            {(
              [
                ['ALL', 'All Desks'],
                ['PASSENGER', `${deskScorecards[0]?.operatorLabel || 'Qurban'} · Passenger`],
                ['CARGO', `${deskScorecards[1]?.operatorLabel || 'Subhan'} · Cargo`],
              ] as Array<[DeskFilter, string]>
            ).map(([val, label]) => (
              <button
                key={val}
                onClick={() => setDeskFilter(val)}
                className={cn(
                  'rounded-lg px-2.5 py-1 text-[11px] font-bold transition-all cursor-pointer',
                  deskFilter === val
                    ? val === 'CARGO'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'bg-fuchsia-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                )}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Airline Filter Dropdown */}
          <Select
            value={airlineFilter}
            onChange={(e) => setAirlineFilter(e.target.value)}
            className="py-1 text-xs font-semibold"
          >
            <option value="ALL">All Airlines ({airlines.length})</option>
            {airlines.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({a.code})
              </option>
            ))}
          </Select>
        </div>

        {hasGlobalFilter && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              setDeskFilter('ALL');
              setAirlineFilter('ALL');
            }}
          >
            <X className="h-3.5 w-3.5" /> Reset Global Filter
          </Button>
        )}
      </Card>

      {/* 2. TOP STRIP — 6 BIG KPI TILES */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
        <BigKpiTile
          label="Passenger Emails"
          value={metrics.paxEmails.toLocaleString()}
          sub={`${metrics.iataEmails.toLocaleString()} IATA · ${metrics.nonIataEmails.toLocaleString()} Non-IATA`}
          accent="border-t-blue-600"
          onClick={() => onNavigate('agents', { list: 'IATA', statusView: 'Active' })}
        />
        <BigKpiTile
          label="Cargo Emails"
          value={metrics.cargoEmails.toLocaleString()}
          sub={`${metrics.cargoCompanies.toLocaleString()} Cargo companies`}
          accent="border-t-emerald-500"
          onClick={() => onNavigate('agents', { list: 'CARGO', statusView: 'Active' })}
        />
        <BigKpiTile
          label="Active EMDs"
          value={metrics.activeEmds.toLocaleString()}
          sub={`${metrics.expiring7d} exp ≤7d · ${metrics.expiredEmds} expired`}
          accent="border-t-sky-500"
          onClick={() => onNavigate('emds', { emdStatus: 'Active' })}
        />
        <BigKpiTile
          label="Expiring / Expired"
          value={`${metrics.expiring7d} / ${metrics.expiredEmds}`}
          sub="7-day urgent / past validity"
          accent="border-t-amber-500"
          valueClass={metrics.expiredEmds > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-amber-600'}
          onClick={() => onNavigate('emds', { emdFlag: 'Expiring Soon' })}
        />
        <BigKpiTile
          label="Posts Fully Sent"
          value={`${multiSummary.postsFullySent} of ${multiSummary.activePostsCount}`}
          sub={`${multiSummary.paxPostsCount} PAX · ${multiSummary.cargoPostsCount} Cargo${hasGlobalFilter ? ' (filtered)' : ''}`}
          accent="border-t-fuchsia-600"
          onClick={() => onNavigate(canEdit ? 'daily-post' : 'post-history')}
        />
        <button
          onClick={() => onNavigate(canEdit ? 'daily-post' : 'post-history')}
          className="flex items-center justify-between gap-2 rounded-2xl border border-slate-200/80 border-t-4 border-t-fuchsia-600 bg-white px-3 py-2 text-left shadow-xs hover:border-fuchsia-300 hover:shadow-md dark:border-slate-800 dark:bg-slate-900 cursor-pointer"
        >
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 truncate">
              Deliveries Today
            </p>
            <p className="mt-0.5 text-lg font-black tracking-tight text-slate-900 dark:text-white leading-tight">
              {multiSummary.deliveriesSent}{' '}
              <span className="text-xs font-semibold text-slate-400">
                of {multiSummary.deliveriesTotal}
              </span>
            </p>
            <p className="text-[10px] text-slate-500 truncate">
              {multiSummary.deliveriesPending} pending
            </p>
          </div>
          <ProgressRing pct={multiSummary.completionPct} />
        </button>
      </div>

      {/* 2b. DESK SCOREBOARD — TWO SIDE-BY-SIDE CARDS (Qurban / Passenger Desk & Subhan / Cargo Desk) */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {deskScorecards.map((sc) => {
          const isSelected = deskFilter === sc.desk;
          const borderClass =
            sc.statusColor === 'emerald'
              ? 'border-emerald-400 bg-emerald-50/40 dark:border-emerald-700 dark:bg-emerald-950/20'
              : sc.statusColor === 'amber'
                ? 'border-amber-400 bg-amber-50/40 dark:border-amber-600 dark:bg-amber-950/20'
                : 'border-rose-300 bg-rose-50/40 dark:border-rose-800 dark:bg-rose-950/20';
          const barClass =
            sc.statusColor === 'emerald'
              ? 'bg-emerald-500'
              : sc.statusColor === 'amber'
                ? 'bg-amber-500'
                : 'bg-rose-500';

          return (
            <button
              key={sc.desk}
              onClick={() => setDeskFilter((prev) => (prev === sc.desk ? 'ALL' : sc.desk))}
              className={cn(
                'rounded-2xl border-2 p-3.5 text-left transition-all hover:shadow-md cursor-pointer bg-white dark:bg-slate-900',
                borderClass,
                isSelected && 'ring-2 ring-fuchsia-500 ring-offset-1 dark:ring-offset-slate-950'
              )}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div
                    className={cn(
                      'flex h-10 w-10 items-center justify-center rounded-xl text-white shadow-xs',
                      sc.desk === 'CARGO' ? 'bg-emerald-600' : 'bg-fuchsia-600'
                    )}
                  >
                    {sc.desk === 'CARGO' ? <Package className="h-5 w-5" /> : <Plane className="h-5 w-5" />}
                  </div>
                  <div>
                    <div className="flex items-center gap-1.5">
                      <h2 className="text-sm font-black text-slate-900 dark:text-white">
                        {sc.operatorLabel} · {sc.deskTitle}
                      </h2>
                      <Badge
                        variant={
                          sc.statusColor === 'emerald'
                            ? 'emerald'
                            : sc.statusColor === 'amber'
                              ? 'amber'
                              : 'rose'
                        }
                      >
                        {sc.statusColor === 'emerald'
                          ? 'Done'
                          : sc.statusColor === 'amber'
                            ? 'In Progress'
                            : sc.postsToday === 0
                              ? 'Not Started'
                              : 'Attention'}
                      </Badge>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Airline mix: <strong className="text-slate-700 dark:text-slate-200">{sc.airlineMixLabel}</strong>
                      {sc.lastActivityAt && (
                        <> · Last activity <strong className="font-mono">{formatDateTime(sc.lastActivityAt).slice(-5)}</strong></>
                      )}
                    </p>
                  </div>
                </div>

                <div className="text-right">
                  <p className="text-xl font-black text-slate-900 dark:text-white leading-none">
                    {sc.deliveriesSent}{' '}
                    <span className="text-xs font-semibold text-slate-400">
                      / {sc.deliveriesTotal}
                    </span>
                  </p>
                  <p className="text-[10px] font-bold text-slate-500 mt-0.5">
                    {sc.postsToday} posts · {sc.clustersPending} clusters pending
                  </p>
                </div>
              </div>

              <div className="mt-2.5 flex items-center gap-2">
                <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-200/80 dark:bg-slate-800">
                  <div
                    className={cn('h-full rounded-full transition-all duration-500', barClass)}
                    style={{ width: `${sc.completionPct}%` }}
                  />
                </div>
                <span className="text-[11px] font-black text-slate-700 dark:text-slate-200 w-9 text-right">
                  {sc.completionPct}%
                </span>
              </div>

              {sc.airlineCounts.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {sc.airlineCounts.map((ac) => (
                    <AirlineChip
                      key={ac.name}
                      name={`${ac.name} ×${ac.count}`}
                      color={ac.color}
                    />
                  ))}
                </div>
              )}
            </button>
          );
        })}
      </div>

      {/* 3. POSTS TODAY HORIZONTAL STRIP (Airline chip + Owner avatar + Channel + Time + Progress) */}
      <Card className="p-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Send className="h-4 w-4 text-fuchsia-600" />
            <h2 className="text-xs font-extrabold uppercase tracking-wide text-slate-800 dark:text-slate-100">
              Posts Today ({filteredTodayPosts.length}) — Click Any Post for Album &amp; Status
            </h2>
          </div>
          {canEdit && (
            <Button
              size="xs"
              className="bg-fuchsia-600 text-white hover:bg-fuchsia-500"
              onClick={() => onNavigate('daily-post')}
            >
              + New Post / Send Queue
            </Button>
          )}
        </div>

        {filteredTodayPosts.length === 0 ? (
          <p className="py-3 text-center text-xs text-slate-400">
            No posts match the current filter today.{' '}
            {canEdit ? 'Create today’s posts in Post Studio.' : ''}
          </p>
        ) : (
          <div className="flex gap-2 overflow-x-auto pb-1">
            {filteredTodayPosts.map((p, idx) => {
              const dels = p.deliveries ?? [];
              const target =
                dels.length > 0
                  ? dels.length
                  : p.totalClusters || allClusters.filter((c) => c.pool === p.channel).length;
              const sent = dels.filter((d) => d.status === 'Sent').length;
              const isDone = target > 0 && sent >= target;
              const isInProgress = sent > 0 && sent < target;
              const firstThumb = p.assets.find((a) => a.signedUrl)?.signedUrl;
              return (
                <button
                  key={p.id}
                  onClick={() => setInspectPost(p)}
                  className={cn(
                    'flex w-60 shrink-0 items-center gap-2.5 rounded-xl border-2 p-2 text-left transition-all hover:shadow-md cursor-pointer',
                    isDone
                      ? 'border-emerald-400 bg-emerald-50/70 dark:border-emerald-700 dark:bg-emerald-950/30'
                      : isInProgress
                        ? 'border-amber-400 bg-amber-50/70 dark:border-amber-700 dark:bg-amber-950/30'
                        : 'border-rose-300 bg-rose-50/60 dark:border-rose-800 dark:bg-rose-950/25'
                  )}
                >
                  <div className="h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-slate-200/80 dark:bg-slate-800 flex items-center justify-center">
                    {firstThumb ? (
                      <img src={firstThumb} alt={p.title} className="h-full w-full object-cover" />
                    ) : (
                      <ImageIcon className="h-5 w-5 text-slate-400" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center justify-between gap-1">
                      <div className="flex items-center gap-1">
                        <span className="text-[10px] font-black text-slate-900 dark:text-white">
                          P{idx + 1}
                        </span>
                        <AirlineChip
                          name={p.airlineName}
                          code={p.airlineCode}
                          color={p.airlineColor}
                          logoUrl={p.airlineLogoUrl}
                          compact
                        />
                        <span
                          className={cn(
                            'rounded px-1 py-0 text-[9px] font-bold',
                            p.channel === 'CARGO'
                              ? 'bg-emerald-600 text-white'
                              : 'bg-fuchsia-600 text-white'
                          )}
                        >
                          {p.channel === 'CARGO' ? 'CGO' : 'PAX'}
                        </span>
                      </div>
                      <OwnerAvatar name={p.createdByName} desk={p.ownerDesk ?? p.channel} size="xs" />
                    </div>
                    <p className="truncate text-[11px] font-bold text-slate-800 dark:text-slate-100">
                      {p.title || p.campaign || `Post ${idx + 1}`}
                    </p>
                    <div className="flex items-center justify-between text-[10px]">
                      <span
                        className={cn(
                          'font-extrabold',
                          isDone
                            ? 'text-emerald-700 dark:text-emerald-300'
                            : isInProgress
                              ? 'text-amber-700 dark:text-amber-300'
                              : 'text-rose-700 dark:text-rose-300'
                        )}
                      >
                        {sent}/{target} clusters
                      </span>
                      {p.scheduledTime && (
                        <span className="font-mono text-[9px] text-slate-500">
                          {p.scheduledTime}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </Card>

      {/* SMART ALERTS + TODAY'S EMD UPDATE STATUS STRIP */}
      <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-12">
        <div className="lg:col-span-5 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {(
            [
              { label: 'Passenger EMDs', upd: metrics.paxUpdate, list: 'IATA' as AgentList },
              { label: 'Cargo EMDs', upd: metrics.cgoUpdate, list: 'CARGO' as AgentList },
            ] as const
          ).map((item) => (
            <div
              key={item.label}
              className={cn(
                'flex items-center justify-between gap-1.5 rounded-xl border px-3 py-2 text-[11px]',
                item.upd
                  ? 'border-emerald-300 bg-emerald-50/75 text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200'
                  : 'border-rose-300 bg-rose-50/75 text-rose-950 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200'
              )}
            >
              <span className="flex items-center gap-1.5 truncate font-bold">
                {item.upd ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                ) : (
                  <XCircle className="h-3.5 w-3.5 text-rose-600 shrink-0" />
                )}
                <span className="truncate">
                  {item.upd
                    ? `${item.label}: ${item.upd.updatedByName} ${formatDateTime(item.upd.createdAt).slice(-5)}`
                    : `${item.label}: NOT updated`}
                </span>
              </span>
              {!item.upd && canEdit && (
                <button
                  onClick={() => onNavigate('daily-emd-update', { list: item.list })}
                  className="shrink-0 rounded-md bg-rose-600 px-2 py-0.5 text-[10px] font-bold text-white cursor-pointer"
                >
                  Update
                </button>
              )}
            </div>
          ))}
        </div>

        <div className="lg:col-span-7 flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200/80 bg-white px-3 py-1.5 dark:border-slate-800 dark:bg-slate-900">
          <span className="inline-flex items-center gap-1 text-[10px] font-extrabold uppercase text-amber-600 shrink-0 mr-1">
            <AlertTriangle className="h-3.5 w-3.5" /> Alerts:
          </span>
          {smartAlerts.length === 0 ? (
            <span className="text-[11px] font-semibold text-emerald-600">
              All scheduled posts &amp; clusters on track!
            </span>
          ) : (
            smartAlerts.slice(0, 4).map((al) => (
              <button
                key={al.id}
                onClick={() => {
                  if (al.clusterId) openClusterDrawer(al.clusterId);
                  else if (al.postId) {
                    const found = allTodayPosts.find((p) => p.id === al.postId);
                    if (found) setInspectPost(found);
                  }
                }}
                className={cn(
                  'rounded-full px-2.5 py-0.5 text-[10px] font-bold transition-all hover:opacity-85 cursor-pointer',
                  al.severity === 'rose'
                    ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/50 dark:text-rose-300'
                    : 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                )}
              >
                {al.message}
              </button>
            ))
          )}
        </div>
      </div>

      {/* 4. MAIN CONTROL ROOM GRID (8 COLS: DELIVERY MATRIX + CLUSTER WALL | 4 COLS: ACTIVITY FEED + EMD DONUT) */}
      <div className="grid grid-cols-1 gap-3.5 xl:grid-cols-12">
        <div className="xl:col-span-8 space-y-3.5">
          {/* DELIVERY MATRIX */}
          <Card className="p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Grid3X3 className="h-4 w-4 text-fuchsia-600" />
                <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Live Delivery Matrix ({visibleMatrixClusters.length} clusters × {visibleMatrixPosts.length} posts)
                </h2>
              </div>

              <div className="no-print flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ['ALL', 'All'],
                    ['PENDING', 'Pending only'],
                    ['PASSENGER', 'Passenger'],
                    ['CARGO', 'Cargo'],
                  ] as Array<[MatrixFilterMode, string]>
                ).map(([m, label]) => (
                  <button
                    key={m}
                    onClick={() => setMatrixFilter(m)}
                    className={cn(
                      'rounded-full px-2.5 py-0.5 text-[10px] font-bold cursor-pointer',
                      matrixFilter === m
                        ? 'bg-fuchsia-600 text-white'
                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                    )}
                  >
                    {label}
                  </button>
                ))}

                <Select
                  value={selectedPostFilter}
                  onChange={(e) => setSelectedPostFilter(e.target.value)}
                  className="py-0.5 text-[11px]"
                >
                  <option value="ALL">All Posts</option>
                  {filteredTodayPosts.map((p, i) => (
                    <option key={p.id} value={p.id}>
                      P{i + 1} [{p.airlineCode}]: {p.title.slice(0, 16)}
                    </option>
                  ))}
                </Select>

                <Select
                  value={selectedClusterFilter}
                  onChange={(e) => setSelectedClusterFilter(e.target.value)}
                  className="py-0.5 text-[11px]"
                >
                  <option value="ALL">All Clusters</option>
                  {filteredClusters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </div>
            </div>

            {canEdit && (checkedPostIds.size > 0 || checkedClusterIds.size > 0) && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-fuchsia-200 bg-fuchsia-50/70 px-3 py-1.5 text-xs dark:border-fuchsia-800 dark:bg-fuchsia-950/30">
                <span className="font-bold text-fuchsia-900 dark:text-fuchsia-200">
                  Selected: {checkedClusterIds.size || 'All'} clusters ×{' '}
                  {checkedPostIds.size || 'All'} posts
                </span>
                <div className="flex gap-2">
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      setCheckedPostIds(new Set());
                      setCheckedClusterIds(new Set());
                    }}
                  >
                    Clear
                  </Button>
                  <Button
                    size="xs"
                    disabled={bulkBusy}
                    onClick={handleBulkMatrixMarkSent}
                    className="bg-emerald-600 text-white hover:bg-emerald-500"
                  >
                    {bulkBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                    Mark Selected Sent
                  </Button>
                </div>
              </div>
            )}

            <div className="max-h-[360px] overflow-auto rounded-xl border border-slate-200/80 dark:border-slate-800">
              <table className="w-full text-left text-[11px]">
                <thead className="sticky top-0 z-10 bg-slate-50 text-[10px] font-bold uppercase text-slate-500 dark:bg-slate-800">
                  <tr>
                    <th className="sticky left-0 z-20 bg-slate-50 px-2.5 py-2 dark:bg-slate-800 min-w-[105px]">
                      Cluster
                    </th>
                    {visibleMatrixPosts.map((p) => {
                      const pIdx = filteredTodayPosts.findIndex((x) => x.id === p.id) + 1;
                      return (
                        <th key={p.id} className="px-1.5 py-2 text-center min-w-[68px]">
                          <div className="flex flex-col items-center gap-0.5">
                            {canEdit && canPostToChannel(p.channel) && (
                              <input
                                type="checkbox"
                                checked={checkedPostIds.has(p.id)}
                                onChange={(e) => {
                                  const next = new Set(checkedPostIds);
                                  if (e.target.checked) next.add(p.id);
                                  else next.delete(p.id);
                                  setCheckedPostIds(next);
                                }}
                              />
                            )}
                            <div className="flex items-center gap-1">
                              <button
                                onClick={() => setInspectPost(p)}
                                title={`${p.airlineName} · ${p.title} (${p.createdByName})`}
                                className="font-black text-slate-800 hover:text-fuchsia-600 dark:text-slate-100 cursor-pointer"
                              >
                                P{pIdx}
                              </button>
                              <OwnerAvatar
                                name={p.createdByName}
                                desk={p.ownerDesk ?? p.channel}
                                size="xs"
                              />
                            </div>
                            <AirlineChip
                              name={p.airlineName}
                              code={p.airlineCode}
                              color={p.airlineColor}
                              compact
                            />
                            <span className="text-[8px] font-mono text-slate-500">
                              {p.scheduledTime || (p.channel === 'CARGO' ? 'CGO' : 'PAX')}
                            </span>
                          </div>
                        </th>
                      );
                    })}
                    <th className="px-2.5 py-2 text-right font-black">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {visibleMatrixClusters.map((c) => {
                    let rowSent = 0;
                    let rowApp = 0;
                    return (
                      <tr key={c.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="sticky left-0 bg-white px-2.5 py-1.5 font-extrabold dark:bg-slate-900">
                          <div className="flex items-center gap-1.5">
                            {canEdit && canPostToChannel(c.pool) && (
                              <input
                                type="checkbox"
                                checked={checkedClusterIds.has(c.id)}
                                onChange={(e) => {
                                  const next = new Set(checkedClusterIds);
                                  if (e.target.checked) next.add(c.id);
                                  else next.delete(c.id);
                                  setCheckedClusterIds(next);
                                }}
                              />
                            )}
                            <button
                              onClick={() => openClusterDrawer(c.id)}
                              className="hover:text-fuchsia-600 hover:underline cursor-pointer"
                            >
                              {c.name}
                            </button>
                          </div>
                        </td>
                        {visibleMatrixPosts.map((p) => {
                          const applicable = isCellApplicable(p, c);
                          const cell = cellLookup.get(`${c.id}::${p.id}`);
                          if (!applicable) {
                            return (
                              <td key={p.id} className="px-1.5 py-1.5 text-center">
                                <span
                                  title="Not applicable (pool isolation or cluster excluded)"
                                  className="inline-block h-2.5 w-2.5 rounded-full bg-slate-200 dark:bg-slate-700"
                                />
                              </td>
                            );
                          }
                          rowApp++;
                          const st = cell?.status ?? 'Pending';
                          if (st === 'Sent') rowSent++;
                          return (
                            <td key={p.id} className="px-1.5 py-1.5 text-center">
                              <button
                                onClick={() => handleMatrixCellClick(p, c)}
                                title={
                                  st === 'Sent'
                                    ? `${p.airlineName} · Sent${cell?.sentAt ? ' at ' + formatDateTime(cell.sentAt).slice(-5) : ''}${cell?.sentByName ? ' by ' + cell.sentByName : ''}`
                                    : `${c.name} · ${p.airlineName} · ${p.title} (${st})`
                                }
                                className={cn(
                                  'inline-flex h-5 w-5 items-center justify-center rounded-full transition-transform hover:scale-125 cursor-pointer',
                                  st === 'Sent'
                                    ? 'bg-emerald-500 text-white'
                                    : st === 'Sending'
                                      ? 'bg-amber-400 text-white animate-pulse'
                                      : 'bg-rose-500/85 text-white'
                                )}
                              >
                                {st === 'Sent' ? (
                                  <Check className="h-3 w-3 stroke-[3]" />
                                ) : (
                                  <span className="h-1.5 w-1.5 rounded-full bg-white" />
                                )}
                              </button>
                            </td>
                          );
                        })}
                        <td className="px-2.5 py-1.5 text-right font-mono font-black">
                          <span
                            className={cn(
                              rowApp > 0 && rowSent >= rowApp
                                ? 'text-emerald-600'
                                : rowSent > 0
                                  ? 'text-amber-600'
                                  : 'text-rose-600'
                            )}
                          >
                            {rowSent}/{rowApp}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                {visibleMatrixPosts.length > 0 && (
                  <tfoot className="sticky bottom-0 bg-slate-100 font-mono text-[10px] font-black dark:bg-slate-800">
                    <tr>
                      <td className="sticky left-0 bg-slate-100 px-2.5 py-2 dark:bg-slate-800">
                        COL TOTAL
                      </td>
                      {visibleMatrixPosts.map((p) => {
                        let colSent = 0;
                        let colApp = 0;
                        for (const c of visibleMatrixClusters) {
                          if (!isCellApplicable(p, c)) continue;
                          colApp++;
                          if (cellLookup.get(`${c.id}::${p.id}`)?.status === 'Sent') colSent++;
                        }
                        return (
                          <td
                            key={p.id}
                            className={cn(
                              'px-1.5 py-2 text-center',
                              colApp > 0 && colSent >= colApp ? 'text-emerald-600' : 'text-slate-700 dark:text-slate-200'
                            )}
                          >
                            {colSent}/{colApp}
                          </td>
                        );
                      })}
                      <td className="px-2.5 py-2 text-right text-fuchsia-700 dark:text-fuchsia-300">
                        {multiSummary.deliveriesSent}/{multiSummary.deliveriesTotal}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </Card>

          {/* 22-TILE CLUSTER WALL */}
          <Card className="p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-fuchsia-600" />
                <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Cluster Wall ({filteredClusters.length} Clusters — Green Only When All Applicable Posts Sent)
                </h2>
              </div>
              <span className="text-[11px] text-slate-400">Tap any tile for details</span>
            </div>

            <div className="space-y-2">
              {metrics.paxClusters.length > 0 && (
                <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6 lg:grid-cols-9">
                  {metrics.paxClusters.map((c) => {
                    const applicablePosts = filteredTodayPosts.filter((p) => isCellApplicable(p, c));
                    const sentCnt = applicablePosts.filter(
                      (p) => cellLookup.get(`${c.id}::${p.id}`)?.status === 'Sent'
                    ).length;
                    return (
                      <MultiPostClusterTile
                        key={c.id}
                        cluster={c}
                        sentPosts={sentCnt}
                        totalPosts={applicablePosts.length}
                        onClick={() => openClusterDrawer(c.id)}
                      />
                    );
                  })}
                </div>
              )}
              {metrics.cgoClusters.length > 0 && (
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 pt-1.5 border-t border-slate-100 dark:border-slate-800">
                  {metrics.cgoClusters.map((c) => {
                    const applicablePosts = filteredTodayPosts.filter((p) => isCellApplicable(p, c));
                    const sentCnt = applicablePosts.filter(
                      (p) => cellLookup.get(`${c.id}::${p.id}`)?.status === 'Sent'
                    ).length;
                    return (
                      <MultiPostClusterTile
                        key={c.id}
                        cluster={c}
                        sentPosts={sentCnt}
                        totalPosts={applicablePosts.length}
                        onClick={() => openClusterDrawer(c.id)}
                      />
                    );
                  })}
                </div>
              )}
            </div>
          </Card>
        </div>

        {/* RIGHT RAIL (4 COLS): LIVE ACTIVITY FEED + EMD STATUS DONUT */}
        <div className="xl:col-span-4 space-y-3.5">
          <Card className="p-3.5 flex flex-col">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-fuchsia-600" />
                <h2 className="text-sm font-extrabold">Live Activity Feed</h2>
              </div>
              <Badge variant="emerald">
                <Radio className="h-3 w-3 animate-pulse" /> Last 30
              </Badge>
            </div>
            <div className="max-h-[360px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {(bundle?.latestActivity ?? []).length === 0 ? (
                <p className="py-10 text-center text-xs text-slate-400">No activity yet.</p>
              ) : (
                (bundle?.latestActivity ?? []).map((ev) => (
                  <button
                    key={ev.id}
                    onClick={() => handleActivityClick(ev)}
                    className="flex w-full items-start justify-between gap-2 py-2 px-1 text-left text-xs hover:bg-slate-50 dark:hover:bg-slate-800/40 rounded-lg cursor-pointer"
                  >
                    <p className="text-slate-700 dark:text-slate-200 leading-snug">
                      <span className="font-bold text-slate-900 dark:text-white">{ev.userName}</span>{' '}
                      {ev.summary}
                    </p>
                    <span className="shrink-0 font-mono text-[10px] text-slate-400">
                      {formatDateTime(ev.at).slice(-5)}
                    </span>
                  </button>
                ))
              )}
            </div>
          </Card>

          <Card className="p-3.5">
            <div className="flex items-center justify-between mb-1">
              <h2 className="text-sm font-extrabold">EMD Status Split</h2>
              <Button size="xs" variant="ghost" onClick={() => onNavigate('emds')}>
                All EMDs
              </Button>
            </div>
            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={emdSplitData}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    innerRadius={40}
                    outerRadius={64}
                    paddingAngle={3}
                    cursor="pointer"
                    onClick={(entry) => {
                      if (entry?.name) onNavigate('emds', { emdStatus: entry.name as EmdStatus });
                    }}
                  >
                    {emdSplitData.map((entry) => (
                      <Cell key={entry.name} fill={entry.color} />
                    ))}
                  </Pie>
                  <Tooltip contentStyle={{ borderRadius: 12, fontSize: 12 }} />
                  <Legend iconType="circle" wrapperStyle={{ fontSize: 11 }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          </Card>
        </div>
      </div>

      {/* 5. AIRLINE ANALYTICS (Read-Only Boss Panel: Bar Chart + Table + Excel Export) */}
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Plane className="h-4 w-4 text-fuchsia-600" />
            <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
              Airline Analytics (Last 7 &amp; 30 Days — Posts, Deliveries &amp; Clusters Reached)
            </h2>
            <Badge variant="purple">Read-Only</Badge>
          </div>
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              exportAirlineAnalyticsExcel(airlineAnalyticsRows);
              toast({ title: 'Exported Airline Analytics (.xlsx)', variant: 'success' });
            }}
          >
            <Download className="h-3.5 w-3.5 text-fuchsia-600" /> Export Airline Excel
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="lg:col-span-5 h-52">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={airlineAnalyticsRows.slice(0, 8)}
                margin={{ top: 8, right: 12, left: -16, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                <XAxis dataKey="airlineCode" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 10 }} allowDecimals={false} />
                <Tooltip contentStyle={{ borderRadius: 10, fontSize: 11 }} />
                <Legend wrapperStyle={{ fontSize: 10 }} />
                <Bar dataKey="posts7d" name="Posts (7d)" fill="#c026d3" radius={[4, 4, 0, 0]} />
                <Bar dataKey="posts30d" name="Posts (30d)" fill="#0ea5e9" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="lg:col-span-7 max-h-52 overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 text-[10px] font-bold uppercase text-slate-500 dark:bg-slate-800">
                <tr>
                  <th className="px-3 py-2">Airline</th>
                  <th className="px-2 py-2 text-right">Posts 7d</th>
                  <th className="px-2 py-2 text-right">Posts 30d</th>
                  <th className="px-2 py-2 text-right">Sent (30d)</th>
                  <th className="px-3 py-2">Clusters Reached</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {airlineAnalyticsRows.map((a) => (
                  <tr
                    key={a.airlineId}
                    onClick={() =>
                      setAirlineFilter((prev) => (prev === a.airlineId ? 'ALL' : a.airlineId))
                    }
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
                  >
                    <td className="px-3 py-2">
                      <AirlineChip
                        name={a.airlineName}
                        code={a.airlineCode}
                        color={a.brandColor}
                        logoUrl={a.logoUrl}
                      />
                    </td>
                    <td className="px-2 py-2 text-right font-mono font-bold">{a.posts7d}</td>
                    <td className="px-2 py-2 text-right font-mono font-bold">{a.posts30d}</td>
                    <td className="px-2 py-2 text-right font-mono text-emerald-700 dark:text-emerald-300 font-bold">
                      {a.deliveriesSent30d}
                    </td>
                    <td className="px-3 py-2 text-[11px] text-slate-500 max-w-[220px] truncate">
                      {a.clustersReached.length > 0
                        ? `${a.clustersReached.length} (${a.clustersReached.slice(0, 4).join(', ')}${a.clustersReached.length > 4 ? '…' : ''})`
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Card>

      {/* 6. BOSS STATS SECTION: HOURLY PACE + 30-DAY POSTS & COMPLETION % + STAFF PERFORMANCE */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Card className="lg:col-span-4 p-4">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-xs font-extrabold uppercase tracking-wide text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5 text-fuchsia-600" /> Deliveries Sent / Hour Today
            </h3>
            <Badge variant="purple">{multiSummary.completionPct}% done</Badge>
          </div>
          <div className="h-48 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={bundle?.hourlyToday ?? []} margin={{ top: 6, right: 8, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                <XAxis dataKey="label" tick={{ fontSize: 10 }} />
                <YAxis tick={{ fontSize: 10 }} allowDecimals={false} />
                <Tooltip contentStyle={{ borderRadius: 10, fontSize: 11 }} />
                <Bar dataKey="deliveriesSent" name="Deliveries" fill="#c026d3" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card className="lg:col-span-5 p-4">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-xs font-extrabold uppercase tracking-wide text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
              <BarChart3 className="h-3.5 w-3.5 text-sky-500" /> Last 30 Days: Posts &amp; Completion %
            </h3>
            <Badge variant="default">{chart30d.length} days</Badge>
          </div>
          <div className="h-48 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chart30d} margin={{ top: 6, right: 8, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                <XAxis dataKey="date" tick={{ fontSize: 10 }} />
                <YAxis yAxisId="left" tick={{ fontSize: 10 }} allowDecimals={false} />
                <YAxis yAxisId="right" orientation="right" domain={[0, 100]} tick={{ fontSize: 10 }} />
                <Tooltip contentStyle={{ borderRadius: 10, fontSize: 11 }} />
                <Legend wrapperStyle={{ fontSize: 10 }} />
                <Bar yAxisId="left" dataKey="posts" name="Posts/Day" fill="#0ea5e9" radius={[3, 3, 0, 0]} />
                <Line
                  yAxisId="right"
                  type="monotone"
                  dataKey="completionPct"
                  name="Completion %"
                  stroke="#10b981"
                  strokeWidth={2}
                  dot={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card className="lg:col-span-3 p-4">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-xs font-extrabold uppercase tracking-wide text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
              <Users className="h-3.5 w-3.5 text-emerald-600" /> Staff Performance (Today)
            </h3>
            <Badge variant="emerald">Read-Only</Badge>
          </div>
          {todayStaffPerf.length === 0 ? (
            <p className="py-12 text-center text-xs text-slate-400">
              No deliveries marked today yet.
            </p>
          ) : (
            <div className="space-y-2 max-h-48 overflow-y-auto">
              {todayStaffPerf.map((s) => (
                <div
                  key={`${s.postDate}-${s.staffName}`}
                  className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2 text-xs dark:bg-slate-800/60"
                >
                  <div className="min-w-0">
                    <p className="font-bold truncate">{s.staffName}</p>
                    <p className="text-[10px] text-slate-400">
                      Last: {s.lastSentAt ? formatDateTime(s.lastSentAt).slice(-5) : '—'}
                    </p>
                  </div>
                  <Badge variant="emerald">{s.deliveriesSent} sent</Badge>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* POST DETAIL MODAL */}
      <Modal
        open={Boolean(inspectPost)}
        onClose={() => setInspectPost(null)}
        title={
          inspectPost ? (
            <div className="flex flex-wrap items-center gap-2">
              <AirlineChip
                name={inspectPost.airlineName}
                code={inspectPost.airlineCode}
                color={inspectPost.airlineColor}
                logoUrl={inspectPost.airlineLogoUrl}
              />
              <span>{inspectPost.title || 'Post Details'}</span>
            </div>
          ) : (
            'Post Details'
          )
        }
        subtitle={
          inspectPost
            ? `${inspectPost.channel} Desk${inspectPost.campaign ? ` · Campaign: ${inspectPost.campaign}` : ''}${inspectPost.scheduledTime ? ` · Scheduled ${inspectPost.scheduledTime}` : ''} · Created by ${inspectPost.createdByName}`
            : ''
        }
        maxWidth="max-w-2xl"
      >
        {inspectPost && (
          <div className="space-y-4">
            <FlyerAlbum
              images={inspectPost.assets
                .filter((a) => Boolean(a.signedUrl))
                .map((a) => ({ id: a.id, url: a.signedUrl!, fileName: a.fileName }))}
              emptyLabel="Text-only post"
            />
            <div className="rounded-xl bg-slate-50 p-3 text-xs whitespace-pre-wrap dark:bg-slate-800/60">
              {inspectPost.caption}
            </div>
            <div>
              <p className="text-xs font-bold mb-2">
                Cluster Delivery Status ({(inspectPost.deliveries ?? []).filter((d) => d.status === 'Sent').length}/
                {(inspectPost.deliveries ?? []).length})
              </p>
              <div className="flex flex-wrap gap-1.5">
                {(inspectPost.deliveries ?? []).map((d) => (
                  <Badge
                    key={d.id}
                    variant={d.status === 'Sent' ? 'emerald' : d.status === 'Sending' ? 'amber' : 'rose'}
                  >
                    {d.clusterName} {d.status === 'Sent' ? '✓' : ''}
                  </Badge>
                ))}
              </div>
            </div>
            {canEdit && canPostToChannel(inspectPost.channel) && (
              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                <Button size="sm" variant="danger" onClick={() => handleCancelPost(inspectPost)}>
                  <Ban className="h-3.5 w-3.5" /> Cancel Post (Exclude from Totals)
                </Button>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* CLUSTER SIDE DRAWER */}
      <Drawer
        open={Boolean(drawerClusterId)}
        onClose={() => setDrawerClusterId(null)}
        title={drawerDetail?.cluster.name ?? 'Loading cluster...'}
        subtitle={
          drawerDetail
            ? `${drawerDetail.cluster.emailCount}/${drawerDetail.cluster.sizeLimit} emails · ${drawerDetail.cluster.activeEmds} active EMDs`
            : ''
        }
      >
        {drawerLoading || !drawerDetail ? (
          <div className="py-16 text-center text-xs text-slate-400">
            <Loader2 className="inline h-5 w-5 animate-spin mr-2 text-fuchsia-500" />
            Loading cluster details...
          </div>
        ) : (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <PoolBadge pool={drawerDetail.cluster.pool} />
              <div className="flex gap-2">
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    const id = drawerDetail.cluster.id;
                    setDrawerClusterId(null);
                    onNavigate('clusters', { openClusterId: id });
                  }}
                >
                  Open Full View
                </Button>
                {canEdit && canPostToChannel(drawerDetail.cluster.pool) && (
                  <Button
                    size="xs"
                    className="bg-emerald-600 text-white hover:bg-emerald-500"
                    onClick={() => handleMarkAllForCluster(drawerDetail.cluster)}
                  >
                    <Check className="h-3.5 w-3.5" /> Mark ALL Today&apos;s Posts Sent
                  </Button>
                )}
              </div>
            </div>

            <div>
              <h3 className="text-xs font-extrabold uppercase text-slate-500 mb-2 flex items-center gap-1.5">
                <Mail className="h-3.5 w-3.5 text-fuchsia-500" /> Recipients ({drawerDetail.recipients.length})
              </h3>
              <div className="max-h-52 overflow-y-auto rounded-xl border border-slate-200 divide-y divide-slate-100 dark:border-slate-800 dark:divide-slate-800">
                {drawerDetail.recipients.slice(0, 50).map((r) => (
                  <div key={r.contactId} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <p className="font-mono font-semibold truncate">{r.email}</p>
                      <p className="text-[11px] text-slate-500 truncate">{r.agentName}</p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <ListBadge list={r.list} />
                      <FinalStatusBadge status={r.finalStatus} />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h3 className="text-xs font-extrabold uppercase text-slate-500 mb-2 flex items-center gap-1.5">
                <FileText className="h-3.5 w-3.5 text-sky-500" /> Cluster EMDs ({drawerDetail.emds.length})
              </h3>
              <div className="max-h-44 overflow-y-auto space-y-1.5">
                {drawerDetail.emds.slice(0, 25).map((e) => (
                  <div key={e.id} className="flex items-center justify-between rounded-xl border border-slate-200/80 px-3 py-2 text-xs dark:border-slate-800">
                    <span className="font-mono font-bold truncate">
                      {e.number} · <span className="font-sans font-normal">{e.agentName}</span>
                    </span>
                    <Badge variant={e.status === 'Used' ? 'emerald' : e.flag === 'Expired' ? 'rose' : 'sky'}>
                      {e.status}
                    </Badge>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}

function BigKpiTile({
  label,
  value,
  sub,
  accent,
  valueClass,
  onClick,
}: {
  label: string;
  value: string;
  sub: string;
  accent: string;
  valueClass?: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'rounded-2xl border border-slate-200/80 border-t-4 bg-white px-3.5 py-2.5 text-left shadow-xs transition-all hover:-translate-y-0.5 hover:border-fuchsia-300 hover:shadow-md dark:border-slate-800 dark:bg-slate-900 cursor-pointer',
        accent
      )}
    >
      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 truncate">
        {label}
      </p>
      <p
        className={cn(
          'mt-0.5 text-xl font-black tracking-tight text-slate-900 dark:text-white',
          valueClass
        )}
      >
        {value}
      </p>
      <p className="text-[10px] text-slate-500 truncate">{sub}</p>
    </button>
  );
}

function ProgressRing({ pct }: { pct: number }) {
  const r = 18;
  const circ = 2 * Math.PI * r;
  const offset = circ - (Math.min(100, Math.max(0, pct)) / 100) * circ;
  return (
    <div className="relative flex h-11 w-11 shrink-0 items-center justify-center">
      <svg className="h-11 w-11 -rotate-90" viewBox="0 0 44 44">
        <circle cx="22" cy="22" r={r} fill="none" stroke="currentColor" strokeWidth="4.5" className="text-slate-100 dark:text-slate-800" />
        <circle
          cx="22"
          cy="22"
          r={r}
          fill="none"
          stroke={pct >= 100 ? '#10b981' : '#c026d3'}
          strokeWidth="4.5"
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          className="transition-all duration-500"
        />
      </svg>
      <span className="absolute text-[9px] font-black text-slate-800 dark:text-slate-100">{pct}%</span>
    </div>
  );
}

function MultiPostClusterTile({
  cluster,
  sentPosts,
  totalPosts,
  onClick,
}: {
  cluster: ClusterStat;
  sentPosts: number;
  totalPosts: number;
  onClick: () => void;
}) {
  const isComplete = totalPosts > 0 && sentPosts >= totalPosts;
  const isPartial = totalPosts > 0 && sentPosts > 0 && sentPosts < totalPosts;
  const pct = totalPosts > 0 ? Math.round((sentPosts / totalPosts) * 100) : 0;

  return (
    <button
      onClick={onClick}
      className={cn(
        'flex flex-col justify-between rounded-xl border-2 p-2 text-left transition-all hover:-translate-y-0.5 hover:shadow-md cursor-pointer',
        isComplete
          ? 'border-emerald-400 bg-emerald-50/80 dark:border-emerald-700 dark:bg-emerald-950/35'
          : isPartial
            ? 'border-amber-400 bg-amber-50/85 dark:border-amber-600 dark:bg-amber-950/35'
            : 'border-rose-300/80 bg-rose-50/65 dark:border-rose-800 dark:bg-rose-950/25'
      )}
    >
      <div className="flex items-center justify-between gap-1">
        <span className="text-[11px] font-black text-slate-900 dark:text-white truncate">
          {cluster.name}
        </span>
        <span className="text-[9px] font-bold text-slate-500">{cluster.emailCount}</span>
      </div>

      <p
        className={cn(
          'mt-1 text-[10px] font-extrabold',
          isComplete
            ? 'text-emerald-700 dark:text-emerald-300'
            : isPartial
              ? 'text-amber-700 dark:text-amber-300'
              : 'text-rose-700 dark:text-rose-300'
        )}
      >
        {totalPosts > 0 ? `${sentPosts} of ${totalPosts} sent` : 'No posts'}
      </p>

      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-white/80 dark:bg-slate-800">
        <div
          className={cn(
            'h-full rounded-full transition-all duration-300',
            isComplete ? 'bg-emerald-500' : isPartial ? 'bg-amber-500' : 'bg-rose-400'
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
    </button>
  );
}
