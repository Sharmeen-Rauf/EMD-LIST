import * as XLSX from 'xlsx';
import { supabase } from '@/lib/supabase';
import {
  CHANNEL_LABELS,
  getPoolForList,
  LIST_LABELS,
  POOL_SHORT_LABELS,
  type AgentList,
  type AirlineAnalyticsRow,
} from '@/types/crm';
import { diffDaysISO, formatDate, formatDateTime, getTodayISO } from '@/utils/date';
import { buildDailyDeliveryReportSheets } from '@/utils/multiPostUtils';
import { listAllProfiles } from './authRepo';
import { mapClusterStatRow } from './dashboardRepo';
import { fetchTodayPostsList } from './postsRepo';

function autosize(rows: Record<string, unknown>[]): XLSX.ColInfo[] {
  if (rows.length === 0) return [];
  return Object.keys(rows[0]).map((k) => {
    let maxLen = k.length;
    for (let i = 0; i < Math.min(rows.length, 200); i++) {
      const v = rows[i][k];
      const len = v == null ? 0 : String(v).length;
      if (len > maxLen) maxLen = len;
    }
    return { wch: Math.min(Math.max(maxLen + 2, 12), 45) };
  });
}

function appendSheet(wb: XLSX.WorkBook, name: string, rows: Record<string, unknown>[]) {
  const safe = rows.length > 0 ? rows : [{ Info: 'No records available' }];
  const ws = XLSX.utils.json_to_sheet(safe);
  ws['!cols'] = autosize(safe);
  XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31));
}

