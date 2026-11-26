import { supabase } from '@/lib/supabase';
import type {
  ActivityLogItem,
  Agent,
  AgentList,
  Airline,
  AirlineAnalyticsRow,
  ChangeTodayItem,
  ClusterStat,
  ComputedEmd,
  CrossListDuplicate,
  DailyDeliveryStat,
  DailySnapshot,
  DailyUpdateRecord,
  DashboardListSummary,
  DashboardPoolSummary,
  DeliveryMethod,
  EmdFinderResultCard,
  EmdStatus,
  HourlyDeliveryPoint,
  MatrixCell,
  PostBatch,
  PostChannel,
  PostStatus,
  RecipientPool,
  StaffPerformanceRow,
  UserDesk,
} from '@/types/crm';
import { diffDaysISO, getTodayISO } from '@/utils/date';
import { FALLBACK_AIRLINES, listAirlines } from './airlinesRepo';
import { fetchTodayPostsList } from './postsRepo';

export interface DashboardBundle {
  listSummaries: DashboardListSummary[];
  poolSummaries: DashboardPoolSummary[];
  clusterStats: ClusterStat[];
  emdSplit: Array<{ list: AgentList; status: EmdStatus; count: number }>;
  citiesBreakdown: Array<{
    list: AgentList;
    city: string;
    activeAgents: number;
    activeRecipients: number;
  }>;
  todayDailyUpdates: DailyUpdateRecord[];
  changesToday: ChangeTodayItem[];
  snapshots30d: DailySnapshot[];
  latestActivity: ActivityLogItem[];
  crossListDuplicates: CrossListDuplicate[];
  todayPosts: {
    PASSENGER: PostBatch | null;
    CARGO: PostBatch | null;
  };
  todayActivePosts: PostBatch[];
  matrixCells: MatrixCell[];
  dailyStats30d: DailyDeliveryStat[];
  staffPerformance: StaffPerformanceRow[];
  hourlyToday: HourlyDeliveryPoint[];
  airlines: Airline[];
  airlineAnalytics: AirlineAnalyticsRow[];
}

export function mapClusterStatRow(r: Record<string, unknown>): ClusterStat {
  const pool: RecipientPool =
    r.pool === 'CARGO' || r.list === 'CARGO' ? 'CARGO' : 'PASSENGER';
  const emailCount = Number(r.emails ?? r.email_count ?? r.active_recipients ?? 0);
  const sizeLimit = Number(r.size_limit ?? (pool === 'CARGO' ? 145 : 165));
  const rawStatus = String(r.today_status ?? 'Pending');
  const todayStatus: PostStatus =
    rawStatus === 'Sent' ? 'Sent' : rawStatus === 'Sending' ? 'Sending' : 'Pending';

  return {
    id: String(r.cluster_id ?? r.id),
    pool,
    name: String(r.name),
    city: String(r.city ?? 'Multi-City'),
    sizeLimit,
    whatsappRef: String(r.whatsapp_ref ?? ''),
    ownerId: r.owner_id ? String(r.owner_id) : null,
    ownerName: String(r.owner_name ?? 'Unassigned'),
    createdAt: String(r.created_at ?? ''),
    channel: pool,
    emailCount,
    iataCount: Number(r.iata_count ?? 0),
    nonIataCount: Number(r.non_iata_count ?? 0),
    cargoCount: Number(r.cargo_count ?? 0),
    doubtfulCount: Number(r.doubtful_count ?? 0),
    deadCount: Number(r.dead_count ?? 0),
    agentCount: Number(r.agent_count ?? 0),
    activeRecipients: emailCount,
    freeSlots: Number(r.free_slots ?? Math.max(0, sizeLimit - emailCount)),
    isFull: Boolean(r.is_full ?? emailCount >= sizeLimit),
    activeEmds: Number(r.active_emds ?? 0),
    expiringEmds: Number(r.expiring_emds ?? 0),
    expiredEmds: Number(r.expired_emds ?? 0),
    usedEmds: Number(r.used_emds ?? 0),
    refundedEmds: Number(r.refunded_emds ?? 0),
    cancelledEmds: Number(r.cancelled_emds ?? 0),
    postsTotalToday: Number(r.posts_total_today ?? 0),
    postsSentToday: Number(r.posts_sent_today ?? 0),
    postsPendingToday: Number(r.posts_pending_today ?? 0),
    todayStatus,
    todaySentAt: r.sent_at
      ? String(r.sent_at)
      : r.today_sent_at
        ? String(r.today_sent_at)
        : null,
    todaySentBy: r.sent_by_name
      ? String(r.sent_by_name)
      : r.today_sent_by
        ? String(r.today_sent_by)
        : null,
    todayDeliveryMethod: (r.delivery_method as DeliveryMethod | null) ?? null,
  };
}

