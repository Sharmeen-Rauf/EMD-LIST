import type {
  Airline,
  AirlineAnalyticsRow,
  ClusterStat,
  DeskScoreboardCard,
  MatrixCell,
  PostBatch,
  PostChannel,
  UserDesk,
  UserProfile,
} from '@/types/crm';
import { formatDate, formatDateTime } from '@/utils/date';

export interface DailyMultiPostSummary {
  activePostsCount: number;
  cancelledPostsCount: number;
  paxPostsCount: number;
  cargoPostsCount: number;
  postsFullySent: number;
  deliveriesTotal: number;
  deliveriesSent: number;
  deliveriesPending: number;
  completionPct: number;
}

/**
 * Computes exact multi-post workload totals dynamically from today's non-cancelled posts:
 * e.g. 6 Passenger posts x 18 PAX clusters + 2 Cargo posts x 4 CGO clusters = 116 deliveries.
 * Also supports targeted cluster subsets when an operator unticks specific clusters.
 * Cancelled posts (`isCancelled === true`) are ALWAYS excluded from totals without deleting history.
 */
export function computeDailyMultiPostSummary(
  allDayPosts: PostBatch[],
  clusters: ClusterStat[]
): DailyMultiPostSummary {
  const activePosts = allDayPosts.filter((p) => !p.isCancelled);
  const cancelledPostsCount = allDayPosts.length - activePosts.length;
  const paxClustersCount = clusters.filter((c) => c.pool === 'PASSENGER').length;
  const cgoClustersCount = clusters.filter((c) => c.pool === 'CARGO').length;

  let deliveriesTotal = 0;
  let deliveriesSent = 0;
  let postsFullySent = 0;
  let paxPostsCount = 0;
  let cargoPostsCount = 0;

  for (const post of activePosts) {
    if (post.channel === 'PASSENGER') paxPostsCount++;
    else cargoPostsCount++;

    const fallbackTargets =
      post.channel === 'PASSENGER' ? paxClustersCount : cgoClustersCount;
    const dels = post.deliveries ?? [];
    const targetCount =
      dels.length > 0
        ? dels.length
        : post.totalClusters && post.totalClusters > 0
          ? post.totalClusters
          : fallbackTargets;
    const sentCount =
      dels.length > 0
        ? dels.filter((d) => d.status === 'Sent').length
        : (post.sentCount ?? 0);

    deliveriesTotal += targetCount;
    deliveriesSent += Math.min(sentCount, targetCount);
    if (targetCount > 0 && sentCount >= targetCount) {
      postsFullySent++;
    }
  }

  const deliveriesPending = Math.max(0, deliveriesTotal - deliveriesSent);
  const completionPct =
    deliveriesTotal > 0 ? Math.round((deliveriesSent / deliveriesTotal) * 100) : 0;

  return {
    activePostsCount: activePosts.length,
    cancelledPostsCount,
    paxPostsCount,
    cargoPostsCount,
    postsFullySent,
    deliveriesTotal,
    deliveriesSent,
    deliveriesPending,
    completionPct,
  };
}

/**
 * Resolves the default airline for a given desk/channel (e.g. Batik Air for Passenger / Qurban,
 * Emirates SkyCargo for Cargo / Subhan).
 */
export function getDefaultAirlineForDesk(
  airlines: Airline[],
  desk: UserDesk | null | undefined,
  channel: PostChannel
): Airline | null {
  if (airlines.length === 0) return null;
  const targetChannel: PostChannel =
    desk === 'PASSENGER' || desk === 'CARGO' ? desk : channel;
  const exactDefault = airlines.find((a) => a.isDefaultForDesk === targetChannel);
  if (exactDefault) return exactDefault;
  if (targetChannel === 'PASSENGER') {
    const batik = airlines.find((a) => a.name.toLowerCase().includes('batik'));
    if (batik) return batik;
  }
  return airlines[0];
}

