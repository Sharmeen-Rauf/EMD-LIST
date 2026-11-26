import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Ban,
  Calendar,
  CheckCircle2,
  Clock,
  CopyPlus,
  Download,
  FolderArchive,
  Loader2,
  Package,
  Plane,
  Repeat2,
  Search,
  Trophy,
  X,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { exportDailyDeliveryReportExcel, exportFilteredRowsExcel } from '@/repositories/exportRepo';
import { duplicatePostToToday, fetchPostFeedBatches } from '@/repositories/postsRepo';
import {
  CHANNEL_LABELS,
  getPoolForList,
  type Airline,
  type ClusterStat,
  type ListFilter,
  type PostBatch,
  type PostChannel,
  type RepostDraft,
} from '@/types/crm';
import {
  AirlineChip,
  Badge,
  Button,
  Card,
  Input,
  OwnerAvatar,
  Select,
} from '@/components/ui/primitives';
import { FlyerAlbum } from '@/components/post/FlyerAlbum';
import { formatDate, formatDateTime } from '@/utils/date';
import { groupPostFeedByDay } from '@/utils/multiPostUtils';
import { downloadFlyersAsZip } from '@/utils/zipUtils';
import { cn } from '@/utils/cn';

/**
 * POST FEED / HISTORY (Grouped by Day):
 * - Filterable by Desk/Channel, Airline, Cluster, Date Range & Search
 * - Displays Airline chip, campaign tag, owner avatar, flyer albums, captions & delivery chips
 * - "Repost" & "Duplicate to today" enforce operator Desk permissions
 */
