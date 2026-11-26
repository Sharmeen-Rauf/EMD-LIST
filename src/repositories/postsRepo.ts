import { supabase } from '@/lib/supabase';
import {
  canRoleDeskPostToChannel,
  isPoolAllowedInChannel,
  type AgentList,
  type ClusterStat,
  type DeliveryMethod,
  type PoolFilter,
  type PostAsset,
  type PostBatch,
  type PostChannel,
  type PostDelivery,
  type PostStatus,
  type UserDesk,
  type UserRole,
} from '@/types/crm';
import { getTodayISO } from '@/utils/date';
import { buildRecipientExclusionSummary } from '@/utils/zipUtils';

const BUCKET_NAME = 'post-assets';
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_FILE_BYTES = 10 * 1024 * 1024;

export async function attachSignedUrls(assets: PostAsset[]): Promise<PostAsset[]> {
  if (assets.length === 0) return [];
  const paths = assets.map((a) => a.storagePath).filter(Boolean);
  if (paths.length === 0) return assets;

  const { data, error } = await supabase.storage
    .from(BUCKET_NAME)
    .createSignedUrls(paths, 3600);

  if (error || !data) return assets;
  const byPath = new Map<string, string>();
  for (const item of data) {
    if (item.path && item.signedUrl) byPath.set(item.path, item.signedUrl);
  }
  return assets.map((a) => ({ ...a, signedUrl: byPath.get(a.storagePath) ?? a.signedUrl }));
}

export async function uploadPostFlyers(
  batchId: string,
  files: File[],
  startSortOrder = 0
): Promise<PostAsset[]> {
  if (files.length === 0) return [];
  const insertedMeta: Array<Record<string, unknown>> = [];

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (!ALLOWED_MIME.has(file.type)) {
      throw new Error(`Unsupported file type "${file.name}". Allowed: JPG, PNG, WebP.`);
    }
    if (file.size > MAX_FILE_BYTES) {
      throw new Error(`File "${file.name}" exceeds 10 MB limit.`);
    }
    const cleanName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const storagePath = `${batchId}/${Date.now()}-${i}-${cleanName}`;

    const { error: upErr } = await supabase.storage
      .from(BUCKET_NAME)
      .upload(storagePath, file, { contentType: file.type, upsert: false });

    if (upErr) throw new Error(`Upload failed (${file.name}): ${upErr.message}`);

    insertedMeta.push({
      batch_id: batchId,
      storage_path: storagePath,
      file_name: file.name,
      mime_type: file.type,
      size_bytes: file.size,
      sort_order: startSortOrder + i,
    });
  }

  const { data, error } = await supabase
    .from('post_assets')
    .insert(insertedMeta)
    .select('*')
    .order('sort_order', { ascending: true });

  if (error) throw new Error(error.message);

  const mapped: PostAsset[] = (data ?? []).map((r: Record<string, unknown>) => ({
    id: String(r.id),
    batchId: String(r.batch_id),
    storagePath: String(r.storage_path),
    fileName: String(r.file_name),
    mimeType: String(r.mime_type ?? 'image/jpeg'),
    sizeBytes: Number(r.size_bytes ?? 0),
    sortOrder: Number(r.sort_order ?? 0),
    createdAt: String(r.created_at ?? ''),
  }));

  return attachSignedUrls(mapped);
}

/**
 * Pure builder for channel- and desk-isolated batch delivery rows (enforces PASSENGER->PAX, CARGO->CGO,
 * and ensures a desk-locked operator like Qurban or Subhan cannot target the other desk's clusters).
 */
