import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  Building2,
  Download,
  FileText,
  Loader2,
  Mail,
  MapPin,
  Phone,
  Plus,
  Search,
  Send,
  Trash2,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import {
  bulkUpdateAgentsCluster,
  bulkUpdateAgentsFinalStatus,
  createAgentRecord,
  deleteAgentAdmin,
  fetchAgentProfileDetail,
  listAgentsPage,
  listDistinctCities,
  updateAgentFields,
  type AgentProfileDetail,
  type AgentTableRow,
} from '@/repositories/agentsRepo';
import { exportFilteredRowsExcel } from '@/repositories/exportRepo';
import {
  AGENT_LISTS,
  getPoolForList,
  isArchivedStatus,
  LIST_LABELS,
  POOL_SHORT_LABELS,
  type AgentList,
  type ClusterStat,
  type CrossListDuplicate,
  type DrilldownFilter,
  type FinalStatus,
  type ListFilter,
} from '@/types/crm';
import {
  Badge,
  Button,
  Card,
  Drawer,
  FinalStatusBadge,
  Input,
  ListBadge,
  Modal,
  Select,
} from '@/components/ui/primitives';
import { formatDate, formatDateTime } from '@/utils/date';
import { cn } from '@/utils/cn';

type StatusViewFilter = 'Default' | 'Active' | 'Doubtful' | 'Archived' | 'All';
const PAGE_SIZE = 100;

interface AgentsPageProps {
  clusters: ClusterStat[];
  crossListDuplicates: CrossListDuplicate[];
  expiryWarnDays: number;
  listFilter: ListFilter;
  drilldown?: DrilldownFilter;
  onConsumeDrilldown: () => void;
  onChangeList: (list: ListFilter) => void;
  onGlobalRefresh: () => void;
}

