import { supabase } from '@/lib/supabase';
import {
  getPoolForList,
  type AgentList,
  type ClusterChangeHistoryEntry,
  type ClusterRecipientRow,
  type ClusterStat,
  type ClusterStrategy,
  type ComputedEmd,
  type EmdStatus,
  type FinalStatus,
  type PoolFilter,
  type PostDelivery,
  type RecipientPool,
} from '@/types/crm';
import {
  buildPoolClusterPlan,
  pickClusterWithFreeSpace,
  suggestNextClusterName,
  type EmailRecipientInput,
  type PoolClusterPlanPreview,
} from '@/utils/clusterEngine';
import { diffDaysISO, getTodayISO } from '@/utils/date';
import { mapClusterStatRow } from './dashboardRepo';

export async function listClusterStats(poolFilter: PoolFilter = 'ALL'): Promise<ClusterStat[]> {
  let query = supabase
    .from('cluster_overview')
    .select('*')
    .order('pool', { ascending: false })
    .order('name');
  if (poolFilter !== 'ALL') query = query.eq('pool', poolFilter);
  const res = await query;
  if (!res.error) {
    return (res.data ?? []).map((r) => mapClusterStatRow(r as Record<string, unknown>));
  }
  // Fallback if 0005 migration not yet applied
  let fb = supabase
    .from('v_cluster_stats')
    .select('*')
    .order('pool', { ascending: false })
    .order('name');
  if (poolFilter !== 'ALL') fb = fb.eq('pool', poolFilter);
  const { data, error } = await fb;
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => mapClusterStatRow(r as Record<string, unknown>));
}

export interface ClusterDetailData {
  cluster: ClusterStat;
  recipients: ClusterRecipientRow[];
  emds: ComputedEmd[];
  deliveries: PostDelivery[];
}

/**
 * Fetches full detail for ONE pool cluster:
 * - Every email recipient (`agent_contacts` assigned to this cluster) with its Type tag (IATA / Non-IATA / Cargo)
 * - Active & historical EMDs for agents in this cluster
 * - Post delivery history for this cluster
 */