export function buildBatchDeliveryRows(params: {
  batchId: string;
  channel: PostChannel;
  clusters: ClusterStat[];
  status?: PostStatus;
  deliveryMethod?: DeliveryMethod;
  includeDoubtful?: boolean;
  userId?: string | null;
  actorRole?: UserRole | null;
  actorDesk?: UserDesk | null;
}) {
  const {
    batchId,
    channel,
    clusters,
    status = 'Pending',
    deliveryMethod = 'MANUAL',
    includeDoubtful = false,
    userId = null,
    actorRole,
    actorDesk,
  } = params;

  if (actorRole && !canRoleDeskPostToChannel(actorRole, actorDesk, channel)) {
    throw new Error(
      `Desk violation: ${actorDesk ?? actorRole} operator cannot create or send ${channel} posts.`
    );
  }

  const nowIso = status === 'Sent' ? new Date().toISOString() : null;
  const rows = [];
  for (const c of clusters) {
    if (!isPoolAllowedInChannel(c.pool, channel)) {
      throw new Error(
        `Channel violation: ${c.name} (${c.pool} pool) cannot receive a ${channel} post.`
      );
    }
    const excl = buildRecipientExclusionSummary(c, includeDoubtful);
    rows.push({
      batch_id: batchId,
      cluster_id: c.id,
      pool: c.pool,
      status,
      delivery_method: deliveryMethod,
      recipients_count: excl.deliverableCount,
      excluded_dead: excl.excludedDead,
      excluded_doubtful: excl.excludedDoubtful,
      sent_at: nowIso,
      sent_by: status === 'Sent' ? userId : null,
    });
  }
  return rows;
}

/**
 * Multi-Post Studio: Creates one post with airline, campaign tag, scheduledTime & optional subset
 * of target clusters, uploads flyers to Supabase Storage ('post-assets'), and auto-creates Pending
 * delivery rows ONLY for target clusters of that post's channel (enforcing desk & pool isolation).
 */
