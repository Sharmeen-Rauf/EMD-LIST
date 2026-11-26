import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef } from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Clock, Download, History, Loader2, Search, Trash2, X } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import {
  bulkUpdateEmdsStatus,
  deleteEmdAdmin,
  fetchEmdHistory,
  listDistinctAirlines,
  listEmdsPage,
  updateEmdConflictSafe,
} from '@/repositories/emdsRepo';
import { exportFilteredRowsExcel } from '@/repositories/exportRepo';
import {
  getPoolForList,
  LIST_LABELS,
  type AgentList,
  type ClusterStat,
  type ComputedEmd,
  type DrilldownFilter,
  type EmdFlag,
  type EmdHistoryEntry,
  type EmdStatus,
  type ListFilter,
} from '@/types/crm';
import { Badge, Button, Card, Input, ListBadge, Modal, Select } from '@/components/ui/primitives';
import { formatDate, formatDateTime } from '@/utils/date';
import { cn } from '@/utils/cn';

const ALL_STATUSES: EmdStatus[] = ['Active', 'Used', 'Expired', 'Refunded', 'Cancelled'];
const PAGE_SIZE = 100;

interface EmdStatusPageProps {
  clusters: ClusterStat[];
  expiryWarnDays: number;
  listFilter: ListFilter;
  drilldown?: DrilldownFilter;
  onConsumeDrilldown: () => void;
  onGlobalRefresh: () => void;
}

