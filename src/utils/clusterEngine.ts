import {
  getPoolForList,
  type AgentList,
  type Cluster,
  type ClusterStat,
  type ClusterStrategy,
  type FinalStatus,
  type RecipientPool,
} from '@/types/crm';
import { getTodayISO } from './date';

export const CITY_CODES: Record<string, string> = {
  Karachi: 'KHI',
  Lahore: 'LHE',
  Islamabad: 'ISB',
  Rawalpindi: 'RWP',
  Faisalabad: 'LYP',
  Multan: 'MUX',
  Peshawar: 'PEW',
  Quetta: 'UET',
  Sialkot: 'SKT',
  Hyderabad: 'HDD',
  Gujranwala: 'GUJ',
  Abbottabad: 'ABT',
  Sargodha: 'SGD',
  Bahawalpur: 'BHV',
  Sukkur: 'SKZ',
  Mirpur: 'MIR',
  Mardan: 'MRD',
  'Multi-City': 'ALL',
};

export function getCityCode(city: string): string {
  if (CITY_CODES[city]) return CITY_CODES[city];
  const cleaned = city.replace(/[^A-Za-z]/g, '').toUpperCase();
  return (cleaned.slice(0, 3) || 'GEN').padEnd(3, 'X');
}

export function getPoolPrefix(pool: RecipientPool): string {
  return pool === 'CARGO' ? 'CGO' : 'PAX';
}

export function formatPoolClusterName(
  pattern: string,
  pool: RecipientPool,
  index: number,
  cityLabel = 'Multi-City'
): string {
  const numStr = String(index).padStart(2, '0');
  const fallback = `${getPoolPrefix(pool)}-{NUM}`;
  const safePattern = pattern.trim() || fallback;
  return safePattern
    .replace(/\{POOL\}/gi, getPoolPrefix(pool))
    .replace(/\{LIST\}/gi, getPoolPrefix(pool))
    .replace(/\{LINE\}/gi, getPoolPrefix(pool))
    .replace(/\{CITY\}/gi, getCityCode(cityLabel))
    .replace(/\{NUM\}/gi, numStr);
}

/**
 * Normalizes a Cluster / Group No cell value from an existing spreadsheet so it is preserved
 * cleanly without re-clustering.
 * Examples:
 *   "PAX-01" -> "PAX-01"
 *   "1" or "Group 1" (Passenger pool) -> "PAX-01" (using namingPattern)
 *   "Cluster 3" (Cargo pool) -> "CGO-03"
 *   "Karachi-A" -> "Karachi-A" (custom running cluster name kept verbatim!)
 */
