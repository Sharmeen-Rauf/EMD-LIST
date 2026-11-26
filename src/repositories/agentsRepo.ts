import { supabase } from '@/lib/supabase';
import {
  getPoolForList,
  type Agent,
  type AgentContact,
  type AgentList,
  type ComputedEmd,
  type EmdStatus,
  type FinalStatus,
  type ListFilter,
  type PostDelivery,
} from '@/types/crm';
import { pickClusterWithFreeSpace } from '@/utils/clusterEngine';
import { diffDaysISO, getTodayISO } from '@/utils/date';
import { normalizeAgencyName, normalizeEmail } from '@/utils/normalize';
import { listClusterStats } from './clustersRepo';

export interface AgentsPageQuery {
  listFilter: ListFilter;
  statusView: 'Default' | 'Active' | 'Doubtful' | 'Archived' | 'All';
  city?: string;
  clusterId?: string;
  unassignedOnly?: boolean;
  crossListDupAgentIds?: string[];
  search?: string;
  sortBy?: 'name' | 'code' | 'city' | 'final_status' | 'updated_at';
  sortDesc?: boolean;
  page: number;
  pageSize: number;
}

export interface AgentTableRow extends Agent {
  activeContactCount: number;
  emdCount: number;
  activeEmdCount: number;
  latestEmdStatus: string;
}

export interface AgentsPageResult {
  rows: AgentTableRow[];
  totalCount: number;
}

function mapDbAgentRow(r: Record<string, unknown>): AgentTableRow {
  const list = r.list as AgentList;
  const pool = getPoolForList(list);
  const contacts: AgentContact[] = ((r.agent_contacts as Array<Record<string, unknown>>) ?? []).map(
    (c) => {
      const cCl = c.clusters as { name?: string } | null;
      return {
        id: String(c.id),
        agentId: String(c.agent_id),
        list: (c.list as AgentList) ?? list,
        pool,
        clusterId: c.cluster_id ? String(c.cluster_id) : null,
        clusterName: cCl?.name ?? undefined,
        sourceClusterName: String(c.source_cluster_name ?? ''),
        name: String(c.contact_person ?? ''),
        designation: String(c.designation ?? ''),
        email: String(c.email ?? ''),
        phone: String(c.phone ?? ''),
        cell: String(c.cell ?? ''),
        isPrimary: Boolean(c.is_primary),
        finalStatus: (c.final_status as FinalStatus) ?? 'Active',
        emailStatus: String(c.email_status ?? ''),
      };
    }
  );
  const primaryContact = contacts.find((c) => c.isPrimary) ?? contacts[0];
  const activeContactCount = contacts.filter(
    (c) => c.finalStatus === 'Active' && Boolean(c.email)
  ).length;
  const distinctClusters = Array.from(
    new Set(contacts.map((c) => c.clusterName).filter((x): x is string => Boolean(x)))
  );
  const emdArr = (r.emds as Array<{ id: string; status: string }>) ?? [];
  const activeEmdCount = emdArr.filter((e) => e.status === 'Active').length;
  const clObj = r.clusters as { name?: string } | null;
  const displayCluster =
    distinctClusters.length > 0 ? distinctClusters.join(', ') : (clObj?.name ?? 'Unassigned');

  return {
    id: String(r.id),
    name: String(r.name),
    code: String(r.code),
    list,
    pool,
    companyGroupKey: r.company_group_key ? String(r.company_group_key) : null,
    city: String(r.city ?? 'Unspecified'),
    contactPerson: String(r.contact_person ?? primaryContact?.name ?? ''),
    phone: String(r.phone ?? primaryContact?.phone ?? ''),
    email: primaryContact?.email ?? '',
    contacts,
    clusterId: primaryContact?.clusterId ?? (r.cluster_id ? String(r.cluster_id) : null),
    clusterName: displayCluster,
    clusterNames: distinctClusters,
    finalStatus: (r.final_status as FinalStatus) ?? 'Active',
    status: r.final_status === 'Active' ? 'Active' : 'Inactive',
    notes: String(r.notes ?? ''),
    meta: {
      ...((r.meta as Agent['meta']) ?? {}),
      agentType: (r.agent_type as string) || (r.meta as Agent['meta'])?.agentType,
      zone: (r.region_zone as string) || (r.meta as Agent['meta'])?.zone,
      region: (r.region_zone as string) || (r.meta as Agent['meta'])?.region,
      memberClass: (r.class as string) || (r.meta as Agent['meta'])?.memberClass,
      designation: (r.designation as string) || (r.meta as Agent['meta'])?.designation,
      cell: (r.cell as string) || (r.meta as Agent['meta'])?.cell,
      registerDate: (r.register_date as string) || (r.meta as Agent['meta'])?.registerDate,
      address1: (r.address as string) || (r.meta as Agent['meta'])?.address1,
      sourceNote: (r.source_notes as string) || (r.meta as Agent['meta'])?.sourceNote,
    },
    updatedAt: r.updated_at ? String(r.updated_at) : undefined,
    updatedBy: r.updated_by ? String(r.updated_by) : null,
    activeContactCount,
    emdCount: emdArr.length,
    activeEmdCount,
    latestEmdStatus: emdArr[0]?.status ?? 'None',
  };
}