export async function createPostStudioBatch(params: {
  channel: PostChannel;
  airlineId: string | null;
  airlineName?: string;
  airlineCode?: string;
  airlineColor?: string;
  airlineLogoUrl?: string;
  campaign?: string;
  title: string;
  caption: string;
  scheduledTime?: string;
  sortOrder?: number;
  clusters: ClusterStat[];
  targetClusterIds?: string[];
  newFiles: File[];
  reusedAssets?: PostAsset[];
  includeDoubtful?: boolean;
  userId: string;
  actorRole?: UserRole | null;
  actorDesk?: UserDesk | null;
  dateISO?: string;
}): Promise<{ batch: PostBatch; deliveries: PostDelivery[] }> {
  const {
    channel,
    airlineId,
    airlineName = channel === 'CARGO' ? 'Cargo' : 'Batik Air',
    airlineCode = channel === 'CARGO' ? 'CG' : 'OD',
    airlineColor = '#c026d3',
    airlineLogoUrl = '',
    campaign = '',
    title,
    caption,
    scheduledTime = '',
    sortOrder = 0,
    clusters,
    targetClusterIds,
    newFiles,
    reusedAssets = [],
    includeDoubtful = false,
    userId,
    actorRole,
    actorDesk,
    dateISO = getTodayISO(),
  } = params;

  if (actorRole && !canRoleDeskPostToChannel(actorRole, actorDesk, channel)) {
    throw new Error(
      `Desk violation: ${actorDesk ?? actorRole} desk operator cannot create ${channel} channel posts.`
    );
  }

  for (const c of clusters) {
    if (!isPoolAllowedInChannel(c.pool, channel)) {
      throw new Error(
        `Channel violation: ${c.name} (${c.pool} pool) cannot receive a ${channel} post.`
      );
    }
  }

  const allowedSet = targetClusterIds ? new Set(targetClusterIds) : null;
  const targetClusters = clusters.filter(
    (c) => isPoolAllowedInChannel(c.pool, channel) && (!allowedSet || allowedSet.has(c.id))
  );

  const insertPayload: Record<string, unknown> = {
    post_date: dateISO,
    channel,
    title: title.trim() || campaign.trim() || `${airlineName} Post`,
    body: caption,
    caption,
    campaign: campaign.trim(),
    scheduled_time: scheduledTime.trim(),
    sort_order: sortOrder,
    is_cancelled: false,
    created_by: userId,
  };
  if (airlineId && !airlineId.startsWith('fallback-')) {
    insertPayload.airline_id = airlineId;
  }

  const { data: batchRow, error: bErr } = await supabase
    .from('post_batches')
    .insert(insertPayload)
    .select('*')
    .single();

  if (bErr) throw new Error(bErr.message);

  const allAssets: PostAsset[] = [];
  if (reusedAssets.length > 0) {
    const { data: copied, error: copyErr } = await supabase
      .from('post_assets')
      .insert(
        reusedAssets.map((a, idx) => ({
          batch_id: batchRow.id,
          storage_path: a.storagePath,
          file_name: a.fileName,
          mime_type: a.mimeType,
          size_bytes: a.sizeBytes,
          sort_order: idx,
        }))
      )
      .select('*')
      .order('sort_order', { ascending: true });
    if (copyErr) throw new Error(copyErr.message);
    const mappedCopied: PostAsset[] = (copied ?? []).map((r: Record<string, unknown>) => ({
      id: String(r.id),
      batchId: String(r.batch_id),
      storagePath: String(r.storage_path),
      fileName: String(r.file_name),
      mimeType: String(r.mime_type ?? 'image/jpeg'),
      sizeBytes: Number(r.size_bytes ?? 0),
      sortOrder: Number(r.sort_order ?? 0),
      createdAt: String(r.created_at ?? ''),
    }));
    allAssets.push(...(await attachSignedUrls(mappedCopied)));
  }

  if (newFiles.length > 0) {
    const uploaded = await uploadPostFlyers(batchRow.id, newFiles, allAssets.length);
    allAssets.push(...uploaded);
  }

  const deliveryPayloads = buildBatchDeliveryRows({
    batchId: batchRow.id,
    channel,
    clusters: targetClusters,
    status: 'Pending',
    deliveryMethod: 'MANUAL',
    includeDoubtful,
    userId,
    actorRole,
    actorDesk,
  });

  let deliveries: PostDelivery[] = [];
  if (deliveryPayloads.length > 0) {
    const { data: delRows, error: dErr } = await supabase
      .from('post_deliveries')
      .upsert(deliveryPayloads, { onConflict: 'batch_id,cluster_id' })
      .select('*');
    if (dErr) throw new Error(dErr.message);

    const clNameById = new Map(targetClusters.map((c) => [c.id, c.name]));
    deliveries = (delRows ?? []).map((r: Record<string, unknown>) => ({
      id: String(r.id),
      batchId: String(r.batch_id),
      date: dateISO,
      channel,
      clusterId: String(r.cluster_id),
      clusterName: clNameById.get(String(r.cluster_id)) ?? 'Cluster',
      pool: r.pool === 'CARGO' ? 'CARGO' : 'PASSENGER',
      text: caption,
      status: (r.status as PostStatus) ?? 'Pending',
      deliveryMethod: (r.delivery_method as DeliveryMethod) ?? 'MANUAL',
      recipientsCount: Number(r.recipients_count ?? 0),
      excludedDead: Number(r.excluded_dead ?? 0),
      excludedDoubtful: Number(r.excluded_doubtful ?? 0),
      sentAt: r.sent_at ? String(r.sent_at) : null,
      sentBy: null,
    }));
  }

  const batch: PostBatch = {
    id: String(batchRow.id),
    date: dateISO,
    channel,
    airlineId: batchRow.airline_id ? String(batchRow.airline_id) : airlineId,
    airlineName,
    airlineCode,
    airlineColor,
    airlineLogoUrl,
    campaign: String(batchRow.campaign ?? campaign),
    title: String(batchRow.title ?? ''),
    caption,
    text: caption,
    sortOrder: Number(batchRow.sort_order ?? sortOrder),
    scheduledTime: String(batchRow.scheduled_time ?? scheduledTime),
    isCancelled: false,
    createdBy: userId,
    ownerDesk: actorDesk ?? channel,
    createdAt: String(batchRow.created_at),
    assets: allAssets,
    deliveries,
    sentCount: 0,
    sendingCount: 0,
    pendingCount: deliveries.length,
    totalClusters: deliveries.length,
  };

  return { batch, deliveries };
}

export async function cancelPostBatch(batchId: string, userId: string): Promise<void> {
  const { error } = await supabase
    .from('post_batches')
    .update({
      is_cancelled: true,
      cancelled_at: new Date().toISOString(),
      cancelled_by: userId,
    })
    .eq('id', batchId);
  if (error) throw new Error(error.message);
}

export async function restorePostBatch(batchId: string): Promise<void> {
  const { error } = await supabase
    .from('post_batches')
    .update({ is_cancelled: false, cancelled_at: null, cancelled_by: null })
    .eq('id', batchId);
  if (error) throw new Error(error.message);
}

