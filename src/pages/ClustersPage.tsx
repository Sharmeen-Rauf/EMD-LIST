import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Copy,
  Download,
  Edit3,
  History,
  Layers,
  Loader2,
  Mail,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Users,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import {
  applyPoolRebuildPlanToDb,
  autoPlaceUnassignedInPool,
  bulkMoveContactsToCluster,
  computePoolRebuildPlanFromDb,
  createManualCluster,
  deleteClusterAdmin,
  fetchClusterChangeHistory,
  fetchClusterDetail,
  listClusterStats,
  moveContactToCluster,
  updateClusterMeta,
  type ClusterDetailData,
} from '@/repositories/clustersRepo';
import { saveAppSettings } from '@/repositories/settingsRepo';
import {
  getPoolForList,
  LIST_LABELS,
  POOL_LABELS,
  POOL_SHORT_LABELS,
  type AgentList,
  type AppSettings,
  type ClusterChangeHistoryEntry,
  type ClusterRecipientRow,
  type ClusterStat,
  type ClusterStrategy,
  type DrilldownFilter,
  type ListFilter,
  type PoolFilter,
  type RecipientPool,
  type UserProfile,
} from '@/types/crm';
import {
  Badge,
  Button,
  Card,
  FinalStatusBadge,
  Input,
  ListBadge,
  Modal,
  PoolBadge,
  Select,
} from '@/components/ui/primitives';
import {
  computeLivePoolClusterSizing,
  suggestNextClusterName,
  type PoolClusterPlanPreview,
} from '@/utils/clusterEngine';
import { formatDate, formatDateTime } from '@/utils/date';
import { exportClusterExcel } from '@/utils/excelUtils';
import { cn } from '@/utils/cn';

interface ClustersPageProps {
  settings: AppSettings;
  profiles: UserProfile[];
  listFilter: ListFilter;
  drilldown?: DrilldownFilter;
  onConsumeDrilldown: () => void;
  onOpenAgent: (agentId: string) => void;
  onGlobalRefresh: () => void;
}

