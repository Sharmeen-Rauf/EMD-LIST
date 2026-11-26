import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Ban,
  Check,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  CopyPlus,
  ExternalLink,
  FolderArchive,
  ImagePlus,
  Info,
  Keyboard,
  Layers,
  Loader2,
  Lock,
  Mail,
  MessageCircle,
  Package,
  Plane,
  Plus,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  UserCheck,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { createAirlineQuick } from '@/repositories/airlinesRepo';
import { fetchClusterDetail } from '@/repositories/clustersRepo';
import {
  bulkMarkMatrixCellsSent,
  cancelPostBatch,
  createPostStudioBatch,
  duplicatePostToToday,
  fetchRecentPostsForDuplicate,
  markAllPostsSentForCluster,
  reorderPostBatches,
  undoDeliveriesSent,
} from '@/repositories/postsRepo';
import {
  DESK_LABELS,
  getDefaultChannelForDesk,
  isPoolAllowedInChannel,
  POOL_SHORT_LABELS,
  type Airline,
  type AppSettings,
  type ClusterStat,
  type DeliveryMethod,
  type DrilldownFilter,
  type ListFilter,
  type PostAsset,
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
  Modal,
  OwnerAvatar,
  PoolBadge,
  Select,
} from '@/components/ui/primitives';
import { FlyerAlbum } from '@/components/post/FlyerAlbum';
import { formatDate, getTodayISO } from '@/utils/date';
import { renderPostTemplate } from '@/utils/emdUtils';
import { getDefaultAirlineForDesk } from '@/utils/multiPostUtils';
import {
  buildRecipientExclusionSummary,
  downloadClusterAllPostsZip,
  downloadFlyersAsZip,
} from '@/utils/zipUtils';
import { cn } from '@/utils/cn';

interface LocalFlyer {
  id: string;
  file?: File;
  reusedAsset?: PostAsset;
  previewUrl: string;
  fileName: string;
}

const PLACEHOLDERS = [
  '{date}',
  '{cluster}',
  '{pool}',
  '{recipient_count}',
  '{active_emd_count}',
  '{emd_summary}',
];

const AIRLINE_SWATCHES = [
  '#c026d3',
  '#dc2626',
  '#059669',
  '#0284c7',
  '#ea580c',
  '#7c3aed',
  '#b45309',
  '#0f766e',
];

type StudioTab = 'my-posts' | 'by-cluster' | 'by-post' | 'create';

interface DailyPostPageProps {
  clusters: ClusterStat[];
  todayActivePosts: PostBatch[];
  airlines: Airline[];
  settings: AppSettings;
  listFilter: ListFilter;
  repostDraft?: RepostDraft | null;
  onConsumeRepost?: () => void;
  drilldown?: DrilldownFilter;
  onConsumeDrilldown: () => void;
  onGlobalRefresh: () => void;
}