async function fetchAllPaged<T>(
  queryFactory: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<T[]> {
  const out: T[] = [];
  let from = 0;
  const step = 1000;
  while (true) {
    const { data, error } = await queryFactory(from, from + step - 1);
    if (error) throw new Error(error.message);
    const batch = data ?? [];
    out.push(...batch);
    if (batch.length < step) break;
    from += step;
  }
  return out;
}

/**
 * Generates a live 7-sheet Excel workbook from Supabase for ONE list (IATA, NON_IATA, or CARGO):
 * Sheets: Summary, Pool Clusters, Recipients & Agents, EMD Status, EMD History, Posts Log, Today Tracker.
 */
export async function exportLiveListWorkbook(list: AgentList): Promise<void> {
  const today = getTodayISO();
  const listLabel = LIST_LABELS[list];
  const pool = getPoolForList(list);
  const poolLabel = POOL_SHORT_LABELS[pool];

  const [summaryRes, clusters, agents, emds, deliveries] = await Promise.all([
    supabase.from('v_dashboard_list_summary').select('*').eq('list', list).maybeSingle(),
    fetchAllPaged<Record<string, unknown>>((from, to) =>
      supabase.from('v_cluster_stats').select('*').eq('pool', pool).order('name').range(from, to)
    ),
    fetchAllPaged<Record<string, unknown>>((from, to) =>
      supabase
        .from('agents')
        .select('*, clusters(name), agent_contacts(email, final_status, clusters(name))')
        .eq('list', list)
        .order('name')
        .range(from, to)
    ),
    fetchAllPaged<Record<string, unknown>>((from, to) =>
      supabase
        .from('emds')
        .select('*, agents(name, code), clusters(name)')
        .eq('list', list)
        .order('valid_until')
        .range(from, to)
    ),
    fetchAllPaged<Record<string, unknown>>((from, to) =>
      supabase
        .from('post_deliveries')
        .select(
          'id, status, sent_at, pool, clusters(name), post_batches(post_date, channel, body), profiles(full_name)'
        )
        .eq('pool', pool)
        .order('sent_at', { ascending: false })
        .range(from, to)
    ),
  ]);

  const emdIds = emds.map((e) => String(e.id));
  const emdNumById = new Map(emds.map((e) => [String(e.id), String(e.emd_number)]));
  const emdHistoryRows: Record<string, unknown>[] = [];
  for (let i = 0; i < emdIds.length; i += 300) {
    const slice = emdIds.slice(i, i + 300);
    const { data } = await supabase
      .from('emd_status_history')
      .select('emd_id, old_status, new_status, changed_at, note, profiles(full_name)')
      .in('emd_id', slice)
      .order('changed_at', { ascending: false });
    for (const h of (data ?? []) as Array<Record<string, unknown>>) {
      emdHistoryRows.push({
        'EMD Number': emdNumById.get(String(h.emd_id)) ?? h.emd_id,
        'Old Status': h.old_status ?? 'New',
        'New Status': h.new_status,
        'Changed By': (h.profiles as { full_name?: string } | null)?.full_name ?? 'System',
        'Changed At': formatDateTime(String(h.changed_at)),
        Note: h.note ?? '',
      });
    }
  }

  const s = summaryRes.data ?? {};
  const sentTodayCount = clusters.filter((c) => c.today_status === 'Sent').length;

  const wb = XLSX.utils.book_new();

  // 1) Summary
  appendSheet(wb, 'Summary', [
    { Metric: 'Agent Type / List', Value: listLabel, ReportDate: formatDate(today) },
    { Metric: 'Recipient Pool & Post Channel', Value: `${poolLabel} (${CHANNEL_LABELS[pool]})`, ReportDate: formatDate(today) },
    { Metric: list === 'CARGO' ? 'Active Companies' : 'Active Agents', Value: s.active_agents ?? 0, ReportDate: formatDate(today) },
    { Metric: 'Active Email Recipients', Value: s.active_contacts ?? 0, ReportDate: formatDate(today) },
    { Metric: 'Doubtful (Verify)', Value: s.doubtful_agents ?? 0, ReportDate: formatDate(today) },
    { Metric: 'Archived (Dead / No Email)', Value: s.archived_agents ?? 0, ReportDate: formatDate(today) },
    { Metric: `Total ${poolLabel} Pool Clusters`, Value: clusters.length, ReportDate: formatDate(today) },
    { Metric: 'Active EMDs', Value: s.active_emds ?? 0, ReportDate: formatDate(today) },
    { Metric: 'Expiring <= 7 Days', Value: s.expiring_7d ?? 0, ReportDate: formatDate(today) },
    { Metric: 'Expired EMDs', Value: s.expired_emds ?? 0, ReportDate: formatDate(today) },
    { Metric: `${poolLabel} Clusters Sent Today`, Value: sentTodayCount, ReportDate: formatDate(today) },
    { Metric: `${poolLabel} Clusters Pending Today`, Value: Math.max(0, clusters.length - sentTodayCount), ReportDate: formatDate(today) },
  ]);

  // 2) Clusters (Pool-level with Type split!)
  appendSheet(
    wb,
    'Clusters',
    clusters.map((c) => ({
      'Cluster Name': c.name,
      Pool: poolLabel,
      'Email Recipients': c.email_count ?? c.active_recipients,
      'Size Limit': c.size_limit,
      'Free Slots': c.free_slots,
      'IATA Emails': c.iata_count ?? 0,
      'Non-IATA Emails': c.non_iata_count ?? 0,
      'Cargo Emails': c.cargo_count ?? 0,
      'Active EMDs': c.active_emds,
      Owner: c.owner_name ?? 'Unassigned',
      'Created Date': formatDate(String(c.created_at)),
    }))
  );

  // 3) Agents (with Type column + exact per-email cluster membership)
  appendSheet(
    wb,
    'Agents',
    agents.map((a) => {
      const contacts =
        (a.agent_contacts as Array<{
          email?: string;
          final_status?: string;
          clusters?: { name?: string } | null;
        }>) ?? [];
      const activeEmails = contacts
        .filter((c) => c.final_status === 'Active' && c.email)
        .map((c) => c.email);
      const clusterNames = Array.from(
        new Set(contacts.map((c) => c.clusters?.name).filter(Boolean))
      );
      return {
        'Agent / Company': a.name,
        Code: a.code,
        Type: listLabel,
        Pool: poolLabel,
        City: a.city,
        Cluster:
          clusterNames.length > 0
            ? clusterNames.join(', ')
            : ((a.clusters as { name?: string } | null)?.name ?? 'Unassigned'),
        'Contact Person': a.contact_person ?? '',
        Phone: a.phone ?? '',
        Cell: a.cell ?? '',
        'Active Emails': activeEmails.join('; '),
        Final_Status: a.final_status,
        'Zone / Region': a.region_zone ?? '',
        'Type / Class': a.agent_type || a.class || '',
        Notes: a.notes ?? '',
      };
    })
  );

  // 4) EMD Status
  appendSheet(
    wb,
    'EMD Status',
    emds.map((e) => {
      const ag = e.agents as { name?: string; code?: string } | null;
      const cl = e.clusters as { name?: string } | null;
      const daysLeft = diffDaysISO(String(e.valid_until), today);
      return {
        'EMD Number': e.emd_number,
        Agent: ag?.name ?? '',
        Code: ag?.code ?? '',
        Type: listLabel,
        Cluster: cl?.name ?? 'Unassigned',
        Airline: e.airline,
        'Reference / AWB': e.reference_awb ?? '',
        Amount: e.amount,
        Currency: e.currency,
        'Issue Date': formatDate(String(e.issue_date)),
        'Valid Until': formatDate(String(e.valid_until)),
        'Days Left': daysLeft,
        Status: e.status,
        Remarks: e.remarks ?? '',
      };
    })
  );

  // 5) EMD History
  appendSheet(wb, 'EMD History', emdHistoryRows);

  // 6) Posts Log
  appendSheet(
    wb,
    'Posts Log',
    deliveries.map((d) => {
      const cl = d.clusters as { name?: string } | null;
      const b = d.post_batches as { post_date?: string; channel?: string; body?: string } | null;
      const p = d.profiles as { full_name?: string } | null;
      return {
        Date: formatDate(b?.post_date),
        'Sent At': d.sent_at ? formatDateTime(String(d.sent_at)) : '—',
        Channel: b?.channel === 'CARGO' ? CHANNEL_LABELS.CARGO : CHANNEL_LABELS.PASSENGER,
        Pool: poolLabel,
        Cluster: cl?.name ?? '',
        Status: d.status,
        'Sent By': p?.full_name ?? '—',
        'Post Text': b?.body ?? '',
      };
    })
  );

  // 7) Today Tracker
  appendSheet(
    wb,
    'Today Tracker',
    clusters.map((c) => ({
      Date: formatDate(today),
      Cluster: c.name,
      Pool: poolLabel,
      'Email Recipients': c.email_count ?? c.active_recipients,
      'Size Limit': c.size_limit,
      Status: c.today_status,
      'Sent At': c.today_sent_at ? formatDateTime(String(c.today_sent_at)) : '—',
      'Sent By': c.today_sent_by ?? '—',
    }))
  );

  const fileTag = list === 'NON_IATA' ? 'Non-IATA' : listLabel;
  XLSX.writeFile(wb, `AeroDesk_${fileTag}_Workbook_${formatDate(today)}.xlsx`);
}

export async function exportAllThreeLiveWorkbooks(): Promise<void> {
  await exportLiveListWorkbook('IATA');
  await new Promise((r) => setTimeout(r, 300));
  await exportLiveListWorkbook('NON_IATA');
  await new Promise((r) => setTimeout(r, 300));
  await exportLiveListWorkbook('CARGO');
}

/**
 * Boss Command Center "Export Excel":
 * Downloads separate Passenger and Cargo workbooks, each including a dedicated Cluster Summary sheet
 * (emails, IATA/Non-IATA split, Active/Expiring/Expired/Used EMDs, Today's Post Status).
 */
export async function exportBossPoolWorkbooks(): Promise<void> {
  const today = getTodayISO();

  const buildPoolBook = async (pool: 'PASSENGER' | 'CARGO') => {
    const lists: AgentList[] = pool === 'PASSENGER' ? ['IATA', 'NON_IATA'] : ['CARGO'];
    const poolLabel = pool === 'PASSENGER' ? 'Passenger' : 'Cargo';

    const [clusters, agents, emds, deliveries] = await Promise.all([
      fetchAllPaged<Record<string, unknown>>((from, to) =>
        supabase.from('cluster_overview').select('*').eq('pool', pool).order('name').range(from, to)
      ),
      fetchAllPaged<Record<string, unknown>>((from, to) =>
        supabase
          .from('agents')
          .select('*, clusters(name), agent_contacts(email, final_status, clusters(name))')
          .in('list', lists)
          .order('name')
          .range(from, to)
      ),
      fetchAllPaged<Record<string, unknown>>((from, to) =>
        supabase
          .from('emds')
          .select('*, agents(name, code), clusters(name)')
          .in('list', lists)
          .order('valid_until')
          .range(from, to)
      ),
      fetchAllPaged<Record<string, unknown>>((from, to) =>
        supabase
          .from('post_deliveries')
          .select(
            'id, status, delivery_method, recipients_count, excluded_dead, excluded_doubtful, sent_at, clusters(name), post_batches(post_date, channel, caption, body), profiles(full_name)'
          )
          .eq('pool', pool)
          .order('sent_at', { ascending: false })
          .range(from, to)
      ),
    ]);

    const wb = XLSX.utils.book_new();
    appendSheet(
      wb,
      'Cluster Summary',
      clusters.map((c) => ({
        Cluster: c.name,
        Pool: poolLabel,
        'Active Emails': c.emails ?? 0,
        'Size Limit': c.size_limit ?? (pool === 'CARGO' ? 145 : 165),
        'IATA Emails': c.iata_count ?? 0,
        'Non-IATA Emails': c.non_iata_count ?? 0,
        'Cargo Emails': c.cargo_count ?? 0,
        'Active EMDs': c.active_emds ?? 0,
        'Expiring <=7d': c.expiring_emds ?? 0,
        'Expired EMDs': c.expired_emds ?? 0,
        'Used EMDs': c.used_emds ?? 0,
        'Today Post': c.today_status ?? 'Pending',
        'Sent At': c.sent_at ? formatDateTime(String(c.sent_at)) : '—',
        'Sent By': c.sent_by_name ?? '—',
      }))
    );

    appendSheet(
      wb,
      'Agents & Recipients',
      agents.map((a) => {
        const contacts =
          (a.agent_contacts as Array<{
            email?: string;
            final_status?: string;
            clusters?: { name?: string } | null;
          }>) ?? [];
        const activeEmails = contacts
          .filter((c) => c.final_status === 'Active' && c.email)
          .map((c) => c.email);
        const clusterNames = Array.from(
          new Set(contacts.map((c) => c.clusters?.name).filter(Boolean))
        );
        return {
          'Agent / Company': a.name,
          Code: a.code,
          Type: LIST_LABELS[a.list as AgentList],
          City: a.city,
          Cluster:
            clusterNames.length > 0
              ? clusterNames.join(', ')
              : ((a.clusters as { name?: string } | null)?.name ?? 'Unassigned'),
          Phone: a.phone ?? '',
          'Active Emails': activeEmails.join('; '),
          Final_Status: a.final_status,
        };
      })
    );

    appendSheet(
      wb,
      'EMD Status',
      emds.map((e) => {
        const ag = e.agents as { name?: string; code?: string } | null;
        const cl = e.clusters as { name?: string } | null;
        return {
          'EMD Number': e.emd_number,
          Agent: ag?.name ?? '',
          Code: ag?.code ?? '',
          Type: LIST_LABELS[e.list as AgentList],
          Cluster: cl?.name ?? 'Unassigned',
          Airline: e.airline,
          Reference: e.reference_awb ?? '',
          Amount: e.amount,
          Currency: e.currency,
          'Valid Until': formatDate(String(e.valid_until)),
          'Days Left': diffDaysISO(String(e.valid_until), today),
          Status: e.status,
          Remarks: e.remarks ?? '',
        };
      })
    );

    appendSheet(
      wb,
      'Posts Log',
      deliveries.map((d) => {
        const cl = d.clusters as { name?: string } | null;
        const b = d.post_batches as { post_date?: string; caption?: string; body?: string } | null;
        const p = d.profiles as { full_name?: string } | null;
        return {
          Date: formatDate(b?.post_date),
          Cluster: cl?.name ?? '',
          Status: d.status,
          Method: d.delivery_method ?? 'MANUAL',
          Recipients: d.recipients_count ?? 0,
          'Dead Excluded': d.excluded_dead ?? 0,
          'Doubtful Excluded': d.excluded_doubtful ?? 0,
          'Sent At': d.sent_at ? formatDateTime(String(d.sent_at)) : '—',
          'Sent By': p?.full_name ?? '—',
          Caption: b?.caption || b?.body || '',
        };
      })
    );

    XLSX.writeFile(wb, `AeroDesk_${poolLabel}_Boss_Report_${formatDate(today)}.xlsx`);
  };

  await buildPoolBook('PASSENGER');
  await new Promise((r) => setTimeout(r, 350));
  await buildPoolBook('CARGO');
}

/**
 * Multi-Post Day + Desks & Airlines "Daily Delivery Report" Excel Workbook:
 * Sheets:
 *   1) Today Matrix (clusters x today's posts P1..Pn with Row & Column totals)
 *   2) Posts (Airline, Desk / Owner, Title, Campaign, Channel, Created By, Flyer Count, Progress)
 *   3) Deliveries (Post, Airline, Desk / Owner, Cluster, Status, Created By, Sent Time, Sent By)
 *   4) Pending (only pending applicable deliveries today with Airline & Desk / Owner)
 *   5) By Desk (Qurban / Passenger Desk vs Subhan / Cargo Desk)
 *   6) By Airline (airline posts, deliveries sent/total, completion %, clusters reached)
 *   7) Monthly Summary (last 30 days)
 *   8) Staff Performance
 */
export async function exportDailyDeliveryReportExcel(): Promise<void> {
  const today = getTodayISO();

  const [todayPosts, clustersRes, matrixRes, stats30Res, staffRes, profiles] = await Promise.all([
    fetchTodayPostsList(today, false),
    supabase
      .from('cluster_overview')
      .select('*')
      .order('pool', { ascending: false })
      .order('name'),
    supabase.from('post_cluster_matrix').select('*'),
    supabase.from('v_daily_delivery_stats_30d').select('*'),
    supabase.from('v_staff_delivery_performance').select('*').limit(100),
    listAllProfiles(),
  ]);

  const clusters = ((clustersRes.data ?? []) as Array<Record<string, unknown>>).map(mapClusterStatRow);
  const matrixCells = (matrixRes.error ? [] : (matrixRes.data ?? [])).map(
    (r: Record<string, unknown>) => ({
      postId: String(r.post_id),
      postDate: String(r.post_date ?? ''),
      postTitle: String(r.post_title ?? ''),
      campaign: String(r.campaign ?? ''),
      postChannel: (r.post_channel === 'CARGO' ? 'CARGO' : 'PASSENGER') as 'PASSENGER' | 'CARGO',
      airlineId: r.airline_id ? String(r.airline_id) : null,
      airlineName: r.airline_name ? String(r.airline_name) : undefined,
      airlineCode: r.airline_code ? String(r.airline_code) : undefined,
      airlineColor: r.airline_color ? String(r.airline_color) : undefined,
      createdBy: r.created_by ? String(r.created_by) : null,
      createdByName: r.created_by_name ? String(r.created_by_name) : undefined,
      scheduledTime: String(r.scheduled_time ?? ''),
      sortOrder: Number(r.sort_order ?? 0),
      clusterId: String(r.cluster_id),
      clusterName: String(r.cluster_name),
      clusterPool: (r.cluster_pool === 'CARGO' ? 'CARGO' : 'PASSENGER') as 'PASSENGER' | 'CARGO',
      applicable: Boolean(r.applicable),
      deliveryId: r.delivery_id ? String(r.delivery_id) : null,
      status:
        r.status === 'NA'
          ? ('NA' as const)
          : r.status === 'Sent'
            ? ('Sent' as const)
            : r.status === 'Sending'
              ? ('Sending' as const)
              : ('Pending' as const),
      deliveryMethod: (r.delivery_method as 'EMAIL' | 'WHATSAPP' | 'MANUAL') ?? 'MANUAL',
      recipientsCount: Number(r.recipients_count ?? 0),
      excludedDead: Number(r.excluded_dead ?? 0),
      excludedDoubtful: Number(r.excluded_doubtful ?? 0),
      sentAt: r.sent_at ? String(r.sent_at) : null,
      sentBy: r.sent_by ? String(r.sent_by) : null,
      sentByName: r.sent_by_name ? String(r.sent_by_name) : null,
    })
  );

  const sheets = buildDailyDeliveryReportSheets({
    posts: todayPosts,
    clusters,
    matrixCells,
    profiles,
  });

  const stats30 = (stats30Res.data ?? []) as Array<Record<string, unknown>>;
  const staff = (staffRes.data ?? []) as Array<Record<string, unknown>>;

  const monthlyRows = stats30.map((s) => ({
    Date: formatDate(String(s.post_date)),
    'Posts Count': s.posts_count,
    'Passenger Posts': s.pax_posts,
    'Cargo Posts': s.cargo_posts,
    'Deliveries Sent': s.deliveries_sent,
    'Deliveries Total': s.deliveries_total,
    'Completion %': `${s.completion_pct}%`,
    'Finished At': s.finished_at ? formatDateTime(String(s.finished_at)) : '—',
  }));

  const staffRows = staff.map((s) => ({
    Date: formatDate(String(s.post_date)),
    Staff: s.staff_name,
    'Deliveries Marked': s.deliveries_sent,
    'First Sent': s.first_sent_at ? formatDateTime(String(s.first_sent_at)) : '—',
    'Last Sent': s.last_sent_at ? formatDateTime(String(s.last_sent_at)) : '—',
  }));

  const wb = XLSX.utils.book_new();
  appendSheet(wb, 'Today Matrix', sheets.todayMatrix);
  appendSheet(wb, 'Posts', sheets.posts);
  appendSheet(wb, 'Deliveries', sheets.deliveries);
  appendSheet(wb, 'Pending', sheets.pending);
  appendSheet(wb, 'By Desk', sheets.byDesk);
  appendSheet(wb, 'By Airline', sheets.byAirline);
  appendSheet(wb, 'Monthly Summary', monthlyRows);
  appendSheet(wb, 'Staff Performance', staffRows);

  XLSX.writeFile(wb, `AeroDesk_Daily_Delivery_Report_${formatDate(today)}.xlsx`);
}

export function exportAirlineAnalyticsExcel(rows: AirlineAnalyticsRow[]): void {
  const mapped = rows.map((r) => ({
    Airline: r.airlineName,
    Code: r.airlineCode,
    'Posts (7 Days)': r.posts7d,
    'Posts (30 Days)': r.posts30d,
    'Deliveries Sent (7d)': r.deliveriesSent7d,
    'Deliveries Sent (30d)': r.deliveriesSent30d,
    'Deliveries Total (30d)': r.deliveriesTotal30d,
    'Completion % (30d)':
      r.deliveriesTotal30d > 0
        ? `${Math.round((r.deliveriesSent30d / r.deliveriesTotal30d) * 100)}%`
        : '0%',
    'Clusters Reached (Count)': r.clustersReached.length,
    'Clusters Reached': r.clustersReached.join(', ') || '—',
  }));
  exportFilteredRowsExcel('AeroDesk_Airline_Analytics', 'Airline Analytics', mapped);
}

export function exportFilteredRowsExcel(
  filePrefix: string,
  sheetName: string,
  rows: Record<string, unknown>[]
) {
  const wb = XLSX.utils.book_new();
  appendSheet(wb, sheetName, rows);
  XLSX.writeFile(wb, `${filePrefix}_${formatDate(getTodayISO())}.xlsx`);
}