export async function listAgentsPage(params: AgentsPageQuery): Promise<AgentsPageResult> {
  const from = params.page * params.pageSize;
  const to = from + params.pageSize - 1;

  let emailMatchedIds: string[] = [];
  const q = params.search?.trim() ?? '';
  if (q && q.includes('@')) {
    const { data: cHits } = await supabase
      .from('agent_contacts')
      .select('agent_id')
      .ilike('email', `%${q}%`)
      .limit(200);
    emailMatchedIds = (cHits ?? []).map((c: { agent_id: string }) => c.agent_id);
  }

  let clusterMatchedAgentIds: string[] | null = null;
  if (params.clusterId && params.clusterId !== 'All') {
    const { data: clContacts } = await supabase
      .from('agent_contacts')
      .select('agent_id')
      .eq('cluster_id', params.clusterId)
      .limit(1000);
    clusterMatchedAgentIds = Array.from(
      new Set((clContacts ?? []).map((c: { agent_id: string }) => c.agent_id))
    );
    if (clusterMatchedAgentIds.length === 0) {
      return { rows: [], totalCount: 0 };
    }
  }

  let query = supabase
    .from('agents')
    .select('*, clusters(name), agent_contacts(*, clusters(name)), emds(id, status)', {
      count: 'exact',
    });

  if (params.listFilter !== 'ALL') query = query.eq('list', params.listFilter);

  if (params.statusView === 'Default') {
    query = query.in('final_status', ['Active', 'Doubtful']);
  } else if (params.statusView === 'Active') {
    query = query.eq('final_status', 'Active');
  } else if (params.statusView === 'Doubtful') {
    query = query.eq('final_status', 'Doubtful');
  } else if (params.statusView === 'Archived') {
    query = query.in('final_status', ['Dead', 'No Email']);
  }

  if (params.city && params.city !== 'All') query = query.eq('city', params.city);
  if (params.unassignedOnly) query = query.is('cluster_id', null);
  if (clusterMatchedAgentIds) query = query.in('id', clusterMatchedAgentIds);

  if (params.crossListDupAgentIds && params.crossListDupAgentIds.length > 0) {
    query = query.in('id', params.crossListDupAgentIds);
  }

  if (q) {
    const pattern = `%${q}%`;
    if (emailMatchedIds.length > 0) {
      query = query.or(
        `name.ilike.${pattern},code.ilike.${pattern},phone.ilike.${pattern},city.ilike.${pattern},id.in.(${emailMatchedIds.join(',')})`
      );
    } else {
      query = query.or(
        `name.ilike.${pattern},code.ilike.${pattern},phone.ilike.${pattern},city.ilike.${pattern},contact_person.ilike.${pattern}`
      );
    }
  }

  const sortCol = params.sortBy || 'name';
  query = query.order(sortCol, { ascending: !params.sortDesc }).range(from, to);

  const { data, count, error } = await query;
  if (error) throw new Error(error.message);

  return {
    rows: (data ?? []).map((r) => mapDbAgentRow(r as Record<string, unknown>)),
    totalCount: count ?? 0,
  };
}