export async function reorderPostBatches(orderedBatchIds: string[]): Promise<void> {
  await Promise.all(
    orderedBatchIds.map((id, idx) =>
      supabase.from('post_batches').update({ sort_order: idx + 1 }).eq('id', id)
    )
  );
}

/**
 * 1-click "Duplicate to today": copies airline, campaign, title, caption, channel,
 * scheduled time, and flyer assets into a fresh post batch for today with Pending deliveries.
 */
export async function duplicatePostToToday(params: {
  source: PostBatch;
  clusters: ClusterStat[];
  userId: string;
  actorRole?: UserRole | null;
  actorDesk?: UserDesk | null;
  sortOrder?: number;
}): Promise<{ batch: PostBatch; deliveries: PostDelivery[] }> {
  const channelClusters = params.clusters.filter((c) =>
    isPoolAllowedInChannel(c.pool, params.source.channel)
  );
  return createPostStudioBatch({
    channel: params.source.channel,
    airlineId: params.source.airlineId,
    airlineName: params.source.airlineName,
    airlineCode: params.source.airlineCode,
    airlineColor: params.source.airlineColor,
    airlineLogoUrl: params.source.airlineLogoUrl,
    campaign: params.source.campaign,
    title: params.source.title,
    caption: params.source.caption,
    scheduledTime: params.source.scheduledTime,
    sortOrder: params.sortOrder ?? params.source.sortOrder,
    clusters: channelClusters,
    newFiles: [],
    reusedAssets: params.source.assets,
    userId: params.userId,
    actorRole: params.actorRole,
    actorDesk: params.actorDesk,
    dateISO: getTodayISO(),
  });
}

export async function updateDeliveryStatus(params: {
  deliveryId: string;
  status: PostStatus;
  deliveryMethod?: DeliveryMethod;
  userId?: string;
}): Promise<void> {
  const payload: Record<string, unknown> = { status: params.status };
  if (params.deliveryMethod) payload.delivery_method = params.deliveryMethod;
  if (params.status === 'Sent') {
    payload.sent_at = new Date().toISOString();
    if (params.userId) payload.sent_by = params.userId;
  } else if (params.status === 'Pending') {
    payload.sent_at = null;
    payload.sent_by = null;
  }

  const { error } = await supabase
    .from('post_deliveries')
    .update(payload)
    .eq('id', params.deliveryId);
  if (error) throw new Error(error.message);
}

export async function markAllPostsSentForCluster(params: {
  cluster: ClusterStat;
  posts: PostBatch[];
  userId: string;
  deliveryMethod?: DeliveryMethod;
  includeDoubtful?: boolean;
  actorRole?: UserRole | null;
  actorDesk?: UserDesk | null;
}): Promise<{ deliveryIds: string[]; count: number }> {
  const {
    cluster,
    posts,
    userId,
    deliveryMethod = 'MANUAL',
    includeDoubtful = false,
    actorRole,
    actorDesk,
  } = params;

  if (actorRole && !canRoleDeskPostToChannel(actorRole, actorDesk, cluster.pool)) {
    throw new Error(
      `Desk violation: ${actorDesk ?? actorRole} desk operator cannot send posts to ${cluster.name} (${cluster.pool}).`
    );
  }

  const applicable = posts.filter((p) => {
    if (p.isCancelled || !isPoolAllowedInChannel(cluster.pool, p.channel)) return false;
    // Respect targeted cluster subsets if deliveries already exist on the post
    if (p.deliveries && p.deliveries.length > 0) {
      return p.deliveries.some((d) => d.clusterId === cluster.id);
    }
    return true;
  });
  if (applicable.length === 0) return { deliveryIds: [], count: 0 };

  const excl = buildRecipientExclusionSummary(cluster, includeDoubtful);
  const nowIso = new Date().toISOString();
  const rows = applicable.map((p) => ({
    batch_id: p.id,
    cluster_id: cluster.id,
    pool: cluster.pool,
    status: 'Sent',
    delivery_method: deliveryMethod,
    recipients_count: excl.deliverableCount,
    excluded_dead: excl.excludedDead,
    excluded_doubtful: excl.excludedDoubtful,
    sent_at: nowIso,
    sent_by: userId,
  }));

  const { data, error } = await supabase
    .from('post_deliveries')
    .upsert(rows, { onConflict: 'batch_id,cluster_id' })
    .select('id');

  if (error) throw new Error(error.message);
  const ids = (data ?? []).map((r: { id: string }) => r.id);
  return { deliveryIds: ids, count: ids.length };
}

