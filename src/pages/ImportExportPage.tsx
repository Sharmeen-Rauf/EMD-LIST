import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  GitMerge,
  Layers,
  Loader2,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import {
  batchUpsertImportedAgents,
  fetchAgentsForOverlapCheck,
} from '@/repositories/agentsRepo';
import { batchUpsertEmds, fetchAgentLookupForEmdImport } from '@/repositories/emdsRepo';
import { exportAllThreeLiveWorkbooks, exportLiveListWorkbook } from '@/repositories/exportRepo';
import { saveAppSettings } from '@/repositories/settingsRepo';
import {
  AGENT_LISTS,
  getPoolForList,
  LIST_LABELS,
  POOL_SHORT_LABELS,
  type Agent,
  type AgentList,
  type AppSettings,
  type EmdStatus,
  type UserProfile,
} from '@/types/crm';
import {
  Badge,
  Button,
  Card,
  FinalStatusBadge,
  ListBadge,
  Select,
} from '@/components/ui/primitives';
import { normalizeDateInput } from '@/utils/date';
import {
  autoMapRealFileColumns,
  downloadAgentsTemplate,
  downloadEmdsTemplate,
  parseSpreadsheetFile,
} from '@/utils/excelUtils';
import {
  detectCrossListOverlaps,
  getDeliverableContacts,
  normalizeAgencyName,
  normalizeEmail,
  prepareImportedAgents,
  type CrossListOverlapMatch,
} from '@/utils/normalize';
import { cn } from '@/utils/cn';

type ImportMode = 'agents' | 'emds';

const AGENT_MAP_FIELDS_BY_LIST: Record<AgentList, Array<{ key: string; label: string }>> = {
  IATA: [
    { key: 'name', label: 'Name (Agency) *' },
    { key: 'code', label: 'Code (IATA)' },
    { key: 'email', label: 'E-mail' },
    { key: 'cluster', label: 'Cluster / Group No (Preserve!)' },
    { key: 'phone', label: 'Phone' },
    { key: 'city', label: 'City' },
    { key: 'finalStatus', label: 'Final_Status' },
    { key: 'agentType', label: 'Type (HE/AE)' },
    { key: 'cash', label: 'Cash (YES/NO)' },
    { key: 'registerDate', label: 'Register date' },
    { key: 'address1', label: 'Address 1' },
    { key: 'notes', label: 'Notes' },
  ],
  NON_IATA: [
    { key: 'name', label: 'Agency *' },
    { key: 'sr', label: 'Sr (for Internal ID)' },
    { key: 'contactPerson', label: 'Representative' },
    { key: 'email', label: 'Email' },
    { key: 'cluster', label: 'Cluster / Group No (Preserve!)' },
    { key: 'phone', label: 'Phone' },
    { key: 'city', label: 'City' },
    { key: 'zone', label: 'Zone (North/South)' },
    { key: 'agentType', label: 'Type (Corp/Assoc)' },
    { key: 'finalStatus', label: 'Final_Status' },
    { key: 'notes', label: 'Notes' },
  ],
  CARGO: [
    { key: 'name', label: 'Company *' },
    { key: 'code', label: 'Member No' },
    { key: 'email', label: 'Email' },
    { key: 'cluster', label: 'Cluster / Group No (Preserve!)' },
    { key: 'contactPerson', label: 'Representative' },
    { key: 'designation', label: 'Designation' },
    { key: 'memberClass', label: 'Class (Corp/Assoc)' },
    { key: 'region', label: 'Region (Region A/B)' },
    { key: 'city', label: 'City' },
    { key: 'phone', label: 'Phone' },
    { key: 'cell', label: 'Cell' },
    { key: 'finalStatus', label: 'Final_Status' },
    { key: 'notes', label: 'Notes' },
  ],
};