/**
 * Computes the two Boss Command Center DESK SCOREBOARD cards:
 *   1) Qurban / Passenger Desk (PASSENGER)
 *   2) Subhan / Cargo Desk (CARGO)
 * Shows posts today, deliveries x of y, pending clusters, last activity time,
 * airline mix ("Batik 4, Others 1"), progress %, and status color (emerald/amber/rose).
 */
export function computeDeskScoreboard(
  activePosts: PostBatch[],
  clusters: ClusterStat[],
  profiles: UserProfile[],
  nowHHMM?: string
): DeskScoreboardCard[] {
  const currentHHMM =
    nowHHMM ??
    (() => {
      const d = new Date();
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    })();

  const buildForDesk = (desk: PostChannel): DeskScoreboardCard => {
    const deskClusters = clusters.filter((c) => c.pool === desk);
    const deskPosts = activePosts.filter((p) => !p.isCancelled && p.channel === desk);

    const assignedStaff = profiles
      .filter((u) => u.desk === desk && u.role !== 'boss')
      .map((u) => u.fullName);
    const creatorNames = Array.from(
      new Set(deskPosts.map((p) => p.createdByName).filter((n): n is string => Boolean(n && n !== 'Desk Staff')))
    );
    const fallbackOperator = desk === 'PASSENGER' ? 'Qurban' : 'Subhan';
    const operatorNames =
      assignedStaff.length > 0
        ? assignedStaff
        : creatorNames.length > 0
          ? creatorNames
          : [fallbackOperator];

    let deliveriesTotal = 0;
    let deliveriesSent = 0;
    let lastActivityAt: string | null = null;
    const pendingClusterIds = new Set<string>();
    const airlineMap = new Map<string, { name: string; code: string; color: string; count: number }>();

    for (const p of deskPosts) {
      const aName = p.airlineName || (desk === 'PASSENGER' ? 'Batik Air' : 'Cargo');
      const aCode = p.airlineCode || (desk === 'PASSENGER' ? 'OD' : 'CG');
      const aColor = p.airlineColor || (desk === 'PASSENGER' ? '#c026d3' : '#059669');
      const prev = airlineMap.get(aName) ?? { name: aName, code: aCode, color: aColor, count: 0 };
      prev.count++;
      airlineMap.set(aName, prev);

      if (p.createdAt && (!lastActivityAt || p.createdAt > lastActivityAt)) {
        lastActivityAt = p.createdAt;
      }

      const dels = p.deliveries ?? [];
      if (dels.length > 0) {
        deliveriesTotal += dels.length;
        for (const d of dels) {
          if (d.status === 'Sent') {
            deliveriesSent++;
            if (d.sentAt && (!lastActivityAt || d.sentAt > lastActivityAt)) {
              lastActivityAt = d.sentAt;
            }
          } else {
            pendingClusterIds.add(d.clusterId);
          }
        }
      } else {
        const expected = deskClusters.length;
        deliveriesTotal += expected;
        deliveriesSent += Math.min(p.sentCount ?? 0, expected);
        if ((p.sentCount ?? 0) < expected) {
          deskClusters.forEach((c) => pendingClusterIds.add(c.id));
        }
      }
    }

    const airlineCounts = Array.from(airlineMap.values()).sort((a, b) => b.count - a.count);
    let airlineMixLabel = 'No posts yet';
    if (airlineCounts.length === 1) {
      const top = airlineCounts[0];
      const shortName = top.name.replace(/\s+Airways?$/i, '').replace(/\s+Air$/i, '');
      airlineMixLabel = `${shortName} ${top.count}`;
    } else if (airlineCounts.length > 1) {
      const top = airlineCounts[0];
      const shortTop = top.name.replace(/\s+Airways?$/i, '').replace(/\s+Air$/i, '');
      const others = airlineCounts.slice(1).reduce((s, r) => s + r.count, 0);
      airlineMixLabel = `${shortTop} ${top.count}, Others ${others}`;
    }

    const completionPct =
      deliveriesTotal > 0 ? Math.round((deliveriesSent / deliveriesTotal) * 100) : 0;

    const hasOverdueNotStarted = deskPosts.some((p) => {
      const sent = (p.deliveries ?? []).filter((d) => d.status === 'Sent').length;
      return sent === 0 && Boolean(p.scheduledTime) && p.scheduledTime <= currentHHMM;
    });

    let statusColor: 'emerald' | 'amber' | 'rose' = 'amber';
    if (deliveriesTotal > 0 && deliveriesSent >= deliveriesTotal) {
      statusColor = 'emerald';
    } else if (deskPosts.length === 0 || deliveriesSent === 0 || hasOverdueNotStarted) {
      statusColor = 'rose';
    } else {
      statusColor = 'amber';
    }

    return {
      desk,
      deskTitle: desk === 'PASSENGER' ? 'Passenger Desk' : 'Cargo Desk',
      operatorNames,
      operatorLabel: operatorNames.join(', '),
      postsToday: deskPosts.length,
      deliveriesSent,
      deliveriesTotal,
      clustersPending: pendingClusterIds.size,
      clustersTotal: deskClusters.length,
      lastActivityAt,
      airlineMixLabel,
      airlineCounts,
      completionPct,
      statusColor,
    };
  };

  return [buildForDesk('PASSENGER'), buildForDesk('CARGO')];
}