export async function fetchClusterDetail(
  clusterId: string,
  expiryWarnDays = 7
): Promise<ClusterDetailData | null> {
  const [clRes, recRes, delRes] = await Promise.all([
    supabase
      .from('cluster_overview')
      .select('*')
      .eq('cluster_id', clusterId)
      .maybeSingle()
      .then((res) =>
        res.error
          ? supabase.from('v_cluster_stats').select('*').eq('id', clusterId).maybeSingle()
          : res
      ),
    supabase
      .from('agent_contacts')
      .select(
        'id, agent_id, list, pool, cluster_id, source_cluster_name, email, phone, contact_person, designation, final_status, agents(id, name, code, city, phone)'
      )
      .eq('cluster_id', clusterId)
      .order('email', { ascending: true }),
    supabase
      .from('post_deliveries')
      .select(
        'id, batch_id, cluster_id, pool, status, delivery_method, recipients_count, excluded_dead, excluded_doubtful, sent_at, post_batches(post_date, channel, caption, body), profiles(full_name)'
      )
      .eq('cluster_id', clusterId)
      .order('sent_at', { ascending: false })
      .limit(30),
  ]);

  if (clRes.error) throw new Error(clRes.error.message);
  if (!clRes.data) return null;

  const cluster = mapClusterStatRow(clRes.data as Record<string, unknown>);

  const recipients: ClusterRecipientRow[] = (recRes.data ?? []).map((c: Record<string, unknown>) => {
    const ag = c.agents as { id?: string; name?: string; code?: string; city?: string; phone?: string } | null;
    const list = (c.list as AgentList) ?? 'IATA';
    return {
      contactId: String(c.id),
      agentId: String(c.agent_id),
      agentName: ag?.name ?? 'Unknown Agency',
      agentCode: ag?.code ?? '',
      list,
      pool: getPoolForList(list),
      city: ag?.city ?? 'Unspecified',
      contactPerson: String(c.contact_person ?? ''),
      designation: String(c.designation ?? ''),
      email: String(c.email ?? ''),
      phone: String(c.phone || ag?.phone || ''),
      finalStatus: (c.final_status as FinalStatus) ?? 'Active',
      clusterId: cluster.id,
      clusterName: cluster.name,
      sourceClusterName: String(c.source_cluster_name ?? ''),
    };
  });

  // Fetch EMDs for agents participating in this cluster
  const agentIds = Array.from(new Set(recipients.map((r) => r.agentId)));
  const emdRowsRaw: Array<Record<string, unknown>> = [];
  for (let i = 0; i < agentIds.length; i += 250) {
    const slice = agentIds.slice(i, i + 250);
    const { data } = await supabase
      .from('emds')
      .select('*, agents(name, code)')
      .in('agent_id', slice)
      .order('valid_until', { ascending: true });
    if (data) emdRowsRaw.push(...(data as Array<Record<string, unknown>>));
  }

  const today = getTodayISO();
  const emds: ComputedEmd[] = emdRowsRaw.map((e) => {
    const ag = e.agents as { name?: string; code?: string } | null;
    const daysLeft = diffDaysISO(String(e.valid_until), today);
    const status = e.status as EmdStatus;
    const flag =
      status === 'Expired' || (status === 'Active' && daysLeft < 0)
        ? 'Expired'
        : status === 'Active' && daysLeft >= 0 && daysLeft <= expiryWarnDays
          ? 'Expiring Soon'
          : 'OK';
    return {
      id: String(e.id),
      number: String(e.emd_number),
      agentId: String(e.agent_id),
      list: e.list as AgentList,
      clusterId: cluster.id,
      airline: String(e.airline ?? ''),
      reference: String(e.reference_awb ?? ''),
      amount: Number(e.amount ?? 0),
      currency: String(e.currency ?? 'PKR'),
      issueDate: String(e.issue_date),
      validUntil: String(e.valid_until),
      status,
      remarks: String(e.remarks ?? ''),
      updatedAt: String(e.updated_at ?? ''),
      history: [],
      agentName: ag?.name ?? 'Unknown',
      agentCode: ag?.code ?? '',
      clusterName: cluster.name,
      daysLeft,
      flag,
      isDuplicate: false,
    };
  });

  const deliveries: PostDelivery[] = (delRes.data ?? []).map((d: Record<string, unknown>) => {
    const batch = d.post_batches as {
      post_date?: string;
      channel?: string;
      caption?: string;
      body?: string;
    } | null;
    const prof = d.profiles as { full_name?: string } | null;
    return {
      id: String(d.id),
      batchId: String(d.batch_id),
      date: batch?.post_date ?? today,
      channel: batch?.channel === 'CARGO' ? 'CARGO' : 'PASSENGER',
      clusterId: cluster.id,
      clusterName: cluster.name,
      pool: d.pool === 'CARGO' ? 'CARGO' : 'PASSENGER',
      text: batch?.caption || batch?.body || '',
      status: d.status === 'Sent' ? 'Sent' : d.status === 'Sending' ? 'Sending' : 'Pending',
      deliveryMethod:
        d.delivery_method === 'EMAIL' || d.delivery_method === 'WHATSAPP'
          ? d.delivery_method
          : 'MANUAL',
      recipientsCount: Number(d.recipients_count ?? 0),
      excludedDead: Number(d.excluded_dead ?? 0),
      excludedDoubtful: Number(d.excluded_doubtful ?? 0),
      sentAt: d.sent_at ? String(d.sent_at) : null,
      sentBy: prof?.full_name ?? null,
    };
  });

  return { cluster, recipients, emds, deliveries };
}

/**
 * Moves a single email recipient to another cluster inside the SAME POOL (PAX <-> PAX, CGO <-> CGO).
 * Postgres triggers automatically enforce pool isolation and write to cluster_change_history + activity_log.
 */
