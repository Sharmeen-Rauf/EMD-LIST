import {
  POOL_SHORT_LABELS,
  type Agent,
  type Cluster,
  type ComputedEmd,
  type Emd,
  type EmdFlag,
} from '@/types/crm';
import { diffDaysISO, formatDate, getTodayISO } from './date';

export function computeEmds(
  emds: Emd[],
  agentsById: Map<string, Agent>,
  clustersById: Map<string, Cluster>,
  expiryWarnDays = 7
): ComputedEmd[] {
  const today = getTodayISO();
  const numCounts = new Map<string, number>();
  for (const e of emds) {
    const key = e.number.trim().toUpperCase();
    numCounts.set(key, (numCounts.get(key) ?? 0) + 1);
  }

  return emds.map((e) => {
    const agent = agentsById.get(e.agentId);
    const clusterId = e.clusterId ?? agent?.clusterId ?? null;
    const cluster = clusterId ? clustersById.get(clusterId) : undefined;
    const daysLeft = diffDaysISO(e.validUntil, today);
    const isDuplicate = (numCounts.get(e.number.trim().toUpperCase()) ?? 0) > 1;

    let flag: EmdFlag = 'OK';
    if (isDuplicate) {
      flag = 'Duplicate';
    } else if (e.status === 'Expired' || (e.status === 'Active' && daysLeft < 0)) {
      flag = 'Expired';
    } else if (e.status === 'Active' && daysLeft >= 0 && daysLeft <= expiryWarnDays) {
      flag = 'Expiring Soon';
    }

    return {
      ...e,
      list: agent?.list ?? e.list ?? (cluster?.pool === 'CARGO' ? 'CARGO' : 'IATA'),
      clusterId,
      agentName: agent?.name ?? 'Unknown Agent',
      agentCode: agent?.code ?? 'N/A',
      clusterName: cluster?.name ?? 'Unassigned',
      daysLeft,
      flag,
      isDuplicate,
    };
  });
}

export function buildClusterEmdSummaryText(clusterEmds: ComputedEmd[], maxRows = 12): string {
  const active = clusterEmds
    .filter((e) => e.status === 'Active')
    .sort((a, b) => a.daysLeft - b.daysLeft);

  if (active.length === 0) {
    return 'No active EMDs pending for this cluster today.';
  }

  const lines: string[] = ['Active EMD Summary (earliest expiry first):'];
  const shown = active.slice(0, maxRows);
  for (const e of shown) {
    const urgency =
      e.daysLeft < 0
        ? `[EXPIRED ${Math.abs(e.daysLeft)}d ago]`
        : e.daysLeft <= 7
          ? `[EXPIRES IN ${e.daysLeft}d]`
          : `[${e.daysLeft}d left]`;
    lines.push(
      `• ${e.number} | ${e.agentName} (${e.agentCode}) | ${e.airline} | ${e.currency} ${e.amount.toLocaleString()} | Valid: ${formatDate(e.validUntil)} ${urgency}`
    );
  }
  if (active.length > maxRows) {
    lines.push(`...and ${active.length - maxRows} more active EMDs (see attached Excel sheet).`);
  }
  return lines.join('\n');
}

export function renderPostTemplate(params: {
  templateBody: string;
  cluster: Cluster;
  agentCount: number;
  clusterEmds: ComputedEmd[];
  expiryWarnDays?: number;
  dateISO?: string;
}): string {
  const {
    templateBody,
    cluster,
    agentCount,
    clusterEmds,
    expiryWarnDays = 7,
    dateISO = getTodayISO(),
  } = params;
  const activeEmds = clusterEmds.filter((e) => e.status === 'Active');
  const expiringEmds = activeEmds.filter((e) => e.daysLeft >= 0 && e.daysLeft <= expiryWarnDays);
  const summaryText = buildClusterEmdSummaryText(clusterEmds);
  const poolLabel = POOL_SHORT_LABELS[cluster.pool];

  return templateBody
    .replace(/\{date\}/gi, formatDate(dateISO))
    .replace(/\{cluster\}/gi, cluster.name)
    .replace(/\{pool\}/gi, poolLabel)
    .replace(/\{list\}/gi, poolLabel)
    .replace(/\{city\}/gi, cluster.city)
    .replace(/\{recipient_count\}/gi, String(agentCount))
    .replace(/\{agent_count\}/gi, String(agentCount))
    .replace(/\{active_emd_count\}/gi, String(activeEmds.length))
    .replace(/\{expiring_count\}/gi, String(expiringEmds.length))
    .replace(/\{emd_summary\}/gi, summaryText);
}