export async function listDistinctCities(listFilter: ListFilter = 'ALL'): Promise<string[]> {
  let query = supabase.from('v_agents_by_city').select('city');
  if (listFilter !== 'ALL') query = query.eq('list', listFilter);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return Array.from(new Set((data ?? []).map((r: { city: string }) => r.city))).sort();
}

export interface AgentProfileDetail {
  agent: AgentTableRow;
  emds: ComputedEmd[];
  clusterPosts: PostDelivery[];
}

export async function fetchAgentProfileDetail(
  agentId: string,
  expiryWarnDays = 7
): Promise<AgentProfileDetail | null> {
  const { data, error } = await supabase
    .from('agents')
    .select('*, clusters(name), agent_contacts(*, clusters(name)), emds(id, status)')
    .eq('id', agentId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) return null;

  const agent = mapDbAgentRow(data as Record<string, unknown>);
  const today = getTodayISO();

  const distinctClusterIds = Array.from(
    new Set(
      [agent.clusterId, ...agent.contacts.map((c) => c.clusterId)].filter(
        (x): x is string => Boolean(x)
      )
    )
  );

  const [emdsRes, postsRes] = await Promise.all([
    supabase
      .from('emds')
      .select(
        '*, emd_status_history(id, emd_id, old_status, new_status, changed_at, note, profiles(full_name))'
      )
      .eq('agent_id', agentId)
      .order('valid_until', { ascending: true }),
    distinctClusterIds.length > 0
      ? supabase
          .from('post_deliveries')
          .select(
            'id, batch_id, cluster_id, pool, status, sent_at, clusters(name), post_batches(post_date, channel, body), profiles(full_name)'
          )
          .in('cluster_id', distinctClusterIds)
          .order('sent_at', { ascending: false })
          .limit(15)
      : Promise.resolve({ data: [], error: null }),
  ]);

  const emds: ComputedEmd[] = (emdsRes.data ?? []).map((e: Record<string, unknown>) => {
    const daysLeft = diffDaysISO(String(e.valid_until), today);
    const status = e.status as EmdStatus;
    const flag =
      status === 'Expired' || (status === 'Active' && daysLeft < 0)
        ? 'Expired'
        : status === 'Active' && daysLeft >= 0 && daysLeft <= expiryWarnDays
          ? 'Expiring Soon'
          : 'OK';
    const histRows = (e.emd_status_history as Array<Record<string, unknown>>) ?? [];
    return {
      id: String(e.id),
      number: String(e.emd_number),
      agentId: String(e.agent_id),
      list: e.list as AgentList,
      clusterId: e.cluster_id ? String(e.cluster_id) : null,
      airline: String(e.airline ?? ''),
      reference: String(e.reference_awb ?? ''),
      amount: Number(e.amount ?? 0),
      currency: String(e.currency ?? 'PKR'),
      issueDate: String(e.issue_date),
      validUntil: String(e.valid_until),
      status,
      remarks: String(e.remarks ?? ''),
      updatedAt: String(e.updated_at ?? ''),
      agentName: agent.name,
      agentCode: agent.code,
      clusterName: agent.clusterName ?? 'Unassigned',
      daysLeft,
      flag,
      isDuplicate: false,
      history: histRows
        .map((h) => ({
          id: String(h.id),
          emdId: String(h.emd_id),
          timestamp: String(h.changed_at),
          actor: (h.profiles as { full_name?: string } | null)?.full_name ?? 'System',
          fromStatus: (h.old_status as EmdStatus | null) ?? null,
          toStatus: h.new_status as EmdStatus,
          note: String(h.note ?? ''),
        }))
        .sort((a, b) => b.timestamp.localeCompare(a.timestamp)),
    };
  });

  const clusterPosts: PostDelivery[] = (postsRes.data ?? []).map((p: Record<string, unknown>) => {
    const batch = p.post_batches as { post_date?: string; channel?: string; body?: string } | null;
    const cl = p.clusters as { name?: string } | null;
    const prof = p.profiles as { full_name?: string } | null;
    return {
      id: String(p.id),
      batchId: String(p.batch_id),
      date: batch?.post_date ?? today,
      channel: batch?.channel === 'CARGO' ? 'CARGO' : 'PASSENGER',
      clusterId: String(p.cluster_id),
      clusterName: cl?.name ?? agent.clusterName ?? 'Cluster',
      pool: p.pool === 'CARGO' ? 'CARGO' : 'PASSENGER',
      text: batch?.body ?? '',
      status: p.status === 'Sent' ? 'Sent' : p.status === 'Sending' ? 'Sending' : 'Pending',
      deliveryMethod: 'MANUAL',
      recipientsCount: 0,
      excludedDead: 0,
      excludedDoubtful: 0,
      sentAt: p.sent_at ? String(p.sent_at) : null,
      sentBy: prof?.full_name ?? null,
    };
  });

  return { agent, emds, clusterPosts };
}