export async function fetchDashboardBundle(): Promise<DashboardBundle> {
  // Primary 1-query Cluster Wall view (cluster_overview) with fallback to v_cluster_stats
  const overviewPromise = supabase
    .from('cluster_overview')
    .select('*')
    .order('pool', { ascending: false })
    .order('name')
    .then(async (res) => {
      if (!res.error) return res;
      return supabase
        .from('v_cluster_stats')
        .select('*')
        .order('pool', { ascending: false })
        .order('name');
    });

  const [
    summaryRes,
    poolRes,
    clusterRes,
    emdSplitRes,
    cityRes,
    updatesRes,
    changesRes,
    snapRes,
    activityRes,
    dupRes,
    todayActivePosts,
    matrixRes,
    dailyStatsRes,
    staffPerfRes,
    hourlyRes,
    airlinesList,
    airlineAnalyticsRes,
  ] = await Promise.all([
    supabase.from('v_dashboard_list_summary').select('*'),
    supabase.from('v_dashboard_pool_summary').select('*'),
    overviewPromise,
    supabase.from('v_emd_status_split').select('*'),
    supabase.from('v_agents_by_city').select('*'),
    supabase.from('v_today_daily_updates').select('*'),
    supabase.from('v_changes_today').select('*'),
    supabase
      .from('daily_snapshots')
      .select('*')
      .order('snapshot_date', { ascending: true })
      .limit(90),
    supabase
      .from('activity_log')
      .select('id, at, user_id, action, entity_type, entity_id, summary, profiles(full_name)')
      .order('at', { ascending: false })
      .limit(30),
    supabase.from('v_cross_list_duplicate_emails').select('*'),
    fetchTodayPostsList(getTodayISO(), false),
    supabase.from('post_cluster_matrix').select('*'),
    supabase.from('v_daily_delivery_stats_30d').select('*'),
    supabase.from('v_staff_delivery_performance').select('*').limit(100),
    supabase.from('v_deliveries_per_hour_today').select('*'),
    listAirlines(),
    supabase.from('v_airline_analytics').select('*'),
  ]);

  const firstErr =
    summaryRes.error ||
    poolRes.error ||
    clusterRes.error ||
    emdSplitRes.error ||
    cityRes.error ||
    updatesRes.error ||
    changesRes.error ||
    snapRes.error ||
    activityRes.error ||
    dupRes.error;
  if (firstErr) throw new Error(firstErr.message);

  const listSummaries: DashboardListSummary[] = (summaryRes.data ?? []).map((r) => ({
    list: r.list as AgentList,
    activeAgents: Number(r.active_agents ?? 0),
    activeContacts: Number(r.active_contacts ?? 0),
    doubtfulAgents: Number(r.doubtful_agents ?? 0),
    archivedAgents: Number(r.archived_agents ?? 0),
    unassignedActive: Number(r.unassigned_active ?? 0),
    totalClusters: Number(r.total_clusters ?? 0),
    activeEmds: Number(r.active_emds ?? 0),
    expiring7d: Number(r.expiring_7d ?? 0),
    expiredEmds: Number(r.expired_emds ?? 0),
    expiredStillActive: Number(r.expired_still_active ?? 0),
    usedEmds: Number(r.used_emds ?? 0),
    refundedEmds: Number(r.refunded_emds ?? 0),
    cancelledEmds: Number(r.cancelled_emds ?? 0),
  }));

  const poolSummaries: DashboardPoolSummary[] = (poolRes.data ?? []).map((r) => ({
    pool: r.pool === 'CARGO' ? 'CARGO' : 'PASSENGER',
    totalEmails: Number(r.total_emails ?? 0),
    iataEmails: Number(r.iata_emails ?? 0),
    nonIataEmails: Number(r.non_iata_emails ?? 0),
    cargoEmails: Number(r.cargo_emails ?? 0),
    unassignedEmails: Number(r.unassigned_emails ?? 0),
    totalClusters: Number(r.total_clusters ?? 0),
    sentToday: Number(r.sent_today ?? 0),
    pendingToday: Number(r.pending_today ?? 0),
    fullClusters: Number(r.full_clusters ?? 0),
  }));

  const clusterStats: ClusterStat[] = (clusterRes.data ?? []).map((r) =>
    mapClusterStatRow(r as Record<string, unknown>)
  );

  const emdSplit = (emdSplitRes.data ?? []).map((r) => ({
    list: r.list as AgentList,
    status: r.status as EmdStatus,
    count: Number(r.count ?? 0),
  }));

  const citiesBreakdown = (cityRes.data ?? []).map((r) => ({
    list: r.list as AgentList,
    city: r.city as string,
    activeAgents: Number(r.active_agents ?? 0),
    activeRecipients: Number(r.active_recipients ?? 0),
  }));

  const todayDailyUpdates: DailyUpdateRecord[] = (updatesRes.data ?? []).map((r) => ({
    id: r.id,
    updateDate: r.update_date,
    list: r.list as AgentList,
    updatedBy: r.updated_by ?? null,
    updatedByName: r.updated_by_name ?? 'Staff',
    emdsChecked: Number(r.emds_checked ?? 0),
    emdsChanged: Number(r.emds_changed ?? 0),
    note: r.note ?? '',
    createdAt: r.created_at,
  }));

  const changesToday: ChangeTodayItem[] = (changesRes.data ?? []).map((r) => ({
    changeType: r.change_type,
    list: r.list as AgentList,
    transitionLabel: r.transition_label,
    count: Number(r.count ?? 0),
  }));

  const snapshots30d: DailySnapshot[] = (snapRes.data ?? []).map((r) => ({
    snapshotDate: r.snapshot_date,
    list: r.list as AgentList,
    activeAgents: Number(r.active_agents ?? 0),
    clusters: Number(r.clusters ?? 0),
    activeEmds: Number(r.active_emds ?? 0),
    expiring7d: Number(r.expiring_7d ?? 0),
    expired: Number(r.expired ?? 0),
    used: Number(r.used ?? 0),
    refunded: Number(r.refunded ?? 0),
    cancelled: Number(r.cancelled ?? 0),
    postsSent: Number(r.posts_sent ?? 0),
    postsPending: Number(r.posts_pending ?? 0),
  }));

  const latestActivity: ActivityLogItem[] = (activityRes.data ?? []).map(
    (r: Record<string, unknown>) => {
      const prof = r.profiles as { full_name?: string } | null;
      return {
        id: String(r.id),
        at: String(r.at),
        userId: r.user_id ? String(r.user_id) : null,
        userName: prof?.full_name ?? 'System',
        action: String(r.action),
        entityType: String(r.entity_type),
        entityId: r.entity_id ? String(r.entity_id) : null,
        summary: String(r.summary),
      };
    }
  );

  const crossListDuplicates: CrossListDuplicate[] = (dupRes.data ?? []).map((r) => ({
    email: r.email,
    lists: (r.lists ?? []) as AgentList[],
    agentIds: (r.agent_ids ?? []) as string[],
    listCount: Number(r.list_count ?? 0),
  }));

  const revPosts = todayActivePosts.slice().reverse();
  const todayPosts = {
    PASSENGER: revPosts.find((p) => p.channel === 'PASSENGER') ?? null,
    CARGO: revPosts.find((p) => p.channel === 'CARGO') ?? null,
  };

  const matrixCells: MatrixCell[] = (
    matrixRes.error ? [] : (matrixRes.data ?? [])
  ).map((r: Record<string, unknown>) => ({
    postId: String(r.post_id),
    postDate: String(r.post_date ?? ''),
    postTitle: String(r.post_title ?? ''),
    campaign: String(r.campaign ?? ''),
    postChannel: (r.post_channel === 'CARGO' ? 'CARGO' : 'PASSENGER') as PostChannel,
    airlineId: r.airline_id ? String(r.airline_id) : null,
    airlineName: r.airline_name ? String(r.airline_name) : undefined,
    airlineCode: r.airline_code ? String(r.airline_code) : undefined,
    airlineColor: r.airline_color ? String(r.airline_color) : undefined,
    airlineLogoUrl: r.airline_logo_url ? String(r.airline_logo_url) : undefined,
    createdBy: r.created_by ? String(r.created_by) : null,
    createdByName: r.created_by_name ? String(r.created_by_name) : undefined,
    ownerDesk:
      r.owner_desk === 'PASSENGER' || r.owner_desk === 'CARGO' || r.owner_desk === 'BOTH'
        ? (r.owner_desk as UserDesk)
        : null,
    scheduledTime: String(r.scheduled_time ?? ''),
    sortOrder: Number(r.sort_order ?? 0),
    clusterId: String(r.cluster_id),
    clusterName: String(r.cluster_name),
    clusterPool: (r.cluster_pool === 'CARGO' ? 'CARGO' : 'PASSENGER') as RecipientPool,
    applicable: Boolean(r.applicable),
    deliveryId: r.delivery_id ? String(r.delivery_id) : null,
    status:
      r.status === 'NA'
        ? 'NA'
        : r.status === 'Sent'
          ? 'Sent'
          : r.status === 'Sending'
            ? 'Sending'
            : 'Pending',
    deliveryMethod: (r.delivery_method as DeliveryMethod) ?? 'MANUAL',
    recipientsCount: Number(r.recipients_count ?? 0),
    excludedDead: Number(r.excluded_dead ?? 0),
    excludedDoubtful: Number(r.excluded_doubtful ?? 0),
    sentAt: r.sent_at ? String(r.sent_at) : null,
    sentBy: r.sent_by ? String(r.sent_by) : null,
    sentByName: r.sent_by_name ? String(r.sent_by_name) : null,
  }));

  const airlines: Airline[] = airlinesList.length > 0 ? airlinesList : FALLBACK_AIRLINES;

  const airlineAnalytics: AirlineAnalyticsRow[] = (
    airlineAnalyticsRes.error ? [] : (airlineAnalyticsRes.data ?? [])
  ).map((r: Record<string, unknown>) => ({
    airlineId: String(r.airline_id),
    airlineName: String(r.airline_name ?? 'Airline'),
    airlineCode: String(r.airline_code ?? ''),
    brandColor: String(r.brand_color ?? '#c026d3'),
    logoUrl: String(r.logo_url ?? ''),
    posts7d: Number(r.posts_7d ?? 0),
    posts30d: Number(r.posts_30d ?? 0),
    deliveriesSent7d: Number(r.deliveries_sent_7d ?? 0),
    deliveriesSent30d: Number(r.deliveries_sent_30d ?? 0),
    deliveriesTotal30d: Number(r.deliveries_total_30d ?? 0),
    clustersReached: Array.isArray(r.clusters_reached)
      ? (r.clusters_reached as string[])
      : [],
  }));

  const dailyStats30d: DailyDeliveryStat[] = (
    dailyStatsRes.error ? [] : (dailyStatsRes.data ?? [])
  ).map((r: Record<string, unknown>) => ({
    postDate: String(r.post_date),
    postsCount: Number(r.posts_count ?? 0),
    paxPosts: Number(r.pax_posts ?? 0),
    cargoPosts: Number(r.cargo_posts ?? 0),
    deliveriesSent: Number(r.deliveries_sent ?? 0),
    deliveriesTotal: Number(r.deliveries_total ?? 0),
    completionPct: Number(r.completion_pct ?? 0),
    finishedAt: r.finished_at ? String(r.finished_at) : null,
  }));

  const staffPerformance: StaffPerformanceRow[] = (
    staffPerfRes.error ? [] : (staffPerfRes.data ?? [])
  ).map((r: Record<string, unknown>) => ({
    postDate: String(r.post_date),
    sentBy: r.sent_by ? String(r.sent_by) : null,
    staffName: String(r.staff_name ?? 'Desk Staff'),
    deliveriesSent: Number(r.deliveries_sent ?? 0),
    firstSentAt: r.first_sent_at ? String(r.first_sent_at) : null,
    lastSentAt: r.last_sent_at ? String(r.last_sent_at) : null,
  }));

  const hourlyToday: HourlyDeliveryPoint[] = (
    hourlyRes.error ? [] : (hourlyRes.data ?? [])
  ).map((r: Record<string, unknown>) => {
    const h = Number(r.hour_of_day ?? 0);
    return {
      hourOfDay: h,
      label: `${String(h).padStart(2, '0')}:00`,
      deliveriesSent: Number(r.deliveries_sent ?? 0),
    };
  });

  return {
    listSummaries,
    poolSummaries,
    clusterStats,
    emdSplit,
    citiesBreakdown,
    todayDailyUpdates,
    changesToday,
    snapshots30d,
    latestActivity,
    crossListDuplicates,
    todayPosts,
    todayActivePosts,
    matrixCells,
    dailyStats30d,
    staffPerformance,
    hourlyToday,
    airlines,
    airlineAnalytics,
  };
}