/**
 * Fallback/client aggregator for Airline Analytics when SQL view is empty or in unit tests.
 */
export function computeAirlineAnalyticsFromBatches(
  batches: PostBatch[],
  airlines: Airline[],
  referenceDateISO?: string
): AirlineAnalyticsRow[] {
  const refDate = referenceDateISO || new Date().toISOString().slice(0, 10);
  const cutoff7 = new Date(`${refDate}T00:00:00Z`);
  cutoff7.setUTCDate(cutoff7.getUTCDate() - 7);
  const cutoff7ISO = cutoff7.toISOString().slice(0, 10);
  const cutoff30 = new Date(`${refDate}T00:00:00Z`);
  cutoff30.setUTCDate(cutoff30.getUTCDate() - 30);
  const cutoff30ISO = cutoff30.toISOString().slice(0, 10);

  const map = new Map<
    string,
    {
      airlineId: string;
      airlineName: string;
      airlineCode: string;
      brandColor: string;
      logoUrl: string;
      posts7d: number;
      posts30d: number;
      deliveriesSent7d: number;
      deliveriesSent30d: number;
      deliveriesTotal30d: number;
      clustersSet: Set<string>;
    }
  >();

  for (const a of airlines) {
    map.set(a.id, {
      airlineId: a.id,
      airlineName: a.name,
      airlineCode: a.code,
      brandColor: a.brandColor,
      logoUrl: a.logoUrl,
      posts7d: 0,
      posts30d: 0,
      deliveriesSent7d: 0,
      deliveriesSent30d: 0,
      deliveriesTotal30d: 0,
      clustersSet: new Set(),
    });
  }

  for (const b of batches) {
    if (b.isCancelled) continue;
    const key = b.airlineId || `name::${b.airlineName}`;
    let entry = map.get(key);
    if (!entry) {
      entry = {
        airlineId: b.airlineId || key,
        airlineName: b.airlineName || 'Other',
        airlineCode: b.airlineCode || 'OT',
        brandColor: b.airlineColor || '#64748b',
        logoUrl: b.airlineLogoUrl || '',
        posts7d: 0,
        posts30d: 0,
        deliveriesSent7d: 0,
        deliveriesSent30d: 0,
        deliveriesTotal30d: 0,
        clustersSet: new Set(),
      };
      map.set(key, entry);
    }

    const in30 = b.date >= cutoff30ISO;
    const in7 = b.date >= cutoff7ISO;
    if (in30) entry.posts30d++;
    if (in7) entry.posts7d++;

    for (const d of b.deliveries ?? []) {
      if (in30) {
        entry.deliveriesTotal30d++;
        if (d.status === 'Sent') {
          entry.deliveriesSent30d++;
          entry.clustersSet.add(d.clusterName);
        }
      }
      if (in7 && d.status === 'Sent') {
        entry.deliveriesSent7d++;
      }
    }
  }

  return Array.from(map.values())
    .map((e) => ({
      airlineId: e.airlineId,
      airlineName: e.airlineName,
      airlineCode: e.airlineCode,
      brandColor: e.brandColor,
      logoUrl: e.logoUrl,
      posts7d: e.posts7d,
      posts30d: e.posts30d,
      deliveriesSent7d: e.deliveriesSent7d,
      deliveriesSent30d: e.deliveriesSent30d,
      deliveriesTotal30d: e.deliveriesTotal30d,
      clustersReached: Array.from(e.clustersSet).sort(),
    }))
    .sort((a, b) => b.posts30d - a.posts30d || a.airlineName.localeCompare(b.airlineName));
}