export async function moveContactToCluster(
  contactId: string,
  targetClusterId: string | null
): Promise<void> {
  const { data: contact, error: fErr } = await supabase
    .from('agent_contacts')
    .select('id, agent_id, is_primary')
    .eq('id', contactId)
    .single();
  if (fErr) throw new Error(fErr.message);

  const { error } = await supabase
    .from('agent_contacts')
    .update({ cluster_id: targetClusterId })
    .eq('id', contactId);
  if (error) throw new Error(error.message);

  if (contact?.is_primary && contact.agent_id) {
    await supabase.from('agents').update({ cluster_id: targetClusterId }).eq('id', contact.agent_id);
    await supabase.from('emds').update({ cluster_id: targetClusterId }).eq('agent_id', contact.agent_id);
  }
}

export async function bulkMoveContactsToCluster(
  contactIds: string[],
  targetClusterId: string | null
): Promise<void> {
  if (contactIds.length === 0) return;
  for (let i = 0; i < contactIds.length; i += 300) {
    const slice = contactIds.slice(i, i + 300);
    const { error } = await supabase
      .from('agent_contacts')
      .update({ cluster_id: targetClusterId })
      .in('id', slice);
    if (error) throw new Error(error.message);
  }
}

export async function createManualCluster(input: {
  name: string;
  pool: RecipientPool;
  city?: string;
  sizeLimit?: number;
  whatsappRef?: string;
  ownerId?: string | null;
}): Promise<string> {
  const defaultLimit = input.pool === 'CARGO' ? 145 : 165;
  const { data, error } = await supabase
    .from('clusters')
    .insert({
      name: input.name.trim(),
      pool: input.pool,
      city: input.city?.trim() || 'Multi-City',
      size_limit: input.sizeLimit ?? defaultLimit,
      whatsapp_ref: input.whatsappRef?.trim() ?? `BCC Batch ${input.name.trim()}`,
      owner_id: input.ownerId ?? null,
    })
    .select('id')
    .single();
  if (error) throw new Error(error.message);
  return data.id;
}

export async function updateClusterMeta(
  clusterId: string,
  updates: { name?: string; city?: string; sizeLimit?: number; whatsappRef?: string; ownerId?: string | null }
): Promise<void> {
  const payload: Record<string, unknown> = {};
  if (updates.name !== undefined) payload.name = updates.name.trim();
  if (updates.city !== undefined) payload.city = updates.city.trim();
  if (updates.sizeLimit !== undefined) payload.size_limit = updates.sizeLimit;
  if (updates.whatsappRef !== undefined) payload.whatsapp_ref = updates.whatsappRef.trim();
  if (updates.ownerId !== undefined) payload.owner_id = updates.ownerId;
  const { error } = await supabase.from('clusters').update(payload).eq('id', clusterId);
  if (error) throw new Error(error.message);
}

export async function deleteClusterAdmin(clusterId: string): Promise<void> {
  const { error } = await supabase.from('clusters').delete().eq('id', clusterId);
  if (error) throw new Error(error.message);
}

/**
 * Checks if the pool has a cluster with free space (< size_limit).
 * If ALL clusters in the pool are full, returns allFull=true and suggests the next cluster name (e.g. PAX-19 / CGO-05).
 */
export async function checkPoolFreeSpace(
  pool: RecipientPool,
  namingPattern: string
): Promise<{
  availableCluster: ClusterStat | null;
  allFull: boolean;
  totalClusters: number;
  suggestedNextName: string;
}> {
  const poolClusters = await listClusterStats(pool);
  const availableCluster = pickClusterWithFreeSpace(poolClusters, pool);
  const suggestedNextName = suggestNextClusterName(poolClusters, pool, namingPattern);
  return {
    availableCluster,
    allFull: !availableCluster,
    totalClusters: poolClusters.length,
    suggestedNextName,
  };
}

/**
 * Auto-places brand-new UNASSIGNED active emails in a pool into existing clusters with free space
 * (smallest cluster strictly below size_limit). Never exceeds size_limit; warns if all clusters fill up.
 */