export function DailyPostPage({
  clusters,
  todayActivePosts,
  airlines,
  settings,
  listFilter,
  repostDraft,
  onConsumeRepost,
  drilldown,
  onConsumeDrilldown,
  onGlobalRefresh,
}: DailyPostPageProps) {
  const { userId, role, userDesk, profile, canEdit, canAdmin, canPostToChannel } = useAuth();
  const { toast, confirm } = useToast();
  const today = getTodayISO();

  const isDeskLocked = !canAdmin && (userDesk === 'PASSENGER' || userDesk === 'CARGO');
  const defaultChannel: PostChannel = isDeskLocked
    ? getDefaultChannelForDesk(userDesk)
    : listFilter === 'CARGO'
      ? 'CARGO'
      : 'PASSENGER';

  const [tab, setTab] = useState<StudioTab>(
    todayActivePosts.length > 0 ? 'by-cluster' : 'create'
  );

  // Create Post form state
  const [channel, setChannel] = useState<PostChannel>(defaultChannel);
  const [airlineId, setAirlineId] = useState<string>(() => {
    const def = getDefaultAirlineForDesk(airlines, userDesk, defaultChannel);
    return def?.id ?? '';
  });
  const [campaign, setCampaign] = useState('');
  const [postDate, setPostDate] = useState(today);
  const [scheduledTime, setScheduledTime] = useState('10:00');
  const [title, setTitle] = useState('');
  const [caption, setCaption] = useState(settings.templates[0]?.body ?? '');
  const [includeDoubtful, setIncludeDoubtful] = useState(false);
  const [flyers, setFlyers] = useState<LocalFlyer[]>([]);
  const [dragging, setDragging] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [excludedClusterIds, setExcludedClusterIds] = useState<Set<string>>(new Set());
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 2-click "+ New airline" modal state
  const [newAirlineOpen, setNewAirlineOpen] = useState(false);
  const [newAirlineName, setNewAirlineName] = useState('');
  const [newAirlineCode, setNewAirlineCode] = useState('');
  const [newAirlineColor, setNewAirlineColor] = useState('#0284c7');
  const [savingAirline, setSavingAirline] = useState(false);

  // "Duplicate yesterday's post" modal state
  const [dupModalOpen, setDupModalOpen] = useState(false);
  const [recentPosts, setRecentPosts] = useState<PostBatch[]>([]);
  const [loadingRecent, setLoadingRecent] = useState(false);

  // Fast Send state
  const [clusterIdx, setClusterIdx] = useState(0);
  const [selectedPostId, setSelectedPostId] = useState<string>(todayActivePosts[0]?.id ?? '');
  const [postClusterIdx, setPostClusterIdx] = useState(0);
  const [deliveryMethod, setDeliveryMethod] = useState<DeliveryMethod>('EMAIL');
  const [lastUndoIds, setLastUndoIds] = useState<string[]>([]);
  const [zipping, setZipping] = useState(false);
  const [markingBusy, setMarkingBusy] = useState(false);

  // Enforce desk lock whenever profile changes
  useEffect(() => {
    if (isDeskLocked && userDesk && (userDesk === 'PASSENGER' || userDesk === 'CARGO')) {
      setChannel(userDesk);
    }
  }, [isDeskLocked, userDesk]);

  // Auto-select default airline when channel or airlines list changes (Batik Air for Qurban/PAX)
  useEffect(() => {
    if (airlines.length === 0) return;
    if (!airlineId || !airlines.some((a) => a.id === airlineId)) {
      const def = getDefaultAirlineForDesk(airlines, userDesk, channel);
      if (def) setAirlineId(def.id);
    }
  }, [airlines, channel, userDesk, airlineId]);

  // Reset cluster checklist exclusions when switching channels
  useEffect(() => {
    setExcludedClusterIds(new Set());
  }, [channel]);

  // Consume Repost draft from Post Feed
  useEffect(() => {
    if (!repostDraft) return;
    if (!canPostToChannel(repostDraft.channel)) {
      toast({
        title: `Locked to ${userDesk} Desk`,
        description: `Cannot repost a ${repostDraft.channel} post from ${userDesk} Desk.`,
        variant: 'warning',
      });
      onConsumeRepost?.();
      return;
    }
    setChannel(repostDraft.channel);
    if (repostDraft.airlineId) setAirlineId(repostDraft.airlineId);
    setCampaign(repostDraft.campaign ?? '');
    setTitle(`${repostDraft.title} (Repost)`);
    setCaption(repostDraft.caption);
    setPostDate(today);
    setFlyers(
      repostDraft.assets
        .filter((a) => Boolean(a.signedUrl))
        .map((a) => ({
          id: `repost-${a.id}`,
          reusedAsset: a,
          previewUrl: a.signedUrl!,
          fileName: a.fileName,
        }))
    );
    setTab('create');
    toast({ title: 'Loaded past post into Post Studio', variant: 'info' });
    onConsumeRepost?.();
  }, [repostDraft, onConsumeRepost, today, toast, canPostToChannel, userDesk]);

  useEffect(() => {
    if (!drilldown) return;
    if (drilldown.channel && canPostToChannel(drilldown.channel)) {
      setChannel(drilldown.channel);
    }
    onConsumeDrilldown();
  }, [drilldown, onConsumeDrilldown, canPostToChannel]);

  // Clusters & posts scoped to the logged-in operator's allowed desk channels
  const allowedClusters = useMemo(
    () =>
      clusters
        .filter((c) => canPostToChannel(c.pool))
        .sort((a, b) =>
          a.pool === b.pool ? a.name.localeCompare(b.name) : a.pool === 'PASSENGER' ? -1 : 1
        ),
    [clusters, canPostToChannel]
  );

  const allowedTodayPosts = useMemo(
    () => todayActivePosts.filter((p) => canPostToChannel(p.channel)),
    [todayActivePosts, canPostToChannel]
  );

  // "MY POSTS": only the logged-in operator's own posts today, sorted with pending deliveries first
  const myTodayPosts = useMemo(() => {
    const mine = allowedTodayPosts.filter((p) => p.createdBy === userId);
    return mine.slice().sort((a, b) => {
      const aPend = (a.deliveries ?? []).filter((d) => d.status !== 'Sent').length;
      const bPend = (b.deliveries ?? []).filter((d) => d.status !== 'Sent').length;
      if ((aPend > 0) !== (bPend > 0)) return aPend > 0 ? -1 : 1;
      return bPend - aPend;
    });
  }, [allowedTodayPosts, userId]);

  useEffect(() => {
    if (
      (!selectedPostId || !allowedTodayPosts.some((p) => p.id === selectedPostId)) &&
      allowedTodayPosts[0]
    ) {
      setSelectedPostId(allowedTodayPosts[0].id);
      setPostClusterIdx(0);
    }
  }, [allowedTodayPosts, selectedPostId]);

  const channelClustersForForm = useMemo(
    () =>
      clusters
        .filter((c) => isPoolAllowedInChannel(c.pool, channel))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [clusters, channel]
  );

  const selectedFormClusters = useMemo(
    () => channelClustersForForm.filter((c) => !excludedClusterIds.has(c.id)),
    [channelClustersForForm, excludedClusterIds]
  );

  const safeClusterIdx = Math.min(clusterIdx, Math.max(0, allowedClusters.length - 1));
  const currentCluster = allowedClusters[safeClusterIdx] ?? null;

  const isPostTargetedToCluster = (post: PostBatch, cluster: ClusterStat) => {
    if (!isPoolAllowedInChannel(cluster.pool, post.channel)) return false;
    if (post.deliveries && post.deliveries.length > 0) {
      return post.deliveries.some((d) => d.clusterId === cluster.id);
    }
    return true;
  };

  const applicablePostsForCluster = useMemo(() => {
    if (!currentCluster) return [];
    return allowedTodayPosts.filter((p) => isPostTargetedToCluster(p, currentCluster));
  }, [currentCluster, allowedTodayPosts]);

  const activeByPost = useMemo(
    () => allowedTodayPosts.find((p) => p.id === selectedPostId) ?? allowedTodayPosts[0] ?? null,
    [allowedTodayPosts, selectedPostId]
  );

  const byPostClusters = useMemo(() => {
    if (!activeByPost) return [];
    return allowedClusters.filter((c) => isPostTargetedToCluster(activeByPost, c));
  }, [allowedClusters, activeByPost]);

  const safePostClusterIdx = Math.min(postClusterIdx, Math.max(0, byPostClusters.length - 1));
  const currentByPostCluster = byPostClusters[safePostClusterIdx] ?? null;

  const isPostSentForCluster = (post: PostBatch, clusterId: string) =>
    (post.deliveries ?? []).some((d) => d.clusterId === clusterId && d.status === 'Sent');

  const getDeliveryIdFor = (post: PostBatch, clusterId: string) =>
    (post.deliveries ?? []).find((d) => d.clusterId === clusterId)?.id ?? null;

  const addFiles = (incoming: FileList | File[]) => {
    const allowed = new Set(['image/jpeg', 'image/png', 'image/webp']);
    const next: LocalFlyer[] = [];
    Array.from(incoming).forEach((file) => {
      if (!allowed.has(file.type)) {
        toast({ title: `Skipped "${file.name}" (JPG/PNG/WebP only)`, variant: 'warning' });
        return;
      }
      if (file.size > 10 * 1024 * 1024) {
        toast({ title: `Skipped "${file.name}" (max 10 MB)`, variant: 'warning' });
        return;
      }
      next.push({
        id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        file,
        previewUrl: URL.createObjectURL(file),
        fileName: file.name,
      });
    });
    if (next.length > 0) setFlyers((prev) => [...prev, ...next]);
  };

  const handleQuickAddAirline = async () => {
    if (!newAirlineName.trim()) {
      toast({ title: 'Enter an airline name', variant: 'warning' });
      return;
    }
    setSavingAirline(true);
    try {
      const created = await createAirlineQuick({
        name: newAirlineName,
        code: newAirlineCode,
        brandColor: newAirlineColor,
      });
      setAirlineId(created.id);
      setNewAirlineName('');
      setNewAirlineCode('');
      setNewAirlineOpen(false);
      onGlobalRefresh();
      toast({
        title: `Added ${created.name} (${created.code})`,
        description: 'Selected automatically for this post.',
        variant: 'success',
      });
    } catch (err) {
      toast({
        title: 'Could not add airline',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setSavingAirline(false);
    }
  };

  const openDuplicateYesterdayModal = async () => {
    setDupModalOpen(true);
    setLoadingRecent(true);
    try {
      const list = await fetchRecentPostsForDuplicate(isDeskLocked ? channel : undefined);
      setRecentPosts(list.filter((p) => canPostToChannel(p.channel)));
    } finally {
      setLoadingRecent(false);
    }
  };

  const handleCreatePost = async () => {
    if (!canEdit || !userId) return;
    if (!canPostToChannel(channel)) {
      toast({
        title: `Desk violation blocked`,
        description: `Your account is locked to ${userDesk} Desk.`,
        variant: 'error',
      });
      return;
    }
    if (selectedFormClusters.length === 0) {
      toast({ title: 'Select at least one target cluster', variant: 'warning' });
      return;
    }
    const chosenAirline =
      airlines.find((a) => a.id === airlineId) ??
      getDefaultAirlineForDesk(airlines, userDesk, channel);

    setPublishing(true);
    try {
      const nextSort = todayActivePosts.length + 1;
      const newFiles = flyers.filter((f) => f.file).map((f) => f.file!);
      const reusedAssets = flyers.filter((f) => f.reusedAsset).map((f) => f.reusedAsset!);

      const { batch, deliveries } = await createPostStudioBatch({
        channel,
        airlineId: chosenAirline?.id ?? null,
        airlineName: chosenAirline?.name,
        airlineCode: chosenAirline?.code,
        airlineColor: chosenAirline?.brandColor,
        airlineLogoUrl: chosenAirline?.logoUrl,
        campaign: campaign.trim(),
        title: title.trim() || campaign.trim() || `${chosenAirline?.name ?? POOL_SHORT_LABELS[channel]} Post ${nextSort}`,
        caption,
        scheduledTime,
        sortOrder: nextSort,
        clusters: channelClustersForForm,
        targetClusterIds: selectedFormClusters.map((c) => c.id),
        newFiles,
        reusedAssets,
        includeDoubtful,
        userId,
        actorRole: role,
        actorDesk: userDesk,
        dateISO: postDate,
      });

      setTitle('');
      setCampaign('');
      setFlyers([]);
      setExcludedClusterIds(new Set());
      onGlobalRefresh();
      toast({
        title: `Created ${batch.airlineName} post "${batch.title}"`,
        description: `Queued ${deliveries.length} ${POOL_SHORT_LABELS[channel]} cluster deliveries · Ready in My Posts & By-Cluster queue.`,
        variant: 'success',
      });
    } catch (err) {
      toast({
        title: 'Create post failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setPublishing(false);
    }
  };

  const handleUndo = useCallback(async () => {
    if (lastUndoIds.length === 0) return;
    try {
      await undoDeliveriesSent(lastUndoIds);
      setLastUndoIds([]);
      onGlobalRefresh();
      toast({ title: `Undid ${lastUndoIds.length} sent delivery mark(s)`, variant: 'info' });
    } catch (err) {
      toast({
        title: 'Undo failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
  }, [lastUndoIds, onGlobalRefresh, toast]);

  const handleMarkAllForCurrentCluster = useCallback(async () => {
    if (!canEdit || !userId || !currentCluster || applicablePostsForCluster.length === 0 || markingBusy)
      return;
    setMarkingBusy(true);
    try {
      const { deliveryIds, count } = await markAllPostsSentForCluster({
        cluster: currentCluster,
        posts: applicablePostsForCluster,
        userId,
        deliveryMethod,
        includeDoubtful,
        actorRole: role,
        actorDesk: userDesk,
      });
      setLastUndoIds(deliveryIds);
      onGlobalRefresh();
      toast({
        title: `Marked ALL ${count} posts Sent for ${currentCluster.name}`,
        description: 'Cluster tile updated live on Boss Command Center. Press Z to undo.',
        variant: 'success',
        action: {
          label: 'Undo (Z)',
          onClick: async () => {
            await undoDeliveriesSent(deliveryIds);
            onGlobalRefresh();
          },
        },
      });
      if (safeClusterIdx < allowedClusters.length - 1) setClusterIdx(safeClusterIdx + 1);
    } catch (err) {
      toast({
        title: 'Mark all failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setMarkingBusy(false);
    }
  }, [
    canEdit,
    userId,
    currentCluster,
    applicablePostsForCluster,
    markingBusy,
    deliveryMethod,
    includeDoubtful,
    role,
    userDesk,
    onGlobalRefresh,
    toast,
    safeClusterIdx,
    allowedClusters.length,
  ]);

  const handleMarkSingleByPostSent = useCallback(async () => {
    if (!canEdit || !userId || !activeByPost || !currentByPostCluster || markingBusy) return;
    setMarkingBusy(true);
    try {
      const { deliveryIds } = await bulkMarkMatrixCellsSent({
        pairs: [{ post: activeByPost, cluster: currentByPostCluster }],
        userId,
        deliveryMethod,
        includeDoubtful,
        actorRole: role,
        actorDesk: userDesk,
      });
      setLastUndoIds(deliveryIds);
      onGlobalRefresh();
      toast({
        title: `${currentByPostCluster.name} marked Sent for "${activeByPost.title}"`,
        variant: 'success',
        action: {
          label: 'Undo (Z)',
          onClick: async () => {
            await undoDeliveriesSent(deliveryIds);
            onGlobalRefresh();
          },
        },
      });
      if (safePostClusterIdx < byPostClusters.length - 1) setPostClusterIdx(safePostClusterIdx + 1);
    } catch (err) {
      toast({
        title: 'Mark sent failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setMarkingBusy(false);
    }
  }, [
    canEdit,
    userId,
    activeByPost,
    currentByPostCluster,
    markingBusy,
    deliveryMethod,
    includeDoubtful,
    role,
    userDesk,
    onGlobalRefresh,
    toast,
    safePostClusterIdx,
    byPostClusters.length,
  ]);

  useEffect(() => {
    if (tab !== 'by-cluster' && tab !== 'by-post') return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName ?? '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        if (tab === 'by-cluster') handleMarkAllForCurrentCluster();
        else if (tab === 'by-post') handleMarkSingleByPostSent();
      } else if (e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tab, handleMarkAllForCurrentCluster, handleMarkSingleByPostSent, handleUndo]);

  const toggleSinglePostForCluster = async (post: PostBatch, cluster: ClusterStat) => {
    if (!canEdit || !userId || !canPostToChannel(post.channel)) return;
    const alreadySent = isPostSentForCluster(post, cluster.id);
    const existingDelId = getDeliveryIdFor(post, cluster.id);
    if (alreadySent && existingDelId) {
      await undoDeliveriesSent([existingDelId]);
      onGlobalRefresh();
      toast({ title: `Unchecked "${post.title}" for ${cluster.name}`, variant: 'info' });
      return;
    }
    const { deliveryIds } = await bulkMarkMatrixCellsSent({
      pairs: [{ post, cluster }],
      userId,
      deliveryMethod,
      includeDoubtful,
      actorRole: role,
      actorDesk: userDesk,
    });
    setLastUndoIds(deliveryIds);
    onGlobalRefresh();
    toast({ title: `Marked "${post.title}" Sent for ${cluster.name}`, variant: 'success' });
  };

  const renderCaptionForCluster = (post: PostBatch, c: ClusterStat) =>
    renderPostTemplate({
      templateBody: post.caption,
      cluster: {
        id: c.id,
        name: c.name,
        pool: c.pool,
        city: c.city,
        sizeLimit: c.sizeLimit,
        whatsappRef: c.whatsappRef,
        emails: [],
        owner: c.ownerName,
        createdAt: c.createdAt,
      },
      agentCount: buildRecipientExclusionSummary(c, includeDoubtful).deliverableCount,
      clusterEmds: [],
      expiryWarnDays: settings.expiryWarnDays,
      dateISO: today,
    });

  const getCleanEmails = async (c: ClusterStat) => {
    const detail = await fetchClusterDetail(c.id, settings.expiryWarnDays);
    if (!detail) return [];
    const seen = new Set<string>();
    const emails: string[] = [];
    for (const r of detail.recipients) {
      if (
        r.email &&
        (r.finalStatus === 'Active' || (includeDoubtful && r.finalStatus === 'Doubtful')) &&
        !seen.has(r.email)
      ) {
        seen.add(r.email);
        emails.push(r.email);
      }
    }
    return emails;
  };

  const handleCopyBcc = async (c: ClusterStat) => {
    const emails = await getCleanEmails(c);
    if (emails.length === 0) {
      toast({ title: `No active deliverable emails in ${c.name}`, variant: 'warning' });
      return;
    }
    await navigator.clipboard.writeText(emails.join('; '));
    toast({
      title: `Copied ${emails.length} BCC emails for ${c.name}`,
      description: 'Dead & No Email recipients excluded.',
      variant: 'success',
    });
  };

  const handleOpenEmailDraftForCluster = async (c: ClusterStat, postsList: PostBatch[]) => {
    setDeliveryMethod('EMAIL');
    const emails = await getCleanEmails(c);
    if (emails.length === 0) {
      toast({ title: `No deliverable emails in ${c.name}`, variant: 'warning' });
      return;
    }
    const body = postsList
      .map((p, i) => `--- P${i + 1} (${p.airlineName}): ${p.title} ---\n${renderCaptionForCluster(p, c)}`)
      .join('\n\n');
    const subject = `AeroDesk Daily Updates (${postsList.length} posts) — ${c.name} (${formatDate(today)})`;
    window.location.href = `mailto:?bcc=${encodeURIComponent(emails.slice(0, 165).join(','))}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  };

  const handleOpenWhatsAppForCluster = async (c: ClusterStat, postsList: PostBatch[]) => {
    setDeliveryMethod('WHATSAPP');
    const combined = postsList
      .map((p, i) => `*${i + 1}. [${p.airlineName}] ${p.title}*\n${renderCaptionForCluster(p, c)}`)
      .join('\n\n');
    const ref = c.whatsappRef?.trim() ?? '';
    if (/^https?:\/\//i.test(ref)) {
      window.open(ref, '_blank', 'noopener,noreferrer');
      await navigator.clipboard.writeText(combined);
      toast({ title: `Opened ${c.name} WhatsApp group & copied captions`, variant: 'info' });
    } else {
      window.open(`https://wa.me/?text=${encodeURIComponent(combined)}`, '_blank', 'noopener,noreferrer');
    }
  };

  const handleDownloadAllForClusterZip = async (c: ClusterStat, postsList: PostBatch[]) => {
    if (postsList.length === 0) return;
    setZipping(true);
    try {
      const res = await downloadClusterAllPostsZip({
        clusterName: c.name,
        dateLabel: formatDate(today),
        posts: postsList.map((p, i) => ({
          index: i + 1,
          title: `${p.airlineName} - ${p.title || `Post ${i + 1}`}`,
          scheduledTime: p.scheduledTime,
          renderedCaption: renderCaptionForCluster(p, c),
          flyers: p.assets
            .filter((a) => Boolean(a.signedUrl))
            .map((a) => ({ fileName: a.fileName, signedUrl: a.signedUrl })),
        })),
      });
      toast({
        title: `Downloaded ${res.postCount} captions & ${res.imageCount} flyers (ZIP)`,
        variant: 'success',
      });
    } catch (err) {
      toast({
        title: 'ZIP failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setZipping(false);
    }
  };

  const handleReorderTodayPost = async (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= allowedTodayPosts.length) return;
    const ids = allowedTodayPosts.map((p) => p.id);
    const [moved] = ids.splice(idx, 1);
    ids.splice(target, 0, moved);
    await reorderPostBatches(ids);
    onGlobalRefresh();
  };

  if (!canEdit) {
    return (
      <Card className="p-8 text-center space-y-2">
        <ShieldCheck className="mx-auto h-8 w-8 text-fuchsia-600" />
        <h2 className="text-base font-bold">Post Studio is for Admin &amp; Staff</h2>
        <p className="text-xs text-slate-500">Boss accounts are strictly read-only.</p>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header + Desk Pill + Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">
              Post Studio &amp; Send Queue
            </h1>
            {userDesk && (
              <Badge variant={userDesk === 'CARGO' ? 'emerald' : 'purple'}>
                {isDeskLocked && <Lock className="h-3 w-3" />}
                {profile?.fullName} · {DESK_LABELS[userDesk]}
              </Badge>
            )}
          </div>
          <p className="text-xs text-slate-500">
            Airline-tagged multi-post workflow · Fast <strong>By Cluster</strong>, <strong>My Posts</strong> &amp; <strong>By Post</strong> modes · {formatDate(today)}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {lastUndoIds.length > 0 && (
            <Button size="sm" variant="outline" onClick={handleUndo}>
              <RotateCcw className="h-3.5 w-3.5" /> Undo (Z)
            </Button>
          )}
          <div className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-white p-1 dark:border-slate-700 dark:bg-slate-900">
            <button
              onClick={() => setTab('my-posts')}
              className={cn(
                'inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-bold cursor-pointer',
                tab === 'my-posts'
                  ? 'bg-fuchsia-600 text-white'
                  : 'text-slate-600 dark:text-slate-300'
              )}
            >
              <UserCheck className="h-3.5 w-3.5" /> My Posts ({myTodayPosts.length})
            </button>
            <button
              onClick={() => setTab('by-cluster')}
              className={cn(
                'rounded-lg px-3 py-1.5 text-xs font-bold cursor-pointer',
                tab === 'by-cluster'
                  ? 'bg-fuchsia-600 text-white'
                  : 'text-slate-600 dark:text-slate-300'
              )}
            >
              By Cluster (Fastest)
            </button>
            <button
              onClick={() => setTab('by-post')}
              className={cn(
                'rounded-lg px-3 py-1.5 text-xs font-bold cursor-pointer',
                tab === 'by-post'
                  ? 'bg-fuchsia-600 text-white'
                  : 'text-slate-600 dark:text-slate-300'
              )}
            >
              By Post ({allowedTodayPosts.length})
            </button>
            <button
              onClick={() => setTab('create')}
              className={cn(
                'inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-bold cursor-pointer',
                tab === 'create'
                  ? 'bg-[#0b1b3a] text-white dark:bg-sky-600'
                  : 'text-slate-600 dark:text-slate-300'
              )}
            >
              <Plus className="h-3.5 w-3.5" /> New Post
            </button>
          </div>
        </div>
      </div>

      {/* Honest Note + Keyboard Shortcut Badge */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50/70 px-4 py-2 text-xs text-sky-950 dark:border-sky-800 dark:bg-sky-950/30 dark:text-sky-200">
        <span className="flex items-center gap-2">
          <Info className="h-4 w-4 text-sky-600 shrink-0" />
          AeroDesk packages flyers &amp; tracks deliveries; staff send via Email/WhatsApp.
        </span>
        <div className="flex flex-wrap items-center gap-3">
          {(tab === 'by-cluster' || tab === 'by-post') && (
            <span className="inline-flex items-center gap-1 rounded-full bg-fuchsia-100 px-2.5 py-0.5 text-[11px] font-bold text-fuchsia-800 dark:bg-fuchsia-950/60 dark:text-fuchsia-200">
              <Keyboard className="h-3 w-3" /> Space/Enter = Mark Sent &amp; Next · Z = Undo
            </span>
          )}
          <label className="inline-flex items-center gap-1.5 font-bold text-amber-800 dark:text-amber-300 cursor-pointer">
            <input
              type="checkbox"
              checked={includeDoubtful}
              onChange={(e) => setIncludeDoubtful(e.target.checked)}
            />
            Include Doubtful
          </label>
        </div>
      </div>

      {/* ==================== TAB 0: MY POSTS (Operator's own today posts, pending first) ==================== */}
      {tab === 'my-posts' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              Showing posts created by <strong>{profile?.fullName}</strong> today — pending deliveries listed first.
            </p>
            <div className="flex gap-2">
              <Button size="xs" variant="outline" onClick={() => setTab('create')}>
                <Plus className="h-3.5 w-3.5" /> New Post
              </Button>
              <Button
                size="xs"
                className="bg-fuchsia-600 text-white hover:bg-fuchsia-500"
                onClick={() => setTab('by-cluster')}
              >
                Open By-Cluster Send Queue
              </Button>
            </div>
          </div>

          {myTodayPosts.length === 0 ? (
            <Card className="p-10 text-center space-y-3">
              <UserCheck className="mx-auto h-8 w-8 text-fuchsia-500" />
              <p className="text-sm font-bold">You haven&apos;t created any posts today yet.</p>
              <p className="text-xs text-slate-500">
                Create your first {POOL_SHORT_LABELS[channel]} post — Airline is pre-selected automatically!
              </p>
              <Button size="sm" variant="primary" onClick={() => setTab('create')}>
                <Plus className="h-3.5 w-3.5" /> Create Post Now
              </Button>
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {myTodayPosts.map((p) => {
                const dels = p.deliveries ?? [];
                const sent = dels.filter((d) => d.status === 'Sent').length;
                const pendingDels = dels.filter((d) => d.status !== 'Sent');
                const pct = dels.length > 0 ? Math.round((sent / dels.length) * 100) : 0;
                return (
                  <Card key={p.id} className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <AirlineChip
                            name={p.airlineName}
                            code={p.airlineCode}
                            color={p.airlineColor}
                            logoUrl={p.airlineLogoUrl}
                          />
                          <PoolBadge pool={p.channel} />
                          {p.scheduledTime && <Badge variant="default">{p.scheduledTime}</Badge>}
                        </div>
                        <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                          {p.title}
                        </h3>
                        {p.campaign && (
                          <p className="text-[11px] text-slate-500">Campaign: {p.campaign}</p>
                        )}
                      </div>
                      <Badge variant={pendingDels.length === 0 ? 'emerald' : 'amber'}>
                        {sent}/{dels.length} sent ({pct}%)
                      </Badge>
                    </div>

                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                      <div
                        className={cn(
                          'h-full rounded-full transition-all',
                          pendingDels.length === 0 ? 'bg-emerald-500' : 'bg-fuchsia-600'
                        )}
                        style={{ width: `${pct}%` }}
                      />
                    </div>

                    {pendingDels.length > 0 ? (
                      <div className="space-y-1.5">
                        <p className="text-[10px] font-bold uppercase text-rose-600">
                          {pendingDels.length} Pending Clusters (click any to jump to By-Cluster queue):
                        </p>
                        <div className="flex flex-wrap gap-1">
                          {pendingDels.slice(0, 12).map((d) => (
                            <button
                              key={d.id}
                              onClick={() => {
                                const idx = allowedClusters.findIndex((c) => c.id === d.clusterId);
                                if (idx >= 0) setClusterIdx(idx);
                                setTab('by-cluster');
                              }}
                              className="rounded-md bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-700 hover:bg-rose-200 dark:bg-rose-950/50 dark:text-rose-300 cursor-pointer"
                            >
                              {d.clusterName}
                            </button>
                          ))}
                          {pendingDels.length > 12 && (
                            <span className="text-[10px] text-slate-400">
                              +{pendingDels.length - 12} more
                            </span>
                          )}
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs font-bold text-emerald-600">
                        All {dels.length} target clusters received this post!
                      </p>
                    )}

                    <div className="flex justify-end gap-2 pt-1 border-t border-slate-100 dark:border-slate-800">
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          setSelectedPostId(p.id);
                          setPostClusterIdx(0);
                          setTab('by-post');
                        }}
                      >
                        Send By Post
                      </Button>
                      <Button
                        size="xs"
                        className="bg-fuchsia-600 text-white hover:bg-fuchsia-500"
                        onClick={() => {
                          if (pendingDels[0]) {
                            const idx = allowedClusters.findIndex(
                              (c) => c.id === pendingDels[0].clusterId
                            );
                            if (idx >= 0) setClusterIdx(idx);
                          }
                          setTab('by-cluster');
                        }}
                      >
                        Send Next Pending Cluster
                      </Button>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 1: CREATE / PLAN POSTS ==================== */}
      {tab === 'create' && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          <Card className="xl:col-span-7 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
              <h2 className="text-sm font-extrabold flex items-center gap-2">
                <Plane className="h-4 w-4 text-fuchsia-600" />
                Fast Post Composer
              </h2>
              <Button size="xs" variant="outline" onClick={openDuplicateYesterdayModal}>
                <CopyPlus className="h-3.5 w-3.5 text-sky-600" /> Duplicate Yesterday&apos;s Post
              </Button>
            </div>

            {/* Row 1: Airline (default Batik Air for Qurban + 2-click "+ New airline") & Channel (locked to desk for staff) */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold">Airline *</label>
                  <button
                    type="button"
                    onClick={() => setNewAirlineOpen(true)}
                    className="text-[11px] font-bold text-fuchsia-600 hover:underline cursor-pointer"
                  >
                    + New airline
                  </button>
                </div>
                <Select
                  className="mt-1 w-full text-xs font-bold"
                  value={airlineId}
                  onChange={(e) => setAirlineId(e.target.value)}
                >
                  {airlines.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.code}){a.isDefaultForDesk === channel ? ' ★ Default' : ''}
                    </option>
                  ))}
                </Select>
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold">Channel (Desk)</label>
                  {isDeskLocked && (
                    <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-slate-500">
                      <Lock className="h-3 w-3" /> Locked to your desk
                    </span>
                  )}
                </div>
                <Select
                  className="mt-1 w-full text-xs font-bold"
                  value={channel}
                  disabled={isDeskLocked}
                  onChange={(e) => {
                    const nextCh = e.target.value as PostChannel;
                    setChannel(nextCh);
                    const def = getDefaultAirlineForDesk(airlines, null, nextCh);
                    if (def) setAirlineId(def.id);
                  }}
                >
                  {canPostToChannel('PASSENGER') && (
                    <option value="PASSENGER">Passenger (PAX-01..18)</option>
                  )}
                  {canPostToChannel('CARGO') && (
                    <option value="CARGO">Cargo (CGO-01..04)</option>
                  )}
                </Select>
              </div>
            </div>

            {/* Row 2: Title / Campaign / Date / Scheduled Time */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div className="sm:col-span-5">
                <label className="text-xs font-bold">Post Title *</label>
                <Input
                  className="mt-1 text-xs font-semibold"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Lahore–Sydney Special Fares"
                />
              </div>
              <div className="sm:col-span-3">
                <label className="text-xs font-bold">Campaign Tag</label>
                <Input
                  className="mt-1 text-xs"
                  value={campaign}
                  onChange={(e) => setCampaign(e.target.value)}
                  placeholder="e.g. Lahore-Sydney"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="text-xs font-bold">Date</label>
                <Input
                  type="date"
                  className="mt-1 text-xs px-2"
                  value={postDate}
                  onChange={(e) => setPostDate(e.target.value)}
                />
              </div>
              <div className="sm:col-span-2">
                <label className="text-xs font-bold">Time</label>
                <Input
                  type="time"
                  className="mt-1 text-xs font-mono px-2"
                  value={scheduledTime}
                  onChange={(e) => setScheduledTime(e.target.value)}
                />
              </div>
            </div>

            {/* Flyer Multi-Upload */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
              }}
              onClick={() => fileInputRef.current?.click()}
              className={cn(
                'flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-4 text-center cursor-pointer transition-all',
                dragging
                  ? 'border-fuchsia-500 bg-fuchsia-50/70'
                  : 'border-slate-300 bg-slate-50/70 hover:border-fuchsia-400 dark:border-slate-700 dark:bg-slate-900/50'
              )}
            >
              <Upload className="h-5 w-5 text-fuchsia-600 mb-1" />
              <p className="text-xs font-bold">Drop flyer images (JPG/PNG/WebP) or click to browse</p>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => {
                  if (e.target.files?.length) addFiles(e.target.files);
                  e.target.value = '';
                }}
                className="hidden"
              />
            </div>

            {flyers.length > 0 && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {flyers.map((f, idx) => (
                  <div key={f.id} className="relative overflow-hidden rounded-xl border border-slate-200">
                    <img src={f.previewUrl} alt={f.fileName} className="h-20 w-full object-cover" />
                    <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-slate-950/75 px-1.5 py-0.5 text-[10px] text-white">
                      <span>#{idx + 1}</span>
                      <div className="flex gap-0.5">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => {
                            const copy = [...flyers];
                            const [it] = copy.splice(idx, 1);
                            copy.splice(idx - 1, 0, it);
                            setFlyers(copy);
                          }}
                          className="p-0.5 disabled:opacity-30 cursor-pointer"
                        >
                          <ArrowLeft className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === flyers.length - 1}
                          onClick={() => {
                            const copy = [...flyers];
                            const [it] = copy.splice(idx, 1);
                            copy.splice(idx + 1, 0, it);
                            setFlyers(copy);
                          }}
                          className="p-0.5 disabled:opacity-30 cursor-pointer"
                        >
                          <ArrowRight className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setFlyers((p) => p.filter((x) => x.id !== f.id))}
                          className="p-0.5 text-rose-300 cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Caption */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-fuchsia-600" /> Caption
                </span>
                <Select
                  onChange={(e) => {
                    const tpl = settings.templates.find((t) => t.id === e.target.value);
                    if (tpl) setCaption(tpl.body);
                  }}
                  className="py-1 text-xs"
                  defaultValue=""
                >
                  <option value="" disabled>Load template...</option>
                  {settings.templates.map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </Select>
              </div>
              <div className="flex flex-wrap gap-1">
                {PLACEHOLDERS.map((ph) => (
                  <button
                    key={ph}
                    type="button"
                    onClick={() => setCaption((c) => `${c} ${ph}`)}
                    className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[10px] text-fuchsia-700 dark:border-slate-700 dark:bg-slate-800 dark:text-fuchsia-300 cursor-pointer"
                  >
                    {ph}
                  </button>
                ))}
              </div>
              <textarea
                rows={4}
                value={caption}
                onChange={(e) => setCaption(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white p-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </div>

            {/* Target Clusters Checklist (All checked by default; operator can untick any) */}
            <div className="rounded-xl border border-slate-200 p-3 space-y-2 dark:border-slate-800">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold">
                  Target {POOL_SHORT_LABELS[channel]} Clusters ({selectedFormClusters.length} of{' '}
                  {channelClustersForForm.length} selected)
                </span>
                <div className="flex gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setExcludedClusterIds(new Set())}
                    className="font-bold text-fuchsia-600 hover:underline cursor-pointer"
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setExcludedClusterIds(new Set(channelClustersForForm.map((c) => c.id)))
                    }
                    className="font-semibold text-slate-400 hover:underline cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                {channelClustersForForm.map((c) => {
                  const checked = !excludedClusterIds.has(c.id);
                  return (
                    <label
                      key={c.id}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-bold cursor-pointer transition-all',
                        checked
                          ? 'border-fuchsia-400 bg-fuchsia-50 text-fuchsia-900 dark:border-fuchsia-700 dark:bg-fuchsia-950/40 dark:text-fuchsia-200'
                          : 'border-slate-200 bg-slate-50 text-slate-400 dark:border-slate-700 dark:bg-slate-900'
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          const next = new Set(excludedClusterIds);
                          if (e.target.checked) next.delete(c.id);
                          else next.add(c.id);
                          setExcludedClusterIds(next);
                        }}
                        className="h-3 w-3 accent-fuchsia-600"
                      />
                      {c.name}
                    </label>
                  );
                })}
              </div>
            </div>

            <Button
              size="lg"
              disabled={publishing || selectedFormClusters.length === 0}
              onClick={handleCreatePost}
              className="w-full bg-fuchsia-600 text-white hover:bg-fuchsia-500"
            >
              {publishing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              {publishing
                ? 'Saving Post & Generating Cluster Deliveries...'
                : `Save Post & Auto-Queue ${selectedFormClusters.length} ${POOL_SHORT_LABELS[channel]} Clusters`}
            </Button>
          </Card>

          {/* Right: Today's Planned Posts List */}
          <Card className="xl:col-span-5 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-extrabold flex items-center gap-2">
                <ImagePlus className="h-4 w-4 text-fuchsia-600" />
                Today&apos;s Scheduled Posts ({allowedTodayPosts.length})
              </h2>
              <Button size="xs" variant="outline" onClick={() => setTab('by-cluster')}>
                Go to Send Queue
              </Button>
            </div>
            {allowedTodayPosts.length === 0 ? (
              <p className="py-10 text-center text-xs text-slate-400">
                No posts created for today yet. Create your first post on the left!
              </p>
            ) : (
              <div className="space-y-2 max-h-[540px] overflow-y-auto">
                {allowedTodayPosts.map((p, idx) => {
                  const sent = (p.deliveries ?? []).filter((d) => d.status === 'Sent').length;
                  const total = (p.deliveries ?? []).length;
                  return (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 p-2.5 text-xs dark:border-slate-800"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-black text-fuchsia-600">P{idx + 1}</span>
                          <AirlineChip
                            name={p.airlineName}
                            code={p.airlineCode}
                            color={p.airlineColor}
                            compact
                          />
                          <OwnerAvatar name={p.createdByName} desk={p.ownerDesk ?? p.channel} size="xs" />
                          {p.scheduledTime && (
                            <span className="inline-flex items-center gap-0.5 font-mono text-[10px] text-slate-500">
                              <Clock className="h-3 w-3" /> {p.scheduledTime}
                            </span>
                          )}
                        </div>
                        <p className="font-bold truncate">{p.title}</p>
                        <p className="text-[10px] text-slate-500">
                          {p.assets.length} flyers · {sent}/{total} clusters sent · by {p.createdByName}
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          disabled={idx === 0}
                          onClick={() => handleReorderTodayPost(idx, -1)}
                          className="rounded p-1 hover:bg-slate-100 disabled:opacity-30 cursor-pointer dark:hover:bg-slate-800"
                          title="Move up"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          disabled={idx === allowedTodayPosts.length - 1}
                          onClick={() => handleReorderTodayPost(idx, 1)}
                          className="rounded p-1 hover:bg-slate-100 disabled:opacity-30 cursor-pointer dark:hover:bg-slate-800"
                          title="Move down"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={async () => {
                            const ok = await confirm({
                              title: `Cancel "${p.title}"?`,
                              message: 'Removes this post from today’s totals without deleting history.',
                              confirmLabel: 'Cancel Post',
                              destructive: true,
                            });
                            if (!ok || !userId) return;
                            await cancelPostBatch(p.id, userId);
                            onGlobalRefresh();
                            toast({ title: `Cancelled "${p.title}"`, variant: 'info' });
                          }}
                          className="rounded p-1 text-rose-500 hover:bg-rose-50 cursor-pointer"
                          title="Cancel post"
                        >
                          <Ban className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* ==================== TAB 2: SEND BY CLUSTER (DEFAULT, FASTEST) ==================== */}
      {tab === 'by-cluster' && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          <Card className="xl:col-span-8 p-5 space-y-4">
            {!currentCluster ? (
              <p className="py-12 text-center text-xs text-slate-400">No clusters found for your desk.</p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3.5 dark:border-slate-800">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="purple">
                        Cluster {safeClusterIdx + 1} of {allowedClusters.length}
                      </Badge>
                      <PoolBadge pool={currentCluster.pool} />
                      <Badge variant="navy">
                        {applicablePostsForCluster.filter((p) => isPostSentForCluster(p, currentCluster.id)).length}{' '}
                        of {applicablePostsForCluster.length} posts sent
                      </Badge>
                    </div>
                    <h2 className="mt-1 text-2xl font-black text-slate-900 dark:text-white">
                      {currentCluster.name}
                    </h2>
                    <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">
                      {buildRecipientExclusionSummary(currentCluster, includeDoubtful).summaryLine}
                    </p>
                  </div>

                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={safeClusterIdx === 0}
                      onClick={() => setClusterIdx((i) => Math.max(0, i - 1))}
                    >
                      <ChevronLeft className="h-4 w-4" /> Prev
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={safeClusterIdx >= allowedClusters.length - 1}
                      onClick={() =>
                        setClusterIdx((i) => Math.min(allowedClusters.length - 1, i + 1))
                      }
                    >
                      Next <ChevronRight className="h-4 w-4" />
                    </Button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={zipping || applicablePostsForCluster.length === 0}
                    onClick={() =>
                      handleDownloadAllForClusterZip(currentCluster, applicablePostsForCluster)
                    }
                  >
                    {zipping ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <FolderArchive className="h-4 w-4 text-amber-600" />
                    )}
                    Download all flyers + captions (ZIP)
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => handleCopyBcc(currentCluster)}>
                    <Mail className="h-4 w-4 text-sky-600" /> Copy emails for BCC
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      handleOpenEmailDraftForCluster(currentCluster, applicablePostsForCluster)
                    }
                  >
                    <ExternalLink className="h-4 w-4 text-blue-600" /> Open email draft
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      handleOpenWhatsAppForCluster(currentCluster, applicablePostsForCluster)
                    }
                  >
                    <MessageCircle className="h-4 w-4 text-emerald-600" /> Open WhatsApp group
                  </Button>
                </div>

                {applicablePostsForCluster.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 p-8 text-center text-xs text-slate-400">
                    No {POOL_SHORT_LABELS[currentCluster.pool]} posts created for today yet.
                    <div className="mt-3">
                      <Button size="xs" variant="primary" onClick={() => setTab('create')}>
                        + Create {POOL_SHORT_LABELS[currentCluster.pool]} Post
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                    {applicablePostsForCluster.map((p, idx) => {
                      const sent = isPostSentForCluster(p, currentCluster.id);
                      const imgs = p.assets
                        .filter((a) => Boolean(a.signedUrl))
                        .map((a) => ({ id: a.id, url: a.signedUrl!, fileName: a.fileName }));
                      return (
                        <div
                          key={p.id}
                          className={cn(
                            'rounded-xl border-2 p-3 transition-all',
                            sent
                              ? 'border-emerald-300 bg-emerald-50/50 dark:border-emerald-800 dark:bg-emerald-950/20'
                              : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
                          )}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <label className="inline-flex items-center gap-2 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={sent}
                                  onChange={() => toggleSinglePostForCluster(p, currentCluster)}
                                  className="h-4 w-4 accent-emerald-600"
                                />
                                <span className="font-black text-xs text-fuchsia-600">
                                  P{idx + 1}
                                </span>
                                <AirlineChip
                                  name={p.airlineName}
                                  code={p.airlineCode}
                                  color={p.airlineColor}
                                />
                                <span className="font-bold text-xs text-slate-900 dark:text-white">
                                  {p.title}
                                </span>
                              </label>
                              {p.scheduledTime && <Badge variant="default">{p.scheduledTime}</Badge>}
                            </div>

                            <div className="flex gap-1.5">
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={async () => {
                                  await navigator.clipboard.writeText(
                                    renderCaptionForCluster(p, currentCluster)
                                  );
                                  toast({ title: `Copied caption for P${idx + 1}`, variant: 'success' });
                                }}
                              >
                                <Copy className="h-3 w-3" /> Copy caption
                              </Button>
                              {imgs.length > 0 && (
                                <Button
                                  size="xs"
                                  variant="outline"
                                  onClick={async () => {
                                    await downloadFlyersAsZip(
                                      `${currentCluster.name}_P${idx + 1}`,
                                      imgs.map((im) => ({ fileName: im.fileName, signedUrl: im.url }))
                                    );
                                    toast({ title: `Downloaded P${idx + 1} flyers`, variant: 'success' });
                                  }}
                                >
                                  <FolderArchive className="h-3 w-3" /> Flyers ({imgs.length})
                                </Button>
                              )}
                            </div>
                          </div>

                          <div className="mt-2 grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                            {imgs.length > 0 && (
                              <div className="sm:col-span-4">
                                <FlyerAlbum images={imgs} compact />
                              </div>
                            )}
                            <p
                              className={cn(
                                'rounded-lg bg-slate-50 p-2 font-mono text-[11px] whitespace-pre-wrap line-clamp-4 dark:bg-slate-800/60',
                                imgs.length > 0 ? 'sm:col-span-8' : 'sm:col-span-12'
                              )}
                            >
                              {renderCaptionForCluster(p, currentCluster)}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-3.5 dark:border-emerald-900/50 dark:bg-emerald-950/25">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-bold">Method:</span>
                    <Select
                      value={deliveryMethod}
                      onChange={(e) => setDeliveryMethod(e.target.value as DeliveryMethod)}
                      className="py-1 text-xs font-semibold"
                    >
                      <option value="EMAIL">Email (BCC)</option>
                      <option value="WHATSAPP">WhatsApp Group</option>
                      <option value="MANUAL">Manual / Both</option>
                    </Select>
                  </div>
                  <Button
                    size="lg"
                    disabled={markingBusy || applicablePostsForCluster.length === 0}
                    onClick={handleMarkAllForCurrentCluster}
                    className="bg-emerald-600 text-white hover:bg-emerald-500 shadow-sm"
                  >
                    {markingBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCheck className="h-4 w-4" />}
                    Mark ALL {applicablePostsForCluster.length} posts sent for {currentCluster.name} &amp; Next
                  </Button>
                </div>
              </>
            )}
          </Card>

          <Card className="xl:col-span-4 p-4 space-y-2.5">
            <h3 className="text-xs font-extrabold uppercase tracking-wide text-slate-500 flex items-center gap-1.5">
              <Layers className="h-3.5 w-3.5 text-fuchsia-600" />
              Your Desk Clusters ({allowedClusters.length})
            </h3>
            <div className="max-h-[540px] overflow-y-auto space-y-1.5 pr-1">
              {allowedClusters.map((c, idx) => {
                const app = allowedTodayPosts.filter((p) => isPostTargetedToCluster(p, c));
                const done = app.filter((p) => isPostSentForCluster(p, c.id)).length;
                const complete = app.length > 0 && done >= app.length;
                return (
                  <button
                    key={c.id}
                    onClick={() => setClusterIdx(idx)}
                    className={cn(
                      'flex w-full items-center justify-between rounded-xl border px-3 py-2 text-left text-xs cursor-pointer',
                      idx === safeClusterIdx
                        ? 'border-fuchsia-500 bg-fuchsia-50/70 ring-1 ring-fuchsia-400/50 dark:bg-fuchsia-950/30'
                        : complete
                          ? 'border-emerald-200 bg-emerald-50/40 dark:border-emerald-900/50'
                          : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
                    )}
                  >
                    <div className="flex items-center gap-2">
                      {c.pool === 'CARGO' ? (
                        <Package className="h-3.5 w-3.5 text-emerald-600" />
                      ) : (
                        <Plane className="h-3.5 w-3.5 text-fuchsia-600" />
                      )}
                      <span className="font-extrabold">{c.name}</span>
                    </div>
                    <Badge variant={complete ? 'emerald' : done > 0 ? 'amber' : 'rose'}>
                      {done}/{app.length}
                    </Badge>
                  </button>
                );
              })}
            </div>
          </Card>
        </div>
      )}

      {/* ==================== TAB 3: SEND BY POST ==================== */}
      {tab === 'by-post' && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          <Card className="xl:col-span-4 p-4 space-y-2.5">
            <h3 className="text-xs font-extrabold uppercase text-slate-500">
              1. Pick a Post ({allowedTodayPosts.length})
            </h3>
            <div className="space-y-1.5 max-h-[480px] overflow-y-auto">
              {allowedTodayPosts.map((p, idx) => {
                const sent = (p.deliveries ?? []).filter((d) => d.status === 'Sent').length;
                const total = (p.deliveries ?? []).length;
                return (
                  <button
                    key={p.id}
                    onClick={() => {
                      setSelectedPostId(p.id);
                      setPostClusterIdx(0);
                    }}
                    className={cn(
                      'flex w-full items-center justify-between rounded-xl border p-2.5 text-left text-xs cursor-pointer',
                      activeByPost?.id === p.id
                        ? 'border-fuchsia-500 bg-fuchsia-50/70 dark:bg-fuchsia-950/30'
                        : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
                    )}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1">
                        <AirlineChip
                          name={p.airlineName}
                          code={p.airlineCode}
                          color={p.airlineColor}
                          compact
                        />
                        <span className="font-extrabold truncate">
                          P{idx + 1}: {p.title}
                        </span>
                      </div>
                      <p className="text-[10px] text-slate-500">
                        {p.createdByName} {p.scheduledTime ? `· ${p.scheduledTime}` : ''}
                      </p>
                    </div>
                    <Badge variant={total > 0 && sent >= total ? 'emerald' : 'amber'}>
                      {sent}/{total}
                    </Badge>
                  </button>
                );
              })}
            </div>
          </Card>

          <Card className="xl:col-span-8 p-5 space-y-4">
            {!activeByPost || !currentByPostCluster ? (
              <p className="py-12 text-center text-xs text-slate-400">
                Create a post first to send by post.
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3 dark:border-slate-800">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="purple">
                        Target {safePostClusterIdx + 1} of {byPostClusters.length}
                      </Badge>
                      <AirlineChip
                        name={activeByPost.airlineName}
                        code={activeByPost.airlineCode}
                        color={activeByPost.airlineColor}
                      />
                    </div>
                    <h2 className="mt-1 text-xl font-black">
                      {currentByPostCluster.name} — {activeByPost.title}
                    </h2>
                    <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">
                      {buildRecipientExclusionSummary(currentByPostCluster, includeDoubtful).summaryLine}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={safePostClusterIdx === 0}
                      onClick={() => setPostClusterIdx((i) => Math.max(0, i - 1))}
                    >
                      <ChevronLeft className="h-4 w-4" /> Prev
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={safePostClusterIdx >= byPostClusters.length - 1}
                      onClick={() =>
                        setPostClusterIdx((i) => Math.min(byPostClusters.length - 1, i + 1))
                      }
                    >
                      Next <ChevronRight className="h-4 w-4" />
                    </Button>
                  </div>
                </div>

                <FlyerAlbum
                  images={activeByPost.assets
                    .filter((a) => Boolean(a.signedUrl))
                    .map((a) => ({ id: a.id, url: a.signedUrl!, fileName: a.fileName }))}
                  compact
                />
                <div className="rounded-xl bg-slate-50 p-3 font-mono text-xs whitespace-pre-wrap dark:bg-slate-950">
                  {renderCaptionForCluster(activeByPost, currentByPostCluster)}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={async () => {
                        await navigator.clipboard.writeText(
                          renderCaptionForCluster(activeByPost, currentByPostCluster)
                        );
                        toast({ title: 'Copied caption', variant: 'success' });
                      }}
                    >
                      <Copy className="h-3.5 w-3.5" /> Copy caption
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => handleCopyBcc(currentByPostCluster)}
                    >
                      <Mail className="h-3.5 w-3.5" /> Copy BCC
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        handleOpenWhatsAppForCluster(currentByPostCluster, [activeByPost])
                      }
                    >
                      <MessageCircle className="h-3.5 w-3.5 text-emerald-600" /> WhatsApp
                    </Button>
                  </div>
                  <Button
                    size="lg"
                    disabled={markingBusy}
                    onClick={handleMarkSingleByPostSent}
                    className="bg-emerald-600 text-white hover:bg-emerald-500"
                  >
                    <Check className="h-4 w-4" /> Mark as Sent &amp; Next (Space)
                  </Button>
                </div>
              </>
            )}
          </Card>
        </div>
      )}

      {/* 2-CLICK "+ NEW AIRLINE" INLINE MODAL */}
      <Modal
        open={newAirlineOpen}
        onClose={() => setNewAirlineOpen(false)}
        title="Add New Airline (Quick)"
        subtitle="Available immediately in Post Studio, Delivery Matrix & Airline Analytics"
        maxWidth="max-w-md"
      >
        <div className="space-y-4">
          <div>
            <label className="text-xs font-bold">Airline Name *</label>
            <Input
              autoFocus
              className="mt-1"
              value={newAirlineName}
              onChange={(e) => setNewAirlineName(e.target.value)}
              placeholder="e.g. Air Arabia / Flydubai / Saudia"
            />
          </div>
          <div>
            <label className="text-xs font-bold">IATA Code (2-3 letters)</label>
            <Input
              className="mt-1 font-mono uppercase"
              maxLength={4}
              value={newAirlineCode}
              onChange={(e) => setNewAirlineCode(e.target.value.toUpperCase())}
              placeholder="e.g. G9 / FZ / SV"
            />
          </div>
          <div>
            <label className="text-xs font-bold">Brand Color</label>
            <div className="mt-1.5 flex flex-wrap gap-2">
              {AIRLINE_SWATCHES.map((col) => (
                <button
                  key={col}
                  type="button"
                  onClick={() => setNewAirlineColor(col)}
                  className={cn(
                    'h-7 w-7 rounded-full border-2 cursor-pointer transition-transform',
                    newAirlineColor === col
                      ? 'border-slate-900 scale-110 dark:border-white'
                      : 'border-transparent'
                  )}
                  style={{ backgroundColor: col }}
                />
              ))}
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button size="sm" variant="ghost" onClick={() => setNewAirlineOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={savingAirline || !newAirlineName.trim()}
              onClick={handleQuickAddAirline}
              className="bg-fuchsia-600 text-white hover:bg-fuchsia-500"
            >
              {savingAirline ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              Save &amp; Select Airline
            </Button>
          </div>
        </div>
      </Modal>

      {/* "DUPLICATE YESTERDAY'S POST" PICKER MODAL */}
      <Modal
        open={dupModalOpen}
        onClose={() => setDupModalOpen(false)}
        title="Duplicate Yesterday's Post"
        subtitle="Pick a recent post to clone directly to today or load into the editor"
        maxWidth="max-w-xl"
      >
        {loadingRecent ? (
          <div className="py-10 text-center text-xs text-slate-400">
            <Loader2 className="inline h-5 w-5 animate-spin mr-2 text-fuchsia-500" />
            Loading recent posts...
          </div>
        ) : recentPosts.length === 0 ? (
          <p className="py-10 text-center text-xs text-slate-400">
            No previous posts found for your desk yet.
          </p>
        ) : (
          <div className="space-y-2 max-h-96 overflow-y-auto">
            {recentPosts.map((rp) => (
              <div
                key={rp.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-800"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <AirlineChip
                      name={rp.airlineName}
                      code={rp.airlineCode}
                      color={rp.airlineColor}
                      compact
                    />
                    <span className="font-bold truncate">{rp.title}</span>
                  </div>
                  <p className="text-[10px] text-slate-500">
                    {formatDate(rp.date)} · {rp.assets.length} flyers · by {rp.createdByName}
                  </p>
                </div>
                <div className="flex gap-1.5 shrink-0">
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      setChannel(rp.channel);
                      if (rp.airlineId) setAirlineId(rp.airlineId);
                      setTitle(rp.title);
                      setCampaign(rp.campaign);
                      setCaption(rp.caption);
                      setScheduledTime(rp.scheduledTime || '10:00');
                      setFlyers(
                        rp.assets
                          .filter((a) => Boolean(a.signedUrl))
                          .map((a) => ({
                            id: `dup-${a.id}`,
                            reusedAsset: a,
                            previewUrl: a.signedUrl!,
                            fileName: a.fileName,
                          }))
                      );
                      setDupModalOpen(false);
                      toast({ title: `Loaded "${rp.title}" into form`, variant: 'info' });
                    }}
                  >
                    Edit First
                  </Button>
                  <Button
                    size="xs"
                    className="bg-fuchsia-600 text-white hover:bg-fuchsia-500"
                    onClick={async () => {
                      if (!userId) return;
                      try {
                        const res = await duplicatePostToToday({
                          source: rp,
                          clusters,
                          userId,
                          actorRole: role,
                          actorDesk: userDesk,
                        });
                        setDupModalOpen(false);
                        onGlobalRefresh();
                        toast({
                          title: `Cloned "${res.batch.title}" to today`,
                          description: `Queued ${res.deliveries.length} cluster deliveries.`,
                          variant: 'success',
                        });
                      } catch (err) {
                        toast({
                          title: 'Duplicate failed',
                          description: err instanceof Error ? err.message : 'Error',
                          variant: 'error',
                        });
                      }
                    }}
                  >
                    1-Click Queue Today
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
}