export function PostHistoryPage({
  clusters,
  airlines,
  listFilter,
  onRepost,
  onGlobalRefresh,
}: {
  clusters: ClusterStat[];
  airlines: Airline[];
  listFilter: ListFilter;
  onRepost?: (draft: RepostDraft) => void;
  onGlobalRefresh?: () => void;
}) {
  const { userId, role, userDesk, canEdit, canPostToChannel } = useAuth();
  const { toast } = useToast();

  const [batches, setBatches] = useState<PostBatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [channelFilter, setChannelFilter] = useState<'ALL' | PostChannel>(
    listFilter === 'CARGO' ? 'CARGO' : listFilter === 'ALL' ? 'ALL' : 'PASSENGER'
  );
  const [airlineFilter, setAirlineFilter] = useState('ALL');
  const [clusterFilter, setClusterFilter] = useState('All');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  useEffect(() => {
    setChannelFilter(listFilter === 'ALL' ? 'ALL' : getPoolForList(listFilter));
  }, [listFilter]);

  const loadFeed = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchPostFeedBatches({
        channelFilter,
        airlineId: airlineFilter,
        clusterId: clusterFilter,
        dateFrom,
        dateTo,
        search,
        limit: 120,
      });
      setBatches(res);
    } catch (err) {
      toast({
        title: 'Failed to load Post Feed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setLoading(false);
    }
  }, [channelFilter, airlineFilter, clusterFilter, dateFrom, dateTo, search, toast]);

  useEffect(() => {
    const t = setTimeout(loadFeed, 140);
    return () => clearTimeout(t);
  }, [loadFeed]);

  const dayGroups = useMemo(() => groupPostFeedByDay(batches), [batches]);

  const handleDuplicateToToday = async (source: PostBatch) => {
    if (!canEdit || !userId || !canPostToChannel(source.channel)) return;
    setDuplicatingId(source.id);
    try {
      const res = await duplicatePostToToday({
        source,
        clusters,
        userId,
        actorRole: role,
        actorDesk: userDesk,
      });
      loadFeed();
      onGlobalRefresh?.();
      toast({
        title: `Duplicated ${res.batch.airlineName} post "${res.batch.title}" to today`,
        description: `Queued ${res.deliveries.length} ${res.batch.channel} cluster deliveries.`,
        variant: 'success',
      });
    } catch (err) {
      toast({
        title: 'Duplicate failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setDuplicatingId(null);
    }
  };

  const handleExportFlat = () => {
    const flat = batches.flatMap((b) =>
      (b.deliveries ?? []).map((d) => ({
        Date: formatDate(d.date),
        Airline: `${b.airlineName} (${b.airlineCode})`,
        'Desk / Owner': `${d.channel === 'CARGO' ? 'Cargo' : 'Passenger'} Desk (${b.createdByName ?? 'Staff'})`,
        Post: b.title,
        Campaign: b.campaign || '—',
        Channel: CHANNEL_LABELS[d.channel],
        'Scheduled Time': b.scheduledTime || '—',
        Cancelled: b.isCancelled ? 'YES' : 'NO',
        Cluster: d.clusterName,
        Status: d.status,
        Method: d.deliveryMethod,
        'Created By': b.createdByName ?? 'Desk Staff',
        'Sent At': d.sentAt ? formatDateTime(d.sentAt) : '—',
        'Sent By': d.sentBy ?? '—',
        Caption: b.caption,
      }))
    );
    exportFilteredRowsExcel('AeroDesk_Post_Feed_Log', 'Deliveries', flat);
    toast({ title: `Exported ${flat.length} delivery rows`, variant: 'success' });
  };

  const hasFilters =
    Boolean(search) ||
    channelFilter !== 'ALL' ||
    airlineFilter !== 'ALL' ||
    clusterFilter !== 'All' ||
    Boolean(dateFrom) ||
    Boolean(dateTo);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">
            Post Feed &amp; Daily Timeline
          </h1>
          <p className="text-xs text-slate-500">
            Grouped by day with Airline tags, Desk ownership, flyer albums, captions &amp; per-cluster delivery chips
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              await exportDailyDeliveryReportExcel();
              toast({ title: 'Downloaded Daily Delivery Report (.xlsx)', variant: 'success' });
            }}
          >
            <Download className="h-3.5 w-3.5 text-fuchsia-600" /> Today&apos;s Delivery Report
          </Button>
          <Button size="sm" variant="primary" onClick={handleExportFlat}>
            <Download className="h-3.5 w-3.5" /> Export Filtered Log
          </Button>
        </div>
      </div>

      {/* Filters (Desk/Channel + Airline + Cluster + Date Range + Search) */}
      <Card className="p-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search airline, campaign, caption, title, cluster..."
              className="pl-9 py-1.5 text-xs"
            />
          </div>

          <Select
            value={channelFilter}
            onChange={(e) => setChannelFilter(e.target.value as 'ALL' | PostChannel)}
            className="py-1.5 text-xs"
          >
            <option value="ALL">All Desks / Channels</option>
            <option value="PASSENGER">Passenger Desk (PAX)</option>
            <option value="CARGO">Cargo Desk (CGO)</option>
          </Select>

          <Select
            value={airlineFilter}
            onChange={(e) => setAirlineFilter(e.target.value)}
            className="py-1.5 text-xs max-w-[180px]"
          >
            <option value="ALL">All Airlines</option>
            {airlines.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({a.code})
              </option>
            ))}
          </Select>

          <Select
            value={clusterFilter}
            onChange={(e) => setClusterFilter(e.target.value)}
            className="py-1.5 text-xs max-w-[165px]"
          >
            <option value="All">All Clusters</option>
            {clusters
              .filter((c) => channelFilter === 'ALL' || c.pool === channelFilter)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </Select>

          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="rounded-lg border border-slate-200 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
          />
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="rounded-lg border border-slate-200 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
          />

          {hasFilters && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setSearch('');
                setChannelFilter('ALL');
                setAirlineFilter('ALL');
                setClusterFilter('All');
                setDateFrom('');
                setDateTo('');
              }}
            >
              <X className="h-3.5 w-3.5" /> Clear
            </Button>
          )}
        </div>
      </Card>

      {loading ? (
        <Card className="py-16 text-center text-xs text-slate-400">
          <Loader2 className="inline h-5 w-5 animate-spin mr-2 text-fuchsia-500" />
          Loading Post Feed...
        </Card>
      ) : dayGroups.length === 0 ? (
        <Card className="py-16 text-center text-xs text-slate-400">
          No posts found for these filters.
        </Card>
      ) : (
        <div className="space-y-6">
          {dayGroups.map((day) => (
            <div key={day.date} className="space-y-3">
              {/* DAILY SUMMARY HEADER ROW */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[#0b1b3a] px-4 py-2.5 text-xs text-white shadow-xs">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="inline-flex items-center gap-1.5 font-extrabold text-sm">
                    <Calendar className="h-4 w-4 text-fuchsia-400" />
                    {formatDate(day.date)}
                  </span>
                  <Badge variant="purple">{day.activePostsCount} posts</Badge>
                  {day.cancelledPostsCount > 0 && (
                    <Badge variant="slate">{day.cancelledPostsCount} cancelled</Badge>
                  )}
                  <Badge variant={day.completionPct >= 100 ? 'emerald' : 'amber'}>
                    {day.deliveriesSent}/{day.deliveriesTotal} deliveries ({day.completionPct}%)
                  </Badge>
                </div>

                <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-300">
                  {day.topSenderCount > 0 && (
                    <span className="inline-flex items-center gap-1">
                      <Trophy className="h-3.5 w-3.5 text-amber-400" />
                      Top sender: <strong className="text-white">{day.topSenderName}</strong> ({day.topSenderCount})
                    </span>
                  )}
                  {day.finishedAt && (
                    <span className="inline-flex items-center gap-1 font-mono">
                      <Clock className="h-3.5 w-3.5 text-emerald-400" />
                      Last sent: <strong className="text-white">{formatDateTime(day.finishedAt).slice(-5)}</strong>
                    </span>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {day.posts.map((b, idx) => {
                  const imgs = b.assets
                    .filter((a) => Boolean(a.signedUrl))
                    .map((a) => ({ id: a.id, url: a.signedUrl!, fileName: a.fileName }));
                  const dels = b.deliveries ?? [];
                  const sentCount = dels.filter((d) => d.status === 'Sent').length;
                  const canActOnPost = canEdit && canPostToChannel(b.channel);

                  return (
                    <Card
                      key={b.id}
                      className={cn(
                        'p-4 flex flex-col justify-between space-y-3',
                        b.isCancelled && 'opacity-65 border-dashed border-slate-300 dark:border-slate-700'
                      )}
                    >
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex items-start gap-2.5">
                            <div
                              className={cn(
                                'flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white',
                                b.isCancelled
                                  ? 'bg-slate-400'
                                  : b.channel === 'CARGO'
                                    ? 'bg-emerald-600'
                                    : 'bg-fuchsia-600'
                              )}
                            >
                              {b.channel === 'CARGO' ? (
                                <Package className="h-4 w-4" />
                              ) : (
                                <Plane className="h-4 w-4" />
                              )}
                            </div>
                            <div className="space-y-0.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-xs font-black text-fuchsia-600">
                                  P{idx + 1}
                                </span>
                                <AirlineChip
                                  name={b.airlineName}
                                  code={b.airlineCode}
                                  color={b.airlineColor}
                                  logoUrl={b.airlineLogoUrl}
                                />
                                {b.isCancelled && (
                                  <Badge variant="rose">
                                    <Ban className="h-3 w-3" /> Cancelled
                                  </Badge>
                                )}
                              </div>
                              <p className="text-sm font-extrabold text-slate-900 dark:text-white">
                                {b.title || CHANNEL_LABELS[b.channel]}
                                {b.campaign && (
                                  <span className="ml-1.5 text-[11px] font-semibold text-slate-500">
                                    · {b.campaign}
                                  </span>
                                )}
                              </p>
                              <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                                <OwnerAvatar
                                  name={b.createdByName}
                                  desk={b.ownerDesk ?? b.channel}
                                  size="xs"
                                />
                                <span>
                                  <strong>{b.createdByName}</strong>
                                  {b.scheduledTime ? ` · Scheduled ${b.scheduledTime}` : ''}
                                  {` · Created ${formatDateTime(b.createdAt).slice(-5)}`}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            {!b.isCancelled && (
                              <Badge
                                variant={
                                  sentCount === dels.length && dels.length > 0 ? 'emerald' : 'purple'
                                }
                              >
                                <CheckCircle2 className="h-3 w-3" /> {sentCount}/{dels.length}
                              </Badge>
                            )}
                            {imgs.length > 0 && (
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={async () => {
                                  await downloadFlyersAsZip(
                                    `${b.airlineCode}_${formatDate(b.date)}_P${idx + 1}`,
                                    imgs.map((im) => ({ fileName: im.fileName, signedUrl: im.url }))
                                  );
                                  toast({ title: `Downloaded ${imgs.length} flyers (ZIP)`, variant: 'success' });
                                }}
                              >
                                <FolderArchive className="h-3.5 w-3.5" /> ZIP
                              </Button>
                            )}
                            {canActOnPost && onRepost && (
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() =>
                                  onRepost({
                                    channel: b.channel,
                                    airlineId: b.airlineId,
                                    campaign: b.campaign,
                                    title: b.title || CHANNEL_LABELS[b.channel],
                                    caption: b.caption,
                                    assets: b.assets,
                                  })
                                }
                              >
                                <Repeat2 className="h-3.5 w-3.5 text-fuchsia-600" /> Repost
                              </Button>
                            )}
                            {canActOnPost && (
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={duplicatingId === b.id}
                                onClick={() => handleDuplicateToToday(b)}
                              >
                                {duplicatingId === b.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <CopyPlus className="h-3.5 w-3.5 text-sky-600" />
                                )}
                                Duplicate to today
                              </Button>
                            )}
                          </div>
                        </div>

                        {imgs.length > 0 && <FlyerAlbum images={imgs} compact />}

                        <div className="rounded-xl bg-slate-50 p-3 text-xs whitespace-pre-wrap text-slate-700 max-h-36 overflow-y-auto dark:bg-slate-800/50 dark:text-slate-200">
                          {b.caption}
                        </div>
                      </div>

                      <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                        <div className="flex flex-wrap gap-1">
                          {dels
                            .slice()
                            .sort((a, b2) => a.clusterName.localeCompare(b2.clusterName))
                            .map((d) => (
                              <span
                                key={d.id}
                                title={
                                  d.sentAt
                                    ? `Sent at ${formatDateTime(d.sentAt)} by ${d.sentBy ?? 'Staff'}`
                                    : d.status
                                }
                                className={cn(
                                  'rounded-md px-2 py-0.5 text-[10px] font-bold',
                                  d.status === 'Sent'
                                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                                    : d.status === 'Sending'
                                      ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                                      : 'bg-rose-100 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'
                                )}
                              >
                                {d.clusterName}
                              </span>
                            ))}
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