export interface DailyReportSheetsBundle {
  todayMatrix: Record<string, unknown>[];
  posts: Record<string, unknown>[];
  deliveries: Record<string, unknown>[];
  pending: Record<string, unknown>[];
  byDesk: Record<string, unknown>[];
  byAirline: Record<string, unknown>[];
}

/**
 * Pure builder for the Daily Delivery Report Excel workbook sheets:
 * Includes Airline, Desk / Owner, Created By, Sent By columns + dedicated `By Desk` & `By Airline` sheets.
 */
export function buildDailyDeliveryReportSheets(params: {
  posts: PostBatch[];
  clusters: ClusterStat[];
  matrixCells: MatrixCell[];
  profiles: UserProfile[];
}): DailyReportSheetsBundle {
  const { posts, clusters, matrixCells, profiles } = params;
  const activePosts = posts.filter((p) => !p.isCancelled);

  const cellMap = new Map<string, MatrixCell>();
  for (const m of matrixCells) {
    cellMap.set(`${m.clusterId}::${m.postId}`, m);
  }
  if (cellMap.size === 0) {
    for (const p of activePosts) {
      for (const d of p.deliveries ?? []) {
        cellMap.set(`${d.clusterId}::${p.id}`, {
          postId: p.id,
          postDate: p.date,
          postTitle: p.title,
          campaign: p.campaign,
          postChannel: p.channel,
          airlineId: p.airlineId,
          airlineName: p.airlineName,
          airlineCode: p.airlineCode,
          airlineColor: p.airlineColor,
          createdBy: p.createdBy,
          createdByName: p.createdByName,
          ownerDesk: p.ownerDesk ?? p.channel,
          scheduledTime: p.scheduledTime,
          sortOrder: p.sortOrder,
          clusterId: d.clusterId,
          clusterName: d.clusterName,
          clusterPool: d.pool,
          applicable: p.channel === d.pool,
          deliveryId: d.id,
          status: d.status,
          deliveryMethod: d.deliveryMethod,
          recipientsCount: d.recipientsCount,
          excludedDead: d.excludedDead,
          excludedDoubtful: d.excludedDoubtful,
          sentAt: d.sentAt,
          sentBy: null,
          sentByName: d.sentBy,
        });
      }
    }
  }

  const colSentTotals = activePosts.map(() => 0);
  const colApplicableTotals = activePosts.map(() => 0);
  const todayMatrix: Record<string, unknown>[] = [];

  for (const cl of clusters) {
    const row: Record<string, unknown> = {
      Cluster: cl.name,
      Pool: cl.pool === 'CARGO' ? 'Cargo' : 'Passenger',
      Emails: cl.emailCount,
    };
    let rowSent = 0;
    let rowApp = 0;
    activePosts.forEach((p, idx) => {
      const colKey = `P${idx + 1} [${p.airlineCode || (p.channel === 'CARGO' ? 'CG' : 'OD')}] (${p.channel === 'CARGO' ? 'CGO' : 'PAX'}${p.scheduledTime ? ' ' + p.scheduledTime : ''})`;
      const cell = cellMap.get(`${cl.id}::${p.id}`);
      const applicable = cell ? cell.applicable : p.channel === cl.pool;
      if (!applicable) {
        row[colKey] = '—';
      } else {
        rowApp++;
        colApplicableTotals[idx]++;
        if (cell?.status === 'Sent') {
          rowSent++;
          colSentTotals[idx]++;
          row[colKey] = `SENT${cell.sentAt ? ' ' + formatDateTime(cell.sentAt).slice(-5) : ''}`;
        } else {
          row[colKey] = String(cell?.status ?? 'Pending').toUpperCase();
        }
      }
    });
    row['Row Total'] = `${rowSent}/${rowApp}`;
    todayMatrix.push(row);
  }

  const totalsRow: Record<string, unknown> = {
    Cluster: 'COLUMN TOTALS',
    Pool: 'ALL',
    Emails: '',
  };
  let grandSent = 0;
  let grandApp = 0;
  activePosts.forEach((p, idx) => {
    const colKey = `P${idx + 1} [${p.airlineCode || (p.channel === 'CARGO' ? 'CG' : 'OD')}] (${p.channel === 'CARGO' ? 'CGO' : 'PAX'}${p.scheduledTime ? ' ' + p.scheduledTime : ''})`;
    totalsRow[colKey] = `${colSentTotals[idx]}/${colApplicableTotals[idx]}`;
    grandSent += colSentTotals[idx];
    grandApp += colApplicableTotals[idx];
  });
  totalsRow['Row Total'] = `${grandSent}/${grandApp}`;
  todayMatrix.push(totalsRow);

  const postById = new Map(activePosts.map((p) => [p.id, p]));

  const postsRows = activePosts.map((p, idx) => {
    const deskLabel =
      p.channel === 'PASSENGER'
        ? `Passenger Desk (${p.createdByName || 'Qurban'})`
        : `Cargo Desk (${p.createdByName || 'Subhan'})`;
    return {
      '#': `P${idx + 1}`,
      Airline: `${p.airlineName}${p.airlineCode ? ` (${p.airlineCode})` : ''}`,
      'Desk / Owner': deskLabel,
      Title: p.title || `Post ${idx + 1}`,
      Campaign: p.campaign || '—',
      Channel: p.channel === 'CARGO' ? 'Cargo' : 'Passenger',
      'Scheduled Time': p.scheduledTime || '—',
      'Flyer Count': p.assets.length,
      'Sent / Target': `${colSentTotals[idx]}/${colApplicableTotals[idx]}`,
      'Created By': p.createdByName || 'Desk Staff',
      Caption: p.caption || p.text || '',
    };
  });

  const applicableCells = Array.from(cellMap.values()).filter((m) => m.applicable);
  const deliveriesRows = applicableCells.map((m) => {
    const parent = postById.get(m.postId);
    const deskOwner =
      m.postChannel === 'PASSENGER'
        ? `Passenger Desk (${m.createdByName || parent?.createdByName || 'Qurban'})`
        : `Cargo Desk (${m.createdByName || parent?.createdByName || 'Subhan'})`;
    return {
      Post: m.postTitle || parent?.title || m.postId,
      Airline: m.airlineName || parent?.airlineName || (m.postChannel === 'CARGO' ? 'Cargo' : 'Batik Air'),
      'Desk / Owner': deskOwner,
      Campaign: m.campaign || parent?.campaign || '—',
      Channel: m.postChannel === 'CARGO' ? 'Cargo' : 'Passenger',
      'Scheduled Time': m.scheduledTime || '—',
      Cluster: m.clusterName,
      Status: m.status,
      Method: m.deliveryMethod || 'MANUAL',
      Recipients: m.recipientsCount ?? 0,
      'Created By': m.createdByName || parent?.createdByName || 'Desk Staff',
      'Sent Time': m.sentAt ? formatDateTime(m.sentAt) : '—',
      'Sent By': m.sentByName ?? '—',
    };
  });

  const pendingRows = deliveriesRows.filter((d) => d.Status !== 'Sent');

  // By Desk sheet (Qurban / Passenger Desk vs Subhan / Cargo Desk)
  const scorecards = computeDeskScoreboard(activePosts, clusters, profiles);
  const byDesk = scorecards.map((sc) => ({
    Desk: sc.deskTitle,
    'Owner / Operator': sc.operatorLabel,
    'Posts Today': sc.postsToday,
    'Deliveries Sent': sc.deliveriesSent,
    'Deliveries Total': sc.deliveriesTotal,
    'Completion %': `${sc.completionPct}%`,
    'Clusters Pending': sc.clustersPending,
    'Airline Mix': sc.airlineMixLabel,
    'Last Activity': sc.lastActivityAt ? formatDateTime(sc.lastActivityAt) : '—',
  }));

  // By Airline sheet
  const byAirlineMap = new Map<
    string,
    {
      name: string;
      code: string;
      posts: number;
      sent: number;
      total: number;
      clusters: Set<string>;
      desks: Set<string>;
    }
  >();

  for (const p of activePosts) {
    const key = p.airlineName || 'Unknown';
    const cur = byAirlineMap.get(key) ?? {
      name: key,
      code: p.airlineCode || '',
      posts: 0,
      sent: 0,
      total: 0,
      clusters: new Set<string>(),
      desks: new Set<string>(),
    };
    cur.posts++;
    cur.desks.add(p.channel === 'CARGO' ? 'Cargo' : 'Passenger');
    for (const d of p.deliveries ?? []) {
      cur.total++;
      if (d.status === 'Sent') {
        cur.sent++;
        cur.clusters.add(d.clusterName);
      }
    }
    byAirlineMap.set(key, cur);
  }

  const byAirline = Array.from(byAirlineMap.values())
    .sort((a, b) => b.posts - a.posts || a.name.localeCompare(b.name))
    .map((a) => ({
      Airline: a.name,
      Code: a.code || '—',
      'Desk(s)': Array.from(a.desks).join(', '),
      'Posts Today': a.posts,
      'Deliveries Sent': a.sent,
      'Deliveries Total': a.total,
      'Completion %': a.total > 0 ? `${Math.round((a.sent / a.total) * 100)}%` : '0%',
      'Clusters Reached': a.clusters.size,
      'Cluster List': Array.from(a.clusters).sort().join(', ') || '—',
    }));

  return {
    todayMatrix,
    posts: postsRows,
    deliveries: deliveriesRows,
    pending: pendingRows,
    byDesk,
    byAirline,
  };
}