const EMD_MAP_FIELDS = [
  { key: 'number', label: 'EMD Number *' },
  { key: 'agentCode', label: 'Agent Code / Member No' },
  { key: 'email', label: 'Agent Email (fallback)' },
  { key: 'agentName', label: 'Agent Name (fallback)' },
  { key: 'airline', label: 'Airline' },
  { key: 'reference', label: 'Reference / AWB' },
  { key: 'amount', label: 'Amount' },
  { key: 'currency', label: 'Currency' },
  { key: 'issueDate', label: 'Issue Date' },
  { key: 'validUntil', label: 'Valid Until' },
  { key: 'status', label: 'Status' },
  { key: 'remarks', label: 'Remarks' },
];

export function ImportExportPage({
  settings,
  onGlobalRefresh,
}: {
  settings: AppSettings;
  profiles: UserProfile[];
  onGlobalRefresh: () => void;
}) {
  const { canEdit, canAdmin } = useAuth();
  const { toast } = useToast();

  const [importMode, setImportMode] = useState<ImportMode>('agents');
  const [importList, setImportList] = useState<AgentList>('IATA');

  // PRESERVE THE RUNNING SYSTEM (do NOT re-cluster blindly!)
  const [preserveExistingClusters, setPreserveExistingClusters] = useState(true);
  const [autoPlaceNewUnassigned, setAutoPlaceNewUnassigned] = useState(true);

  const [fileName, setFileName] = useState('');
  const [sheetName, setSheetName] = useState('');
  const [headers, setHeaders] = useState<string[]>([]);
  const [rawRows, setRawRows] = useState<Record<string, unknown>[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});

  const [existingOtherAgents, setExistingOtherAgents] = useState<Agent[]>([]);
  const [checkingOverlap, setCheckingOverlap] = useState(false);
  const [dedupePassengerKeepIata, setDedupePassengerKeepIata] = useState(true);
  const [showOverlapTable, setShowOverlapTable] = useState(false);

  const [emdLookup, setEmdLookup] = useState<Awaited<
    ReturnType<typeof fetchAgentLookupForEmdImport>
  > | null>(null);

  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; stage: string } | null>(
    null
  );
  const [exportingList, setExportingList] = useState<AgentList | 'ALL' | null>(null);

  const resetUpload = () => {
    setFileName('');
    setSheetName('');
    setHeaders([]);
    setRawRows([]);
    setMapping({});
    setShowOverlapTable(false);
    setProgress(null);
  };

  useEffect(() => {
    if (importMode !== 'agents' || rawRows.length === 0) return;
    const compareLists: AgentList[] =
      importList === 'NON_IATA'
        ? ['IATA']
        : importList === 'CARGO'
          ? ['IATA', 'NON_IATA']
          : ['NON_IATA'];
    setCheckingOverlap(true);
    fetchAgentsForOverlapCheck(compareLists)
      .then(setExistingOtherAgents)
      .catch(() => setExistingOtherAgents([]))
      .finally(() => setCheckingOverlap(false));
  }, [importMode, importList, rawRows.length]);

  useEffect(() => {
    if (importMode !== 'emds' || rawRows.length === 0) return;
    fetchAgentLookupForEmdImport()
      .then(setEmdLookup)
      .catch(() => {});
  }, [importMode, rawRows.length]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = await parseSpreadsheetFile(file);
      setFileName(file.name);
      setSheetName(parsed.sheetName);
      setHeaders(parsed.headers);
      setRawRows(parsed.rows);

      if (importMode === 'agents') {
        setMapping(autoMapRealFileColumns(parsed.headers, importList));
      } else {
        const find = (keys: string[]) => {
          for (const k of keys) {
            const hit = parsed.headers.find(
              (h) =>
                h.toLowerCase().replace(/[^a-z0-9]/g, '') ===
                k.toLowerCase().replace(/[^a-z0-9]/g, '')
            );
            if (hit) return hit;
          }
          return '';
        };
        setMapping({
          number: find(['EMD Number', 'EMD', 'Number', 'Document']),
          agentCode: find(['Agent Code', 'Code', 'Member No', 'IATA Code']),
          email: find(['Email', 'E-mail', 'Agent Email']),
          agentName: find(['Agent Name', 'Name', 'Agency', 'Company']),
          airline: find(['Airline', 'Carrier']),
          reference: find(['Reference / AWB', 'Reference', 'PNR', 'AWB']),
          amount: find(['Amount', 'Value']),
          currency: find(['Currency', 'Curr']),
          issueDate: find(['Issue Date', 'Issued']),
          validUntil: find(['Valid Until', 'Expiry', 'Valid Date']),
          status: find(['Status']),
          remarks: find(['Remarks', 'Notes', 'Note']),
        });
      }
      setDedupePassengerKeepIata(true);
      toast({
        title: `Loaded ${parsed.rows.length.toLocaleString()} rows from "${parsed.sheetName}"`,
        variant: 'info',
      });
    } catch (err) {
      toast({
        title: 'Failed to parse spreadsheet',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
    e.target.value = '';
  };

  const importPool = getPoolForList(importList);

  const preparedAgents = useMemo(() => {
    if (importMode !== 'agents' || rawRows.length === 0) return null;
    return prepareImportedAgents({
      rows: rawRows,
      list: importList,
      mapping,
      namingPattern: settings.namingPatternByPool[importPool],
    });
  }, [importMode, rawRows, importList, mapping, settings.namingPatternByPool, importPool]);

  const overlaps: CrossListOverlapMatch[] = useMemo(() => {
    if (!preparedAgents || existingOtherAgents.length === 0) return [];
    const targetLists: AgentList[] =
      importList === 'NON_IATA'
        ? ['IATA']
        : importList === 'CARGO'
          ? ['IATA', 'NON_IATA']
          : ['NON_IATA'];
    return detectCrossListOverlaps(preparedAgents.agents, existingOtherAgents, targetLists);
  }, [preparedAgents, existingOtherAgents, importList]);

  // Passenger email duplicates specifically (matched by Email against IATA)
  const passengerEmailOverlapIds = useMemo(
    () =>
      new Set(
        overlaps
          .filter((o) => o.matchReason === 'Email' || o.matchReason === 'Email & Name')
          .map((o) => o.candidateAgent.id)
      ),
    [overlaps]
  );

  const finalAgentsToCommit = useMemo(() => {
    if (!preparedAgents) return [];
    if (importList === 'NON_IATA' && dedupePassengerKeepIata && passengerEmailOverlapIds.size > 0) {
      return preparedAgents.agents.filter((a) => !passengerEmailOverlapIds.has(a.id));
    }
    return preparedAgents.agents;
  }, [preparedAgents, importList, dedupePassengerKeepIata, passengerEmailOverlapIds]);

  const stats = useMemo(() => {
    if (!preparedAgents) return null;
    const activeBefore = preparedAgents.agents.filter((a) => a.finalStatus === 'Active').length;
    const activeAfter = finalAgentsToCommit.filter((a) => a.finalStatus === 'Active').length;
    const activeContactsAfter = finalAgentsToCommit.reduce(
      (s, a) => s + getDeliverableContacts(a, false).length,
      0
    );
    return {
      activeBefore,
      activeAfter,
      activeContactsAfter,
      doubtful: finalAgentsToCommit.filter((a) => a.finalStatus === 'Doubtful').length,
      archived: finalAgentsToCommit.filter(
        (a) => a.finalStatus === 'Dead' || a.finalStatus === 'No Email'
      ).length,
      emailOverlapCount: passengerEmailOverlapIds.size,
      totalOverlapCount: overlaps.length,
    };
  }, [preparedAgents, finalAgentsToCommit, overlaps.length, passengerEmailOverlapIds.size]);

  const emdValidation = useMemo(() => {
    if (importMode !== 'emds' || rawRows.length === 0 || !emdLookup) return null;
    const validStatuses: EmdStatus[] = ['Active', 'Used', 'Expired', 'Refunded', 'Cancelled'];
    const matched: Array<{
      emd_number: string;
      agent_id: string;
      cluster_id: string | null;
      list: AgentList;
      airline: string;
      reference_awb: string;
      amount: number;
      currency: string;
      issue_date: string;
      valid_until: string;
      status: EmdStatus;
      remarks: string;
    }> = [];
    const unmatched: Array<{ row: number; emdNumber: string; lookup: string; reason: string }> = [];

    rawRows.forEach((r, idx) => {
      const num = String(r[mapping.number] ?? '').trim();
      const rawCode = String(r[mapping.agentCode] ?? '').trim();
      const rawEmail = normalizeEmail(r[mapping.email]);
      const rawName = String(r[mapping.agentName] ?? '').trim();

      if (!num) {
        unmatched.push({ row: idx + 2, emdNumber: '(blank)', lookup: rawCode || rawEmail, reason: 'Missing EMD Number' });
        return;
      }

      const ref =
        (rawCode && emdLookup.byCode.get(rawCode.toLowerCase())) ||
        (rawEmail && emdLookup.byEmail.get(rawEmail)) ||
        (rawName && emdLookup.byName.get(normalizeAgencyName(rawName)));

      if (!ref) {
        unmatched.push({
          row: idx + 2,
          emdNumber: num,
          lookup: rawCode || rawEmail || rawName || '(none)',
          reason: 'No matching agent in Supabase by Code, Email, or Name',
        });
        return;
      }

      const sRaw = String(r[mapping.status] ?? 'Active').trim();
      const status = validStatuses.find((s) => s.toLowerCase() === sRaw.toLowerCase()) ?? 'Active';

      matched.push({
        emd_number: num,
        agent_id: ref.id,
        cluster_id: ref.clusterId,
        list: ref.list,
        airline: String(r[mapping.airline] ?? 'PK - PIA').trim() || 'PK - PIA',
        reference_awb: String(r[mapping.reference] ?? '').trim(),
        amount: Number(String(r[mapping.amount] ?? '0').replace(/,/g, '')) || 0,
        currency: String(r[mapping.currency] ?? 'PKR').trim() || 'PKR',
        issue_date: normalizeDateInput(r[mapping.issueDate]),
        valid_until: normalizeDateInput(r[mapping.validUntil]),
        status,
        remarks: String(r[mapping.remarks] ?? '').trim(),
      });
    });

    return { matched, unmatched };
  }, [importMode, rawRows, mapping, emdLookup]);

  const handleCommitAgents = async () => {
    if (!stats || finalAgentsToCommit.length === 0) return;
    setImporting(true);
    try {
      const res = await batchUpsertImportedAgents({
        agents: finalAgentsToCommit,
        list: importList,
        preserveExistingClusters,
        autoPlaceUnassigned: autoPlaceNewUnassigned,
        poolSizeLimit: settings.clusterSizeByPool[importPool],
        onProgress: (done, total, stage) => setProgress({ done, total, stage }),
      });

      const totalMerged =
        res.passengerDuplicatesMerged +
        (importList === 'NON_IATA' && dedupePassengerKeepIata ? stats.emailOverlapCount : 0);

      if (canAdmin && (totalMerged > 0 || importList === 'NON_IATA')) {
        const nextOverlap = {
          ...settings.overlapStats,
          passengerDuplicatesMerged:
            (settings.overlapStats.passengerDuplicatesMerged || 0) + totalMerged,
          nonIataRawActive:
            importList === 'NON_IATA' ? stats.activeBefore : settings.overlapStats.nonIataRawActive,
          nonIataResolvedToIata:
            importList === 'NON_IATA' ? totalMerged : settings.overlapStats.nonIataResolvedToIata,
          lastResolvedAt: new Date().toISOString(),
        };
        await saveAppSettings({ overlapStats: nextOverlap });
      }

      onGlobalRefresh();
      const notes: string[] = [
        `${res.contactsInserted.toLocaleString()} emails saved`,
        res.preservedClustersCreated > 0
          ? `${res.preservedClustersCreated} existing clusters preserved`
          : '',
        totalMerged > 0 ? `${totalMerged} Passenger duplicate emails merged (IATA tag kept)` : '',
        res.unassignedDueToFullPool > 0
          ? `${res.unassignedDueToFullPool} new emails unassigned (pool full — create next cluster)`
          : '',
        res.errors.length > 0 ? `Error: ${res.errors[0]}` : '',
      ].filter(Boolean);

      toast({
        title:
          res.upserted === 0 && res.errors.length > 0
            ? `Import failed (0 ${LIST_LABELS[importList]} records committed)`
            : `Imported ${res.upserted.toLocaleString()} ${LIST_LABELS[importList]} records`,
        description: notes.join(' · '),
        variant:
          res.upserted === 0 && res.errors.length > 0
            ? 'error'
            : res.unassignedDueToFullPool > 0 || res.errors.length > 0
              ? 'warning'
              : 'success',
      });
      if (res.upserted > 0) resetUpload();
    } catch (err) {
      toast({
        title: 'Import failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setImporting(false);
    }
  };

  const handleCommitEmds = async () => {
    if (!emdValidation || emdValidation.matched.length === 0) return;
    setImporting(true);
    try {
      const res = await batchUpsertEmds(emdValidation.matched, (done, total) =>
        setProgress({ done, total, stage: `Uploading EMDs (${done}/${total})...` })
      );
      onGlobalRefresh();
      toast({
        title: `Imported ${res.upserted.toLocaleString()} EMDs to Supabase`,
        description:
          emdValidation.unmatched.length > 0
            ? `${emdValidation.unmatched.length} unmatched rows skipped.`
            : 'All EMDs matched cleanly.',
        variant: 'success',
      });
      resetUpload();
    } catch (err) {
      toast({
        title: 'EMD import failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setImporting(false);
    }
  };

  const handleExportOne = async (list: AgentList) => {
    setExportingList(list);
    try {
      await exportLiveListWorkbook(list);
      toast({ title: `Exported ${LIST_LABELS[list]} 7-sheet workbook`, variant: 'success' });
    } catch (err) {
      toast({
        title: 'Export failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setExportingList(null);
    }
  };

  const handleExportAll = async () => {
    setExportingList('ALL');
    try {
      await exportAllThreeLiveWorkbooks();
      toast({ title: 'Exported IATA, Non-IATA & Cargo workbooks', variant: 'success' });
    } catch (err) {
      toast({
        title: 'Export failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setExportingList(null);
    }
  };

  const mapFields =
    importMode === 'agents' ? AGENT_MAP_FIELDS_BY_LIST[importList] : EMD_MAP_FIELDS;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">
          Import / Export Center
        </h1>
        <p className="text-xs text-slate-500">
          Preserves existing Cluster / Group No assignments from your sheets (no blind re-clustering) · Deduplicates Passenger pool emails (IATA tag wins).
        </p>
      </div>

      {/* LIVE EXPORTS */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        {AGENT_LISTS.map((list) => (
          <Card key={list} className="p-5 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <ListBadge list={list} />
                <FileSpreadsheet className="h-5 w-5 text-emerald-600" />
              </div>
              <h2 className="mt-3 text-sm font-bold">{LIST_LABELS[list]} Workbook (.xlsx)</h2>
              <p className="mt-1 text-xs text-slate-500 leading-relaxed">
                7 live sheets with <strong>Type</strong> &amp; <strong>Pool</strong> tags: Summary, Clusters, Agents, EMD Status, EMD History, Posts Log, Today Tracker.
              </p>
            </div>
            <Button
              className="mt-4 w-full"
              size="sm"
              variant="primary"
              disabled={exportingList !== null}
              onClick={() => handleExportOne(list)}
            >
              {exportingList === list ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              Export {LIST_LABELS[list]}
            </Button>
          </Card>
        ))}

        <Card className="p-5 flex flex-col justify-between">
          <div>
            <Badge variant="sky">Management Pack</Badge>
            <h2 className="mt-3 text-sm font-bold">Export Everything (All 3)</h2>
            <p className="mt-1 text-xs text-slate-500 leading-relaxed">
              Downloads IATA, Non-IATA, and Cargo workbooks directly from live Supabase tables.
            </p>
          </div>
          <Button
            className="mt-4 w-full"
            size="sm"
            variant="sky"
            disabled={exportingList !== null}
            onClick={handleExportAll}
          >
            {exportingList === 'ALL' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            Export All 3 Workbooks
          </Button>
        </Card>
      </div>

      {/* IMPORT WIZARD (ADMIN & STAFF ONLY) */}
      {canEdit && (
        <Card className="p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold">
                Idempotent Real Excel Import (Preserves Existing Clusters)
              </h2>
              <p className="text-xs text-slate-500">
                Include a <code>Cluster</code> or <code>Group No</code> column (e.g. <code>PAX-01..PAX-18</code>, <code>CGO-01..CGO-04</code>) to load your running clusters verbatim. Duplicate Passenger emails automatically keep the <strong>IATA</strong> tag.
              </p>
            </div>
            <div className="flex gap-2">
              <Button size="xs" variant="outline" onClick={() => downloadAgentsTemplate(importList)}>
                <Download className="h-3.5 w-3.5" /> {LIST_LABELS[importList]} Template
              </Button>
              <Button size="xs" variant="outline" onClick={downloadEmdsTemplate}>
                <Download className="h-3.5 w-3.5" /> EMD Template
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1 dark:border-slate-700 dark:bg-slate-800">
              <button
                onClick={() => {
                  setImportMode('agents');
                  resetUpload();
                }}
                className={cn(
                  'rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer',
                  importMode === 'agents'
                    ? 'bg-[#0b1b3a] text-white dark:bg-sky-600'
                    : 'text-slate-600 dark:text-slate-300'
                )}
              >
                Import Agents
              </button>
              <button
                onClick={() => {
                  setImportMode('emds');
                  resetUpload();
                }}
                className={cn(
                  'rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer',
                  importMode === 'emds'
                    ? 'bg-[#0b1b3a] text-white dark:bg-sky-600'
                    : 'text-slate-600 dark:text-slate-300'
                )}
              >
                Import EMDs
              </button>
            </div>

            {importMode === 'agents' && (
              <div className="inline-flex gap-1 rounded-xl border border-slate-200 bg-white p-1 dark:border-slate-700 dark:bg-slate-900">
                {AGENT_LISTS.map((l) => (
                  <button
                    key={l}
                    onClick={() => {
                      setImportList(l);
                      resetUpload();
                    }}
                    className={cn(
                      'rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer',
                      importList === l
                        ? l === 'IATA'
                          ? 'bg-blue-600 text-white'
                          : l === 'NON_IATA'
                            ? 'bg-orange-500 text-white'
                            : 'bg-emerald-600 text-white'
                        : 'text-slate-600 dark:text-slate-300'
                    )}
                  >
                    {l === 'IATA' ? 'IATA (Passenger Pool)' : l === 'NON_IATA' ? 'Non-IATA (Passenger Pool)' : 'Cargo (Cargo Pool)'}
                  </button>
                ))}
              </div>
            )}

            <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border-2 border-dashed border-sky-400 bg-sky-50/70 px-5 py-2 text-xs font-bold text-sky-800 hover:bg-sky-100/70 dark:border-sky-600 dark:bg-sky-950/40 dark:text-sky-300">
              <Upload className="h-4 w-4" />
              {fileName ? `${fileName} (${sheetName})` : 'Upload Excel / CSV'}
              <input
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={handleFileUpload}
                className="hidden"
              />
            </label>
          </div>

          {headers.length > 0 && (
            <div className="space-y-4 border-t border-slate-200 pt-4 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase text-slate-500">
                  Sheet &quot;{sheetName}&quot; · {rawRows.length.toLocaleString()} rows →{' '}
                  {POOL_SHORT_LABELS[importPool]} Pool
                </span>
                {importMode === 'agents' && (
                  <div className="flex flex-wrap items-center gap-4 text-xs">
                    <label className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={preserveExistingClusters}
                        onChange={(e) => setPreserveExistingClusters(e.target.checked)}
                      />
                      <Layers className="h-3.5 w-3.5" /> Preserve existing Cluster / Group No (do NOT re-cluster)
                    </label>
                    <label className="inline-flex items-center gap-1.5 font-medium text-slate-600 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoPlaceNewUnassigned}
                        onChange={(e) => setAutoPlaceNewUnassigned(e.target.checked)}
                      />
                      Auto-place brand-new unassigned emails into open clusters
                    </label>
                  </div>
                )}
              </div>

              {/* Detected Existing Clusters Info Pill */}
              {importMode === 'agents' && preparedAgents && preparedAgents.detectedClusterNames.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                  <span>
                    Detected <strong>{preparedAgents.detectedClusterNames.length}</strong> existing clusters in sheet (
                    <strong>{preparedAgents.rowsWithExistingCluster.toLocaleString()}</strong> rows):{' '}
                    <span className="font-mono">
                      {preparedAgents.detectedClusterNames.slice(0, 8).join(', ')}
                      {preparedAgents.detectedClusterNames.length > 8 ? '...' : ''}
                    </span>
                    . They will be kept exactly as-is.
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                {mapFields.map((f) => (
                  <div key={f.key}>
                    <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      {f.label}
                    </label>
                    <Select
                      className="mt-0.5 w-full py-1.5 text-xs"
                      value={mapping[f.key] ?? ''}
                      onChange={(e) => setMapping((p) => ({ ...p, [f.key]: e.target.value }))}
                    >
                      <option value="">-- Skip / Auto --</option>
                      {headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </Select>
                  </div>
                ))}
              </div>

              {/* Passenger Pool Overlap Review Banner */}
              {importMode === 'agents' && checkingOverlap && (
                <p className="text-xs text-sky-600">
                  <Loader2 className="inline h-3.5 w-3.5 animate-spin mr-1" /> Checking Passenger Pool email overlaps in Supabase...
                </p>
              )}

              {importMode === 'agents' && !checkingOverlap && overlaps.length > 0 && stats && (
                <div className="rounded-2xl border-2 border-amber-300 bg-amber-50/80 p-4 dark:border-amber-700 dark:bg-amber-950/30 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <ShieldAlert className="mt-0.5 h-5 w-5 text-amber-600 shrink-0" />
                      <div>
                        <h4 className="text-sm font-extrabold text-amber-950 dark:text-amber-200">
                          Passenger Pool Dedupe: {stats.emailOverlapCount} duplicate email(s) found ({overlaps.length} total matches)
                        </h4>
                        <p className="mt-0.5 text-xs text-amber-900/80 dark:text-amber-300">
                          Same email appears only ONCE in the Passenger Pool — duplicate emails automatically keep the <strong>IATA</strong> tag.
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {importList === 'NON_IATA' && (
                        <Button
                          size="sm"
                          variant={dedupePassengerKeepIata ? 'primary' : 'outline'}
                          onClick={() => setDedupePassengerKeepIata(true)}
                        >
                          <GitMerge className="h-3.5 w-3.5" /> Merge &amp; Keep IATA Tag ({stats.emailOverlapCount})
                        </Button>
                      )}
                      <Button size="xs" variant="ghost" onClick={() => setShowOverlapTable((v) => !v)}>
                        {showOverlapTable ? 'Hide' : 'Inspect'}
                      </Button>
                    </div>
                  </div>

                  {showOverlapTable && (
                    <div className="max-h-48 overflow-auto rounded-xl border border-amber-200 bg-white dark:bg-slate-900">
                      <table className="w-full text-left text-xs">
                        <thead className="sticky top-0 bg-amber-50 text-[10px] uppercase dark:bg-slate-800">
                          <tr>
                            <th className="px-3 py-1.5">Incoming</th>
                            <th className="px-3 py-1.5">Matched Existing</th>
                            <th className="px-3 py-1.5">Reason</th>
                            <th className="px-3 py-1.5">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {overlaps.slice(0, 80).map((o, i) => (
                            <tr key={i}>
                              <td className="px-3 py-1.5 font-semibold">{o.candidateAgent.name}</td>
                              <td className="px-3 py-1.5">
                                {o.matchedExistingAgent.name}{' '}
                                <ListBadge list={o.matchedExistingAgent.list} />
                              </td>
                              <td className="px-3 py-1.5">
                                <Badge variant="amber">{o.matchReason}</Badge>
                              </td>
                              <td className="px-3 py-1.5">
                                <FinalStatusBadge status={o.candidateAgent.finalStatus} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {/* Progress Bar */}
              {progress && (
                <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3.5 space-y-1.5 dark:border-sky-800 dark:bg-sky-950/30">
                  <div className="flex justify-between text-xs font-semibold text-sky-800 dark:text-sky-300">
                    <span>{progress.stage}</span>
                    <span>
                      {progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0}%
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-sky-200 dark:bg-sky-900">
                    <div
                      className="h-full rounded-full bg-sky-600 transition-all"
                      style={{
                        width: `${progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Commit Agents Panel */}
              {importMode === 'agents' && preparedAgents && stats && (
                <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-800/40 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap gap-4 text-xs">
                    <span>
                      Active {importList === 'CARGO' ? 'Companies' : 'Agents'}:{' '}
                      <strong className="text-emerald-600">{stats.activeAfter.toLocaleString()}</strong>
                    </span>
                    <span>
                      Deliverable Emails:{' '}
                      <strong className="text-sky-600">{stats.activeContactsAfter.toLocaleString()}</strong>
                    </span>
                    <span>
                      Doubtful: <strong className="text-amber-600">{stats.doubtful}</strong>
                    </span>
                    <span>
                      Archived: <strong className="text-slate-500">{stats.archived}</strong>
                    </span>
                    {preparedAgents.mergedDuplicateEmails.length > 0 && (
                      <span className="text-amber-600">
                        In-sheet dupes merged: <strong>{preparedAgents.mergedDuplicateEmails.length}</strong>
                      </span>
                    )}
                  </div>
                  <Button variant="primary" onClick={handleCommitAgents} disabled={importing}>
                    {importing ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4" />
                    )}
                    Commit {finalAgentsToCommit.length.toLocaleString()} {LIST_LABELS[importList]} Records
                  </Button>
                </div>
              )}

              {/* Commit EMDs Panel */}
              {importMode === 'emds' && emdValidation && (
                <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-800/40 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-4 text-xs">
                    <span className="text-emerald-700 font-semibold">
                      Matched EMDs: <strong>{emdValidation.matched.length.toLocaleString()}</strong>
                    </span>
                    {emdValidation.unmatched.length > 0 && (
                      <span className="inline-flex items-center gap-1 text-amber-700 font-semibold">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        Unmatched: <strong>{emdValidation.unmatched.length}</strong>
                      </span>
                    )}
                  </div>
                  <Button
                    variant="primary"
                    onClick={handleCommitEmds}
                    disabled={importing || emdValidation.matched.length === 0}
                  >
                    {importing ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4" />
                    )}
                    Commit {emdValidation.matched.length.toLocaleString()} EMDs
                  </Button>
                </div>
              )}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