export function ClustersPage({
  settings,
  profiles,
  listFilter,
  drilldown,
  onConsumeDrilldown,
  onOpenAgent,
  onGlobalRefresh,
}: ClustersPageProps) {
  const { canEdit, canAdmin } = useAuth();
  const { toast, confirm } = useToast();

  const [poolFilter, setPoolFilter] = useState<PoolFilter>(
    listFilter === 'ALL' ? 'ALL' : getPoolForList(listFilter)
  );
  const [clusters, setClusters] = useState<ClusterStat[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [selectedClusterId, setSelectedClusterId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ClusterDetailData | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Explicit Rebuild Clusters Modal (preserves running system unless confirmed!)
  const [showRebuildModal, setShowRebuildModal] = useState(false);
  const [rebuildPool, setRebuildPool] = useState<RecipientPool>('PASSENGER');
  const [strategy, setStrategy] = useState<ClusterStrategy>('fixed');
  const [targetSize, setTargetSize] = useState<number>(settings.clusterSizeByPool.PASSENGER || 165);
  const [namingPattern, setNamingPattern] = useState<string>(settings.namingPatternByPool.PASSENGER);
  const [includeDoubtful, setIncludeDoubtful] = useState(false);
  const [previewPlan, setPreviewPlan] = useState<PoolClusterPlanPreview | null>(null);
  const [computingPreview, setComputingPreview] = useState(false);
  const [applyingPlan, setApplyingPlan] = useState(false);

  // Full-pool warning banner when auto-placing unassigned emails
  const [fullPoolAlert, setFullPoolAlert] = useState<{
    pool: RecipientPool;
    remaining: number;
    suggestedNextName: string;
  } | null>(null);
  const [placingUnassigned, setPlacingUnassigned] = useState(false);

  // Cluster Change History Modal
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [historyRows, setHistoryRows] = useState<ClusterChangeHistoryEntry[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Manual cluster modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newCluster, setNewCluster] = useState({
    name: '',
    pool: 'PASSENGER' as RecipientPool,
    city: 'Multi-City',
    sizeLimit: 165,
    whatsappRef: '',
    ownerId: '',
  });

  // Detail states (email-level recipients + Type filter!)
  const [recipientSearch, setRecipientSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'ALL' | AgentList>('ALL');
  const [selectedContactIds, setSelectedContactIds] = useState<Set<string>>(new Set());
  const [bulkMoveTarget, setBulkMoveTarget] = useState('');
  const [editingMeta, setEditingMeta] = useState(false);
  const [editMeta, setEditMeta] = useState({
    name: '',
    city: '',
    sizeLimit: 165,
    whatsappRef: '',
    ownerId: '',
  });

  useEffect(() => {
    setPoolFilter(listFilter === 'ALL' ? 'ALL' : getPoolForList(listFilter));
  }, [listFilter]);

  const loadClusters = useCallback(async () => {
    setLoading(true);
    try {
      const list = await listClusterStats('ALL');
      setClusters(list);
    } catch (err) {
      toast({
        title: 'Failed to load clusters',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    loadClusters();
  }, [loadClusters]);

  const loadDetail = useCallback(
    async (cid: string) => {
      setDetailLoading(true);
      try {
        const res = await fetchClusterDetail(cid, settings.expiryWarnDays);
        setDetail(res);
      } catch (err) {
        toast({
          title: 'Failed to load cluster details',
          description: err instanceof Error ? err.message : 'Error',
          variant: 'error',
        });
      } finally {
        setDetailLoading(false);
      }
    },
    [settings.expiryWarnDays, toast]
  );

  useEffect(() => {
    if (selectedClusterId) {
      setTypeFilter('ALL');
      setSelectedContactIds(new Set());
      loadDetail(selectedClusterId);
    } else {
      setDetail(null);
    }
  }, [selectedClusterId, loadDetail]);

  useEffect(() => {
    if (!drilldown) return;
    if (drilldown.pool) setPoolFilter(drilldown.pool);
    if (drilldown.openClusterId) setSelectedClusterId(drilldown.openClusterId);
    onConsumeDrilldown();
  }, [drilldown, onConsumeDrilldown]);

  const openRebuildModal = (pool: RecipientPool) => {
    setRebuildPool(pool);
    setTargetSize(settings.clusterSizeByPool[pool] || (pool === 'CARGO' ? 145 : 165));
    setNamingPattern(settings.namingPatternByPool[pool]);
    setPreviewPlan(null);
    setShowRebuildModal(true);
  };

  const handleComputePreview = async () => {
    setComputingPreview(true);
    try {
      const plan = await computePoolRebuildPlanFromDb({
        pool: rebuildPool,
        strategy,
        targetSize,
        namingPattern,
        includeDoubtful,
        staffNames: profiles.map((p) => p.fullName),
      });
      setPreviewPlan(plan);
    } catch (err) {
      toast({
        title: 'Preview calculation failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setComputingPreview(false);
    }
  };

  const handleApplyRebuild = async () => {
    if (!previewPlan) return;
    setApplyingPlan(true);
    try {
      const staffIds = profiles.filter((p) => p.role !== 'boss').map((p) => p.id);
      const count = await applyPoolRebuildPlanToDb(previewPlan, staffIds);
      if (canAdmin) {
        await saveAppSettings({
          clusterSizeByPool: { ...settings.clusterSizeByPool, [rebuildPool]: targetSize },
          namingPatternByPool: { ...settings.namingPatternByPool, [rebuildPool]: namingPattern },
        });
      }
      setShowRebuildModal(false);
      setPreviewPlan(null);
      loadClusters();
      onGlobalRefresh();
      toast({
        title: `Rebuilt ${count} ${POOL_SHORT_LABELS[rebuildPool]} clusters`,
        description: `${previewPlan.totalEmails.toLocaleString()} emails assigned · Every move recorded in Cluster Change History.`,
        variant: 'success',
      });
    } catch (err) {
      toast({
        title: 'Rebuild failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setApplyingPlan(false);
    }
  };

  const handleAutoPlaceUnassigned = async (pool: RecipientPool) => {
    setPlacingUnassigned(true);
    try {
      const res = await autoPlaceUnassignedInPool(pool, settings.namingPatternByPool[pool]);
      loadClusters();
      onGlobalRefresh();
      if (res.allFull && res.remainingUnassigned > 0) {
        setFullPoolAlert({
          pool,
          remaining: res.remainingUnassigned,
          suggestedNextName: res.suggestedNextName,
        });
        toast({
          title: `Placed ${res.placedCount} emails — All ${POOL_SHORT_LABELS[pool]} clusters are now FULL`,
          description: `${res.remainingUnassigned} emails still need a new cluster (${res.suggestedNextName}).`,
          variant: 'warning',
        });
      } else {
        setFullPoolAlert(null);
        toast({
          title:
            res.placedCount > 0
              ? `Auto-placed ${res.placedCount} new emails into open ${POOL_SHORT_LABELS[pool]} clusters`
              : `No unassigned active emails in ${POOL_SHORT_LABELS[pool]} pool`,
          variant: 'success',
        });
      }
    } catch (err) {
      toast({
        title: 'Auto-place failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setPlacingUnassigned(false);
    }
  };

  const handleQuickCreateNextCluster = async (pool: RecipientPool, suggestedName: string) => {
    try {
      await createManualCluster({
        name: suggestedName,
        pool,
        city: 'Multi-City',
        sizeLimit: settings.clusterSizeByPool[pool] || (pool === 'CARGO' ? 145 : 165),
      });
      toast({ title: `Created ${suggestedName} (${POOL_SHORT_LABELS[pool]} Pool)`, variant: 'success' });
      await handleAutoPlaceUnassigned(pool);
    } catch (err) {
      toast({
        title: 'Could not create cluster',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleOpenHistory = async () => {
    setShowHistoryModal(true);
    setLoadingHistory(true);
    try {
      const rows = await fetchClusterChangeHistory(poolFilter, 80);
      setHistoryRows(rows);
    } catch (err) {
      toast({
        title: 'Failed to load cluster history',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setLoadingHistory(false);
    }
  };

  const handleCreateManual = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await createManualCluster({
        name: newCluster.name,
        pool: newCluster.pool,
        city: newCluster.city,
        sizeLimit: newCluster.sizeLimit,
        whatsappRef: newCluster.whatsappRef,
        ownerId: newCluster.ownerId || null,
      });
      setShowCreateModal(false);
      setNewCluster({
        name: '',
        pool: 'PASSENGER',
        city: 'Multi-City',
        sizeLimit: settings.clusterSizeByPool.PASSENGER || 165,
        whatsappRef: '',
        ownerId: '',
      });
      loadClusters();
      onGlobalRefresh();
      toast({ title: 'Cluster created', variant: 'success' });
    } catch (err) {
      toast({
        title: 'Create cluster failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const visibleClusters = useMemo(() => {
    const q = search.trim().toLowerCase();
    return clusters
      .filter((c) => poolFilter === 'ALL' || c.pool === poolFilter)
      .filter(
        (c) =>
          !q ||
          c.name.toLowerCase().includes(q) ||
          c.city.toLowerCase().includes(q) ||
          c.ownerName.toLowerCase().includes(q)
      );
  }, [clusters, poolFilter, search]);

  const paxClusters = useMemo(() => clusters.filter((c) => c.pool === 'PASSENGER'), [clusters]);
  const cgoClusters = useMemo(() => clusters.filter((c) => c.pool === 'CARGO'), [clusters]);
  const paxTotalEmails = useMemo(() => paxClusters.reduce((s, c) => s + c.emailCount, 0), [paxClusters]);
  const cgoTotalEmails = useMemo(() => cgoClusters.reduce((s, c) => s + c.emailCount, 0), [cgoClusters]);

  // ==================== CLUSTER DETAIL VIEW (EMAIL RECIPIENTS + TYPE TAG) ====================
  if (selectedClusterId && detail) {
    const { cluster, recipients, emds, deliveries } = detail;
    const samePoolClusters = clusters.filter(
      (c) => c.pool === cluster.pool && c.id !== cluster.id
    );

    const filteredRecipients = recipients.filter((r) => {
      if (typeFilter !== 'ALL' && r.list !== typeFilter) return false;
      const q = recipientSearch.trim().toLowerCase();
      if (!q) return true;
      return (
        r.email.toLowerCase().includes(q) ||
        r.agentName.toLowerCase().includes(q) ||
        r.agentCode.toLowerCase().includes(q) ||
        r.city.toLowerCase().includes(q)
      );
    });

    const copyBccEmails = async () => {
      const deliverable = filteredRecipients
        .filter((r) => r.finalStatus === 'Active' && r.email)
        .map((r) => r.email);
      await navigator.clipboard.writeText(deliverable.join('; '));
      toast({ title: `Copied ${deliverable.length} BCC emails for ${cluster.name}`, variant: 'success' });
    };

    const moveSingle = async (r: ClusterRecipientRow, targetCid: string) => {
      try {
        await moveContactToCluster(r.contactId, targetCid || null);
        loadDetail(cluster.id);
        loadClusters();
        onGlobalRefresh();
        toast({ title: `Moved ${r.email} (logged in Cluster History)`, variant: 'success' });
      } catch (err) {
        toast({
          title: 'Move failed',
          description: err instanceof Error ? err.message : 'Same pool only (PAX↔PAX, CGO↔CGO)',
          variant: 'error',
        });
      }
    };

    const bulkMove = async () => {
      if (selectedContactIds.size === 0 || !bulkMoveTarget) return;
      const cid = bulkMoveTarget === '__unassign__' ? null : bulkMoveTarget;
      try {
        await bulkMoveContactsToCluster(Array.from(selectedContactIds), cid);
        setSelectedContactIds(new Set());
        setBulkMoveTarget('');
        loadDetail(cluster.id);
        loadClusters();
        onGlobalRefresh();
        toast({ title: 'Moved selected email recipients', variant: 'success' });
      } catch (err) {
        toast({
          title: 'Bulk move failed',
          description: err instanceof Error ? err.message : 'Error',
          variant: 'error',
        });
      }
    };

    const handleDeleteCluster = async () => {
      const ok = await confirm({
        title: `Delete cluster ${cluster.name}?`,
        message: 'Email recipients inside this cluster will become unassigned. This cannot be undone.',
        confirmLabel: 'Delete Cluster',
        destructive: true,
      });
      if (!ok) return;
      try {
        await deleteClusterAdmin(cluster.id);
        setSelectedClusterId(null);
        loadClusters();
        onGlobalRefresh();
        toast({ title: `Deleted ${cluster.name}`, variant: 'info' });
      } catch (err) {
        toast({
          title: 'Delete failed',
          description: err instanceof Error ? err.message : 'Admin role required',
          variant: 'error',
        });
      }
    };

    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Button variant="outline" size="sm" onClick={() => setSelectedClusterId(null)}>
              <ArrowLeft className="h-4 w-4" /> All Clusters
            </Button>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-extrabold text-slate-900 dark:text-white">
                  {cluster.name}
                </h1>
                <PoolBadge pool={cluster.pool} />
                <Badge variant={cluster.isFull ? 'amber' : 'sky'}>
                  {cluster.emailCount} / {cluster.sizeLimit} emails
                  {cluster.isFull ? ' (FULL)' : ` · ${cluster.freeSlots} free`}
                </Badge>
                <Badge variant={cluster.todayStatus === 'Sent' ? 'emerald' : 'amber'}>
                  {cluster.todayStatus}
                </Badge>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                {cluster.pool === 'PASSENGER'
                  ? `${cluster.iataCount} IATA + ${cluster.nonIataCount} Non-IATA emails`
                  : `${cluster.cargoCount} Cargo emails across ${cluster.agentCount} companies`}{' '}
                · Owner: {cluster.ownerName}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canEdit && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setEditMeta({
                    name: cluster.name,
                    city: cluster.city,
                    sizeLimit: cluster.sizeLimit,
                    whatsappRef: cluster.whatsappRef,
                    ownerId: cluster.ownerId ?? '',
                  });
                  setEditingMeta(true);
                }}
              >
                <Edit3 className="h-3.5 w-3.5" /> Edit
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={copyBccEmails}>
              <Copy className="h-3.5 w-3.5" /> Copy BCC Emails
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={() =>
                exportClusterExcel({
                  cluster,
                  recipients: filteredRecipients,
                  emds,
                  deliveries,
                })
              }
            >
              <Download className="h-3.5 w-3.5" /> Export Excel (with Type)
            </Button>
            {canAdmin && (
              <Button size="sm" variant="danger" onClick={handleDeleteCluster}>
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        </div>

        {/* Email Recipients Table (with Type tag filter for IATA / Non-IATA!) */}
        <Card className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold">
                Email Recipients ({filteredRecipients.length})
              </h2>
              {cluster.pool === 'PASSENGER' && (
                <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-800">
                  {(['ALL', 'IATA', 'NON_IATA'] as const).map((t) => (
                    <button
                      key={t}
                      onClick={() => setTypeFilter(t)}
                      className={cn(
                        'rounded-md px-2.5 py-1 text-[11px] font-semibold cursor-pointer',
                        typeFilter === t
                          ? 'bg-[#0b1b3a] text-white dark:bg-sky-600'
                          : 'text-slate-600 dark:text-slate-300'
                      )}
                    >
                      {t === 'ALL'
                        ? `All (${recipients.length})`
                        : `${LIST_LABELS[t]} (${recipients.filter((r) => r.list === t).length})`}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {canEdit && selectedContactIds.size > 0 && (
                <div className="flex items-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-1 dark:border-sky-800 dark:bg-sky-950/50">
                  <span className="text-xs font-semibold text-sky-700">
                    {selectedContactIds.size} selected
                  </span>
                  <Select
                    value={bulkMoveTarget}
                    onChange={(e) => setBulkMoveTarget(e.target.value)}
                    className="py-1 text-xs"
                  >
                    <option value="">Move in {POOL_SHORT_LABELS[cluster.pool]} pool...</option>
                    <option value="__unassign__">Unassign</option>
                    {samePoolClusters.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.emailCount}/{c.sizeLimit})
                      </option>
                    ))}
                  </Select>
                  <Button size="xs" onClick={bulkMove} disabled={!bulkMoveTarget}>
                    Move
                  </Button>
                </div>
              )}
              <Input
                value={recipientSearch}
                onChange={(e) => setRecipientSearch(e.target.value)}
                placeholder="Search email, agency, city..."
                className="w-56 py-1.5 text-xs"
              />
            </div>
          </div>

          <div className="max-h-[420px] overflow-auto rounded-xl border border-slate-200/80 dark:border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-800">
                <tr>
                  {canEdit && <th className="w-9 px-3 py-2.5"></th>}
                  <th className="px-3 py-2.5">Email (Recipient Unit)</th>
                  <th className="px-3 py-2.5">Type</th>
                  <th className="px-3 py-2.5">Agent / Company</th>
                  <th className="px-3 py-2.5">City</th>
                  <th className="px-3 py-2.5">Status</th>
                  {canEdit && <th className="px-3 py-2.5 text-right">Move (Same Pool)</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredRecipients.map((r) => (
                  <tr key={r.contactId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    {canEdit && (
                      <td className="px-3 py-2">
                        <input
                          type="checkbox"
                          checked={selectedContactIds.has(r.contactId)}
                          onChange={(e) => {
                            const next = new Set(selectedContactIds);
                            if (e.target.checked) next.add(r.contactId);
                            else next.delete(r.contactId);
                            setSelectedContactIds(next);
                          }}
                        />
                      </td>
                    )}
                    <td className="px-3 py-2 font-mono text-[11px] font-semibold text-slate-900 dark:text-slate-100">
                      {r.email || '—'}
                    </td>
                    <td className="px-3 py-2">
                      <ListBadge list={r.list} />
                    </td>
                    <td className="px-3 py-2 font-semibold">
                      <button
                        onClick={() => onOpenAgent(r.agentId)}
                        className="hover:text-sky-600 hover:underline text-left cursor-pointer"
                      >
                        {r.agentName}
                      </button>
                      <span className="ml-1.5 font-mono text-[10px] text-slate-400">
                        {r.agentCode}
                      </span>
                    </td>
                    <td className="px-3 py-2">{r.city}</td>
                    <td className="px-3 py-2">
                      <FinalStatusBadge status={r.finalStatus} />
                    </td>
                    {canEdit && (
                      <td className="px-3 py-2 text-right">
                        <select
                          value={cluster.id}
                          onChange={(e) => moveSingle(r, e.target.value)}
                          className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-900"
                        >
                          <option value={cluster.id}>{cluster.name}</option>
                          <option value="">Unassign</option>
                          {samePoolClusters.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name} ({c.emailCount}/{c.sizeLimit})
                            </option>
                          ))}
                        </select>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <Card className="p-5">
          <h2 className="text-sm font-bold mb-3">Cluster Post History ({deliveries.length})</h2>
          {deliveries.length === 0 ? (
            <p className="text-xs text-slate-400">No posts delivered yet.</p>
          ) : (
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {deliveries.map((d) => (
                <div
                  key={d.id}
                  className="flex items-start justify-between gap-3 rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs dark:bg-slate-800/40"
                >
                  <div>
                    <p className="font-semibold">
                      {formatDate(d.date)} {d.sentAt ? `· ${formatDateTime(d.sentAt).slice(-5)}` : ''} ·{' '}
                      {d.sentBy ?? '—'}
                    </p>
                    <p className="mt-0.5 line-clamp-1 text-slate-500">{d.text}</p>
                  </div>
                  <Badge variant={d.status === 'Sent' ? 'emerald' : 'amber'}>{d.status}</Badge>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Modal open={editingMeta} onClose={() => setEditingMeta(false)} title="Edit Cluster">
          <div className="space-y-3.5">
            <div>
              <label className="text-xs font-semibold">Cluster Name</label>
              <Input
                className="mt-1"
                value={editMeta.name}
                onChange={(e) => setEditMeta((p) => ({ ...p, name: e.target.value }))}
              />
            </div>
            <div>
              <label className="text-xs font-semibold">Email Size Limit</label>
              <Input
                type="number"
                min={5}
                max={500}
                className="mt-1"
                value={editMeta.sizeLimit}
                onChange={(e) => setEditMeta((p) => ({ ...p, sizeLimit: Number(e.target.value) }))}
              />
            </div>
            <div>
              <label className="text-xs font-semibold">BCC / WhatsApp Ref</label>
              <Input
                className="mt-1"
                value={editMeta.whatsappRef}
                onChange={(e) => setEditMeta((p) => ({ ...p, whatsappRef: e.target.value }))}
              />
            </div>
            <div>
              <label className="text-xs font-semibold">Owner</label>
              <Select
                className="mt-1 w-full"
                value={editMeta.ownerId}
                onChange={(e) => setEditMeta((p) => ({ ...p, ownerId: e.target.value }))}
              >
                <option value="">Unassigned</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.fullName}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setEditingMeta(false)}>
                Cancel
              </Button>
              <Button
                onClick={async () => {
                  await updateClusterMeta(cluster.id, {
                    name: editMeta.name,
                    city: editMeta.city,
                    sizeLimit: editMeta.sizeLimit,
                    whatsappRef: editMeta.whatsappRef,
                    ownerId: editMeta.ownerId || null,
                  });
                  setEditingMeta(false);
                  loadDetail(cluster.id);
                  loadClusters();
                  toast({ title: 'Cluster updated', variant: 'success' });
                }}
              >
                Save
              </Button>
            </div>
          </div>
        </Modal>
      </div>
    );
  }

  // ==================== MAIN CLUSTERS OVERVIEW ====================
  const liveRebuildSizing = computeLivePoolClusterSizing(
    rebuildPool === 'CARGO' ? cgoTotalEmails : paxTotalEmails,
    targetSize
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">
            Recipient Pool Clusters
          </h1>
          <p className="text-xs text-slate-500">
            Running clusters are preserved verbatim · Passenger Pool (PAX-01.., limit {settings.clusterSizeByPool.PASSENGER}) &amp; Cargo Pool (CGO-01.., limit {settings.clusterSizeByPool.CARGO}).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={handleOpenHistory}>
            <History className="h-3.5 w-3.5" /> Change History
          </Button>
          {canEdit && (
            <>
              <Button
                size="sm"
                variant="outline"
                onClick={() => openRebuildModal(poolFilter === 'CARGO' ? 'CARGO' : 'PASSENGER')}
              >
                <RefreshCw className="h-3.5 w-3.5" /> Rebuild Clusters...
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  const defaultPool: RecipientPool = poolFilter === 'CARGO' ? 'CARGO' : 'PASSENGER';
                  setNewCluster({
                    name: suggestNextClusterName(
                      clusters,
                      defaultPool,
                      settings.namingPatternByPool[defaultPool]
                    ),
                    pool: defaultPool,
                    city: 'Multi-City',
                    sizeLimit: settings.clusterSizeByPool[defaultPool],
                    whatsappRef: '',
                    ownerId: '',
                  });
                  setShowCreateModal(true);
                }}
              >
                <Plus className="h-3.5 w-3.5" /> New Cluster
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Pool Summary Cards + Auto-Place New Emails */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card className="p-4 flex flex-wrap items-center justify-between gap-3 border-l-4 border-l-sky-500">
          <div>
            <div className="flex items-center gap-2">
              <PoolBadge pool="PASSENGER" />
              <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                {paxClusters.length} clusters (IATA + Non-IATA combined)
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {computeLivePoolClusterSizing(paxTotalEmails, settings.clusterSizeByPool.PASSENGER).summaryLine}
            </p>
          </div>
          {canEdit && (
            <Button
              size="xs"
              variant="outline"
              disabled={placingUnassigned}
              onClick={() => handleAutoPlaceUnassigned('PASSENGER')}
            >
              <Sparkles className="h-3.5 w-3.5 text-sky-500" /> Auto-Place New Emails
            </Button>
          )}
        </Card>

        <Card className="p-4 flex flex-wrap items-center justify-between gap-3 border-l-4 border-l-emerald-500">
          <div>
            <div className="flex items-center gap-2">
              <PoolBadge pool="CARGO" />
              <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                {cgoClusters.length} clusters (Cargo only)
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {computeLivePoolClusterSizing(cgoTotalEmails, settings.clusterSizeByPool.CARGO).summaryLine}
            </p>
          </div>
          {canEdit && (
            <Button
              size="xs"
              variant="outline"
              disabled={placingUnassigned}
              onClick={() => handleAutoPlaceUnassigned('CARGO')}
            >
              <Sparkles className="h-3.5 w-3.5 text-emerald-500" /> Auto-Place New Emails
            </Button>
          )}
        </Card>
      </div>

      {/* Full-Pool Warning Banner (offers 1-click PAX-19 / CGO-05 creation!) */}
      {fullPoolAlert && canEdit && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-amber-300 bg-amber-50 p-4 dark:border-amber-700 dark:bg-amber-950/30">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-extrabold text-amber-950 dark:text-amber-200">
                All {POOL_SHORT_LABELS[fullPoolAlert.pool]} clusters are at capacity!
              </p>
              <p className="text-xs text-amber-900/80 dark:text-amber-300">
                {fullPoolAlert.remaining} new email recipient(s) remain unassigned because AeroDesk never exceeds the cluster size limit. Create{' '}
                <strong>{fullPoolAlert.suggestedNextName}</strong> to hold them.
              </p>
            </div>
          </div>
          <Button
            size="sm"
            variant="primary"
            onClick={() =>
              handleQuickCreateNextCluster(fullPoolAlert.pool, fullPoolAlert.suggestedNextName)
            }
          >
            <Plus className="h-3.5 w-3.5" /> Create {fullPoolAlert.suggestedNextName} &amp; Assign
          </Button>
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 dark:border-slate-700 dark:bg-slate-900">
            {(['ALL', 'PASSENGER', 'CARGO'] as PoolFilter[]).map((p) => (
              <button
                key={p}
                onClick={() => setPoolFilter(p)}
                className={cn(
                  'rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer',
                  poolFilter === p
                    ? 'bg-[#0b1b3a] text-white dark:bg-sky-600'
                    : 'text-slate-600 dark:text-slate-300'
                )}
              >
                {p === 'ALL'
                  ? `All Pools (${clusters.length})`
                  : p === 'PASSENGER'
                    ? `Passenger (${paxClusters.length})`
                    : `Cargo (${cgoClusters.length})`}
              </button>
            ))}
          </div>
          {(loading || detailLoading) && <Loader2 className="h-4 w-4 animate-spin text-sky-500" />}
        </div>

        <div className="relative w-72">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search PAX-01, CGO-01, owner..."
            className="pl-9 py-1.5 text-xs"
          />
        </div>
      </div>

      {/* Clusters Grid */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {visibleClusters.map((c) => {
          const fillPct = c.sizeLimit > 0 ? Math.min(100, Math.round((c.emailCount / c.sizeLimit) * 100)) : 0;
          return (
            <Card
              key={c.id}
              onClick={() => setSelectedClusterId(c.id)}
              className="group cursor-pointer p-4 transition-all hover:-translate-y-0.5 hover:border-sky-300 hover:shadow-md dark:hover:border-sky-700"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-extrabold text-slate-900 group-hover:text-sky-600 dark:text-white">
                    {c.name}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {c.pool === 'PASSENGER'
                      ? `${c.iataCount} IATA · ${c.nonIataCount} Non-IATA`
                      : `${c.agentCount} Cargo companies`}
                  </p>
                </div>
                <PoolBadge pool={c.pool} />
              </div>

              <div className="mt-3">
                <div className="flex items-center justify-between text-[11px] mb-1">
                  <span className="font-bold text-slate-700 dark:text-slate-200">
                    {c.emailCount} / {c.sizeLimit} emails
                  </span>
                  <span
                    className={cn(
                      'font-semibold',
                      c.isFull ? 'text-amber-600' : 'text-emerald-600'
                    )}
                  >
                    {c.isFull ? 'FULL' : `${c.freeSlots} free`}
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <div
                    className={cn(
                      'h-full rounded-full',
                      c.isFull ? 'bg-amber-500' : c.pool === 'CARGO' ? 'bg-emerald-500' : 'bg-sky-500'
                    )}
                    style={{ width: `${fillPct}%` }}
                  />
                </div>
              </div>

              <div className="mt-3 flex items-center justify-between text-[11px] text-slate-500">
                <span className="truncate">{c.activeEmds} Active EMDs</span>
                <Badge variant={c.todayStatus === 'Sent' ? 'emerald' : 'amber'}>
                  {c.todayStatus}
                </Badge>
              </div>
            </Card>
          );
        })}
      </div>

      {/* EXPLICIT REBUILD CLUSTERS MODAL (with Before/After Preview & Required Confirmation!) */}
      <Modal
        open={showRebuildModal}
        onClose={() => setShowRebuildModal(false)}
        title="Rebuild Pool Clusters (Preview Required)"
        subtitle="Preserves the other pool completely · Every changed email is logged in Cluster Change History."
        maxWidth="max-w-3xl"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label className="text-xs font-semibold">Recipient Pool</label>
              <Select
                className="mt-1 w-full text-xs"
                value={rebuildPool}
                onChange={(e) => {
                  const p = e.target.value as RecipientPool;
                  setRebuildPool(p);
                  setTargetSize(settings.clusterSizeByPool[p] || (p === 'CARGO' ? 145 : 165));
                  setNamingPattern(settings.namingPatternByPool[p]);
                  setPreviewPlan(null);
                }}
              >
                <option value="PASSENGER">{POOL_LABELS.PASSENGER}</option>
                <option value="CARGO">{POOL_LABELS.CARGO}</option>
              </Select>
            </div>
            <div>
              <label className="text-xs font-semibold">Strategy</label>
              <Select
                className="mt-1 w-full text-xs"
                value={strategy}
                onChange={(e) => {
                  setStrategy(e.target.value as ClusterStrategy);
                  setPreviewPlan(null);
                }}
              >
                <option value="fixed">Fixed Email Size (Recommended)</option>
                <option value="city">Group by City, Then Split</option>
              </Select>
            </div>
            <div>
              <label className="text-xs font-semibold">Emails / Cluster</label>
              <Input
                type="number"
                min={5}
                max={500}
                className="mt-1 text-xs"
                value={targetSize}
                onChange={(e) => {
                  setTargetSize(Math.max(5, Number(e.target.value) || 165));
                  setPreviewPlan(null);
                }}
              />
            </div>
            <div>
              <label className="text-xs font-semibold">Naming Pattern</label>
              <Input
                className="mt-1 font-mono text-xs"
                value={namingPattern}
                onChange={(e) => {
                  setNamingPattern(e.target.value);
                  setPreviewPlan(null);
                }}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-sky-50/80 px-3.5 py-2.5 text-xs dark:bg-sky-950/30">
            <span className="font-bold text-sky-800 dark:text-sky-300">
              Instant Estimate: {liveRebuildSizing.summaryLine}
            </span>
            <label className="inline-flex items-center gap-1.5 text-amber-800 dark:text-amber-300 cursor-pointer">
              <input
                type="checkbox"
                checked={includeDoubtful}
                onChange={(e) => {
                  setIncludeDoubtful(e.target.checked);
                  setPreviewPlan(null);
                }}
              />
              Include Doubtful (Verify)
            </label>
          </div>

          <div className="flex justify-end">
            <Button variant="sky" size="sm" onClick={handleComputePreview} disabled={computingPreview}>
              {computingPreview ? <Loader2 className="h-4 w-4 animate-spin" /> : <Layers className="h-4 w-4" />}
              Generate Before / After Preview
            </Button>
          </div>

          {previewPlan && (
            <div className="space-y-4 border-t border-slate-200 pt-4 dark:border-slate-800">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-center">
                <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800">
                  <p className="text-lg font-extrabold">
                    {previewPlan.diff.previousClusterCount} <ArrowRight className="inline h-3.5 w-3.5" />{' '}
                    {previewPlan.diff.newClusterCount}
                  </p>
                  <p className="text-[10px] uppercase text-slate-500">Clusters (Before → After)</p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800">
                  <p className="text-lg font-extrabold text-sky-600">
                    {previewPlan.totalEmails.toLocaleString()}
                  </p>
                  <p className="text-[10px] uppercase text-slate-500">Total Emails</p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800">
                  <p className="text-lg font-extrabold text-amber-600">
                    {previewPlan.diff.movedCount.toLocaleString()}
                  </p>
                  <p className="text-[10px] uppercase text-slate-500">Emails Moving</p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800">
                  <p className="text-lg font-extrabold text-emerald-600">
                    {previewPlan.minEmails}–{previewPlan.maxEmails}
                  </p>
                  <p className="text-[10px] uppercase text-slate-500">Min–Max / Cluster</p>
                </div>
              </div>

              <div className="max-h-52 overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[10px] uppercase dark:bg-slate-800">
                    <tr>
                      <th className="px-3 py-2">Planned Cluster</th>
                      <th className="px-3 py-2">Emails</th>
                      {previewPlan.pool === 'PASSENGER' ? (
                        <>
                          <th className="px-3 py-2">IATA</th>
                          <th className="px-3 py-2">Non-IATA</th>
                        </>
                      ) : (
                        <th className="px-3 py-2">Companies</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {previewPlan.plannedClusters.map((pc) => (
                      <tr key={pc.cluster.id}>
                        <td className="px-3 py-1.5 font-bold">{pc.cluster.name}</td>
                        <td className="px-3 py-1.5 font-semibold">{pc.emailCount}</td>
                        {previewPlan.pool === 'PASSENGER' ? (
                          <>
                            <td className="px-3 py-1.5 text-blue-600">{pc.iataCount}</td>
                            <td className="px-3 py-1.5 text-orange-600">{pc.nonIataCount}</td>
                          </>
                        ) : (
                          <td className="px-3 py-1.5">{pc.agentIds.length}</td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setPreviewPlan(null)}>
                  Discard Preview
                </Button>
                <Button variant="primary" onClick={handleApplyRebuild} disabled={applyingPlan}>
                  {applyingPlan ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  Confirm &amp; Apply Rebuild ({previewPlan.plannedClusters.length} clusters)
                </Button>
              </div>
            </div>
          )}
        </div>
      </Modal>

      {/* CLUSTER CHANGE HISTORY MODAL */}
      <Modal
        open={showHistoryModal}
        onClose={() => setShowHistoryModal(false)}
        title="Cluster Change History"
        subtitle="Audit trail of every email recipient assignment, manual move, and cluster rebuild."
        maxWidth="max-w-3xl"
      >
        {loadingHistory ? (
          <div className="py-10 text-center text-xs text-slate-400">
            <Loader2 className="inline h-4 w-4 animate-spin mr-2" /> Loading history...
          </div>
        ) : historyRows.length === 0 ? (
          <p className="py-10 text-center text-xs text-slate-400">No cluster changes recorded yet.</p>
        ) : (
          <div className="max-h-96 overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 text-[10px] uppercase dark:bg-slate-800">
                <tr>
                  <th className="px-3 py-2">When</th>
                  <th className="px-3 py-2">Email</th>
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2">Move</th>
                  <th className="px-3 py-2">By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {historyRows.map((h) => (
                  <tr key={h.id}>
                    <td className="px-3 py-2 font-mono text-[10px] text-slate-400 whitespace-nowrap">
                      {formatDateTime(h.changedAt)}
                    </td>
                    <td className="px-3 py-2 font-mono font-semibold">{h.email || '—'}</td>
                    <td className="px-3 py-2">
                      <ListBadge list={h.list} />
                    </td>
                    <td className="px-3 py-2 font-semibold">
                      {h.oldClusterName} → <span className="text-sky-600">{h.newClusterName}</span>
                    </td>
                    <td className="px-3 py-2">{h.changedByName}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Modal>

      {/* NEW MANUAL CLUSTER MODAL */}
      <Modal
        open={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        title="Create New Pool Cluster"
      >
        <form onSubmit={handleCreateManual} className="space-y-3.5">
          <div>
            <label className="text-xs font-semibold">Recipient Pool</label>
            <Select
              className="mt-1 w-full"
              value={newCluster.pool}
              onChange={(e) => {
                const p = e.target.value as RecipientPool;
                setNewCluster((prev) => ({
                  ...prev,
                  pool: p,
                  name: suggestNextClusterName(clusters, p, settings.namingPatternByPool[p]),
                  sizeLimit: settings.clusterSizeByPool[p],
                }));
              }}
            >
              <option value="PASSENGER">{POOL_LABELS.PASSENGER}</option>
              <option value="CARGO">{POOL_LABELS.CARGO}</option>
            </Select>
          </div>
          <div>
            <label className="text-xs font-semibold">Cluster Name *</label>
            <Input
              required
              className="mt-1"
              value={newCluster.name}
              onChange={(e) => setNewCluster((p) => ({ ...p, name: e.target.value }))}
              placeholder="e.g. PAX-19 or CGO-05"
            />
          </div>
          <div>
            <label className="text-xs font-semibold">Email Size Limit</label>
            <Input
              type="number"
              min={5}
              max={500}
              className="mt-1"
              value={newCluster.sizeLimit}
              onChange={(e) => setNewCluster((p) => ({ ...p, sizeLimit: Number(e.target.value) }))}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setShowCreateModal(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary">
              Create Cluster
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
