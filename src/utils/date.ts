const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Returns local date as YYYY-MM-DD.
 */
export function getTodayISO(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Returns local time as HH:mm (24h).
 */
export function getNowTime(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

/**
 * Formats an ISO YYYY-MM-DD (or ISO datetime) string as DD-MMM-YYYY (e.g., 26-Nov-2026).
 */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const part = iso.slice(0, 10);
  const segments = part.split('-');
  if (segments.length !== 3) return iso;
  const [y, mStr, dStr] = segments;
  const mIdx = Number(mStr) - 1;
  if (Number.isNaN(mIdx) || mIdx < 0 || mIdx > 11) return iso;
  return `${dStr.padStart(2, '0')}-${MONTHS[mIdx]}-${y}`;
}

/**
 * Formats an ISO datetime string as DD-MMM-YYYY HH:mm.
 */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return formatDate(iso);
  const dd = String(d.getDate()).padStart(2, '0');
  const mmm = MONTHS[d.getMonth()];
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${dd}-${mmm}-${yyyy} ${hh}:${mm}`;
}

/**
 * Adds deltaDays to a YYYY-MM-DD string and returns YYYY-MM-DD.
 */
export function addDaysISO(baseIso: string, deltaDays: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + deltaDays);
  const ry = dt.getFullYear();
  const rm = String(dt.getMonth() + 1).padStart(2, '0');
  const rd = String(dt.getDate()).padStart(2, '0');
  return `${ry}-${rm}-${rd}`;
}

/**
 * Computes integer day difference: targetIso - baseIso.
 * Negative means in the past (expired).
 */
export function diffDaysISO(targetIso: string, baseIso: string = getTodayISO()): number {
  const [ty, tm, td] = targetIso.slice(0, 10).split('-').map(Number);
  const [by, bm, bd] = baseIso.slice(0, 10).split('-').map(Number);
  if (!ty || !by) return 0;
  const tMs = Date.UTC(ty, tm - 1, td);
  const bMs = Date.UTC(by, bm - 1, bd);
  return Math.round((tMs - bMs) / 86_400_000);
}

/**
 * Parses common date formats (YYYY-MM-DD, DD-MMM-YYYY, Excel serial date, MM/DD/YYYY) into YYYY-MM-DD.
 */
export function normalizeDateInput(val: unknown): string {
  if (!val && val !== 0) return getTodayISO();
  if (typeof val === 'number') {
    // Excel serial date
    const utcDays = Math.floor(val - 25569);
    const dt = new Date(utcDays * 86400 * 1000);
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  // DD-MMM-YYYY
  const ddMmmYyyy = s.match(/^(\d{1,2})[-/\s]([A-Za-z]{3})[-/\s](\d{4})$/);
  if (ddMmmYyyy) {
    const [, d, mon, y] = ddMmmYyyy;
    const mIdx = MONTHS.findIndex((m) => m.toLowerCase() === mon.toLowerCase());
    if (mIdx >= 0) {
      return `${y}-${String(mIdx + 1).padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
  }
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const d = String(parsed.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return getTodayISO();
}
