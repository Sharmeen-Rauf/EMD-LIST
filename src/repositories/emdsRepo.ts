import { supabase } from '@/lib/supabase';
import type {
  AgentList,
  ComputedEmd,
  EmdFlag,
  EmdHistoryEntry,
  EmdStatus,
  ListFilter,
} from '@/types/crm';
import { addDaysISO, diffDaysISO, getTodayISO } from '@/utils/date';
import { normalizeAgencyName, normalizeEmail } from '@/utils/normalize';

export interface EmdsPageQuery {
  listFilter: ListFilter;
  clusterId?: string;
  status?: 'All' | EmdStatus;
  flag?: 'All' | EmdFlag;
  airline?: string;
  expiredStillActiveOnly?: boolean;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  sortBy?: 'valid_until' | 'issue_date' | 'amount' | 'emd_number' | 'updated_at';
  sortDesc?: boolean;
  expiryWarnDays?: number;
  page: number;
  pageSize: number;
}

export interface EmdsPageResult {
  rows: ComputedEmd[];
  totalCount: number;
}

function mapEmdRow(r: Record<string, unknown>, expiryWarnDays: number): ComputedEmd {
  const today = getTodayISO();
  const ag = r.agents as { name?: string; code?: string } | null;
  const cl = r.clusters as { name?: string } | null;
  const updProf = r.updated_by_profile as { full_name?: string } | null;
  const validUntil = String(r.valid_until);
  const daysLeft = diffDaysISO(validUntil, today);
  const status = r.status as EmdStatus;

  let flag: EmdFlag = 'OK';
  if (status === 'Expired' || (status === 'Active' && daysLeft < 0)) {
    flag = 'Expired';
  } else if (status === 'Active' && daysLeft >= 0 && daysLeft <= expiryWarnDays) {
    flag = 'Expiring Soon';
  }

  return {
    id: String(r.id),
    number: String(r.emd_number),
    agentId: String(r.agent_id),
    list: r.list as AgentList,
    clusterId: r.cluster_id ? String(r.cluster_id) : null,
    airline: String(r.airline ?? ''),
    reference: String(r.reference_awb ?? ''),
    amount: Number(r.amount ?? 0),
    currency: String(r.currency ?? 'PKR'),
    issueDate: String(r.issue_date),
    validUntil,
    status,
    remarks: String(r.remarks ?? ''),
    createdAt: r.created_at ? String(r.created_at) : undefined,
    updatedAt: String(r.updated_at ?? ''),
    updatedByName: updProf?.full_name ?? undefined,
    history: [],
    agentName: ag?.name ?? 'Unknown Agent',
    agentCode: ag?.code ?? '',
    clusterName: cl?.name ?? 'Unassigned',
    daysLeft,
    flag,
    isDuplicate: false,
  };
}

/**
 * Server-side paginated, filtered, sorted EMDs query.
 */
export async function listEmdsPage(params: EmdsPageQuery): Promise<EmdsPageResult> {
  const warnDays = params.expiryWarnDays ?? 7;
  const today = getTodayISO();
  const from = params.page * params.pageSize;
  const to = from + params.pageSize - 1;

  // Optional search by agent name/code -> resolve matching agent_ids first
  const q = params.search?.trim() ?? '';
  let matchedAgentIds: string[] = [];
  if (q) {
    const { data: agHits } = await supabase
      .from('agents')
      .select('id')
      .or(`name.ilike.%${q}%,code.ilike.%${q}%`)
      .limit(150);
    matchedAgentIds = (agHits ?? []).map((a: { id: string }) => a.id);
  }

  let query = supabase
    .from('emds')
    .select(
      '*, agents(name, code), clusters(name), updated_by_profile:profiles!emds_updated_by_fkey(full_name)',
      { count: 'exact' }
    );

  if (params.listFilter !== 'ALL') query = query.eq('list', params.listFilter);
  if (params.clusterId && params.clusterId !== 'All') {
    query = query.eq('cluster_id', params.clusterId);
  }
  if (params.status && params.status !== 'All') query = query.eq('status', params.status);
  if (params.airline && params.airline !== 'All') query = query.eq('airline', params.airline);
  if (params.dateFrom) query = query.gte('valid_until', params.dateFrom);
  if (params.dateTo) query = query.lte('valid_until', params.dateTo);

  if (params.expiredStillActiveOnly) {
    query = query.eq('status', 'Active').lt('valid_until', today);
  } else if (params.flag === 'Expiring Soon') {
    query = query
      .eq('status', 'Active')
      .gte('valid_until', today)
      .lte('valid_until', addDaysISO(today, warnDays));
  } else if (params.flag === 'Expired') {
    query = query.or(`status.eq.Expired,and(status.eq.Active,valid_until.lt.${today})`);
  }

  if (q) {
    const pat = `%${q}%`;
    if (matchedAgentIds.length > 0) {
      query = query.or(
        `emd_number.ilike.${pat},reference_awb.ilike.${pat},remarks.ilike.${pat},agent_id.in.(${matchedAgentIds.join(',')})`
      );
    } else {
      query = query.or(`emd_number.ilike.${pat},reference_awb.ilike.${pat},remarks.ilike.${pat}`);
    }
  }

  const sortCol = params.sortBy || 'valid_until';
  query = query.order(sortCol, { ascending: !params.sortDesc }).range(from, to);

  const { data, count, error } = await query;
  if (error) throw new Error(error.message);

  return {
    rows: (data ?? []).map((r) => mapEmdRow(r as Record<string, unknown>, warnDays)),
    totalCount: count ?? 0,
  };
}