/**
 * Creates a new agent + primary email contact.
 * If clusterId is null and autoPlace is enabled for an Active email, auto-places the email
 * into the smallest cluster in the same pool strictly below its size_limit.
 * Never exceeds size_limit — returns `poolFullWarning: true` if all clusters in that pool are full.
 */
export async function createAgentRecord(input: {
  name: string;
  code: string;
  list: AgentList;
  city: string;
  contactPerson: string;
  phone: string;
  email: string;
  finalStatus: FinalStatus;
  clusterId: string | null;
  autoPlace?: boolean;
}): Promise<{ id: string; assignedClusterName: string | null; poolFullWarning: boolean }> {
  const pool = getPoolForList(input.list);
  const isDeliverable = input.finalStatus === 'Active' || input.finalStatus === 'Doubtful';
  let resolvedClusterId: string | null = isDeliverable ? input.clusterId : null;
  let assignedClusterName: string | null = null;
  let poolFullWarning = false;

  if (isDeliverable && !resolvedClusterId && input.autoPlace !== false && input.email.trim()) {
    const poolClusters = await listClusterStats(pool);
    const open = pickClusterWithFreeSpace(poolClusters, pool);
    if (open) {
      resolvedClusterId = open.id;
      assignedClusterName = open.name;
    } else if (poolClusters.length > 0) {
      poolFullWarning = true;
    }
  }

  const { data, error } = await supabase
    .from('agents')
    .insert({
      name: input.name.trim(),
      code: input.code.trim(),
      list: input.list,
      city: input.city.trim() || 'Karachi',
      contact_person: input.contactPerson.trim(),
      phone: input.phone.trim(),
      final_status: input.finalStatus,
      cluster_id: resolvedClusterId,
    })
    .select('id')
    .single();

  if (error) throw new Error(error.message);

  if (input.email.trim()) {
    const { error: cErr } = await supabase.from('agent_contacts').insert({
      agent_id: data.id,
      list: input.list,
      cluster_id: resolvedClusterId,
      email: normalizeEmail(input.email),
      phone: input.phone.trim(),
      contact_person: input.contactPerson.trim() || input.name.trim(),
      is_primary: true,
      final_status: input.finalStatus,
    });
    if (cErr) throw new Error(cErr.message);
  }
  return { id: data.id, assignedClusterName, poolFullWarning };
}

export async function updateAgentFields(
  agentId: string,
  updates: {
    clusterId?: string | null;
    notes?: string;
    finalStatus?: FinalStatus;
  }
): Promise<void> {
  const payload: Record<string, unknown> = {};
  if (updates.clusterId !== undefined) payload.cluster_id = updates.clusterId;
  if (updates.notes !== undefined) payload.notes = updates.notes;
  if (updates.finalStatus !== undefined) {
    payload.final_status = updates.finalStatus;
    if (updates.finalStatus === 'Dead' || updates.finalStatus === 'No Email') {
      payload.cluster_id = null;
    }
  }
  const { error } = await supabase.from('agents').update(payload).eq('id', agentId);
  if (error) throw new Error(error.message);

  if (updates.clusterId !== undefined) {
    await supabase
      .from('agent_contacts')
      .update({ cluster_id: updates.clusterId })
      .eq('agent_id', agentId);
    await supabase.from('emds').update({ cluster_id: updates.clusterId }).eq('agent_id', agentId);
  }
  if (updates.finalStatus !== undefined) {
    const contactUpdate: Record<string, unknown> = { final_status: updates.finalStatus };
    if (updates.finalStatus === 'Dead' || updates.finalStatus === 'No Email') {
      contactUpdate.cluster_id = null;
    }
    await supabase.from('agent_contacts').update(contactUpdate).eq('agent_id', agentId);
  }
}