export async function autoPlaceUnassignedInPool(
  pool: RecipientPool,
  namingPattern: string
): Promise<{
  placedCount: number;
  remainingUnassigned: number;
  allFull: boolean;
  suggestedNextName: string;
}> {
  const poolClusters = await listClusterStats(pool);
  const working = poolClusters.map((c) => ({ ...c }));

  const { data: unassigned, error } = await supabase
    .from('agent_contacts')
    .select('id, agent_id, is_primary')
    .eq('pool', pool)
    .eq('final_status', 'Active')
    .is('cluster_id', null)
    .neq('email', '')
    .limit(2000);

  if (error) throw new Error(error.message);
  const rows = unassigned ?? [];
  if (rows.length === 0) {
    return {
      placedCount: 0,
      remainingUnassigned: 0,
      allFull: false,
      suggestedNextName: suggestNextClusterName(working, pool, namingPattern),
    };
  }

  const assignmentsByCluster = new Map<string, Array<{ id: string; agentId: string; isPrimary: boolean }>>();
  let placedCount = 0;
  let remainingUnassigned = 0;

  for (const r of rows) {
    const target = pickClusterWithFreeSpace(working, pool);
    if (!target) {
      remainingUnassigned++;
      continue;
    }
    target.emailCount++;
    target.freeSlots = Math.max(0, target.sizeLimit - target.emailCount);
    target.isFull = target.emailCount >= target.sizeLimit;
    const bucket = assignmentsByCluster.get(target.id) ?? [];
    bucket.push({ id: String(r.id), agentId: String(r.agent_id), isPrimary: Boolean(r.is_primary) });
    assignmentsByCluster.set(target.id, bucket);
    placedCount++;
  }

  for (const [clusterId, items] of assignmentsByCluster.entries()) {
    const cIds = items.map((x) => x.id);
    for (let i = 0; i < cIds.length; i += 300) {
      const { error: uErr } = await supabase
        .from('agent_contacts')
        .update({ cluster_id: clusterId })
        .in('id', cIds.slice(i, i + 300));
      if (uErr) throw new Error(uErr.message);
    }
    const primaryAgentIds = items.filter((x) => x.isPrimary).map((x) => x.agentId);
    for (let i = 0; i < primaryAgentIds.length; i += 300) {
      const slice = primaryAgentIds.slice(i, i + 300);
      await supabase.from('agents').update({ cluster_id: clusterId }).in('id', slice);
      await supabase.from('emds').update({ cluster_id: clusterId }).in('agent_id', slice);
    }
  }

  return {
    placedCount,
    remainingUnassigned,
    allFull: remainingUnassigned > 0,
    suggestedNextName: suggestNextClusterName(working, pool, namingPattern),
  };
}

/**
 * Computes a before/after Rebuild Cluster Preview for ONE recipient pool (PASSENGER or CARGO).
 * Does NOT apply any changes until the user explicitly confirms!
 */
export async function computePoolRebuildPlanFromDb(params: {
  pool: RecipientPool;
  strategy: ClusterStrategy;
  targetSize: number;
  namingPattern: string;
  includeDoubtful?: boolean;
  staffNames: string[];
}): Promise<PoolClusterPlanPreview> {
  const statuses = params.includeDoubtful ? ['Active', 'Doubtful'] : ['Active'];
  const existingClusters = await listClusterStats(params.pool);
  const recipients: EmailRecipientInput[] = [];

  let from = 0;
  const step = 1000;
  while (true) {
    const { data, error } = await supabase
      .from('agent_contacts')
      .select('id, agent_id, list, email, final_status, cluster_id, clusters(name), agents(name, city)')
      .eq('pool', params.pool)
      .in('final_status', statuses)
      .neq('email', '')
      .range(from, from + step - 1);

    if (error) throw new Error(error.message);
    const batch = data ?? [];
    for (const r of batch as Array<Record<string, unknown>>) {
      const ag = r.agents as { name?: string; city?: string } | null;
      const cl = r.clusters as { name?: string } | null;
      recipients.push({
        contactId: String(r.id),
        agentId: String(r.agent_id),
        agentName: ag?.name ?? '',
        email: String(r.email ?? ''),
        list: r.list as AgentList,
        city: ag?.city ?? 'Unspecified',
        finalStatus: (r.final_status as FinalStatus) ?? 'Active',
        currentClusterId: r.cluster_id ? String(r.cluster_id) : null,
        currentClusterName: cl?.name ?? 'Unassigned',
      });
    }
    if (batch.length < step) break;
    from += step;
  }

  return buildPoolClusterPlan({
    recipients,
    pool: params.pool,
    strategy: params.strategy,
    targetSize: params.targetSize,
    namingPattern: params.namingPattern,
    staffList: params.staffNames,
    includeDoubtful: params.includeDoubtful,
    existingClusterCount: existingClusters.length,
  });
}