export async function listDistinctAirlines(): Promise<string[]> {
  const { data, error } = await supabase.from('emds').select('airline').limit(2000);
  if (error) throw new Error(error.message);
  return Array.from(
    new Set((data ?? []).map((r: { airline: string }) => r.airline).filter(Boolean))
  ).sort();
}

export async function fetchEmdHistory(emdId: string): Promise<EmdHistoryEntry[]> {
  const { data, error } = await supabase
    .from('emd_status_history')
    .select('id, emd_id, old_status, new_status, changed_at, note, profiles(full_name)')
    .eq('emd_id', emdId)
    .order('changed_at', { ascending: false });

  if (error) throw new Error(error.message);
  return (data ?? []).map((h: Record<string, unknown>) => ({
    id: String(h.id),
    emdId: String(h.emd_id),
    timestamp: String(h.changed_at),
    actor: (h.profiles as { full_name?: string } | null)?.full_name ?? 'System',
    fromStatus: (h.old_status as EmdStatus | null) ?? null,
    toStatus: h.new_status as EmdStatus,
    note: String(h.note ?? ''),
  }));
}

/**
 * Conflict-safe EMD update using optimistic concurrency (`updated_at` match).
 * If another staff member updated the row concurrently, throws a descriptive CONFLICT error
 * instead of silently overwriting their changes.
 */
export async function updateEmdConflictSafe(params: {
  emdId: string;
  expectedUpdatedAt: string;
  status?: EmdStatus;
  remarks?: string;
}): Promise<{ updatedAt: string }> {
  const payload: Record<string, unknown> = {};
  if (params.status !== undefined) payload.status = params.status;
  if (params.remarks !== undefined) payload.remarks = params.remarks;

  const { data, error } = await supabase
    .from('emds')
    .update(payload)
    .eq('id', params.emdId)
    .eq('updated_at', params.expectedUpdatedAt)
    .select('id, updated_at');

  if (error) throw new Error(error.message);
  if (!data || data.length === 0) {
    throw new Error(
      'CONFLICT: Another team member updated this EMD just now. Row refreshed — please review and retry.'
    );
  }
  return { updatedAt: String(data[0].updated_at) };
}

export async function bulkUpdateEmdsStatus(
  emdIds: string[],
  status: EmdStatus,
  remarks?: string
): Promise<number> {
  if (emdIds.length === 0) return 0;
  const payload: Record<string, unknown> = { status };
  if (remarks?.trim()) payload.remarks = remarks.trim();
  const { data, error } = await supabase
    .from('emds')
    .update(payload)
    .in('id', emdIds)
    .select('id');
  if (error) throw new Error(error.message);
  return data?.length ?? 0;
}

/**
 * Bulk-paste EMD numbers from staff workflow screen to update status in one click.
 */