export async function triggerManualSnapshot(dateISO: string = getTodayISO()): Promise<void> {
  const { error } = await supabase.rpc('take_daily_snapshot', { target_date: dateISO });
  if (error) throw new Error(error.message);
}

/**
 * Subscribe to Supabase Realtime across live ops tables so Boss Command Center updates within seconds.
 */
export function subscribeToLiveUpdates(
  onEvent: () => void,
  onStatusChange?: (connected: boolean) => void
) {
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  const trigger = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => onEvent(), 220);
  };

  const channel = supabase
    .channel('aerodesk-live-ops')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'emds' }, trigger)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'post_deliveries' }, trigger)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'post_batches' }, trigger)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'post_assets' }, trigger)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'airlines' }, trigger)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'activity_log' }, trigger)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'daily_updates' }, trigger)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'cluster_change_history' }, trigger)
    .subscribe((status) => {
      onStatusChange?.(status === 'SUBSCRIBED');
    });

  return () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    supabase.removeChannel(channel);
  };
}

/**
 * EMD FINDER (Boss Signature Lookup — <1s via pg_trgm indexes):
 * Type an EMD number, agent name, code, email, or phone -> returns ONE comprehensive result card per match:
 *   - Agent name, IATA / Non-IATA / Cargo tag, cluster (e.g. PAX-07), contact details
 *   - Every EMD of that agent with status badges & valid-until
 *   - The last post that cluster received
 */
