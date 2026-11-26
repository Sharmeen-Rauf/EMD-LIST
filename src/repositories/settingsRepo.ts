import { supabase } from '@/lib/supabase';
import type { AppSettings, PostTemplate } from '@/types/crm';

export const DEFAULT_TEMPLATES: PostTemplate[] = [
  {
    id: 'tpl-daily-emd',
    name: 'Daily Active EMD List',
    category: 'Daily Active EMD List',
    body: `Assalam-o-Alaikum {cluster} ({pool}) Partners,

📅 Date: {date}
✈️ Daily Active EMD Status Update

• Active EMDs in {cluster}: {active_emd_count}
• Expiring within 7 days: {expiring_count}
• Email Recipients in Cluster: {recipient_count}

{emd_summary}

Please review expiring EMDs urgently and submit utilization or refund requests before validity lapses.

Regards,
AeroDesk Sales & Support Desk`,
  },
  {
    id: 'tpl-notice',
    name: 'Operational Notice',
    category: 'Notice',
    body: `📢 Operational Notice — {date}
Pool: {pool} | Cluster: {cluster}

Dear Partners,
Please review today's ticketing, reissue, and EMD settlement guidelines. Kindly ensure your team follows the updated compliance checklist.

Currently tracked Active EMDs in {cluster}: {active_emd_count}.

Regards,
AeroDesk Support Team`,
  },
  {
    id: 'tpl-alert',
    name: 'Urgent Expiry Alert',
    category: 'Alert',
    body: `⚠️ URGENT EMD EXPIRY ALERT — {date}
Cluster: {cluster} ({pool})

Attention Partners:
There are currently {expiring_count} EMDs expiring within the next 7 days in {cluster} (out of {active_emd_count} active EMDs).

{emd_summary}

Please action utilization or refund immediately to avoid expiry penalties.

AeroDesk Support Desk`,
  },
  {
    id: 'tpl-reminder',
    name: 'Settlement & Reconciliation Reminder',
    category: 'Reminder',
    body: `🔔 Friendly Reminder — {date}
Cluster: {cluster} ({pool})

Dear Partners,
Kindly reconcile all active EMD balances ({active_emd_count} open documents) before the upcoming remittance cut-off.

Thank you,
AeroDesk Support Team`,
  },
];

export const DEFAULT_APP_SETTINGS: AppSettings = {
  id: 'singleton',
  clusterSizeByPool: { PASSENGER: 165, CARGO: 145 },
  namingPatternByPool: {
    PASSENGER: 'PAX-{NUM}',
    CARGO: 'CGO-{NUM}',
  },
  smallCityThreshold: 10,
  expiryWarnDays: 7,
  templates: DEFAULT_TEMPLATES,
  overlapStats: {
    passengerDuplicatesMerged: 0,
    nonIataRawActive: 0,
    nonIataResolvedToIata: 0,
    cargoOverlapResolved: 0,
    lastResolvedAt: null,
  },
};

export async function fetchAppSettings(): Promise<AppSettings> {
  const { data, error } = await supabase
    .from('app_settings')
    .select('*')
    .eq('id', 'singleton')
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) return DEFAULT_APP_SETTINGS;

  const templates =
    Array.isArray(data.templates) && data.templates.length > 0
      ? (data.templates as PostTemplate[])
      : DEFAULT_TEMPLATES;

  return {
    id: 'singleton',
    clusterSizeByPool: {
      ...DEFAULT_APP_SETTINGS.clusterSizeByPool,
      ...(data.cluster_size_by_pool ?? {}),
    },
    namingPatternByPool: {
      ...DEFAULT_APP_SETTINGS.namingPatternByPool,
      ...(data.naming_pattern_by_pool ?? {}),
    },
    smallCityThreshold: data.small_city_threshold ?? 10,
    expiryWarnDays: data.expiry_warn_days ?? 7,
    templates,
    overlapStats: {
      ...DEFAULT_APP_SETTINGS.overlapStats,
      ...(data.overlap_stats ?? {}),
    },
  };
}

export async function saveAppSettings(next: Partial<AppSettings>): Promise<void> {
  const payload: Record<string, unknown> = {};
  if (next.clusterSizeByPool) payload.cluster_size_by_pool = next.clusterSizeByPool;
  if (next.namingPatternByPool) payload.naming_pattern_by_pool = next.namingPatternByPool;
  if (next.smallCityThreshold !== undefined) payload.small_city_threshold = next.smallCityThreshold;
  if (next.expiryWarnDays !== undefined) payload.expiry_warn_days = next.expiryWarnDays;
  if (next.templates) payload.templates = next.templates;
  if (next.overlapStats) payload.overlap_stats = next.overlapStats;

  const { error } = await supabase
    .from('app_settings')
    .update(payload)
    .eq('id', 'singleton');

  if (error) throw new Error(error.message);
}

const THEME_KEY = 'aerodesk_theme';
export function getStoredTheme(): 'light' | 'dark' {
  try {
    return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function setStoredTheme(theme: 'light' | 'dark') {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // ignore storage errors
  }
}