export function EmdStatusPage({
  clusters,
  expiryWarnDays,
  listFilter,
  drilldown,
  onConsumeDrilldown,
  onGlobalRefresh,
}: EmdStatusPageProps) {
  const { canEdit, canAdmin } = useAuth();
  const { toast, confirm } = useToast();

  const [listTab, setListTab] = useState<ListFilter>(listFilter);
  const [rows, setRows] = useState<ComputedEmd[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [airlines, setAirlines] = useState<string[]>([]);

  const [search, setSearch] = useState('');
  const [clusterFilter, setClusterFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState<'All' | EmdStatus>('All');
  const [flagFilter, setFlagFilter] = useState<'All' | EmdFlag>('All');
  const [airlineFilter, setAirlineFilter] = useState('All');
  const [expiredStillActiveOnly, setExpiredStillActiveOnly] = useState(false);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkStatus, setBulkStatus] = useState<EmdStatus>('Used');
  const [historyModalEmd, setHistoryModalEmd] = useState<ComputedEmd | null>(null);
  const [historyItems, setHistoryItems] = useState<EmdHistoryEntry[]>([]);

  useEffect(() => {
    setListTab(listFilter);
    setPage(0);
  }, [listFilter]);

  useEffect(() => {
    listDistinctAirlines().then(setAirlines).catch(() => {});
  }, []);

  useEffect(() => {
    if (!drilldown) return;
    if (drilldown.list) setListTab(drilldown.list);
    if (drilldown.clusterId) setClusterFilter(drilldown.clusterId);
    if (drilldown.emdStatus) setStatusFilter(drilldown.emdStatus);
    if (drilldown.emdFlag) setFlagFilter(drilldown.emdFlag);
    if (drilldown.expiredStillActive) {
      setExpiredStillActiveOnly(true);
      setStatusFilter('Active');
    }
    if (drilldown.search) setSearch(drilldown.search);
    setPage(0);
    onConsumeDrilldown();
  }, [drilldown, onConsumeDrilldown]);

  const loadPage = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listEmdsPage({
        listFilter: listTab,
        clusterId: clusterFilter,
        status: statusFilter,
        flag: flagFilter,
        airline: airlineFilter,
        expiredStillActiveOnly,
        dateFrom,
        dateTo,
        search,
        expiryWarnDays,
        page,
        pageSize: PAGE_SIZE,
      });
      setRows(res.rows);
      setTotalCount(res.totalCount);
    } catch (err) {
      toast({
        title: 'Failed to load EMDs',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setLoading(false);
    }
  }, [
    listTab,
    clusterFilter,
    statusFilter,
    flagFilter,
    airlineFilter,
    expiredStillActiveOnly,
    dateFrom,
    dateTo,
    search,
    expiryWarnDays,
    page,
    toast,
  ]);

  useEffect(() => {
    const t = setTimeout(loadPage, 160);
    return () => clearTimeout(t);
  }, [loadPage]);

  const handleOpenHistory = async (emd: ComputedEmd) => {
    setHistoryModalEmd(emd);
    setHistoryItems([]);
    try {
      const items = await fetchEmdHistory(emd.id);
      setHistoryItems(items);
    } catch {
      // ignore
    }
  };

  const handleInlineStatus = async (emd: ComputedEmd, nextStatus: EmdStatus) => {
    if (!canEdit || emd.status === nextStatus) return;
    const prev = rows;
    setRows((cur) => cur.map((r) => (r.id === emd.id ? { ...r, status: nextStatus } : r)));
    try {
      const { updatedAt } = await updateEmdConflictSafe({
        emdId: emd.id,
        expectedUpdatedAt: emd.updatedAt,
        status: nextStatus,
      });
      setRows((cur) => cur.map((r) => (r.id === emd.id ? { ...r, updatedAt } : r)));
      onGlobalRefresh();
      toast({ title: `EMD ${emd.number} → ${nextStatus}`, variant: 'success' });
    } catch (err) {
      setRows(prev);
      loadPage();
      toast({
        title: 'Conflict or update error',
        description: err instanceof Error ? err.message : 'Please retry',
        variant: 'error',
      });
    }
  };

  const handleBulkUpdate = async () => {
    if (!canEdit || selectedIds.size === 0) return;
    try {
      const n = await bulkUpdateEmdsStatus(Array.from(selectedIds), bulkStatus);
      setSelectedIds(new Set());
      loadPage();
      onGlobalRefresh();
      toast({ title: `Updated ${n} EMDs to ${bulkStatus}`, variant: 'success' });
    } catch (err) {
      toast({
        title: 'Bulk update failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleDelete = async (emd: ComputedEmd) => {
    const ok = await confirm({
      title: `Delete EMD ${emd.number}?`,
      message: 'This permanently removes this EMD and its history.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    await deleteEmdAdmin(emd.id);
    loadPage();
    onGlobalRefresh();
    toast({ title: `Deleted ${emd.number}`, variant: 'info' });
  };

  const columns = useMemo<ColumnDef<ComputedEmd>[]>(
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
              cell: ({ row }: { row: { original: ComputedEmd } }) => (
                <input
                  type="checkbox"
                  checked={selectedIds.has(row.original.id)}
                  onChange={(e) => {
                    const next = new Set(selectedIds);
                    if (e.target.checked) next.add(row.original.id);
                    else next.delete(row.original.id);
                    setSelectedIds(next);
                  }}
                />
              ),
            } as ColumnDef<ComputedEmd>,
          ]
        : []),
      {
        accessorKey: 'number',
        header: 'EMD Number',
        size: 145,
        cell: ({ row }) => <span className="font-mono font-bold">{row.original.number}</span>,
      },
      {
        accessorKey: 'agentName',
        header: 'Agent',
        size: 195,
        cell: ({ row }) => (
          <span className="font-semibold">
            {row.original.agentName}{' '}
            <span className="font-mono text-[10px] text-slate-400">{row.original.agentCode}</span>
          </span>
        ),
      },
      {
        accessorKey: 'list',
        header: 'List',
        size: 100,
        cell: ({ getValue }) => <ListBadge list={getValue() as AgentList} />,
      },
      {
        accessorKey: 'clusterName',
        header: 'Cluster',
        size: 120,
        cell: ({ getValue }) => <Badge variant="navy">{String(getValue())}</Badge>,
      },
      { accessorKey: 'airline', header: 'Airline', size: 125 },
      {
        accessorKey: 'reference',
        header: 'Ref / AWB',
        size: 110,
        cell: ({ getValue }) => <span className="font-mono">{String(getValue() || '—')}</span>,
      },
      {
        accessorKey: 'amount',
        header: 'Amount',
        size: 115,
        cell: ({ row }) => (
          <span className="font-mono font-semibold">
            {row.original.currency} {row.original.amount.toLocaleString()}
          </span>
        ),
      },
      {
        accessorKey: 'validUntil',
        header: 'Valid Until',
        size: 105,
        cell: ({ getValue }) => formatDate(String(getValue())),
      },
      {
        accessorKey: 'daysLeft',
        header: 'Days',
        size: 72,
        cell: ({ row }) => (
          <span
            className={cn(
              'font-mono font-bold',
              row.original.daysLeft < 0
                ? 'text-rose-600'
                : row.original.daysLeft <= expiryWarnDays
                  ? 'text-amber-600'
                  : 'text-emerald-600'
            )}
          >
            {row.original.daysLeft}d
          </span>
        ),
      },
      {
        accessorKey: 'flag',
        header: 'Flag',
        size: 110,
        cell: ({ getValue }) => {
          const f = getValue() as EmdFlag;
          return (
            <Badge
              variant={
                f === 'Expired' ? 'rose' : f === 'Expiring Soon' ? 'amber' : 'emerald'
              }
            >
              {f}
            </Badge>
          );
        },
      },
      {
        accessorKey: 'status',
        header: 'Status',
        size: 120,
        cell: ({ row }) =>
          canEdit ? (
            <select
              value={row.original.status}
              onChange={(e) => handleInlineStatus(row.original, e.target.value as EmdStatus)}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-semibold dark:border-slate-700 dark:bg-slate-900 cursor-pointer"
            >
              {ALL_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          ) : (
            <Badge variant={row.original.status === 'Active' ? 'sky' : 'default'}>
              {row.original.status}
            </Badge>
          ),
      },
      {
        accessorKey: 'remarks',
        header: 'Remarks',
        size: 165,
        cell: ({ getValue }) => <span className="text-slate-500">{String(getValue() || '—')}</span>,
      },
      {
        id: 'actions',
        header: 'Log',
        size: canAdmin ? 80 : 52,
        cell: ({ row }) => (
          <div className="flex items-center gap-1">
            <button
              onClick={() => handleOpenHistory(row.original)}
              title="Status history"
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-sky-600 cursor-pointer"
            >
              <History className="h-4 w-4" />
            </button>
            {canAdmin && (
              <button
                onClick={() => handleDelete(row.original)}
                title="Delete EMD (Admin)"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        ),
      },
    ],
    [rows, selectedIds, canEdit, canAdmin, expiryWarnDays]
  );

  const table = useReactTable({ data: rows, columns, getCoreRowModel: getCoreRowModel() });
  const tableRows = table.getRowModel().rows;
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowVirtualizer = useVirtualizer({
    count: tableRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 46,
    overscan: 12,
  });

  const handleExportView = () => {
    exportFilteredRowsExcel(
      'AeroDesk_EMDs_Filtered',
      'EMD Status',
      rows.map((r) => ({
        'EMD Number': r.number,
        Agent: r.agentName,
        Code: r.agentCode,
        List: LIST_LABELS[r.list],
        Cluster: r.clusterName,
        Airline: r.airline,
        Reference: r.reference,
        Amount: r.amount,
        Currency: r.currency,
        'Issue Date': formatDate(r.issueDate),
        'Valid Until': formatDate(r.validUntil),
        'Days Left': r.daysLeft,
        Status: r.status,
        Flag: r.flag,
        Remarks: r.remarks,
      }))
    );
    toast({ title: `Exported ${rows.length} EMDs to Excel`, variant: 'success' });
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">
            EMD Status Tracker
          </h1>
          <p className="text-xs text-slate-500">
            <strong>{totalCount.toLocaleString()}</strong> EMDs · Conflict-safe updates with live audit trail
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 dark:border-slate-700 dark:bg-slate-900">
            {(['IATA', 'NON_IATA', 'CARGO', 'ALL'] as ListFilter[]).map((tab) => (
              <button
                key={tab}
                onClick={() => {
                  setListTab(tab);
                  setPage(0);
                }}
                className={cn(
                  'rounded-lg px-2.5 py-1.5 text-xs font-semibold cursor-pointer',
                  listTab === tab
                    ? 'bg-[#0b1b3a] text-white dark:bg-sky-600'
                    : 'text-slate-600 dark:text-slate-300'
                )}
              >
                {tab === 'ALL' ? 'All' : LIST_LABELS[tab]}
              </button>
            ))}
          </div>
          <Button size="sm" variant="outline" onClick={handleExportView}>
            <Download className="h-3.5 w-3.5" /> Export Page ({rows.length})
          </Button>
        </div>
      </div>

      <Card className="p-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <Input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(0);
              }}
              placeholder="Search EMD #, agent, PNR/AWB..."
              className="pl-9 py-1.5 text-xs"
            />
          </div>

          <Select
            value={clusterFilter}
            onChange={(e) => {
              setClusterFilter(e.target.value);
              setPage(0);
            }}
            className="py-1.5 text-xs max-w-[165px]"
          >
            <option value="All">All Clusters</option>
            {clusters
              .filter((c) => listTab === 'ALL' || c.pool === getPoolForList(listTab))
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </Select>

          <Select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as 'All' | EmdStatus);
              setPage(0);
            }}
            className="py-1.5 text-xs"
          >
            <option value="All">All Statuses</option>
            {ALL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>

          <Select
            value={flagFilter}
            onChange={(e) => {
              setFlagFilter(e.target.value as 'All' | EmdFlag);
              setPage(0);
            }}
            className="py-1.5 text-xs"
          >
            <option value="All">All Flags</option>
            <option value="Expiring Soon">Expiring &lt;={expiryWarnDays}d</option>
            <option value="Expired">Expired</option>
          </Select>

          <Select
            value={airlineFilter}
            onChange={(e) => {
              setAirlineFilter(e.target.value);
              setPage(0);
            }}
            className="py-1.5 text-xs"
          >
            <option value="All">All Airlines</option>
            {airlines.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </Select>

          <input
            type="date"
            value={dateFrom}
            onChange={(e) => {
              setDateFrom(e.target.value);
              setPage(0);
            }}
            className="rounded-lg border border-slate-200 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
          />
          <input
            type="date"
            value={dateTo}
            onChange={(e) => {
              setDateTo(e.target.value);
              setPage(0);
            }}
            className="rounded-lg border border-slate-200 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
          />

          <label className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 cursor-pointer">
            <input
              type="checkbox"
              checked={expiredStillActiveOnly}
              onChange={(e) => {
                setExpiredStillActiveOnly(e.target.checked);
                setPage(0);
              }}
            />
            Expired &amp; Active
          </label>

          {(search ||
            clusterFilter !== 'All' ||
            statusFilter !== 'All' ||
            flagFilter !== 'All' ||
            airlineFilter !== 'All' ||
            expiredStillActiveOnly ||
            dateFrom ||
            dateTo) && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setSearch('');
                setClusterFilter('All');
                setStatusFilter('All');
                setFlagFilter('All');
                setAirlineFilter('All');
                setExpiredStillActiveOnly(false);
                setDateFrom('');
                setDateTo('');
                setPage(0);
              }}
            >
              <X className="h-3.5 w-3.5" /> Reset
            </Button>
          )}
        </div>

        {canEdit && selectedIds.size > 0 && (
          <div className="mt-3 flex items-center justify-between rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2 dark:border-sky-800 dark:bg-sky-950/50">
            <span className="text-xs font-bold text-sky-800">{selectedIds.size} selected</span>
            <div className="flex items-center gap-2">
              <Select
                value={bulkStatus}
                onChange={(e) => setBulkStatus(e.target.value as EmdStatus)}
                className="py-1 text-xs"
              >
                {ALL_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    Set: {s}
                  </option>
                ))}
              </Select>
              <Button size="xs" variant="primary" onClick={handleBulkUpdate}>
                Apply Bulk
              </Button>
            </div>
          </div>
        )}
      </Card>

      <Card className="overflow-hidden">
        <div ref={scrollRef} className="h-[54vh] min-h-[380px] overflow-auto">
          <div style={{ minWidth: 1620 }}>
            <div className="sticky top-0 z-10 flex border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-800/95">
              {table.getHeaderGroups().map((hg) =>
                hg.headers.map((h) => (
                  <div key={h.id} style={{ width: h.getSize(), flexShrink: 0 }} className="px-3 py-2.5">
                    {flexRender(h.column.columnDef.header, h.getContext())}
                  </div>
                ))
              )}
            </div>

            {loading ? (
              <div className="flex items-center justify-center py-16 text-xs text-slate-400">
                <Loader2 className="h-5 w-5 animate-spin mr-2 text-sky-500" /> Loading EMDs...
              </div>
            ) : (
              <div style={{ height: `${rowVirtualizer.getTotalSize()}px`, position: 'relative' }}>
                {rowVirtualizer.getVirtualItems().map((vRow) => {
                  const row = tableRows[vRow.index];
                  return (
                    <div
                      key={row.id}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        height: `${vRow.size}px`,
                        transform: `translateY(${vRow.start}px)`,
                      }}
                      className="flex items-center border-b border-slate-100 text-xs hover:bg-slate-50 dark:border-slate-800/70 dark:hover:bg-slate-800/40"
                    >
                      {row.getVisibleCells().map((cell) => (
                        <div
                          key={cell.id}
                          style={{ width: cell.column.getSize(), flexShrink: 0 }}
                          className="truncate px-3 py-2"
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

        <div className="flex items-center justify-between border-t border-slate-200 px-4 py-2.5 text-xs dark:border-slate-800">
          <span className="text-slate-500">
            Page <strong>{page + 1}</strong> of <strong>{totalPages}</strong> ({totalCount.toLocaleString()} EMDs)
          </span>
          <div className="flex gap-2">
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

      <Modal
        open={Boolean(historyModalEmd)}
        onClose={() => setHistoryModalEmd(null)}
        title={`EMD Status History — ${historyModalEmd?.number ?? ''}`}
        subtitle={historyModalEmd ? `${historyModalEmd.agentName} · ${historyModalEmd.clusterName}` : ''}
      >
        <div className="space-y-2.5">
          {historyItems.length === 0 ? (
            <p className="text-xs text-slate-400">Loading history...</p>
          ) : (
            historyItems.map((h) => (
              <div
                key={h.id}
                className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-800"
              >
                <div>
                  <p className="font-semibold">
                    {h.fromStatus ? `${h.fromStatus} → ${h.toStatus}` : `Created as ${h.toStatus}`}
                  </p>
                  {h.note && <p className="mt-0.5 text-slate-500">{h.note}</p>}
                  <p className="mt-1 text-[11px] text-slate-400">By {h.actor}</p>
                </div>
                <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 shrink-0">
                  <Clock className="h-3 w-3" /> {formatDateTime(h.timestamp)}
                </span>
              </div>
            ))
          )}
        </div>
      </Modal>
    </div>
  );
}