export async function bulkMarkMatrixCellsSent(params: {
  pairs: Array<{ post: PostBatch; cluster: ClusterStat }>;
  userId: string;
  deliveryMethod?: DeliveryMethod;
  includeDoubtful?: boolean;
  actorRole?: UserRole | null;
  actorDesk?: UserDesk | null;
}): Promise<{ deliveryIds: string[]; count: number }> {
  const {
    pairs,
    userId,
    deliveryMethod = 'MANUAL',
    includeDoubtful = false,
    actorRole,
    actorDesk,
  } = params;
  const validRows = [];
  const nowIso = new Date().toISOString();

  for (const { post, cluster } of pairs) {
    if (post.isCancelled) continue;
    if (!isPoolAllowedInChannel(cluster.pool, post.channel)) continue;
    if (actorRole && !canRoleDeskPostToChannel(actorRole, actorDesk, post.channel)) {
      throw new Error(
        `Desk violation: ${actorDesk ?? actorRole} desk operator cannot send ${post.channel} posts.`
      );
    }
    const excl = buildRecipientExclusionSummary(cluster, includeDoubtful);
    validRows.push({
      batch_id: post.id,
      cluster_id: cluster.id,
      pool: cluster.pool,
      status: 'Sent',
      delivery_method: deliveryMethod,
      recipients_count: excl.deliverableCount,
      excluded_dead: excl.excludedDead,
      excluded_doubtful: excl.excludedDoubtful,
      sent_at: nowIso,
      sent_by: userId,
    });
  }

  if (validRows.length === 0) return { deliveryIds: [], count: 0 };

  const { data, error } = await supabase
    .from('post_deliveries')
    .upsert(validRows, { onConflict: 'batch_id,cluster_id' })
    .select('id');

  if (error) throw new Error(error.message);
  const ids = (data ?? []).map((r: { id: string }) => r.id);
  return { deliveryIds: ids, count: ids.length };
}

export async function markClusterDeliveriesSent(params: {
  channel: PostChannel;
  title: string;
  body: string;
  clusters: ClusterStat[];
  userId: string;
  deliveryMethod?: DeliveryMethod;
  includeDoubtful?: boolean;
  dateISO?: string;
  existingBatchId?: string;
}): Promise<{ batchId: string; deliveryIds: string[] }> {
  const {
    channel,
    title,
    body,
    clusters,
    userId,
    deliveryMethod = 'MANUAL',
    includeDoubtful = false,
    dateISO = getTodayISO(),
    existingBatchId,
  } = params;

  for (const c of clusters) {
    if (!isPoolAllowedInChannel(c.pool, channel)) {
      throw new Error(
        `Channel violation: ${c.name} (${c.pool} pool) cannot receive a ${channel} post.`
      );
    }
  }

  let batchId = existingBatchId;
  if (!batchId) {
    const { data: batch, error: bErr } = await supabase
      .from('post_batches')
      .insert({
        post_date: dateISO,
        channel,
        title,
        body,
        caption: body,
        is_cancelled: false,
        created_by: userId,
      })
      .select('id')
      .single();
    if (bErr) throw new Error(bErr.message);
    batchId = batch.id;
  }

  const rows = buildBatchDeliveryRows({
    batchId: batchId!,
    channel,
    clusters,
    status: 'Sent',
    deliveryMethod,
    includeDoubtful,
    userId,
  });

  const { data: delRows, error: dErr } = await supabase
    .from('post_deliveries')
    .upsert(rows, { onConflict: 'batch_id,cluster_id' })
    .select('id');

  if (dErr) throw new Error(dErr.message);
  return {
    batchId: batchId!,
    deliveryIds: (delRows ?? []).map((d: { id: string }) => d.id),
  };
}

export async function undoDeliveriesSent(deliveryIds: string[]): Promise<void> {
  if (deliveryIds.length === 0) return;
  const { error } = await supabase
    .from('post_deliveries')
    .update({ status: 'Pending', sent_at: null, sent_by: null })
    .in('id', deliveryIds);
  if (error) throw new Error(error.message);
}