export async function bulkUpdateAgentsCluster(
  agentIds: string[],
  clusterId: string | null
): Promise<void> {
  if (agentIds.length === 0) return;
  const { error } = await supabase
    .from('agents')
    .update({ cluster_id: clusterId })
    .in('id', agentIds);
  if (error) throw new Error(error.message);

  await supabase
    .from('agent_contacts')
    .update({ cluster_id: clusterId })
    .in('agent_id', agentIds);
  await supabase.from('emds').update({ cluster_id: clusterId }).in('agent_id', agentIds);
}

export async function bulkUpdateAgentsFinalStatus(
  agentIds: string[],
  finalStatus: FinalStatus
): Promise<void> {
  if (agentIds.length === 0) return;
  const payload: Record<string, unknown> = { final_status: finalStatus };
  const contactPayload: Record<string, unknown> = { final_status: finalStatus };
  if (finalStatus === 'Dead' || finalStatus === 'No Email') {
    payload.cluster_id = null;
    contactPayload.cluster_id = null;
  }

  const { error } = await supabase.from('agents').update(payload).in('id', agentIds);
  if (error) throw new Error(error.message);

  await supabase.from('agent_contacts').update(contactPayload).in('agent_id', agentIds);
}

export async function deleteAgentAdmin(agentId: string): Promise<void> {
  const { error } = await supabase.from('agents').delete().eq('id', agentId);
  if (error) throw new Error(error.message);
}

export async function fetchAgentsForOverlapCheck(lists: AgentList[]): Promise<Agent[]> {
  const out: Agent[] = [];
  let from = 0;
  const step = 1000;

  while (true) {
    const { data, error } = await supabase
      .from('agents')
      .select('id, list, code, name, city, final_status, agent_contacts(id, email, final_status, cluster_id)')
      .in('list', lists)
      .range(from, from + step - 1);

    if (error) throw new Error(error.message);
    const batch = data ?? [];
    for (const r of batch as Array<Record<string, unknown>>) {
      const contacts = ((r.agent_contacts as Array<Record<string, unknown>>) ?? []).map((c) => ({
        id: String(c.id),
        name: '',
        email: String(c.email ?? ''),
        phone: '',
        clusterId: c.cluster_id ? String(c.cluster_id) : null,
        finalStatus: (c.final_status as FinalStatus) ?? 'Active',
      }));
      out.push({
        id: String(r.id),
        list: r.list as AgentList,
        code: String(r.code),
        name: String(r.name),
        city: String(r.city ?? 'Unspecified'),
        contactPerson: '',
        phone: '',
        email: contacts[0]?.email ?? '',
        contacts,
        clusterId: contacts[0]?.clusterId ?? null,
        finalStatus: (r.final_status as FinalStatus) ?? 'Active',
        status: r.final_status === 'Active' ? 'Active' : 'Inactive',
        notes: '',
      });
    }
    if (batch.length < step) break;
    from += step;
  }

  return out;
}

/**
 * Idempotent batch upsert of imported agents + email contacts in chunks of 500:
 * - Preserves EXISTING Cluster / Group No assignments from user's running sheets (never re-clusters blindly!)
 * - Preserves existing DB cluster_id on re-import if the sheet didn't specify a cluster column
 * - Enforces Passenger Pool Overlap Rule: same email appears ONLY ONCE across IATA + Non-IATA;
 *   keeps the IATA tag whenever an email exists in both, and reports exact merged count!
 * - Optionally auto-places brand-new unassigned emails into clusters with free space (never exceeding size_limit)
 */