/**
 * Applies a confirmed PoolClusterPlanPreview to Supabase for ONE pool (never touches the other pool).
 * Every contact cluster change is automatically logged in `cluster_change_history` by Postgres trigger!
 */
export async function applyPoolRebuildPlanToDb(
  plan: PoolClusterPlanPreview,
  ownerIds: string[]
): Promise<number> {
  if (plan.plannedClusters.length === 0) return 0;

  const clusterRows = plan.plannedClusters.map((p, idx) => ({
    pool: plan.pool,
    name: p.cluster.name,
    city: p.cluster.city,
    size_limit: plan.targetSize,
    whatsapp_ref: p.cluster.whatsappRef,
    owner_id: ownerIds.length > 0 ? ownerIds[idx % ownerIds.length] : null,
  }));

  const { data: savedClusters, error: clErr } = await supabase
    .from('clusters')
    .upsert(clusterRows, { onConflict: 'pool,name' })
    .select('id, name');

  if (clErr) throw new Error(clErr.message);

  const idByName = new Map<string, string>();
  for (const c of savedClusters ?? []) {
    idByName.set(String(c.name), String(c.id));
  }

  // Assign each email recipient to its planned cluster in batches (triggers record history!)
  for (const p of plan.plannedClusters) {
    const dbClusterId = idByName.get(p.cluster.name);
    if (!dbClusterId || p.contactIds.length === 0) continue;

    for (let i = 0; i < p.contactIds.length; i += 350) {
      const slice = p.contactIds.slice(i, i + 350);
      const { error: uErr } = await supabase
        .from('agent_contacts')
        .update({ cluster_id: dbClusterId })
        .in('id', slice);
      if (uErr) throw new Error(uErr.message);
    }

    // Sync primary agent & EMD cluster reference for convenience lookup
    for (let i = 0; i < p.agentIds.length; i += 350) {
      const aSlice = p.agentIds.slice(i, i + 350);
      await supabase.from('agents').update({ cluster_id: dbClusterId }).in('id', aSlice);
      await supabase.from('emds').update({ cluster_id: dbClusterId }).in('agent_id', aSlice);
    }
  }

  return clusterRows.length;
}

export async function fetchClusterChangeHistory(
  poolFilter: PoolFilter = 'ALL',
  limit = 60
): Promise<ClusterChangeHistoryEntry[]> {
  let query = supabase
    .from('cluster_change_history')
    .select('*, profiles(full_name)')
    .order('changed_at', { ascending: false })
    .limit(limit);

  if (poolFilter !== 'ALL') query = query.eq('pool', poolFilter);
  const { data, error } = await query;
  if (error) throw new Error(error.message);

  return (data ?? []).map((r: Record<string, unknown>) => {
    const prof = r.profiles as { full_name?: string } | null;
    return {
      id: String(r.id),
      contactId: r.contact_id ? String(r.contact_id) : null,
      agentId: r.agent_id ? String(r.agent_id) : null,
      email: String(r.email ?? ''),
      list: (r.list as AgentList) ?? 'IATA',
      pool: r.pool === 'CARGO' ? 'CARGO' : 'PASSENGER',
      oldClusterId: r.old_cluster_id ? String(r.old_cluster_id) : null,
      oldClusterName: String(r.old_cluster_name ?? 'Unassigned'),
      newClusterId: r.new_cluster_id ? String(r.new_cluster_id) : null,
      newClusterName: String(r.new_cluster_name ?? 'Unassigned'),
      reason: String(r.reason ?? 'cluster_update'),
      changedBy: r.changed_by ? String(r.changed_by) : null,
      changedByName: prof?.full_name ?? 'System',
      changedAt: String(r.changed_at ?? ''),
    };
  });
}