async function hydrateBatchRow(row: Record<string, unknown>): Promise<PostBatch> {
  const ch: PostChannel = row.channel === 'CARGO' ? 'CARGO' : 'PASSENGER';
  const prof = row.profiles as { full_name?: string; desk?: string } | null;
  const air = row.airlines as {
    id?: string;
    name?: string;
    code?: string;
    brand_color?: string;
    logo_url?: string;
  } | null;
  const caption = String(row.caption || row.body || '');

  const rawAssets = ((row.post_assets as Array<Record<string, unknown>>) ?? [])
    .map((a) => ({
      id: String(a.id),
      batchId: String(a.batch_id),
      storagePath: String(a.storage_path),
      fileName: String(a.file_name),
      mimeType: String(a.mime_type ?? 'image/jpeg'),
      sizeBytes: Number(a.size_bytes ?? 0),
      sortOrder: Number(a.sort_order ?? 0),
      createdAt: String(a.created_at ?? ''),
    }))
    .sort((a, b) => a.sortOrder - b.sortOrder);

  const assets = await attachSignedUrls(rawAssets);

  const deliveries: PostDelivery[] = (
    (row.post_deliveries as Array<Record<string, unknown>>) ?? []
  ).map((d) => {
    const cl = d.clusters as { name?: string } | null;
    const dProf = d.profiles as { full_name?: string } | null;
    return {
      id: String(d.id),
      batchId: String(row.id),
      date: String(row.post_date ?? ''),
      channel: ch,
      clusterId: String(d.cluster_id),
      clusterName: cl?.name ?? 'Cluster',
      pool: d.pool === 'CARGO' ? 'CARGO' : 'PASSENGER',
      text: caption,
      status: (d.status as PostStatus) ?? 'Pending',
      deliveryMethod: (d.delivery_method as DeliveryMethod) ?? 'MANUAL',
      recipientsCount: Number(d.recipients_count ?? 0),
      excludedDead: Number(d.excluded_dead ?? 0),
      excludedDoubtful: Number(d.excluded_doubtful ?? 0),
      sentAt: d.sent_at ? String(d.sent_at) : null,
      sentBy: dProf?.full_name ?? null,
    };
  });

  const sentCount = deliveries.filter((d) => d.status === 'Sent').length;
  const sendingCount = deliveries.filter((d) => d.status === 'Sending').length;
  const pendingCount = deliveries.filter((d) => d.status === 'Pending').length;
  const rawDesk = prof?.desk;
  const ownerDesk: UserDesk | null =
    rawDesk === 'PASSENGER' || rawDesk === 'CARGO' || rawDesk === 'BOTH' ? rawDesk : ch;

  return {
    id: String(row.id),
    date: String(row.post_date ?? ''),
    channel: ch,
    airlineId: air?.id ? String(air.id) : row.airline_id ? String(row.airline_id) : null,
    airlineName: air?.name ?? (ch === 'CARGO' ? 'Emirates SkyCargo' : 'Batik Air'),
    airlineCode: air?.code ?? (ch === 'CARGO' ? 'EK' : 'OD'),
    airlineColor: air?.brand_color ?? (ch === 'CARGO' ? '#dc2626' : '#c026d3'),
    airlineLogoUrl: air?.logo_url ?? '',
    campaign: String(row.campaign ?? ''),
    title: String(row.title ?? ''),
    caption,
    text: caption,
    sortOrder: Number(row.sort_order ?? 0),
    scheduledTime: String(row.scheduled_time ?? ''),
    isCancelled: Boolean(row.is_cancelled ?? false),
    cancelledAt: row.cancelled_at ? String(row.cancelled_at) : null,
    createdBy: row.created_by ? String(row.created_by) : null,
    createdByName: prof?.full_name ?? 'Desk Staff',
    ownerDesk,
    createdAt: String(row.created_at ?? ''),
    assets,
    deliveries,
    sentCount,
    sendingCount,
    pendingCount,
    totalClusters: deliveries.length,
  };
}