export async function runEmdFinder(
  rawQuery: string,
  expiryWarnDays = 7
): Promise<EmdFinderResultCard[]> {
  const q = rawQuery.trim();
  if (!q) return [];
  const pattern = `%${q}%`;

  const [emdHitsRes, agentHitsRes, contactHitsRes] = await Promise.all([
    supabase
      .from('emds')
      .select('agent_id, emd_number')
      .or(`emd_number.ilike.${pattern},reference_awb.ilike.${pattern}`)
      .limit(8),
    supabase
      .from('agents')
      .select('id')
      .or(`name.ilike.${pattern},code.ilike.${pattern},phone.ilike.${pattern},city.ilike.${pattern}`)
      .limit(8),
    supabase
      .from('agent_contacts')
      .select('agent_id')
      .ilike('email', pattern)
      .limit(8),
  ]);

  const matchedEmdByAgent = new Map<string, string>();
  const orderedAgentIds: string[] = [];
  const seen = new Set<string>();

  for (const r of emdHitsRes.data ?? []) {
    const aid = String(r.agent_id);
    if (!matchedEmdByAgent.has(aid)) matchedEmdByAgent.set(aid, String(r.emd_number));
    if (!seen.has(aid)) {
      seen.add(aid);
      orderedAgentIds.push(aid);
    }
  }
  for (const r of agentHitsRes.data ?? []) {
    const aid = String(r.id);
    if (!seen.has(aid)) {
      seen.add(aid);
      orderedAgentIds.push(aid);
    }
  }
  for (const r of contactHitsRes.data ?? []) {
    const aid = String(r.agent_id);
    if (!seen.has(aid)) {
      seen.add(aid);
      orderedAgentIds.push(aid);
    }
  }

  const targetIds = orderedAgentIds.slice(0, 6);
  if (targetIds.length === 0) return [];

  const [fullAgentsRes, allEmdsRes] = await Promise.all([
    supabase
      .from('agents')
      .select('*, clusters(name), agent_contacts(*, clusters(name))')
      .in('id', targetIds),
    supabase
      .from('emds')
      .select('*, clusters(name)')
      .in('agent_id', targetIds)
      .order('valid_until', { ascending: true }),
  ]);

  const agentsById = new Map<string, Record<string, unknown>>();
  for (const r of (fullAgentsRes.data ?? []) as Array<Record<string, unknown>>) {
    agentsById.set(String(r.id), r);
  }

  // Gather all cluster IDs to fetch last post received per cluster in ONE query
  const clusterIds = new Set<string>();
  for (const r of agentsById.values()) {
    if (r.cluster_id) clusterIds.add(String(r.cluster_id));
    for (const c of (r.agent_contacts as Array<Record<string, unknown>>) ?? []) {
      if (c.cluster_id) clusterIds.add(String(c.cluster_id));
    }
  }

  const lastPostByCluster = new Map<
    string,
    EmdFinderResultCard['lastClusterPost']
  >();
  if (clusterIds.size > 0) {
    const { data: delData } = await supabase
      .from('post_deliveries')
      .select(
        'cluster_id, status, sent_at, clusters(name), post_batches(post_date, channel, caption, body), profiles(full_name)'
      )
      .in('cluster_id', Array.from(clusterIds))
      .eq('status', 'Sent')
      .order('sent_at', { ascending: false })
      .limit(30);

    for (const d of (delData ?? []) as Array<Record<string, unknown>>) {
      const cid = String(d.cluster_id);
      if (lastPostByCluster.has(cid)) continue;
      const b = d.post_batches as {
        post_date?: string;
        channel?: string;
        caption?: string;
        body?: string;
      } | null;
      const cl = d.clusters as { name?: string } | null;
      const p = d.profiles as { full_name?: string } | null;
      lastPostByCluster.set(cid, {
        date: b?.post_date ?? '',
        channel: b?.channel === 'CARGO' ? 'CARGO' : 'PASSENGER',
        clusterName: cl?.name ?? 'Cluster',
        caption: b?.caption || b?.body || '',
        sentAt: d.sent_at ? String(d.sent_at) : null,
        sentBy: p?.full_name ?? null,
      });
    }
  }

  const today = getTodayISO();
  const emdsByAgent = new Map<string, ComputedEmd[]>();
  for (const e of (allEmdsRes.data ?? []) as Array<Record<string, unknown>>) {
    const aid = String(e.agent_id);
    const ag = agentsById.get(aid);
    const cl = e.clusters as { name?: string } | null;
    const daysLeft = diffDaysISO(String(e.valid_until), today);
    const status = e.status as EmdStatus;
    const flag =
      status === 'Expired' || (status === 'Active' && daysLeft < 0)
        ? 'Expired'
        : status === 'Active' && daysLeft >= 0 && daysLeft <= expiryWarnDays
          ? 'Expiring Soon'
          : 'OK';

    const list = emdsByAgent.get(aid) ?? [];
    list.push({
      id: String(e.id),
      number: String(e.emd_number),
      agentId: aid,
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
      history: [],
      agentName: String(ag?.name ?? 'Unknown'),
      agentCode: String(ag?.code ?? ''),
      clusterName: cl?.name ?? 'Unassigned',
      daysLeft,
      flag,
      isDuplicate: false,
    });
    emdsByAgent.set(aid, list);
  }

  const cards: EmdFinderResultCard[] = [];
  for (const aid of targetIds) {
    const r = agentsById.get(aid);
    if (!r) continue;
    const contacts = ((r.agent_contacts as Array<Record<string, unknown>>) ?? []).map((c) => {
      const cCl = c.clusters as { name?: string } | null;
      return {
        id: String(c.id),
        agentId: aid,
        list: (c.list as AgentList) ?? (r.list as AgentList),
        clusterId: c.cluster_id ? String(c.cluster_id) : null,
        clusterName: cCl?.name ?? undefined,
        name: String(c.contact_person ?? ''),
        designation: String(c.designation ?? ''),
        email: String(c.email ?? ''),
        phone: String(c.phone ?? ''),
        cell: String(c.cell ?? ''),
        isPrimary: Boolean(c.is_primary),
        finalStatus: (c.final_status as Agent['finalStatus']) ?? 'Active',
      };
    });
    const primaryContact = contacts.find((c) => c.isPrimary) ?? contacts[0];
    const resolvedClusterId = primaryContact?.clusterId ?? (r.cluster_id ? String(r.cluster_id) : null);
    const clObj = r.clusters as { name?: string } | null;
    const distinctClusterNames = Array.from(
      new Set(contacts.map((c) => c.clusterName).filter((x): x is string => Boolean(x)))
    );
    const clusterName =
      distinctClusterNames.length > 0
        ? distinctClusterNames.join(', ')
        : (clObj?.name ?? 'Unassigned');

    const agent: Agent = {
      id: aid,
      name: String(r.name),
      code: String(r.code),
      list: r.list as AgentList,
      city: String(r.city ?? 'Unspecified'),
      contactPerson: String(r.contact_person ?? primaryContact?.name ?? ''),
      phone: String(r.phone ?? primaryContact?.phone ?? ''),
      email: primaryContact?.email ?? '',
      contacts,
      clusterId: resolvedClusterId,
      clusterName,
      clusterNames: distinctClusterNames,
      finalStatus: (r.final_status as Agent['finalStatus']) ?? 'Active',
      status: r.final_status === 'Active' ? 'Active' : 'Inactive',
      notes: String(r.notes ?? ''),
    };

    cards.push({
      agent,
      matchedEmdNumber: matchedEmdByAgent.get(aid),
      emds: emdsByAgent.get(aid) ?? [],
      lastClusterPost: resolvedClusterId ? (lastPostByCluster.get(resolvedClusterId) ?? null) : null,
    });
  }

  return cards;
}