export async function bulkPasteUpdateByNumbers(params: {
  emdNumbers: string[];
  status: EmdStatus;
  list?: AgentList;
  remarks?: string;
}): Promise<{ updated: number; notFound: string[] }> {
  const cleaned = Array.from(
    new Set(params.emdNumbers.map((s) => s.trim()).filter(Boolean))
  );
  if (cleaned.length === 0) return { updated: 0, notFound: [] };

  let findQuery = supabase.from('emds').select('id, emd_number').in('emd_number', cleaned);
  if (params.list) findQuery = findQuery.eq('list', params.list);
  const { data: found, error: fErr } = await findQuery;
  if (fErr) throw new Error(fErr.message);

  const foundRows = found ?? [];
  const foundSet = new Set(foundRows.map((r: { emd_number: string }) => r.emd_number.toLowerCase()));
  const notFound = cleaned.filter((n) => !foundSet.has(n.toLowerCase()));

  if (foundRows.length === 0) return { updated: 0, notFound };

  const ids = foundRows.map((r: { id: string }) => r.id);
  const updated = await bulkUpdateEmdsStatus(ids, params.status, params.remarks);
  return { updated, notFound };
}

export async function createEmdRecord(input: {
  number: string;
  agentId: string;
  list: AgentList;
  clusterId: string | null;
  airline: string;
  reference: string;
  amount: number;
  currency: string;
  issueDate: string;
  validUntil: string;
  status: EmdStatus;
  remarks: string;
}): Promise<string> {
  const { data, error } = await supabase
    .from('emds')
    .insert({
      emd_number: input.number.trim(),
      agent_id: input.agentId,
      list: input.list,
      cluster_id: input.clusterId,
      airline: input.airline.trim() || 'PK - PIA',
      reference_awb: input.reference.trim(),
      amount: Number(input.amount) || 0,
      currency: input.currency || 'PKR',
      issue_date: input.issueDate,
      valid_until: input.validUntil,
      status: input.status,
      remarks: input.remarks.trim(),
    })
    .select('id')
    .single();

  if (error) throw new Error(error.message);
  return data.id;
}

export async function deleteEmdAdmin(emdId: string): Promise<void> {
  const { error } = await supabase.from('emds').delete().eq('id', emdId);
  if (error) throw new Error(error.message);
}

/**
 * Fetches lightweight lookup index of all agents (code, email, name) for EMD batch import matching.
 */
export async function fetchAgentLookupForEmdImport(): Promise<{
  byCode: Map<string, { id: string; list: AgentList; clusterId: string | null }>;
  byEmail: Map<string, { id: string; list: AgentList; clusterId: string | null }>;
  byName: Map<string, { id: string; list: AgentList; clusterId: string | null }>;
}> {
  const byCode = new Map<string, { id: string; list: AgentList; clusterId: string | null }>();
  const byEmail = new Map<string, { id: string; list: AgentList; clusterId: string | null }>();
  const byName = new Map<string, { id: string; list: AgentList; clusterId: string | null }>();

  let from = 0;
  const step = 1000;
  while (true) {
    const { data, error } = await supabase
      .from('agents')
      .select('id, list, code, name, cluster_id, agent_contacts(email)')
      .range(from, from + step - 1);
    if (error) throw new Error(error.message);
    const batch = data ?? [];
    for (const r of batch as Array<Record<string, unknown>>) {
      const ref = {
        id: String(r.id),
        list: r.list as AgentList,
        clusterId: r.cluster_id ? String(r.cluster_id) : null,
      };
      if (r.code) byCode.set(String(r.code).trim().toLowerCase(), ref);
      const norm = normalizeAgencyName(String(r.name ?? ''));
      if (norm.length >= 4 && !byName.has(norm)) byName.set(norm, ref);
      for (const c of (r.agent_contacts as Array<{ email?: string }>) ?? []) {
        const em = normalizeEmail(c.email);
        if (em && !byEmail.has(em)) byEmail.set(em, ref);
      }
    }
    if (batch.length < step) break;
    from += step;
  }

  return { byCode, byEmail, byName };
}

export async function batchUpsertEmds(
  rows: Array<{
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
  }>,
  onProgress?: (done: number, total: number) => void
): Promise<{ upserted: number; errors: string[] }> {
  let upserted = 0;
  const errors: string[] = [];
  for (let i = 0; i < rows.length; i += 500) {
    const slice = rows.slice(i, i + 500);
    const { data, error } = await supabase
      .from('emds')
      .upsert(slice, { onConflict: 'emd_number,list' })
      .select('id');
    if (error) errors.push(`Batch ${Math.floor(i / 500) + 1}: ${error.message}`);
    else upserted += data?.length ?? 0;
    onProgress?.(Math.min(i + 500, rows.length), rows.length);
  }
  return { upserted, errors };
}
