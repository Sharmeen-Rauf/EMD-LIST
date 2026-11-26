import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  ClipboardPaste,
  Loader2,
  Plus,
  Search,
  Send,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { listAgentsPage, type AgentTableRow } from '@/repositories/agentsRepo';
import {
  bulkPasteUpdateByNumbers,
  bulkUpdateEmdsStatus,
  createEmdRecord,
  listEmdsPage,
  updateEmdConflictSafe,
} from '@/repositories/emdsRepo';
import { submitDailyEmdUpdate } from '@/repositories/postsRepo';
import {
  AGENT_LISTS,
  LIST_LABELS,
  type AgentList,
  type ComputedEmd,
  type DailyUpdateRecord,
  type DrilldownFilter,
  type EmdStatus,
} from '@/types/crm';
import { Badge, Button, Card, Input, ListBadge, Modal, Select } from '@/components/ui/primitives';
import { addDaysISO, formatDate, formatDateTime, getTodayISO } from '@/utils/date';
import { cn } from '@/utils/cn';

const ALL_STATUSES: EmdStatus[] = ['Active', 'Used', 'Expired', 'Refunded', 'Cancelled'];

interface DailyEmdUpdatePageProps {
  todayUpdates: DailyUpdateRecord[];
  expiryWarnDays: number;
  drilldown?: DrilldownFilter;
  onConsumeDrilldown: () => void;
  onGlobalRefresh: () => void;
}