const BATCH_SELECT_FULL =
  '*, airlines(id, name, code, brand_color, logo_url), profiles!post_batches_created_by_fkey(full_name, desk), post_assets(*), post_deliveries(id, cluster_id, pool, status, delivery_method, recipients_count, excluded_dead, excluded_doubtful, sent_at, clusters(name), profiles(full_name))';

const BATCH_SELECT_FALLBACK =
  '*, profiles(full_name), post_assets(*), post_deliveries(id, cluster_id, pool, status, delivery_method, recipients_count, excluded_dead, excluded_doubtful, sent_at, clusters(name), profiles(full_name))';

export async function fetchTodayPostsList(
  dateISO: string = getTodayISO(),
  includeCancelled = false
): Promise<PostBatch[]> {
  let query = supabase
    .from('post_batches')
    .select(BATCH_SELECT_FULL)
    .eq('post_date', dateISO)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true });

  if (!includeCancelled) query = query.eq('is_cancelled', false);

  let { data, error } = await query;
  if (error) {
    let fb = supabase
      .from('post_batches')
      .select(BATCH_SELECT_FALLBACK)
      .eq('post_date', dateISO)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true });
    if (!includeCancelled) fb = fb.eq('is_cancelled', false);
    const fbRes = await fb;
    if (fbRes.error) return [];
    data = fbRes.data;
  }

  return Promise.all(
    ((data ?? []) as Array<Record<string, unknown>>).map((row) => hydrateBatchRow(row))
  );
}

/**
 * Fetches recent posts from yesterday (or previous active day) for the 1-click
 * "Duplicate yesterday's post" button right inside the Post Studio form.
 */
export async function fetchRecentPostsForDuplicate(
  channelFilter?: PostChannel
): Promise<PostBatch[]> {
  const today = getTodayISO();
  let query = supabase
    .from('post_batches')
    .select(BATCH_SELECT_FULL)
    .lt('post_date', today)
    .eq('is_cancelled', false)
    .order('post_date', { ascending: false })
    .order('sort_order', { ascending: true })
    .limit(12);

  if (channelFilter) query = query.eq('channel', channelFilter);

  const { data, error } = await query;
  if (error || !data) return [];
  return Promise.all(
    (data as Array<Record<string, unknown>>).map((row) => hydrateBatchRow(row))
  );
}

export async function fetchTodayPostsPreview(): Promise<{
  PASSENGER: PostBatch | null;
  CARGO: PostBatch | null;
}> {
  const list = await fetchTodayPostsList(getTodayISO(), false);
  const rev = list.slice().reverse();
  return {
    PASSENGER: rev.find((p) => p.channel === 'PASSENGER') ?? null,
    CARGO: rev.find((p) => p.channel === 'CARGO') ?? null,
  };
}

export async function fetchPostFeedBatches(params: {
  channelFilter: 'ALL' | PostChannel;
  airlineId?: string;
  clusterId?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  limit?: number;
}): Promise<PostBatch[]> {
  let query = supabase
    .from('post_batches')
    .select(BATCH_SELECT_FULL)
    .order('post_date', { ascending: false })
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true })
    .limit(params.limit ?? 120);

  if (params.channelFilter !== 'ALL') query = query.eq('channel', params.channelFilter);
  if (params.airlineId && params.airlineId !== 'ALL') query = query.eq('airline_id', params.airlineId);
  if (params.dateFrom) query = query.gte('post_date', params.dateFrom);
  if (params.dateTo) query = query.lte('post_date', params.dateTo);

  let { data, error } = await query;
  if (error) {
    let fb = supabase
      .from('post_batches')
      .select(BATCH_SELECT_FALLBACK)
      .order('post_date', { ascending: false })
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true })
      .limit(params.limit ?? 120);
    if (params.channelFilter !== 'ALL') fb = fb.eq('channel', params.channelFilter);
    if (params.dateFrom) fb = fb.gte('post_date', params.dateFrom);
    if (params.dateTo) fb = fb.lte('post_date', params.dateTo);
    const fbRes = await fb;
    if (fbRes.error) throw new Error(fbRes.error.message);
    data = fbRes.data;
  }

  let hydrated = await Promise.all(
    ((data ?? []) as Array<Record<string, unknown>>).map((row) => hydrateBatchRow(row))
  );

  if (params.clusterId && params.clusterId !== 'All') {
    hydrated = hydrated.filter((b) =>
      (b.deliveries ?? []).some((d) => d.clusterId === params.clusterId)
    );
  }

  if (params.search?.trim()) {
    const q = params.search.trim().toLowerCase();
    hydrated = hydrated.filter(
      (b) =>
        b.caption.toLowerCase().includes(q) ||
        b.title.toLowerCase().includes(q) ||
        b.campaign.toLowerCase().includes(q) ||
        b.airlineName.toLowerCase().includes(q) ||
        (b.createdByName ?? '').toLowerCase().includes(q) ||
        (b.deliveries ?? []).some((d) => d.clusterName.toLowerCase().includes(q))
    );
  }

  return hydrated;
}