export interface SmartDeliveryAlert {
  id: string;
  severity: 'rose' | 'amber' | 'sky';
  message: string;
  postId?: string;
  clusterId?: string;
  channel?: PostChannel;
}

/**
 * Generates live actionable operational alerts for the Boss Command Center:
 * - Scheduled posts past their time that haven't started
 * - Clusters with multiple posts still pending
 * - Channel posts partially sent (e.g. "Cargo post sent to 2 of 4 clusters")
 */
export function buildSmartDeliveryAlerts(
  activePosts: PostBatch[],
  clusters: ClusterStat[],
  matrixCells: MatrixCell[],
  nowHHMM?: string
): SmartDeliveryAlert[] {
  const alerts: SmartDeliveryAlert[] = [];
  const currentHHMM =
    nowHHMM ??
    (() => {
      const d = new Date();
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    })();

  activePosts.forEach((p, idx) => {
    const label = `Post ${idx + 1}`;
    const target =
      (p.deliveries && p.deliveries.length > 0 ? p.deliveries.length : p.totalClusters) ||
      clusters.filter((c) => c.pool === p.channel).length;
    const sent =
      p.deliveries && p.deliveries.length > 0
        ? p.deliveries.filter((d) => d.status === 'Sent').length
        : (p.sentCount ?? 0);

    const channelTitle = p.channel === 'CARGO' ? 'Cargo' : 'Passenger';
    if (sent === 0 && p.scheduledTime && p.scheduledTime <= currentHHMM) {
      alerts.push({
        id: `overdue-${p.id}`,
        severity: 'rose',
        message: `${label} (${p.airlineName || channelTitle} · ${p.title || channelTitle}) scheduled ${p.scheduledTime} not started`,
        postId: p.id,
        channel: p.channel,
      });
    } else if (sent > 0 && sent < target) {
      alerts.push({
        id: `partial-${p.id}`,
        severity: 'amber',
        message: `${p.airlineName || channelTitle} ${label} sent to ${sent} of ${target} clusters`,
        postId: p.id,
        channel: p.channel,
      });
    }
  });

  const pendingByCluster = new Map<string, { name: string; pool: PostChannel; pending: number }>();
  if (matrixCells.length > 0) {
    for (const cell of matrixCells) {
      if (!cell.applicable || cell.status === 'Sent') continue;
      const cur = pendingByCluster.get(cell.clusterId) ?? {
        name: cell.clusterName,
        pool: cell.clusterPool,
        pending: 0,
      };
      cur.pending++;
      pendingByCluster.set(cell.clusterId, cur);
    }
  } else {
    for (const c of clusters) {
      if (c.postsPendingToday > 0) {
        pendingByCluster.set(c.id, {
          name: c.name,
          pool: c.pool,
          pending: c.postsPendingToday,
        });
      }
    }
  }

  const topLaggingClusters = Array.from(pendingByCluster.entries())
    .filter(([, v]) => v.pending > 0)
    .sort((a, b) => b[1].pending - a[1].pending)
    .slice(0, 4);

  for (const [cid, info] of topLaggingClusters) {
    alerts.push({
      id: `lag-cl-${cid}`,
      severity: info.pending >= 3 ? 'rose' : 'amber',
      message: `${info.name} has ${info.pending} post${info.pending === 1 ? '' : 's'} pending`,
      clusterId: cid,
      channel: info.pool,
    });
  }

  return alerts.slice(0, 8);
}