export function DailyEmdUpdatePage({
  todayUpdates,
  expiryWarnDays,
  drilldown,
  onConsumeDrilldown,
  onGlobalRefresh,
}: DailyEmdUpdatePageProps) {
  const { userId, canEdit } = useAuth();
  const { toast } = useToast();

  const [activeList, setActiveList] = useState<AgentList>('IATA');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'All' | EmdStatus>('Active');
  const [rows, setRows] = useState<ComputedEmd[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(false);

  // Session counters for Submit Today's Update
  const [sessionChanged, setSessionChanged] = useState(0);
  const [signoffNote, setSignoffNote] = useState('');
  const [submittingSignoff, setSubmittingSignoff] = useState(false);

  // Bulk select & bulk paste
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkStatus, setBulkStatus] = useState<EmdStatus>('Used');
  const [showPasteModal, setShowPasteModal] = useState(false);
  const [pasteNumbers, setPasteNumbers] = useState('');
  const [pasteStatus, setPasteStatus] = useState<EmdStatus>('Used');
  const [pasteRemarks, setPasteRemarks] = useState('');

  // Quick Add EMD modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [agentLookupSearch, setAgentLookupSearch] = useState('');
  const [agentChoices, setAgentChoices] = useState<AgentTableRow[]>([]);
  const [newEmd, setNewEmd] = useState({
    number: '',
    agentId: '',
    airline: 'PK - PIA',
    reference: '',
    amount: 35000,
    currency: 'PKR',
    issueDate: getTodayISO(),
    validUntil: addDaysISO(getTodayISO(), 90),
    status: 'Active' as EmdStatus,
    remarks: '',
  });

  useEffect(() => {
    if (drilldown?.list && drilldown.list !== 'ALL') {
      setActiveList(drilldown.list);
      onConsumeDrilldown();
    }
  }, [drilldown, onConsumeDrilldown]);

  const loadRows = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listEmdsPage({
        listFilter: activeList,
        status: statusFilter,
        search,
        sortBy: 'valid_until',
        sortDesc: false,
        expiryWarnDays,
        page,
        pageSize: 60,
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
  }, [activeList, statusFilter, search, expiryWarnDays, page, toast]);

  useEffect(() => {
    const t = setTimeout(loadRows, 140);
    return () => clearTimeout(t);
  }, [loadRows]);

  useEffect(() => {
    if (!showAddModal) return;
    const t = setTimeout(async () => {
      try {
        const res = await listAgentsPage({
          listFilter: activeList,
          statusView: 'Active',
          search: agentLookupSearch,
          page: 0,
          pageSize: 40,
        });
        setAgentChoices(res.rows);
      } catch {
        // ignore
      }
    }, 150);
    return () => clearTimeout(t);
  }, [showAddModal, activeList, agentLookupSearch]);

  // Conflict-safe optimistic inline status update
  const handleInlineStatus = async (emd: ComputedEmd, nextStatus: EmdStatus) => {
    if (!canEdit || emd.status === nextStatus) return;
    const prevRows = rows;
    setRows((cur) => cur.map((r) => (r.id === emd.id ? { ...r, status: nextStatus } : r)));
    try {
      const { updatedAt } = await updateEmdConflictSafe({
        emdId: emd.id,
        expectedUpdatedAt: emd.updatedAt,
        status: nextStatus,
      });
      setRows((cur) => cur.map((r) => (r.id === emd.id ? { ...r, updatedAt } : r)));
      setSessionChanged((c) => c + 1);
      onGlobalRefresh();
      toast({ title: `EMD ${emd.number} → ${nextStatus}`, variant: 'success' });
    } catch (err) {
      setRows(prevRows);
      loadRows();
      toast({
        title: 'Update conflict or error',
        description: err instanceof Error ? err.message : 'Please retry',
        variant: 'error',
      });
    }
  };

  const handleRemarksBlur = async (emd: ComputedEmd, nextRemarks: string) => {
    if (!canEdit || nextRemarks.trim() === emd.remarks.trim()) return;
    try {
      const { updatedAt } = await updateEmdConflictSafe({
        emdId: emd.id,
        expectedUpdatedAt: emd.updatedAt,
        remarks: nextRemarks.trim(),
      });
      setRows((cur) =>
        cur.map((r) =>
          r.id === emd.id ? { ...r, remarks: nextRemarks.trim(), updatedAt } : r
        )
      );
      setSessionChanged((c) => c + 1);
      toast({ title: `Saved remark on ${emd.number}`, variant: 'info' });
    } catch (err) {
      loadRows();
      toast({
        title: 'Remark save conflict',
        description: err instanceof Error ? err.message : 'Row refreshed',
        variant: 'error',
      });
    }
  };

  const handleBulkUpdate = async () => {
    if (!canEdit || selectedIds.size === 0) return;
    try {
      const count = await bulkUpdateEmdsStatus(Array.from(selectedIds), bulkStatus);
      setSelectedIds(new Set());
      setSessionChanged((c) => c + count);
      loadRows();
      onGlobalRefresh();
      toast({ title: `Updated ${count} EMDs to ${bulkStatus}`, variant: 'success' });
    } catch (err) {
      toast({
        title: 'Bulk update failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleBulkPasteSubmit = async () => {
    const nums = pasteNumbers.split(/[\r\n,;\t\s]+/).filter(Boolean);
    if (nums.length === 0) return;
    try {
      const res = await bulkPasteUpdateByNumbers({
        emdNumbers: nums,
        status: pasteStatus,
        list: activeList,
        remarks: pasteRemarks,
      });
      setSessionChanged((c) => c + res.updated);
      setShowPasteModal(false);
      setPasteNumbers('');
      setPasteRemarks('');
      loadRows();
      onGlobalRefresh();
      toast({
        title: `Bulk-paste updated ${res.updated} EMDs → ${pasteStatus}`,
        description:
          res.notFound.length > 0
            ? `${res.notFound.length} EMD number(s) not found in ${LIST_LABELS[activeList]}: ${res.notFound.slice(0, 5).join(', ')}`
            : 'All pasted EMD numbers matched cleanly.',
        variant: res.notFound.length > 0 ? 'warning' : 'success',
      });
    } catch (err) {
      toast({
        title: 'Bulk-paste failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleCreateEmd = async (e: React.FormEvent) => {
    e.preventDefault();
    const chosen = agentChoices.find((a) => a.id === newEmd.agentId);
    if (!chosen || !newEmd.number.trim()) return;
    try {
      await createEmdRecord({
        ...newEmd,
        list: activeList,
        clusterId: chosen.clusterId,
      });
      setShowAddModal(false);
      setNewEmd((p) => ({ ...p, number: '', reference: '', remarks: '' }));
      setSessionChanged((c) => c + 1);
      loadRows();
      onGlobalRefresh();
      toast({ title: `Added EMD ${newEmd.number}`, variant: 'success' });
    } catch (err) {
      toast({
        title: 'Failed to add EMD',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleSubmitTodaySignoff = async () => {
    if (!canEdit || !userId) return;
    setSubmittingSignoff(true);
    try {
      await submitDailyEmdUpdate({
        list: activeList,
        userId,
        emdsChecked: totalCount,
        emdsChanged: sessionChanged,
        note: signoffNote,
      });
      setSignoffNote('');
      onGlobalRefresh();
      toast({
        title: `Today's ${LIST_LABELS[activeList]} EMD Update Submitted!`,
        description: `The Boss Dashboard panel for ${LIST_LABELS[activeList]} is now GREEN live.`,
        variant: 'success',
      });
    } catch (err) {
      toast({
        title: 'Failed to submit update',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setSubmittingSignoff(false);
    }
  };

  const todaySignoff = todayUpdates.find((u) => u.list === activeList);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">
            Daily EMD Update Workflow
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Fast conflict-safe staff workbench · Inline edits stream to the Boss Dashboard in real time
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => setShowPasteModal(true)}>
            <ClipboardPaste className="h-3.5 w-3.5" /> Bulk-Paste EMD Numbers
          </Button>
          <Button size="sm" variant="primary" onClick={() => setShowAddModal(true)}>
            <Plus className="h-3.5 w-3.5" /> Add New EMD
          </Button>
        </div>
      </div>

      {/* List Switcher Tabs + Submit Today's Update Banner */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Card className="lg:col-span-5 p-4 flex flex-col justify-between gap-3">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Select List to Work On
          </span>
          <div className="grid grid-cols-3 gap-2">
            {AGENT_LISTS.map((l) => {
              const done = todayUpdates.some((u) => u.list === l);
              return (
                <button
                  key={l}
                  onClick={() => {
                    setActiveList(l);
                    setPage(0);
                    setSelectedIds(new Set());
                  }}
                  className={cn(
                    'flex flex-col items-center gap-1 rounded-xl border-2 p-2.5 text-xs font-bold transition-all cursor-pointer',
                    activeList === l
                      ? 'border-[#0b1b3a] bg-[#0b1b3a] text-white dark:border-sky-500 dark:bg-sky-600'
                      : 'border-slate-200 bg-white text-slate-700 hover:border-sky-300 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200'
                  )}
                >
                  <span>{LIST_LABELS[l]}</span>
                  <span
                    className={cn(
                      'text-[10px] font-semibold',
                      done ? 'text-emerald-400' : 'text-amber-400'
                    )}
                  >
                    {done ? '✓ Updated' : 'Pending'}
                  </span>
                </button>
              );
            })}
          </div>
        </Card>

        {/* Submit Today's Update Box */}
        <Card
          className={cn(
            'lg:col-span-7 p-4 flex flex-col justify-between gap-3 border-2',
            todaySignoff
              ? 'border-emerald-300 bg-emerald-50/50 dark:border-emerald-800 dark:bg-emerald-950/20'
              : 'border-sky-200 bg-sky-50/40 dark:border-sky-900 dark:bg-sky-950/20'
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ClipboardCheck className="h-4 w-4 text-sky-600" />
              <span className="text-sm font-bold text-slate-900 dark:text-white">
                Sign-Off: {LIST_LABELS[activeList]} Daily Update
              </span>
              <ListBadge list={activeList} />
            </div>
            {todaySignoff ? (
              <Badge variant="emerald">
                <CheckCircle2 className="h-3 w-3" /> Done by {todaySignoff.updatedByName} at{' '}
                {formatDateTime(todaySignoff.createdAt).slice(-5)}
              </Badge>
            ) : (
              <Badge variant="rose">Not Submitted Today</Badge>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={signoffNote}
              onChange={(e) => setSignoffNote(e.target.value)}
              placeholder={`Optional summary note (${sessionChanged} changes made this session)...`}
              className="flex-1 py-1.5 text-xs"
            />
            <Button
              variant="sky"
              size="sm"
              disabled={submittingSignoff || !canEdit}
              onClick={handleSubmitTodaySignoff}
            >
              <Send className="h-3.5 w-3.5" />
              {submittingSignoff
                ? 'Submitting...'
                : `Submit Today's ${LIST_LABELS[activeList]} Update`}
            </Button>
          </div>
        </Card>
      </div>

      {/* Filter & Bulk Bar */}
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
              placeholder="Fast search by EMD #, agent name/code, or PNR/AWB..."
              className="pl-9 py-1.5 text-xs"
            />
          </div>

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

          <span className="text-xs text-slate-500">
            {loading ? (
              <Loader2 className="inline h-3.5 w-3.5 animate-spin mr-1" />
            ) : null}
            {totalCount.toLocaleString()} EMDs
          </span>
        </div>

        {selectedIds.size > 0 && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2 dark:border-sky-800 dark:bg-sky-950/50">
            <span className="text-xs font-bold text-sky-800 dark:text-sky-300">
              {selectedIds.size} selected
            </span>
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
                Apply Bulk Status
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setSelectedIds(new Set())}>
                Clear
              </Button>
            </div>
          </div>
        )}
      </Card>

      {/* Fast Inline Grid */}
      <Card className="overflow-hidden">
        <div className="max-h-[55vh] overflow-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 bg-slate-50 text-[11px] font-semibold uppercase text-slate-500 dark:bg-slate-800">
              <tr>
                <th className="w-9 px-3 py-2.5">
                  <input
                    type="checkbox"
                    checked={rows.length > 0 && rows.every((r) => selectedIds.has(r.id))}
                    onChange={(e) =>
                      setSelectedIds(
                        e.target.checked ? new Set(rows.map((r) => r.id)) : new Set()
                      )
                    }
                  />
                </th>
                <th className="px-3 py-2.5">EMD Number</th>
                <th className="px-3 py-2.5">Agent / Cluster</th>
                <th className="px-3 py-2.5">Airline / Ref</th>
                <th className="px-3 py-2.5 text-right">Amount</th>
                <th className="px-3 py-2.5">Valid Until</th>
                <th className="px-3 py-2.5">Status (Inline)</th>
                <th className="px-3 py-2.5">Remarks (Auto-saves on blur)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-slate-400">
                    No matching EMDs in {LIST_LABELS[activeList]}.
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(r.id)}
                        onChange={(e) => {
                          const next = new Set(selectedIds);
                          if (e.target.checked) next.add(r.id);
                          else next.delete(r.id);
                          setSelectedIds(next);
                        }}
                      />
                    </td>
                    <td className="px-3 py-2 font-mono font-bold text-slate-900 dark:text-white">
                      {r.number}
                    </td>
                    <td className="px-3 py-2">
                      <p className="font-semibold truncate max-w-[200px]">{r.agentName}</p>
                      <p className="text-[10px] text-slate-400">
                        {r.agentCode} · {r.clusterName}
                      </p>
                    </td>
                    <td className="px-3 py-2">
                      <p>{r.airline}</p>
                      <p className="font-mono text-[10px] text-slate-400">{r.reference}</p>
                    </td>
                    <td className="px-3 py-2 text-right font-mono font-semibold whitespace-nowrap">
                      {r.currency} {r.amount.toLocaleString()}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <p>{formatDate(r.validUntil)}</p>
                      <span
                        className={cn(
                          'font-mono text-[10px] font-bold',
                          r.daysLeft < 0
                            ? 'text-rose-600'
                            : r.daysLeft <= expiryWarnDays
                              ? 'text-amber-600'
                              : 'text-emerald-600'
                        )}
                      >
                        {r.daysLeft}d
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <select
                        value={r.status}
                        onChange={(e) => handleInlineStatus(r, e.target.value as EmdStatus)}
                        className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-semibold dark:border-slate-700 dark:bg-slate-900 cursor-pointer"
                      >
                        {ALL_STATUSES.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-3 py-2">
                      <input
                        defaultValue={r.remarks}
                        key={`${r.id}-${r.updatedAt}`}
                        onBlur={(e) => handleRemarksBlur(r, e.target.value)}
                        placeholder="Add remark..."
                        className="w-full min-w-[160px] rounded-lg border border-transparent bg-transparent px-2 py-1 text-xs hover:border-slate-200 focus:border-sky-500 focus:bg-white focus:outline-none dark:hover:border-slate-700 dark:focus:bg-slate-900"
                      />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="flex items-center justify-between border-t border-slate-200 px-4 py-2.5 text-xs dark:border-slate-800">
          <span className="text-slate-500">
            Page {page + 1} of {Math.max(1, Math.ceil(totalCount / 60))}
          </span>
          <div className="flex gap-2">
            <Button size="xs" variant="outline" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
              Previous
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={(page + 1) * 60 >= totalCount}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      </Card>

      {/* Bulk-Paste EMD Numbers Modal */}
      <Modal
        open={showPasteModal}
        onClose={() => setShowPasteModal(false)}
        title={`Bulk-Paste EMD Numbers (${LIST_LABELS[activeList]})`}
        subtitle="Paste EMD numbers (one per line or comma-separated) to update their status in one batch."
      >
        <div className="space-y-4">
          <textarea
            rows={7}
            value={pasteNumbers}
            onChange={(e) => setPasteNumbers(e.target.value)}
            placeholder={`214-4510928374\n176-8000000001\n157-3322110099`}
            className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-xs focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
          />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="text-xs font-semibold">Target Status</label>
              <Select
                className="mt-1 w-full"
                value={pasteStatus}
                onChange={(e) => setPasteStatus(e.target.value as EmdStatus)}
              >
                {ALL_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label className="text-xs font-semibold">Optional Remark</label>
              <Input
                className="mt-1"
                value={pasteRemarks}
                onChange={(e) => setPasteRemarks(e.target.value)}
                placeholder="e.g. Verified in BSP link"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setShowPasteModal(false)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={handleBulkPasteSubmit}>
              Apply Bulk-Paste Update
            </Button>
          </div>
        </div>
      </Modal>

      {/* Quick Add EMD Modal */}
      <Modal
        open={showAddModal}
        onClose={() => setShowAddModal(false)}
        title={`Add New ${LIST_LABELS[activeList]} EMD`}
      >
        <form onSubmit={handleCreateEmd} className="space-y-3.5">
          <div>
            <label className="text-xs font-semibold">Search &amp; Pick Agent *</label>
            <Input
              className="mt-1 mb-1.5 py-1.5 text-xs"
              placeholder="Type agent name or code to filter..."
              value={agentLookupSearch}
              onChange={(e) => setAgentLookupSearch(e.target.value)}
            />
            <Select
              required
              className="w-full"
              value={newEmd.agentId}
              onChange={(e) => setNewEmd((p) => ({ ...p, agentId: e.target.value }))}
            >
              <option value="">Select {LIST_LABELS[activeList]} agency...</option>
              {agentChoices.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.code} · {a.city})
                </option>
              ))}
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold">EMD Number *</label>
              <Input
                required
                className="mt-1 font-mono"
                value={newEmd.number}
                onChange={(e) => setNewEmd((p) => ({ ...p, number: e.target.value }))}
              />
            </div>
            <div>
              <label className="text-xs font-semibold">Airline</label>
              <Input
                className="mt-1"
                value={newEmd.airline}
                onChange={(e) => setNewEmd((p) => ({ ...p, airline: e.target.value }))}
              />
            </div>
            <div>
              <label className="text-xs font-semibold">Ref / AWB</label>
              <Input
                className="mt-1 font-mono"
                value={newEmd.reference}
                onChange={(e) => setNewEmd((p) => ({ ...p, reference: e.target.value }))}
              />
            </div>
            <div>
              <label className="text-xs font-semibold">Amount</label>
              <Input
                type="number"
                className="mt-1"
                value={newEmd.amount}
                onChange={(e) => setNewEmd((p) => ({ ...p, amount: Number(e.target.value) }))}
              />
            </div>
            <div>
              <label className="text-xs font-semibold">Issue Date</label>
              <Input
                type="date"
                className="mt-1"
                value={newEmd.issueDate}
                onChange={(e) => setNewEmd((p) => ({ ...p, issueDate: e.target.value }))}
              />
            </div>
            <div>
              <label className="text-xs font-semibold">Valid Until</label>
              <Input
                type="date"
                className="mt-1"
                value={newEmd.validUntil}
                onChange={(e) => setNewEmd((p) => ({ ...p, validUntil: e.target.value }))}
              />
            </div>
          </div>
          <div>
            <label className="text-xs font-semibold">Remarks</label>
            <Input
              className="mt-1"
              value={newEmd.remarks}
              onChange={(e) => setNewEmd((p) => ({ ...p, remarks: e.target.value }))}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setShowAddModal(false)}>
              Cancel
            </Button>
            <Button type="submit">Save EMD</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
