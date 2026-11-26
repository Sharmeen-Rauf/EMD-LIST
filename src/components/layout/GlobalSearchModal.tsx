import React, { useEffect, useRef, useState } from 'react';
import {
  Building2,
  FileText,
  Layers,
  Loader2,
  Mail,
  MapPin,
  Phone,
  Search,
  Send,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import { runEmdFinder } from '@/repositories/dashboardRepo';
import type { Agent, EmdFinderResultCard } from '@/types/crm';
import { Badge, Button, FinalStatusBadge, ListBadge } from '@/components/ui/primitives';
import { formatDate, formatDateTime } from '@/utils/date';
import { cn } from '@/utils/cn';

interface GlobalSearchModalProps {
  open: boolean;
  initialQuery?: string;
  onClose: () => void;
  expiryWarnDays?: number;
  onSelectAgent: (agent: Agent) => void;
  onSelectClusterId: (clusterId: string) => void;
  onSelectEmdNumber: (emdNumber: string) => void;
}

/**
 * "EMD FINDER" — Boss & Staff instant lookup (Ctrl/Cmd+K):
 * Type an EMD number, agent name, code, email, or phone -> returns ONE complete result card
 * showing: agent name, IATA/Non-IATA/Cargo tag, cluster (e.g. PAX-07), contact details,
 * EVERY EMD of that agent with status badges & valid-until, and the LAST POST that cluster received.
 */
export function GlobalSearchModal({
  open,
  initialQuery = '',
  onClose,
  expiryWarnDays = 7,
  onSelectAgent,
  onSelectClusterId,
  onSelectEmdNumber,
}: GlobalSearchModalProps) {
  const [query, setQuery] = useState(initialQuery);
  const [loading, setLoading] = useState(false);
  const [cards, setCards] = useState<EmdFinderResultCard[]>([]);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      if (initialQuery) setQuery(initialQuery);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open, initialQuery]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setCards([]);
      setElapsedMs(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      const t0 = performance.now();
      try {
        const res = await runEmdFinder(trimmed, expiryWarnDays);
        if (!cancelled) {
          setCards(res);
          setElapsedMs(Math.round(performance.now() - t0));
        }
      } catch {
        // ignore transient search errors
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 140);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query, expiryWarnDays]);

  if (!open) return null;

  return (
    <div
      className="no-print fixed inset-0 z-[95] flex items-start justify-center bg-slate-950/65 px-4 pt-12 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[84vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input Header */}
        <div className="flex items-center gap-3 border-b border-slate-200 bg-[#0b1b3a] px-4 py-3.5 text-white dark:border-slate-800">
          {loading ? (
            <Loader2 className="h-5 w-5 animate-spin text-fuchsia-400 shrink-0" />
          ) : (
            <Search className="h-5 w-5 text-fuchsia-400 shrink-0" />
          )}
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="EMD FINDER: Type EMD number, agent name, IATA/Cargo code, email, or phone..."
            className="w-full bg-transparent text-sm text-white placeholder:text-slate-300/70 focus:outline-none"
          />
          {elapsedMs !== null && !loading && (
            <span className="hidden sm:inline shrink-0 rounded-full bg-white/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
              {elapsedMs}ms
            </span>
          )}
          {query && (
            <button
              onClick={() => setQuery('')}
              className="rounded-md p-1 text-slate-300 hover:bg-white/10 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          )}
          <kbd className="hidden sm:inline-flex rounded-md border border-white/20 bg-white/10 px-2 py-0.5 text-[11px] font-medium text-slate-200">
            ESC
          </kbd>
        </div>

        {/* Results */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {!query.trim() ? (
            <div className="flex items-center gap-3 rounded-xl border border-fuchsia-200/70 bg-fuchsia-50/60 px-4 py-3.5 text-xs text-fuchsia-950 dark:border-fuchsia-900/50 dark:bg-fuchsia-950/30 dark:text-fuchsia-200">
              <Sparkles className="h-5 w-5 text-fuchsia-600 shrink-0" />
              <div>
                <p className="font-bold">Zero-Friction EMD Finder — No More Asking in Groups</p>
                <p className="mt-0.5 opacity-85">
                  Type any EMD number (e.g. <code>214-9000...</code>), agency name, IATA code, email, or phone to see ONE complete dossier card: agent, cluster (e.g. <code>PAX-07</code>), contacts, every EMD with status &amp; validity, and the last post that cluster received.
                </p>
              </div>
            </div>
          ) : loading && cards.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">
              <Loader2 className="inline h-5 w-5 animate-spin mr-2 text-fuchsia-500" />
              Searching live Postgres trigram indexes...
            </div>
          ) : cards.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">
              No matching agent, email, or EMD found for &ldquo;{query}&rdquo;.
            </div>
          ) : (
            cards.map((card) => {
              const { agent, matchedEmdNumber, emds, lastClusterPost } = card;
              return (
                <div
                  key={agent.id}
                  className="rounded-2xl border-2 border-slate-200/90 bg-white p-4 shadow-xs transition-all hover:border-fuchsia-300 dark:border-slate-800 dark:bg-slate-950/60 space-y-3.5"
                >
                  {/* Top Identity Strip */}
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Building2 className="h-4 w-4 text-fuchsia-600 shrink-0" />
                        <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                          {agent.name}
                        </h3>
                        <ListBadge list={agent.list} />
                        <FinalStatusBadge status={agent.finalStatus} />
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                          {agent.code}
                        </span>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                        <span className="inline-flex items-center gap-1 font-extrabold text-fuchsia-700 dark:text-fuchsia-400">
                          <Layers className="h-3.5 w-3.5" /> Cluster: {agent.clusterName || 'Unassigned'}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="h-3.5 w-3.5 text-slate-400" /> {agent.city}
                        </span>
                        {agent.contactPerson && (
                          <span className="inline-flex items-center gap-1">
                            <UserCheck className="h-3.5 w-3.5 text-slate-400" /> {agent.contactPerson}
                          </span>
                        )}
                        {agent.phone && (
                          <span className="inline-flex items-center gap-1 font-mono">
                            <Phone className="h-3.5 w-3.5 text-slate-400" /> {agent.phone}
                          </span>
                        )}
                        {agent.email && (
                          <span className="inline-flex items-center gap-1 font-mono text-slate-500">
                            <Mail className="h-3.5 w-3.5 text-slate-400" /> {agent.email}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1.5 shrink-0">
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          onSelectAgent(agent);
                          onClose();
                        }}
                      >
                        Agent Profile
                      </Button>
                      {agent.clusterId && (
                        <Button
                          size="xs"
                          variant="primary"
                          onClick={() => {
                            onSelectClusterId(agent.clusterId!);
                            onClose();
                          }}
                        >
                          Open {agent.clusterName}
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* Every EMD of this Agent */}
                  <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-900/60">
                    <div className="mb-2 flex items-center justify-between text-[11px] font-bold uppercase tracking-wide text-slate-500">
                      <span className="inline-flex items-center gap-1.5">
                        <FileText className="h-3.5 w-3.5 text-fuchsia-500" />
                        Agent EMDs ({emds.length})
                      </span>
                      {matchedEmdNumber && (
                        <Badge variant="purple">Matched EMD: {matchedEmdNumber}</Badge>
                      )}
                    </div>
                    {emds.length === 0 ? (
                      <p className="text-xs text-slate-400">No EMDs recorded for this agent.</p>
                    ) : (
                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                        {emds.map((e) => {
                          const isHit =
                            matchedEmdNumber &&
                            e.number.toLowerCase() === matchedEmdNumber.toLowerCase();
                          return (
                            <button
                              key={e.id}
                              onClick={() => {
                                onSelectEmdNumber(e.number);
                                onClose();
                              }}
                              className={cn(
                                'flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors cursor-pointer',
                                isHit
                                  ? 'border-fuchsia-400 bg-fuchsia-50/80 dark:border-fuchsia-600 dark:bg-fuchsia-950/40'
                                  : 'border-slate-200/80 bg-white hover:border-sky-300 dark:border-slate-800 dark:bg-slate-950'
                              )}
                            >
                              <div className="min-w-0">
                                <p className="font-mono font-bold text-slate-900 dark:text-white truncate">
                                  {e.number}
                                </p>
                                <p className="text-[11px] text-slate-500 truncate">
                                  {e.airline} · {e.currency} {e.amount.toLocaleString()} · Valid{' '}
                                  <strong>{formatDate(e.validUntil)}</strong>
                                </p>
                              </div>
                              <Badge
                                variant={
                                  e.status === 'Used'
                                    ? 'emerald'
                                    : e.flag === 'Expired'
                                      ? 'rose'
                                      : e.flag === 'Expiring Soon'
                                        ? 'amber'
                                        : e.status === 'Refunded'
                                          ? 'purple'
                                          : 'sky'
                                }
                              >
                                {e.status}
                              </Badge>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Last Post That Cluster Received */}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200/70 bg-emerald-50/50 px-3 py-2 text-xs dark:border-emerald-900/50 dark:bg-emerald-950/20">
                    <div className="flex items-start gap-2 min-w-0">
                      <Send className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
                      {lastClusterPost ? (
                        <div className="min-w-0">
                          <p className="font-bold text-emerald-900 dark:text-emerald-200">
                            Last Post Received by {lastClusterPost.clusterName}:{' '}
                            {formatDate(lastClusterPost.date)}
                            {lastClusterPost.sentAt
                              ? ` at ${formatDateTime(lastClusterPost.sentAt).slice(-5)}`
                              : ''}{' '}
                            {lastClusterPost.sentBy ? `by ${lastClusterPost.sentBy}` : ''}
                          </p>
                          <p className="truncate text-[11px] text-emerald-800/80 dark:text-emerald-300/80">
                            {lastClusterPost.caption || 'Daily active EMD update'}
                          </p>
                        </div>
                      ) : (
                        <p className="text-slate-500">
                          No sent post recorded yet for cluster {agent.clusterName || 'Unassigned'}.
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