export interface DayFeedGroup {
  date: string;
  posts: PostBatch[];
  activePostsCount: number;
  cancelledPostsCount: number;
  deliveriesSent: number;
  deliveriesTotal: number;
  completionPct: number;
  topSenderName: string;
  topSenderCount: number;
  finishedAt: string | null;
}

/**
 * Groups Post Feed batches by date (`YYYY-MM-DD`) and computes the daily summary header row.
 */
export function groupPostFeedByDay(batches: PostBatch[]): DayFeedGroup[] {
  const byDate = new Map<string, PostBatch[]>();
  for (const b of batches) {
    const key = b.date || b.createdAt.slice(0, 10);
    const list = byDate.get(key) ?? [];
    list.push(b);
    byDate.set(key, list);
  }

  return Array.from(byDate.entries())
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([date, posts]) => {
      const ordered = posts
        .slice()
        .sort(
          (a, b) =>
            (a.sortOrder - b.sortOrder) ||
            (a.scheduledTime || '').localeCompare(b.scheduledTime || '') ||
            a.createdAt.localeCompare(b.createdAt)
        );

      const active = ordered.filter((p) => !p.isCancelled);
      let deliveriesSent = 0;
      let deliveriesTotal = 0;
      let finishedAt: string | null = null;
      const senderCounts = new Map<string, number>();

      for (const p of active) {
        const dels = p.deliveries ?? [];
        deliveriesTotal += dels.length;
        for (const d of dels) {
          if (d.status === 'Sent') {
            deliveriesSent++;
            if (d.sentBy) {
              senderCounts.set(d.sentBy, (senderCounts.get(d.sentBy) ?? 0) + 1);
            }
            if (d.sentAt && (!finishedAt || d.sentAt > finishedAt)) {
              finishedAt = d.sentAt;
            }
          }
        }
      }

      let topSenderName = '—';
      let topSenderCount = 0;
      for (const [name, cnt] of senderCounts.entries()) {
        if (cnt > topSenderCount) {
          topSenderCount = cnt;
          topSenderName = name;
        }
      }

      return {
        date,
        posts: ordered,
        activePostsCount: active.length,
        cancelledPostsCount: ordered.length - active.length,
        deliveriesSent,
        deliveriesTotal,
        completionPct:
          deliveriesTotal > 0 ? Math.round((deliveriesSent / deliveriesTotal) * 100) : 0,
        topSenderName,
        topSenderCount,
        finishedAt,
      };
    });
}

export { formatDate };