export function normalizeExistingClusterName(
  raw: unknown,
  pool: RecipientPool,
  namingPattern?: string
): string {
  const s = String(raw ?? '').trim();
  if (!s || s === '-' || s.toLowerCase() === 'n/a' || s.toLowerCase() === 'none') return '';

  // Pure number or "Group 3" / "Cluster 3" -> apply pool naming pattern (PAX-03 / CGO-03)
  const numericMatch = s.match(/^(?:group|grp|cluster|cls|batch|no\.?|#)?\s*0*(\d{1,3})$/i);
  if (numericMatch) {
    const idx = parseInt(numericMatch[1], 10);
    if (idx > 0) {
      return formatPoolClusterName(namingPattern || `${getPoolPrefix(pool)}-{NUM}`, pool, idx);
    }
  }
  return s;
}

export interface LivePoolSizingPreview {
  totalEmails: number;
  sizeLimit: number;
  clusterCount: number;
  fullClusterCount: number;
  fullClusterSize: number;
  lastClusterSize: number;
  summaryLine: string;
}

/**
 * Calculates live pool cluster count preview from real email count and editable size limit.
 * Example: 2,967 emails at 165 -> 18 clusters (17 × 165 + 1 × 162)
 * Example: 2,967 emails at 150 -> 20 clusters (19 × 150 + 1 × 117)
 * Example:   577 emails at 145 ->  4 clusters (3 × 145 + 1 × 142)
 */
export function computeLivePoolClusterSizing(
  totalEmails: number,
  rawSizeLimit: number
): LivePoolSizingPreview {
  const sizeLimit = Math.max(5, Math.min(500, Math.floor(rawSizeLimit) || 165));
  const safeTotal = Math.max(0, Math.floor(totalEmails));
  if (safeTotal === 0) {
    return {
      totalEmails: 0,
      sizeLimit,
      clusterCount: 0,
      fullClusterCount: 0,
      fullClusterSize: sizeLimit,
      lastClusterSize: 0,
      summaryLine: `0 emails → 0 clusters × ${sizeLimit}`,
    };
  }
  const clusterCount = Math.ceil(safeTotal / sizeLimit);
  const remainder = safeTotal % sizeLimit;
  const lastClusterSize = remainder === 0 ? sizeLimit : remainder;
  const fullClusterCount = remainder === 0 ? clusterCount : clusterCount - 1;
  const suffix =
    remainder === 0 ? '' : ` (${fullClusterCount}×${sizeLimit} + 1×${lastClusterSize})`;

  return {
    totalEmails: safeTotal,
    sizeLimit,
    clusterCount,
    fullClusterCount,
    fullClusterSize: sizeLimit,
    lastClusterSize,
    summaryLine: `${safeTotal.toLocaleString()} emails → ${clusterCount} clusters × ${sizeLimit}${suffix}`,
  };
}

/**
 * Email-level recipient record used by the pool cluster builder.
 * One company/agent may produce multiple EmailRecipients (one per email).
 */
export interface EmailRecipientInput {
  contactId: string;
  agentId: string;
  agentName: string;
  email: string;
  list: AgentList;
  city: string;
  finalStatus: FinalStatus;
  currentClusterId: string | null;
  currentClusterName: string;
}

export interface PlannedPoolCluster {
  cluster: Cluster;
  contactIds: string[];
  agentIds: string[];
  emailCount: number;
  iataCount: number;
  nonIataCount: number;
  cargoCount: number;
}

export interface RebuildDiffPreview {
  previousClusterCount: number;
  newClusterCount: number;
  totalRecipients: number;
  movedCount: number;
  newlyAssignedCount: number;
  unchangedCount: number;
  sampleMoves: Array<{
    email: string;
    list: AgentList;
    fromCluster: string;
    toCluster: string;
  }>;
}

export interface PoolClusterPlanPreview {
  pool: RecipientPool;
  strategy: ClusterStrategy;
  targetSize: number;
  totalEmails: number;
  iataEmails: number;
  nonIataEmails: number;
  cargoEmails: number;
  plannedClusters: PlannedPoolCluster[];
  minEmails: number;
  maxEmails: number;
  avgEmails: number;
  diff: RebuildDiffPreview;
}

/**
 * Builds a Pool Cluster Plan where the unit of every cluster is an EMAIL RECIPIENT.
 * - PASSENGER pool combines IATA + Non-IATA recipients in the SAME clusters (e.g. PAX-01..PAX-18).
 * - CARGO pool contains Cargo recipients only (e.g. CGO-01..CGO-04).
 * - Strategy 'fixed' packs strictly up to `targetSize` emails per cluster (e.g. 17 × 165 + 1 × 162 = 2,967).
 * - Strategy 'city' groups by city first, then slices into chunks <= `targetSize`.
 * - Computes exact before/after `diff` so the UI never rebuilds without user confirmation.
 */
export function buildPoolClusterPlan(params: {
  recipients: EmailRecipientInput[];
  pool: RecipientPool;
  strategy: ClusterStrategy;
  targetSize: number;
  namingPattern: string;
  staffList?: string[];
  includeDoubtful?: boolean;
  existingClusterCount?: number;
}): PoolClusterPlanPreview {
  const {
    recipients,
    pool,
    strategy,
    namingPattern,
    staffList = [],
    includeDoubtful = false,
  } = params;

  const defaultLimit = pool === 'CARGO' ? 145 : 165;
  const targetSize = Math.max(5, Math.min(500, Math.floor(params.targetSize) || defaultLimit));

  // Filter strictly to this pool + deliverable emails (NEVER Dead or No Email, NEVER cross-pool)
  const eligible = recipients
    .filter((r) => {
      if (getPoolForList(r.list) !== pool) return false;
      if (!r.email.trim()) return false;
      if (r.finalStatus === 'Active') return true;
      if (includeDoubtful && r.finalStatus === 'Doubtful') return true;
      return false;
    })
    .slice()
    .sort(
      (a, b) =>
        (strategy === 'city' ? a.city.localeCompare(b.city) : 0) ||
        a.list.localeCompare(b.list) ||
        a.email.localeCompare(b.email)
    );

  const today = getTodayISO();
  const owners = staffList.length > 0 ? staffList : ['Desk Coordinator'];
  const plannedClusters: PlannedPoolCluster[] = [];

  if (strategy === 'fixed') {
    for (let i = 0; i < eligible.length; i += targetSize) {
      const slice = eligible.slice(i, i + targetSize);
      const idx = plannedClusters.length + 1;
      const name = formatPoolClusterName(namingPattern, pool, idx, 'Multi-City');
      const iataCount = slice.filter((r) => r.list === 'IATA').length;
      const nonIataCount = slice.filter((r) => r.list === 'NON_IATA').length;
      const cargoCount = slice.filter((r) => r.list === 'CARGO').length;

      plannedClusters.push({
        cluster: {
          id: `plan-${pool.toLowerCase()}-${String(idx).padStart(2, '0')}`,
          name,
          pool,
          city: 'Multi-City',
          sizeLimit: targetSize,
          whatsappRef: `BCC Batch ${name}`,
          emails: slice.map((r) => r.email),
          owner: owners[(idx - 1) % owners.length],
          createdAt: today,
        },
        contactIds: slice.map((r) => r.contactId),
        agentIds: Array.from(new Set(slice.map((r) => r.agentId))),
        emailCount: slice.length,
        iataCount,
        nonIataCount,
        cargoCount,
      });
    }
  } else {
    // Strategy: 'city' — group by city descending by volume, then slice strictly <= targetSize
    const byCity = new Map<string, EmailRecipientInput[]>();
    for (const r of eligible) {
      const city = r.city || 'Unspecified';
      const bucket = byCity.get(city) ?? [];
      bucket.push(r);
      byCity.set(city, bucket);
    }
    const sortedCities = Array.from(byCity.entries()).sort((a, b) => b[1].length - a[1].length);
    const hasCityToken = /\{CITY\}/i.test(namingPattern);
    let globalIdx = 0;

    for (const [city, cityRecs] of sortedCities) {
      for (let i = 0; i < cityRecs.length; i += targetSize) {
        const slice = cityRecs.slice(i, i + targetSize);
        globalIdx++;
        const cityChunkIdx = Math.floor(i / targetSize) + 1;
        const name = formatPoolClusterName(
          namingPattern,
          pool,
          hasCityToken ? cityChunkIdx : globalIdx,
          city
        );
        const iataCount = slice.filter((r) => r.list === 'IATA').length;
        const nonIataCount = slice.filter((r) => r.list === 'NON_IATA').length;
        const cargoCount = slice.filter((r) => r.list === 'CARGO').length;

        plannedClusters.push({
          cluster: {
            id: `plan-${pool.toLowerCase()}-${String(globalIdx).padStart(2, '0')}`,
            name,
            pool,
            city,
            sizeLimit: targetSize,
            whatsappRef: `BCC Batch ${name}`,
            emails: slice.map((r) => r.email),
            owner: owners[(globalIdx - 1) % owners.length],
            createdAt: today,
          },
          contactIds: slice.map((r) => r.contactId),
          agentIds: Array.from(new Set(slice.map((r) => r.agentId))),
          emailCount: slice.length,
          iataCount,
          nonIataCount,
          cargoCount,
        });
      }
    }
  }

  // Compute exact Before / After diff
  const newClusterByContact = new Map<string, string>();
  for (const pc of plannedClusters) {
    for (const cid of pc.contactIds) {
      newClusterByContact.set(cid, pc.cluster.name);
    }
  }

  const prevClusterNames = new Set<string>();
  let movedCount = 0;
  let newlyAssignedCount = 0;
  let unchangedCount = 0;
  const sampleMoves: RebuildDiffPreview['sampleMoves'] = [];

  for (const r of eligible) {
    const oldName = r.currentClusterName && r.currentClusterName !== 'Unassigned' ? r.currentClusterName : '';
    if (oldName) prevClusterNames.add(oldName);
    const newName = newClusterByContact.get(r.contactId) ?? 'Unassigned';

    if (!oldName) {
      newlyAssignedCount++;
      if (sampleMoves.length < 12) {
        sampleMoves.push({ email: r.email, list: r.list, fromCluster: 'Unassigned', toCluster: newName });
      }
    } else if (oldName !== newName) {
      movedCount++;
      if (sampleMoves.length < 12) {
        sampleMoves.push({ email: r.email, list: r.list, fromCluster: oldName, toCluster: newName });
      }
    } else {
      unchangedCount++;
    }
  }

  const counts = plannedClusters.map((c) => c.emailCount);
  return {
    pool,
    strategy,
    targetSize,
    totalEmails: eligible.length,
    iataEmails: eligible.filter((r) => r.list === 'IATA').length,
    nonIataEmails: eligible.filter((r) => r.list === 'NON_IATA').length,
    cargoEmails: eligible.filter((r) => r.list === 'CARGO').length,
    plannedClusters,
    minEmails: counts.length ? Math.min(...counts) : 0,
    maxEmails: counts.length ? Math.max(...counts) : 0,
    avgEmails: counts.length
      ? Math.round((counts.reduce((s, n) => s + n, 0) / counts.length) * 10) / 10
      : 0,
    diff: {
      previousClusterCount: params.existingClusterCount ?? prevClusterNames.size,
      newClusterCount: plannedClusters.length,
      totalRecipients: eligible.length,
      movedCount,
      newlyAssignedCount,
      unchangedCount,
      sampleMoves,
    },
  };
}

/**
 * Finds the cluster in the given pool with free space (smallest cluster strictly below sizeLimit).
 * Returns null if ALL clusters in the pool are full (never exceeds size_limit!).
 */
export function pickClusterWithFreeSpace(
  poolClusters: ClusterStat[],
  pool: RecipientPool
): ClusterStat | null {
  const candidates = poolClusters
    .filter((c) => c.pool === pool && c.emailCount < c.sizeLimit)
    .sort((a, b) => a.emailCount - b.emailCount || a.name.localeCompare(b.name));
  return candidates[0] ?? null;
}

/**
 * Suggests the next sequential cluster name for a pool (e.g. PAX-19 when PAX-01..PAX-18 exist,
 * or CGO-05 when CGO-01..CGO-04 exist).
 */
export function suggestNextClusterName(
  existingClusters: Array<{ pool: RecipientPool; name: string }>,
  pool: RecipientPool,
  namingPattern: string
): string {
  const poolNames = existingClusters.filter((c) => c.pool === pool).map((c) => c.name);
  const existingSet = new Set(poolNames.map((n) => n.toLowerCase()));
  let maxNum = poolNames.length;

  for (const name of poolNames) {
    const m = name.match(/(\d+)\s*$/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }

  let candidateIdx = maxNum + 1;
  while (candidateIdx < maxNum + 500) {
    const candidate = formatPoolClusterName(namingPattern, pool, candidateIdx);
    if (!existingSet.has(candidate.toLowerCase())) return candidate;
    candidateIdx++;
  }
  return formatPoolClusterName(namingPattern, pool, poolNames.length + 1);
}