export function AgentsPage({
  clusters,
  crossListDuplicates,
  expiryWarnDays,
  listFilter,
  drilldown,
  onConsumeDrilldown,
  onChangeList,
  onGlobalRefresh,
}: AgentsPageProps) {
  const { canEdit, canAdmin } = useAuth();
  const { toast, confirm } = useToast();

  const [rows, setRows] = useState<AgentTableRow[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [cities, setCities] = useState<string[]>([]);

  const [search, setSearch] = useState('');
  const [cityFilter, setCityFilter] = useState('All');
  const [clusterFilter, setClusterFilter] = useState('All');
  const [statusView, setStatusView] = useState<StatusViewFilter>('Default');
  const [unassignedOnly, setUnassignedOnly] = useState(false);
  const [crossListDupOnly, setCrossListDupOnly] = useState(false);
  const [sortBy, setSortBy] = useState<'name' | 'code' | 'city' | 'final_status'>('name');
  const [sortDesc, setSortDesc] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkClusterId, setBulkClusterId] = useState('');

  const [drawerAgentId, setDrawerAgentId] = useState<string | null>(null);
  const [profileDetail, setProfileDetail] = useState<AgentProfileDetail | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  const [showAddModal, setShowAddModal] = useState(false);
  const [newAgent, setNewAgent] = useState({
    name: '',
    code: '',
    list: 'IATA' as AgentList,
    city: 'Karachi',
    contactPerson: '',
    phone: '',
    email: '',
    finalStatus: 'Active' as FinalStatus,
    clusterId: '',
  });

  useEffect(() => {
    if (!drilldown) return;
    if (drilldown.list) onChangeList(drilldown.list);
    if (drilldown.city) setCityFilter(drilldown.city);
    if (drilldown.clusterId) setClusterFilter(drilldown.clusterId);
    if (drilldown.statusView) setStatusView(drilldown.statusView);
    if (drilldown.unassignedOnly) setUnassignedOnly(true);
    if (drilldown.crossListDupOnly) setCrossListDupOnly(true);
    if (drilldown.search) setSearch(drilldown.search);
    if (drilldown.openAgentId) setDrawerAgentId(drilldown.openAgentId);
    setPage(0);
    onConsumeDrilldown();
  }, [drilldown, onConsumeDrilldown, onChangeList]);

  useEffect(() => {
    listDistinctCities(listFilter)
      .then(setCities)
      .catch(() => {});
  }, [listFilter]);

  const dupIds = useMemo(
    () =>
      crossListDupOnly
        ? Array.from(new Set(crossListDuplicates.flatMap((d) => d.agentIds)))
        : undefined,
    [crossListDupOnly, crossListDuplicates]
  );

  const loadPage = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listAgentsPage({
        listFilter,
        statusView,
        city: cityFilter,
        clusterId: clusterFilter,
        unassignedOnly,
        crossListDupAgentIds: dupIds,
        search,
        sortBy,
        sortDesc,
        page,
        pageSize: PAGE_SIZE,
      });
      setRows(res.rows);
      setTotalCount(res.totalCount);
    } catch (err) {
      toast({
        title: 'Failed to load agents',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setLoading(false);
    }
  }, [
    listFilter,
    statusView,
    cityFilter,
    clusterFilter,
    unassignedOnly,
    dupIds,
    search,
    sortBy,
    sortDesc,
    page,
    toast,
  ]);

  useEffect(() => {
    const t = setTimeout(loadPage, 160);
    return () => clearTimeout(t);
  }, [loadPage]);

  useEffect(() => {
    if (!drawerAgentId) {
      setProfileDetail(null);
      return;
    }
    fetchAgentProfileDetail(drawerAgentId, expiryWarnDays)
      .then((res) => {
        setProfileDetail(res);
        setNoteDraft(res?.agent.notes ?? '');
      })
      .catch(() => {});
  }, [drawerAgentId, expiryWarnDays]);

  const columns = useMemo<ColumnDef<AgentTableRow>[]>(
    () => [
      ...(canEdit
        ? [
            {
              id: 'select',
              size: 38,
              header: () => (
                <input
                  type="checkbox"
                  checked={rows.length > 0 && rows.every((r) => selectedIds.has(r.id))}
                  onChange={(e) =>
                    setSelectedIds(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())
                  }
                />
              ),
              cell: ({ row }: { row: { original: AgentTableRow } }) => (
                <input
                  type="checkbox"
                  checked={selectedIds.has(row.original.id)}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    const next = new Set(selectedIds);
                    if (e.target.checked) next.add(row.original.id);
                    else next.delete(row.original.id);
                    setSelectedIds(next);
                  }}
                />
              ),
            } as ColumnDef<AgentTableRow>,
          ]
        : []),
      {
        accessorKey: 'name',
        header: 'Agent / Company',
        size: 230,
        cell: ({ row }) => (
          <span className="font-semibold text-slate-900 dark:text-slate-100">
            {row.original.name}
          </span>
        ),
      },
      {
        accessorKey: 'code',
        header: 'Code',
        size: 130,
        cell: ({ getValue }) => <span className="font-mono text-xs">{String(getValue())}</span>,
      },
      {
        accessorKey: 'list',
        header: 'List',
        size: 100,
        cell: ({ getValue }) => <ListBadge list={getValue() as AgentList} />,
      },
      { accessorKey: 'city', header: 'City', size: 110 },
      {
        accessorKey: 'clusterName',
        header: 'Cluster',
        size: 135,
        cell: ({ getValue }) => <Badge variant="navy">{String(getValue() || 'Unassigned')}</Badge>,
      },
      { accessorKey: 'contactPerson', header: 'Contact Person', size: 135 },
      {
        accessorKey: 'phone',
        header: 'Phone',
        size: 130,
        cell: ({ getValue }) => <span className="font-mono text-[11px]">{String(getValue() || '—')}</span>,
      },
      {
        accessorKey: 'email',
        header: 'Email / Contacts',
        size: 205,
        cell: ({ row }) => (
          <div className="flex items-center gap-1.5 truncate">
            <span className="truncate text-slate-500">{row.original.email || 'No email'}</span>
            {row.original.contacts.length > 1 && (
              <Badge variant="sky">+{row.original.contacts.length - 1}</Badge>
            )}
          </div>
        ),
      },
      {
        accessorKey: 'finalStatus',
        header: 'Final Status',
        size: 135,
        cell: ({ getValue }) => <FinalStatusBadge status={getValue() as FinalStatus} />,
      },
      {
        accessorKey: 'emdCount',
        header: 'EMDs',
        size: 75,
        cell: ({ row }) => (
          <span className="font-semibold">
            {row.original.activeEmdCount}/{row.original.emdCount}
          </span>
        ),
      },
    ],
    [rows, selectedIds, canEdit]
  );

  const table = useReactTable({
    data: rows,
    columns,
    getCoreRowModel: getCoreRowModel(),
  });

  const tableRows = table.getRowModel().rows;
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowVirtualizer = useVirtualizer({
    count: tableRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 44,
    overscan: 12,
  });

  const handleBulkAssign = async () => {
    if (!bulkClusterId || selectedIds.size === 0) return;
    const cid = bulkClusterId === '__unassign__' ? null : bulkClusterId;
    const targetCluster = cid ? clusters.find((c) => c.id === cid) : undefined;
    const eligible = rows
      .filter((r) => selectedIds.has(r.id))
      .filter(
        (r) =>
          (!targetCluster || getPoolForList(r.list) === targetCluster.pool) &&
          !isArchivedStatus(r.finalStatus)
      );

    if (eligible.length === 0) {
      toast({ title: 'No eligible agents (same-pool & non-archived only)', variant: 'error' });
      return;
    }
    try {
      await bulkUpdateAgentsCluster(
        eligible.map((e) => e.id),
        cid
      );
      setSelectedIds(new Set());
      setBulkClusterId('');
      loadPage();
      onGlobalRefresh();
      toast({ title: `Updated cluster for ${eligible.length} agents`, variant: 'success' });
    } catch (err) {
      toast({
        title: 'Bulk assign failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleBulkStatus = async (status: FinalStatus) => {
    try {
      await bulkUpdateAgentsFinalStatus(Array.from(selectedIds), status);
      setSelectedIds(new Set());
      loadPage();
      onGlobalRefresh();
      toast({ title: `Updated ${selectedIds.size} agents to ${status}`, variant: 'success' });
    } catch (err) {
      toast({
        title: 'Bulk status update failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleAddAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await createAgentRecord({
        ...newAgent,
        clusterId: newAgent.clusterId || null,
        autoPlace: true,
      });
      setShowAddModal(false);
      setNewAgent({
        name: '',
        code: '',
        list: 'IATA',
        city: 'Karachi',
        contactPerson: '',
        phone: '',
        email: '',
        finalStatus: 'Active',
        clusterId: '',
      });
      loadPage();
      onGlobalRefresh();
      if (res.poolFullWarning) {
        toast({
          title: 'Agent added (Unassigned — Pool Full!)',
          description:
            'All clusters in this pool have reached their email limit. Open Clusters to create the next cluster.',
          variant: 'warning',
        });
      } else {
        toast({
          title: res.assignedClusterName
            ? `Agent added & auto-placed in ${res.assignedClusterName}`
            : 'Agent added',
          variant: 'success',
        });
      }
    } catch (err) {
      toast({
        title: 'Add agent failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleExportCurrentView = () => {
    exportFilteredRowsExcel(
      'AeroDesk_Agents_Filtered',
      'Agents',
      rows.map((r) => ({
        Name: r.name,
        Code: r.code,
        List: LIST_LABELS[r.list],
        City: r.city,
        Cluster: r.clusterName,
        Contact: r.contactPerson,
        Phone: r.phone,
        Email: r.email,
        'Active Contacts': r.activeContactCount,
        Final_Status: r.finalStatus,
        'Active EMDs': r.activeEmdCount,
      }))
    );
    toast({ title: `Exported ${rows.length} rows to Excel`, variant: 'success' });
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));

  return (
    <div className="flex h-full flex-col space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">
            Agent Directory
          </h1>
          <p className="text-xs text-slate-500">
            Server-side paginated · <strong>{totalCount.toLocaleString()}</strong> matching records · Showing {rows.length} on page {page + 1}/{totalPages}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={handleExportCurrentView}>
            <Download className="h-3.5 w-3.5" /> Export Page ({rows.length})
          </Button>
          {canEdit && (
            <Button size="sm" variant="primary" onClick={() => setShowAddModal(true)}>
              <Plus className="h-3.5 w-3.5" /> Add Agent
            </Button>
          )}
        </div>
      </div>

      {/* Status View Pills */}
      <div className="inline-flex flex-wrap self-start rounded-xl border border-slate-200 bg-white p-1 dark:border-slate-700 dark:bg-slate-900">
        {(
          [
            ['Default', 'Active & Verify'],
            ['Active', 'Active Only'],
            ['Doubtful', 'Doubtful (Verify)'],
            ['Archived', 'Archived (Dead / No Email)'],
            ['All', 'All'],
          ] as Array<[StatusViewFilter, string]>
        ).map(([val, label]) => (
          <button
            key={val}
            onClick={() => {
              setStatusView(val);
              setPage(0);
            }}
            className={cn(
              'rounded-lg px-2.5 py-1 text-xs font-semibold cursor-pointer',
              statusView === val
                ? 'bg-[#0b1b3a] text-white dark:bg-sky-600'
                : 'text-slate-600 dark:text-slate-300'
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Filter Bar */}
      <Card className="p-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <Input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(0);
              }}
              placeholder="Server search by name, code, email, phone, city..."
              className="pl-9 py-1.5 text-xs"
            />
          </div>

          <Select
            value={cityFilter}
            onChange={(e) => {
              setCityFilter(e.target.value);
              setPage(0);
            }}
            className="py-1.5 text-xs"
          >
            <option value="All">All Cities</option>
            {cities.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>

          <Select
            value={clusterFilter}
            onChange={(e) => {
              setClusterFilter(e.target.value);
              if (e.target.value !== 'All') setUnassignedOnly(false);
              setPage(0);
            }}
            className="py-1.5 text-xs max-w-[180px]"
          >
            <option value="All">All Clusters</option>
            {clusters
              .filter((c) => listFilter === 'ALL' || c.pool === getPoolForList(listFilter))
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({POOL_SHORT_LABELS[c.pool]} · {c.emailCount}/{c.sizeLimit})
                </option>
              ))}
          </Select>

          <Select
            value={`${sortBy}:${sortDesc ? 'desc' : 'asc'}`}
            onChange={(e) => {
              const [col, dir] = e.target.value.split(':');
              setSortBy(col as 'name' | 'code' | 'city' | 'final_status');
              setSortDesc(dir === 'desc');
              setPage(0);
            }}
            className="py-1.5 text-xs"
          >
            <option value="name:asc">Sort: Name A–Z</option>
            <option value="name:desc">Sort: Name Z–A</option>
            <option value="city:asc">Sort: City A–Z</option>
            <option value="code:asc">Sort: Code A–Z</option>
          </Select>

          <label className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium dark:border-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={unassignedOnly}
              onChange={(e) => {
                setUnassignedOnly(e.target.checked);
                setPage(0);
              }}
            />
            Unassigned
          </label>

          {crossListDuplicates.length > 0 && (
            <label className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 cursor-pointer">
              <input
                type="checkbox"
                checked={crossListDupOnly}
                onChange={(e) => {
                  setCrossListDupOnly(e.target.checked);
                  setPage(0);
                }}
              />
              Cross-List Dupes ({crossListDuplicates.length})
            </label>
          )}

          {(search || cityFilter !== 'All' || clusterFilter !== 'All' || unassignedOnly || crossListDupOnly) && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setSearch('');
                setCityFilter('All');
                setClusterFilter('All');
                setUnassignedOnly(false);
                setCrossListDupOnly(false);
                setPage(0);
              }}
            >
              <X className="h-3.5 w-3.5" /> Clear
            </Button>
          )}
        </div>

        {canEdit && selectedIds.size > 0 && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2 dark:border-sky-800 dark:bg-sky-950/50">
            <span className="text-xs font-bold text-sky-800">{selectedIds.size} selected</span>
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={bulkClusterId}
                onChange={(e) => setBulkClusterId(e.target.value)}
                className="py-1 text-xs"
              >
                <option value="">Assign same-pool cluster...</option>
                <option value="__unassign__">Unassign</option>
                {clusters
                  .filter((c) => listFilter === 'ALL' || c.pool === getPoolForList(listFilter))
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({POOL_SHORT_LABELS[c.pool]} · {c.emailCount}/{c.sizeLimit})
                    </option>
                  ))}
              </Select>
              <Button size="xs" variant="primary" onClick={handleBulkAssign} disabled={!bulkClusterId}>
                Assign
              </Button>
              <Button size="xs" variant="outline" onClick={() => handleBulkStatus('Active')}>
                Active
              </Button>
              <Button size="xs" variant="outline" onClick={() => handleBulkStatus('Doubtful')}>
                Verify
              </Button>
              <Button size="xs" variant="outline" onClick={() => handleBulkStatus('Dead')}>
                Archive
              </Button>
            </div>
          </div>
        )}
      </Card>

      {/* Virtualized Server-Paginated Table */}
      <Card className="flex-1 overflow-hidden">
        <div ref={scrollRef} className="h-[52vh] min-h-[360px] overflow-auto">
          <div style={{ minWidth: 1420 }}>
            <div className="sticky top-0 z-10 flex border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-800/95">
              {table.getHeaderGroups().map((hg) =>
                hg.headers.map((header) => (
                  <div
                    key={header.id}
                    style={{ width: header.getSize(), flexShrink: 0 }}
                    className="px-3 py-2.5"
                  >
                    {flexRender(header.column.columnDef.header, header.getContext())}
                  </div>
                ))
              )}
            </div>

            {loading ? (
              <div className="flex items-center justify-center py-16 text-xs text-slate-400">
                <Loader2 className="h-5 w-5 animate-spin mr-2 text-sky-500" /> Loading agents from Supabase...
              </div>
            ) : (
              <div style={{ height: `${rowVirtualizer.getTotalSize()}px`, position: 'relative' }}>
                {rowVirtualizer.getVirtualItems().map((vRow) => {
                  const row = tableRows[vRow.index];
                  return (
                    <div
                      key={row.id}
                      onClick={() => setDrawerAgentId(row.original.id)}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        height: `${vRow.size}px`,
                        transform: `translateY(${vRow.start}px)`,
                      }}
                      className="flex items-center border-b border-slate-100 text-xs hover:bg-sky-50/70 dark:border-slate-800/70 dark:hover:bg-sky-950/30 cursor-pointer"
                    >
                      {row.getVisibleCells().map((cell) => (
                        <div
                          key={cell.id}
                          style={{ width: cell.column.getSize(), flexShrink: 0 }}
                          className="truncate px-3 py-2 text-slate-700 dark:text-slate-300"
                        >
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Server Pagination Footer */}
        <div className="flex items-center justify-between border-t border-slate-200 px-4 py-2.5 text-xs dark:border-slate-800">
          <span className="text-slate-500">
            Page <strong>{page + 1}</strong> of <strong>{totalPages}</strong> ({totalCount.toLocaleString()} total)
          </span>
          <div className="flex items-center gap-2">
            <Button size="xs" variant="outline" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
              Previous
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={page + 1 >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      </Card>

      {/* Agent Profile Drawer */}
      <Drawer
        open={Boolean(drawerAgentId)}
        onClose={() => setDrawerAgentId(null)}
        title={profileDetail?.agent.name ?? 'Loading...'}
        subtitle={
          profileDetail
            ? `${profileDetail.agent.code} · ${LIST_LABELS[profileDetail.agent.list]} · ${profileDetail.agent.city}`
            : ''
        }
      >
        {profileDetail && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ListBadge list={profileDetail.agent.list} />
                <FinalStatusBadge status={profileDetail.agent.finalStatus} />
              </div>
              {canAdmin && (
                <Button
                  size="xs"
                  variant="danger"
                  onClick={async () => {
                    const ok = await confirm({
                      title: `Delete ${profileDetail.agent.name}?`,
                      message: 'This deletes the agent, contacts, and linked EMDs permanently.',
                      confirmLabel: 'Delete',
                      destructive: true,
                    });
                    if (!ok) return;
                    await deleteAgentAdmin(profileDetail.agent.id);
                    setDrawerAgentId(null);
                    loadPage();
                    onGlobalRefresh();
                    toast({ title: 'Agent deleted', variant: 'info' });
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" /> Delete
                </Button>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
                <p className="text-[11px] font-semibold uppercase text-slate-400">
                  Cluster ({POOL_SHORT_LABELS[getPoolForList(profileDetail.agent.list)]} Pool Only)
                </p>
                {canEdit ? (
                  <Select
                    disabled={isArchivedStatus(profileDetail.agent.finalStatus)}
                    value={profileDetail.agent.clusterId ?? ''}
                    onChange={async (e) => {
                      await updateAgentFields(profileDetail.agent.id, {
                        clusterId: e.target.value || null,
                      });
                      const refreshed = await fetchAgentProfileDetail(
                        profileDetail.agent.id,
                        expiryWarnDays
                      );
                      setProfileDetail(refreshed);
                      loadPage();
                      onGlobalRefresh();
                      toast({ title: 'Cluster updated', variant: 'success' });
                    }}
                    className="mt-1.5 w-full py-1.5 text-xs font-semibold"
                  >
                    <option value="">Unassigned</option>
                    {clusters
                      .filter((c) => c.pool === getPoolForList(profileDetail.agent.list))
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.emailCount}/{c.sizeLimit})
                        </option>
                      ))}
                  </Select>
                ) : (
                  <p className="mt-1.5 text-sm font-bold">{profileDetail.agent.clusterName}</p>
                )}
              </div>

              <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800 space-y-1 text-xs">
                <p className="flex items-center gap-1.5 font-semibold">
                  <UserCheck className="h-3.5 w-3.5 text-sky-500" /> {profileDetail.agent.contactPerson || '—'}
                </p>
                <p className="flex items-center gap-1.5 text-slate-500">
                  <Phone className="h-3.5 w-3.5" /> {profileDetail.agent.phone || '—'}
                </p>
                <p className="flex items-center gap-1.5 text-slate-500 truncate">
                  <Mail className="h-3.5 w-3.5" /> {profileDetail.agent.email || '—'}
                </p>
                <p className="flex items-center gap-1.5 text-slate-500">
                  <MapPin className="h-3.5 w-3.5" /> {profileDetail.agent.city}
                </p>
              </div>
            </div>

            {/* Contacts */}
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-bold mb-2">
                <Users className="h-4 w-4 text-sky-500" /> Contacts ({profileDetail.agent.contacts.length})
              </h3>
              <div className="space-y-2">
                {profileDetail.agent.contacts.map((c) => (
                  <div
                    key={c.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/80 px-3 py-2 text-xs dark:border-slate-800"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="font-semibold">
                          {c.name || profileDetail.agent.name}{' '}
                          {c.designation && <span className="text-slate-400 font-normal">· {c.designation}</span>}
                        </p>
                        <Badge variant="navy">{c.clusterName || 'Unassigned'}</Badge>
                      </div>
                      <p className="text-slate-500">
                        {c.email || 'No email'} {c.phone ? `· ${c.phone}` : ''}
                      </p>
                    </div>
                    <FinalStatusBadge status={c.finalStatus} />
                  </div>
                ))}
              </div>
            </div>

            {/* EMDs */}
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-bold mb-2">
                <FileText className="h-4 w-4 text-sky-500" /> EMDs ({profileDetail.emds.length})
              </h3>
              {profileDetail.emds.length === 0 ? (
                <p className="text-xs text-slate-400">No EMDs linked.</p>
              ) : (
                <div className="space-y-2">
                  {profileDetail.emds.map((e) => (
                    <div key={e.id} className="rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-800">
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-bold">{e.number}</span>
                        <Badge variant={e.status === 'Active' ? 'sky' : 'emerald'}>{e.status}</Badge>
                      </div>
                      <p className="mt-1 text-slate-500">
                        {e.airline} · {e.currency} {e.amount.toLocaleString()} · Valid {formatDate(e.validUntil)}
                      </p>
                      {e.history.length > 0 && (
                        <div className="mt-2 border-t border-slate-100 pt-1.5 space-y-1 dark:border-slate-800">
                          {e.history.slice(0, 4).map((h) => (
                            <p key={h.id} className="text-[11px] text-slate-400">
                              {h.fromStatus ? `${h.fromStatus} → ${h.toStatus}` : h.toStatus} by{' '}
                              <strong>{h.actor}</strong> · {formatDateTime(h.timestamp)}
                            </p>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Posts Received */}
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-bold mb-2">
                <Send className="h-4 w-4 text-sky-500" /> Recent Cluster Posts ({profileDetail.clusterPosts.length})
              </h3>
              <div className="space-y-1.5">
                {profileDetail.clusterPosts.slice(0, 6).map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-1.5 text-xs dark:bg-slate-800/50"
                  >
                    <span>
                      {formatDate(p.date)} · by {p.sentBy ?? '—'}
                    </span>
                    <Badge variant={p.status === 'Sent' ? 'emerald' : 'amber'}>{p.status}</Badge>
                  </div>
                ))}
              </div>
            </div>

            {/* Internal Notes */}
            <div>
              <h3 className="text-sm font-bold mb-2">Internal Notes</h3>
              <textarea
                rows={3}
                readOnly={!canEdit}
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white p-3 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
              {canEdit && (
                <div className="mt-2 flex justify-end">
                  <Button
                    size="sm"
                    onClick={async () => {
                      await updateAgentFields(profileDetail.agent.id, { notes: noteDraft });
                      toast({ title: 'Notes saved', variant: 'success' });
                    }}
                  >
                    Save Notes
                  </Button>
                </div>
              )}
            </div>
          </div>
        )}
      </Drawer>

      {/* Add Agent Modal */}
      <Modal open={showAddModal} onClose={() => setShowAddModal(false)} title="Add Agency">
        <form onSubmit={handleAddAgent} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold">Name *</label>
              <Input
                required
                className="mt-1"
                value={newAgent.name}
                onChange={(e) => setNewAgent((p) => ({ ...p, name: e.target.value }))}
              />
            </div>
            <div>
              <label className="text-xs font-semibold">Code / Member No *</label>
              <Input
                required
                className="mt-1"
                value={newAgent.code}
                onChange={(e) => setNewAgent((p) => ({ ...p, code: e.target.value }))}
              />
            </div>
            <div>
              <label className="text-xs font-semibold">List</label>
              <Select
                className="mt-1 w-full"
                value={newAgent.list}
                onChange={(e) =>
                  setNewAgent((p) => ({ ...p, list: e.target.value as AgentList, clusterId: '' }))
                }
              >
                {AGENT_LISTS.map((l) => (
                  <option key={l} value={l}>
                    {LIST_LABELS[l]}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label className="text-xs font-semibold">Final Status</label>
              <Select
                className="mt-1 w-full"
                value={newAgent.finalStatus}
                onChange={(e) =>
                  setNewAgent((p) => ({ ...p, finalStatus: e.target.value as FinalStatus }))
                }
              >
                <option value="Active">Active</option>
                <option value="Doubtful">Doubtful (Verify)</option>
                <option value="Dead">Dead</option>
                <option value="No Email">No Email</option>
              </Select>
            </div>
            <div>
              <label className="text-xs font-semibold">City</label>
              <Input
                className="mt-1"
                value={newAgent.city}
                onChange={(e) => setNewAgent((p) => ({ ...p, city: e.target.value }))}
              />
            </div>
            <div>
              <label className="text-xs font-semibold">Contact Person</label>
              <Input
                className="mt-1"
                value={newAgent.contactPerson}
                onChange={(e) => setNewAgent((p) => ({ ...p, contactPerson: e.target.value }))}
              />
            </div>
            <div>
              <label className="text-xs font-semibold">Phone</label>
              <Input
                className="mt-1"
                value={newAgent.phone}
                onChange={(e) => setNewAgent((p) => ({ ...p, phone: e.target.value }))}
              />
            </div>
            <div>
              <label className="text-xs font-semibold">Email</label>
              <Input
                type="email"
                className="mt-1"
                value={newAgent.email}
                onChange={(e) => setNewAgent((p) => ({ ...p, email: e.target.value }))}
              />
            </div>
            <div className="col-span-2">
              <label className="text-xs font-semibold">
                Cluster ({POOL_SHORT_LABELS[getPoolForList(newAgent.list)]} Pool)
              </label>
              <Select
                className="mt-1 w-full text-xs"
                value={newAgent.clusterId}
                onChange={(e) => setNewAgent((p) => ({ ...p, clusterId: e.target.value }))}
              >
                <option value="">Auto-place into smallest cluster with free space</option>
                {clusters
                  .filter((c) => c.pool === getPoolForList(newAgent.list))
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.emailCount}/{c.sizeLimit}
                      {c.isFull ? ' · FULL' : ` · ${c.freeSlots} free`})
                    </option>
                  ))}
              </Select>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setShowAddModal(false)}>
              Cancel
            </Button>
            <Button type="submit">
              <Building2 className="h-4 w-4" /> Save
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