export interface PostHistoryQuery {
  poolFilter: PoolFilter;
  channelFilter: 'ALL' | PostChannel;
  clusterId?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  page: number;
  pageSize: number;
}

export async function listPostHistoryPage(
  params: PostHistoryQuery
): Promise<{ rows: PostDelivery[]; totalCount: number }> {
  const from = params.page * params.pageSize;
  const to = from + params.pageSize - 1;

  let query = supabase
    .from('post_deliveries')
    .select(
      'id, batch_id, cluster_id, pool, status, delivery_method, recipients_count, excluded_dead, excluded_doubtful, sent_at, clusters(name), post_batches!inner(post_date, channel, body, caption, is_cancelled), profiles(full_name)',
      { count: 'exact' }
    );

  if (params.poolFilter !== 'ALL') query = query.eq('pool', params.poolFilter);
  if (params.channelFilter !== 'ALL') {
    query = query.eq('post_batches.channel', params.channelFilter);
  }
  if (params.clusterId && params.clusterId !== 'All') {
    query = query.eq('cluster_id', params.clusterId);
  }
  if (params.dateFrom) query = query.gte('post_batches.post_date', params.dateFrom);
  if (params.dateTo) query = query.lte('post_batches.post_date', params.dateTo);

  query = query.order('sent_at', { ascending: false, nullsFirst: false }).range(from, to);

  const { data, count, error } = await query;
  if (error) throw new Error(error.message);

  let rows: PostDelivery[] = (data ?? []).map((r: Record<string, unknown>) => {
    const cl = r.clusters as { name?: string } | null;
    const batch = r.post_batches as {
      post_date?: string;
      channel?: string;
      body?: string;
      caption?: string;
    } | null;
    const prof = r.profiles as { full_name?: string } | null;
    return {
      id: String(r.id),
      batchId: String(r.batch_id),
      date: batch?.post_date ?? '',
      channel: batch?.channel === 'CARGO' ? 'CARGO' : 'PASSENGER',
      clusterId: String(r.cluster_id),
      clusterName: cl?.name ?? 'Cluster',
      pool: r.pool === 'CARGO' ? 'CARGO' : 'PASSENGER',
      text: batch?.caption || batch?.body || '',
      status: (r.status as PostStatus) ?? 'Pending',
      deliveryMethod: (r.delivery_method as DeliveryMethod) ?? 'MANUAL',
      recipientsCount: Number(r.recipients_count ?? 0),
      excludedDead: Number(r.excluded_dead ?? 0),
      excludedDoubtful: Number(r.excluded_doubtful ?? 0),
      sentAt: r.sent_at ? String(r.sent_at) : null,
      sentBy: prof?.full_name ?? null,
    };
  });

  if (params.search?.trim()) {
    const q = params.search.trim().toLowerCase();
    rows = rows.filter(
      (r) =>
        r.clusterName.toLowerCase().includes(q) ||
        r.text.toLowerCase().includes(q) ||
        (r.sentBy ?? '').toLowerCase().includes(q)
    );
  }

  return { rows, totalCount: count ?? rows.length };
}

export async function submitDailyEmdUpdate(params: {
  list: AgentList;
  userId: string;
  emdsChecked: number;
  emdsChanged: number;
  note: string;
}): Promise<void> {
  const { error } = await supabase.from('daily_updates').insert({
    update_date: getTodayISO(),
    list: params.list,
    updated_by: params.userId,
    emds_checked: params.emdsChecked,
    emds_changed: params.emdsChanged,
    note: params.note.trim(),
  });
  if (error) throw new Error(error.message);
}