export interface GlobalSearchResult {
  agents: Array<
    Agent & { activeEmdCount: number; expiringEmdCount: number; totalEmdCount: number }
  >;
  emds: ComputedEmd[];
  clusters: ClusterStat[];
}

export async function runGlobalSearch(
  rawQuery: string,
  expiryWarnDays = 7
): Promise<GlobalSearchResult> {
  const q = rawQuery.trim();
  const pattern = `%${q}%`;

  const [agentsRes, contactHitsRes, emdsRes, clustersRes] = await Promise.all([
    q
      ? supabase
        .from('agents')
        .select('*, clusters(name), agent_contacts(*, clusters(name)), emds(id, status, valid_until)')
        .or(`name.ilike.${pattern},code.ilike.${pattern},phone.ilike.${pattern},city.ilike.${pattern}`)
        .limit(12)
      : supabase
        .from('agents')
        .select('*, clusters(name), agent_contacts(*, clusters(name)), emds(id, status, valid_until)')
        .eq('final_status', 'Active')
        .limit(6),
    q
      ? supabase
        .from('agent_contacts')
        .select('agent_id')
        .ilike('email', pattern)
        .limit(8)
      : Promise.resolve({ data: [], error: null }),
    q
      ? supabase
        .from('emds')
        .select('*, agents(name, code), clusters(name)')
        .or(`emd_number.ilike.${pattern},reference_awb.ilike.${pattern}`)
        .limit(8)
      : supabase
        .from('emds')
        .select('*, agents(name, code), clusters(name)')
        .eq('status', 'Active')
        .order('valid_until', { ascending: true })
        .limit(5),
    q
      ? supabase
        .from('cluster_overview')
        .select('*')
        .or(`name.ilike.${pattern},city.ilike.${pattern}`)
        .limit(6)
      : supabase.from('cluster_overview').select('*').limit(4),
  ]);

  let agentRows = agentsRes.data ?? [];
  const existingIds = new Set(agentRows.map((a) => a.id));
  const extraAgentIds = (contactHitsRes.data ?? [])
    .map((c: { agent_id: string }) => c.agent_id)
    .filter((id: string) => !existingIds.has(id));

  if (extraAgentIds.length > 0) {
    const extraRes = await supabase
      .from('agents')
      .select('*, clusters(name), agent_contacts(*, clusters(name)), emds(id, status, valid_until)')
      .in('id', extraAgentIds)
      .limit(8);
    if (extraRes.data) agentRows = [...agentRows, ...extraRes.data];
  }

  const today = getTodayISO();

  const agents = agentRows.slice(0, 12).map((r: Record<string, unknown>) => {
    const contacts = ((r.agent_contacts as Array<Record<string, unknown>>) ?? []).map((c) => {
      const cCl = c.clusters as { name?: string } | null;
      return {
        id: String(c.id),
        agentId: String(c.agent_id),
        list: (c.list as AgentList) ?? (r.list as AgentList),
        clusterId: c.cluster_id ? String(c.cluster_id) : null,
        clusterName: cCl?.name ?? undefined,
        name: String(c.contact_person ?? ''),
        designation: String(c.designation ?? ''),
        email: String(c.email ?? ''),
        phone: String(c.phone ?? ''),
        cell: String(c.cell ?? ''),
        isPrimary: Boolean(c.is_primary),
        finalStatus: (c.final_status as Agent['finalStatus']) ?? 'Active',
        emailStatus: String(c.email_status ?? ''),
      };
    });
    const primaryContact = contacts.find((c) => c.isPrimary) ?? contacts[0];
    const distinctClusterNames = Array.from(
      new Set(contacts.map((c) => c.clusterName).filter((x): x is string => Boolean(x)))
    );
    const emdList = (r.emds as Array<{ id: string; status: string; valid_until: string }>) ?? [];
    const activeEmdCount = emdList.filter((e) => e.status === 'Active').length;
    const expiringEmdCount = emdList.filter(
      (e) =>
        e.status === 'Active' &&
        diffDaysISO(e.valid_until, today) >= 0 &&
        diffDaysISO(e.valid_until, today) <= expiryWarnDays
    ).length;
    const clObj = r.clusters as { name?: string } | null;

    return {
      id: String(r.id),
      name: String(r.name),
      code: String(r.code),
      list: r.list as AgentList,
      city: String(r.city ?? 'Unspecified'),
      contactPerson: String(r.contact_person ?? ''),
      phone: String(r.phone ?? ''),
      email: primaryContact?.email ?? '',
      contacts,
      clusterId: primaryContact?.clusterId ?? (r.cluster_id ? String(r.cluster_id) : null),
      clusterName:
        distinctClusterNames.length > 0
          ? distinctClusterNames.join(', ')
          : (clObj?.name ?? 'Unassigned'),
      clusterNames: distinctClusterNames,
      finalStatus: (r.final_status as Agent['finalStatus']) ?? 'Active',
      status: (r.final_status === 'Active' ? 'Active' : 'Inactive') as Agent['status'],
      notes: String(r.notes ?? ''),
      meta: (r.meta as Agent['meta']) ?? {},
      activeEmdCount,
      expiringEmdCount,
      totalEmdCount: emdList.length,
    };
  });

  const emds: ComputedEmd[] = (emdsRes.data ?? []).map((r: Record<string, unknown>) => {
    const ag = r.agents as { name?: string; code?: string } | null;
    const cl = r.clusters as { name?: string } | null;
    const daysLeft = diffDaysISO(String(r.valid_until), today);
    const status = r.status as EmdStatus;
    const flag =
      status === 'Expired' || (status === 'Active' && daysLeft < 0)
        ? 'Expired'
        : status === 'Active' && daysLeft >= 0 && daysLeft <= expiryWarnDays
          ? 'Expiring Soon'
          : 'OK';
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
      validUntil: String(r.valid_until),
      status,
      remarks: String(r.remarks ?? ''),
      updatedAt: String(r.updated_at ?? ''),
      history: [],
      agentName: ag?.name ?? 'Unknown',
      agentCode: ag?.code ?? '',
      clusterName: cl?.name ?? 'Unassigned',
      daysLeft,
      flag,
      isDuplicate: false,
    };
  });

  const clusters: ClusterStat[] = (clustersRes.data ?? []).map((r) =>
    mapClusterStatRow(r as Record<string, unknown>)
  );

  return { agents, emds, clusters };
}