export async function batchUpsertImportedAgents(params: {
  agents: Agent[];
  list: AgentList;
  preserveExistingClusters?: boolean;
  autoPlaceUnassigned?: boolean;
  poolSizeLimit?: number;
  onProgress?: (done: number, total: number, stage: string) => void;
}): Promise<{
  upserted: number;
  contactsInserted: number;
  preservedClustersCreated: number;
  passengerDuplicatesMerged: number;
  unassignedDueToFullPool: number;
  errors: string[];
}> {
  const {
    agents,
    list,
    preserveExistingClusters = true,
    autoPlaceUnassigned = true,
    onProgress,
  } = params;
  const pool = getPoolForList(list);
  const sizeLimit = params.poolSizeLimit ?? (pool === 'CARGO' ? 145 : 165);
  const errors: string[] = [];

  onProgress?.(0, agents.length, 'Checking existing records & cluster assignments...');

  // 1) Fetch existing records in the SAME POOL so we preserve existing cluster_ids AND dedupe Passenger emails!
  const poolLists: AgentList[] = pool === 'PASSENGER' ? ['IATA', 'NON_IATA'] : ['CARGO'];
  const existingPoolAgents = await fetchAgentsForOverlapCheck(poolLists);

  const existingCodeByEmailInSameList = new Map<string, string>();
  const existingClusterByEmail = new Map<string, string>();
  const existingIataEmails = new Set<string>();
  const existingNonIataContactIdsByEmail = new Map<string, string>();

  for (const ex of existingPoolAgents) {
    for (const c of ex.contacts) {
      const em = normalizeEmail(c.email);
      if (!em) continue;
      if (ex.list === list && !existingCodeByEmailInSameList.has(em)) {
        existingCodeByEmailInSameList.set(em, ex.code);
      }
      if (c.clusterId && !existingClusterByEmail.has(em)) {
        existingClusterByEmail.set(em, c.clusterId);
      }
      if (ex.list === 'IATA' && (c.finalStatus === 'Active' || c.finalStatus === 'Doubtful')) {
        existingIataEmails.add(em);
      }
      if (ex.list === 'NON_IATA' && (c.finalStatus === 'Active' || c.finalStatus === 'Doubtful')) {
        existingNonIataContactIdsByEmail.set(em, c.id);
      }
    }
  }

  // 2) Upsert any existing Cluster / Group No names present in the sheet (verbatim, no re-clustering!)
  let preservedClustersCreated = 0;
  const clusterIdByName = new Map<string, string>();

  const existingClusters = await listClusterStats(pool);
  for (const c of existingClusters) {
    clusterIdByName.set(c.name.toLowerCase(), c.id);
  }

  if (preserveExistingClusters) {
    const newClusterNames = new Set<string>();
    for (const a of agents) {
      for (const c of a.contacts) {
        const cn = (c.sourceClusterName || '').trim();
        if (cn && !clusterIdByName.has(cn.toLowerCase())) {
          newClusterNames.add(cn);
        }
      }
    }
    if (newClusterNames.size > 0) {
      onProgress?.(0, agents.length, `Creating ${newClusterNames.size} preserved clusters from sheet...`);
      const rows = Array.from(newClusterNames).map((name) => ({
        pool,
        name,
        city: 'Multi-City',
        size_limit: sizeLimit,
        whatsapp_ref: `BCC Batch ${name}`,
      }));
      const { data: created, error: clErr } = await supabase
        .from('clusters')
        .upsert(rows, { onConflict: 'pool,name' })
        .select('id, name');
      if (clErr) {
        errors.push(`Cluster creation warning: ${clErr.message}`);
      } else {
        for (const r of created ?? []) {
          clusterIdByName.set(String(r.name).toLowerCase(), String(r.id));
          preservedClustersCreated++;
        }
      }
    }
  }

  // Refresh working pool cluster capacities for optional auto-placement of brand-new unassigned emails
  const workingClusters = (await listClusterStats(pool)).map((c) => ({ ...c }));

  // 3) Apply Passenger Pool Overlap Rule:
  //    - If importing NON_IATA: skip active emails that already exist in IATA (keep IATA tag!)
  //    - If importing IATA: if an active email exists in NON_IATA, mark that Non-IATA contact Dead/merged so IATA tag wins!
  let passengerDuplicatesMerged = 0;
  const nonIataContactIdsToArchive: string[] = [];

  if (list === 'IATA') {
    for (const a of agents) {
      for (const c of a.contacts) {
        const em = normalizeEmail(c.email);
        if (em && (c.finalStatus === 'Active' || c.finalStatus === 'Doubtful')) {
          const dupNonIataId = existingNonIataContactIdsByEmail.get(em);
          if (dupNonIataId) {
            nonIataContactIdsToArchive.push(dupNonIataId);
            passengerDuplicatesMerged++;
          }
        }
      }
    }
    for (let i = 0; i < nonIataContactIdsToArchive.length; i += 300) {
      await supabase
        .from('agent_contacts')
        .update({ final_status: 'Dead', cluster_id: null })
        .in('id', nonIataContactIdsToArchive.slice(i, i + 300));
    }
  }

  const CHUNK_SIZE = 500;
  let totalUpserted = 0;
  let totalContacts = 0;
  let unassignedDueToFullPool = 0;

  // Track active/doubtful emails already committed in this pool so branch offices sharing an email
  // never trip idx_agent_contacts_pool_email_unique during a 500-row batch insert.
  const activeEmailsTakenByOtherAgent = new Map<string, string>();
  for (const ex of existingPoolAgents) {
    for (const c of ex.contacts) {
      const em = normalizeEmail(c.email);
      if (em && (c.finalStatus === 'Active' || c.finalStatus === 'Doubtful')) {
        activeEmailsTakenByOtherAgent.set(em, ex.id);
      }
    }
  }

  for (let i = 0; i < agents.length; i += CHUNK_SIZE) {
    const chunk = agents.slice(i, i + CHUNK_SIZE);
    const dedupedRowsMap = new Map<string, { payload: Record<string, unknown>; agent: Agent; contacts: AgentContact[] }>();

    for (const a of chunk) {
      // Filter contacts against Passenger overlap rule if NON_IATA
      const filteredContacts: AgentContact[] = [];
      for (const c of a.contacts) {
        const em = normalizeEmail(c.email);
        if (
          list === 'NON_IATA' &&
          em &&
          (c.finalStatus === 'Active' || c.finalStatus === 'Doubtful') &&
          existingIataEmails.has(em)
        ) {
          passengerDuplicatesMerged++;
          continue;
        }
        filteredContacts.push(c);
      }

      if (list === 'NON_IATA' && a.contacts.length > 0 && filteredContacts.length === 0) {
        continue; // All contacts on this Non-IATA row already exist in IATA -> kept under IATA tag
      }

      const primaryEmail = normalizeEmail(filteredContacts[0]?.email || a.email || '');
      const resolvedCode =
        (primaryEmail && existingCodeByEmailInSameList.get(primaryEmail)) || a.code;
      const groupKey =
        a.list === 'CARGO'
          ? `mem:${resolvedCode.toLowerCase()}`
          : normalizeAgencyName(a.name) || resolvedCode.toLowerCase();

      // Determine primary cluster for the agent row
      const sheetClusterName = (filteredContacts[0]?.sourceClusterName || '').trim();
      const sheetClusterId =
        preserveExistingClusters && sheetClusterName
          ? (clusterIdByName.get(sheetClusterName.toLowerCase()) ?? null)
          : null;
      const primaryClusterId =
        sheetClusterId ?? (primaryEmail ? (existingClusterByEmail.get(primaryEmail) ?? null) : null);

      dedupedRowsMap.set(resolvedCode.toLowerCase(), {
        agent: a,
        contacts: filteredContacts,
        payload: {
          list: a.list,
          code: resolvedCode,
          name: a.name,
          company_group_key: groupKey,
          city: a.city,
          region_zone: a.meta?.zone || a.meta?.region || null,
          agent_type: a.meta?.agentType || null,
          class: a.meta?.memberClass || null,
          contact_person: a.contactPerson,
          designation: a.meta?.designation || '',
          phone: a.phone,
          cell: a.meta?.cell || '',
          address: [a.meta?.address1, a.meta?.address2].filter(Boolean).join(', '),
          register_date: a.meta?.registerDate || '',
          final_status: a.finalStatus,
          source_notes: a.meta?.sourceNote || '',
          notes: a.notes,
          cluster_id: primaryClusterId,
          meta: a.meta ?? {},
        },
      });
    }

    const items = Array.from(dedupedRowsMap.values());
    if (items.length === 0) continue;

    const { data: upsertedRows, error } = await supabase
      .from('agents')
      .upsert(
        items.map((x) => x.payload),
        { onConflict: 'list,code' }
      )
      .select('id, code');

    if (error) {
      errors.push(`Chunk ${Math.floor(i / CHUNK_SIZE) + 1}: ${error.message}`);
      continue;
    }

    const idByCode = new Map<string, string>();
    for (const r of upsertedRows ?? []) {
      idByCode.set(String(r.code).toLowerCase(), String(r.id));
    }

    const upsertedIds = Array.from(idByCode.values());
    totalUpserted += upsertedIds.length;

    if (upsertedIds.length > 0) {
      await supabase.from('agent_contacts').delete().in('agent_id', upsertedIds);

      const contactPayloads: Array<Record<string, unknown>> = [];
      const seenUniqueInChunk = new Set<string>();
      for (const item of items) {
        const agentId = idByCode.get(String(item.payload.code).toLowerCase());
        if (!agentId) continue;

        const contactsToWrite =
          item.contacts.length > 0
            ? item.contacts
            : [
                {
                  id: 'c0',
                  name: item.agent.contactPerson,
                  email: item.agent.email,
                  phone: item.agent.phone,
                  finalStatus: item.agent.finalStatus,
                  sourceClusterName: '',
                } as AgentContact,
              ];

        contactsToWrite.forEach((c, idx) => {
          const em = normalizeEmail(c.email);
          const isDeliverable = c.finalStatus === 'Active' && Boolean(em);
          const isUniqueChecked =
            Boolean(em) && (c.finalStatus === 'Active' || c.finalStatus === 'Doubtful');

          // Enforce 1 active/doubtful email per pool (prevents unique index collision when HE & AE branches share an email)
          if (isUniqueChecked) {
            if (seenUniqueInChunk.has(em)) return;
            const ownerAgentId = activeEmailsTakenByOtherAgent.get(em);
            if (ownerAgentId && ownerAgentId !== agentId) {
              return;
            }
            seenUniqueInChunk.add(em);
            activeEmailsTakenByOtherAgent.set(em, agentId);
          }

          const srcName = (c.sourceClusterName || '').trim();

          let resolvedClusterId: string | null = null;
          if (isDeliverable) {
            if (preserveExistingClusters && srcName && clusterIdByName.has(srcName.toLowerCase())) {
              resolvedClusterId = clusterIdByName.get(srcName.toLowerCase())!;
            } else if (em && existingClusterByEmail.has(em)) {
              resolvedClusterId = existingClusterByEmail.get(em)!;
            } else if (autoPlaceUnassigned && workingClusters.length > 0) {
              const open = pickClusterWithFreeSpace(workingClusters, pool);
              if (open) {
                resolvedClusterId = open.id;
                open.emailCount++;
                open.freeSlots = Math.max(0, open.sizeLimit - open.emailCount);
                open.isFull = open.emailCount >= open.sizeLimit;
              } else {
                unassignedDueToFullPool++;
              }
            }
          }

          contactPayloads.push({
            agent_id: agentId,
            list,
            cluster_id: resolvedClusterId,
            source_cluster_name: srcName,
            email: em,
            phone: c.phone || item.agent.phone,
            cell: c.cell || '',
            contact_person: c.name || item.agent.contactPerson,
            designation: c.designation || '',
            is_primary: idx === 0,
            email_status: c.emailStatus || '',
            final_status: c.finalStatus,
          });
        });
      }

      for (let cIdx = 0; cIdx < contactPayloads.length; cIdx += 500) {
        const cSlice = contactPayloads.slice(cIdx, cIdx + 500);
        const { error: cErr } = await supabase.from('agent_contacts').insert(cSlice);
        if (cErr) errors.push(`Contacts batch error: ${cErr.message}`);
        else totalContacts += cSlice.length;
      }
    }

    onProgress?.(
      Math.min(i + CHUNK_SIZE, agents.length),
      agents.length,
      `Imported ${Math.min(i + CHUNK_SIZE, agents.length)} of ${agents.length}...`
    );
  }

  return {
    upserted: totalUpserted,
    contactsInserted: totalContacts,
    preservedClustersCreated,
    passengerDuplicatesMerged,
    unassignedDueToFullPool,
    errors,
  };
}
