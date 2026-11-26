import JSZip from 'jszip';
import type { ClusterStat } from '@/types/crm';

export interface FlyerDownloadItem {
  fileName: string;
  signedUrl?: string;
  file?: File;
}

/**
 * Bundles flyer images (from Supabase Storage signed URLs or local File objects) into a single ZIP
 * and triggers a clean browser download for staff to drop into WhatsApp / Email.
 */
export async function downloadFlyersAsZip(
  zipBaseName: string,
  flyers: FlyerDownloadItem[]
): Promise<number> {
  if (flyers.length === 0) return 0;
  const zip = new JSZip();
  let added = 0;

  for (let i = 0; i < flyers.length; i++) {
    const f = flyers[i];
    const safeName = `${String(i + 1).padStart(2, '0')}_${f.fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    if (f.file) {
      zip.file(safeName, f.file);
      added++;
    } else if (f.signedUrl) {
      const resp = await fetch(f.signedUrl);
      if (resp.ok) {
        const blob = await resp.blob();
        zip.file(safeName, blob);
        added++;
      }
    }
  }

  if (added === 0) throw new Error('No flyer images could be downloaded.');

  const content = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(content);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${zipBaseName.replace(/[^a-zA-Z0-9_-]/g, '_')}_Flyers.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return added;
}

/**
 * Bundles ALL of today's applicable posts' flyers + captions for a single cluster into one ZIP:
 *   /01_<PostTitle>/caption.txt
 *   /01_<PostTitle>/01_flyer.jpg ...
 *   /ALL_CAPTIONS.txt
 */
export async function downloadClusterAllPostsZip(params: {
  clusterName: string;
  dateLabel: string;
  posts: Array<{
    index: number;
    title: string;
    scheduledTime?: string;
    renderedCaption: string;
    flyers: FlyerDownloadItem[];
  }>;
}): Promise<{ postCount: number; imageCount: number }> {
  const zip = new JSZip();
  const combinedCaptions: string[] = [];
  let imageCount = 0;

  for (const p of params.posts) {
    const folderSlug = `${String(p.index).padStart(2, '0')}_${(p.title || 'Post').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32)}`;
    const folder = zip.folder(folderSlug);
    const header = `=== P${p.index}: ${p.title}${p.scheduledTime ? ` (${p.scheduledTime})` : ''} ===`;
    combinedCaptions.push(`${header}\n${p.renderedCaption}\n`);
    folder?.file('caption.txt', `${header}\n\n${p.renderedCaption}\n`);

    for (let i = 0; i < p.flyers.length; i++) {
      const f = p.flyers[i];
      const safeName = `${String(i + 1).padStart(2, '0')}_${f.fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      if (f.file) {
        folder?.file(safeName, f.file);
        imageCount++;
      } else if (f.signedUrl) {
        const resp = await fetch(f.signedUrl);
        if (resp.ok) {
          const blob = await resp.blob();
          folder?.file(safeName, blob);
          imageCount++;
        }
      }
    }
  }

  zip.file(
    'ALL_CAPTIONS.txt',
    `AeroDesk Daily Posts for ${params.clusterName} (${params.dateLabel})\n\n${combinedCaptions.join('\n----------------------------------------\n\n')}`
  );

  const content = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(content);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${params.clusterName}_${params.dateLabel.replace(/[^a-zA-Z0-9-]/g, '')}_AllPosts.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return { postCount: params.posts.length, imageCount };
}

/**
 * Builds the transparent pre-send exclusion summary line required by Post Studio:
 * e.g. "165 recipients in PAX-07 (2 Doubtful and 3 Dead removed)"
 * Note: Dead & No Email recipients are ALWAYS excluded regardless of toggle!
 */
export function buildRecipientExclusionSummary(
  cluster: Pick<ClusterStat, 'name' | 'emailCount' | 'doubtfulCount' | 'deadCount'>,
  includeDoubtful: boolean
): {
  deliverableCount: number;
  excludedDead: number;
  excludedDoubtful: number;
  summaryLine: string;
} {
  const excludedDead = Math.max(0, cluster.deadCount || 0);
  const excludedDoubtful = includeDoubtful ? 0 : Math.max(0, cluster.doubtfulCount || 0);
  const deliverableCount =
    Math.max(0, cluster.emailCount || 0) + (includeDoubtful ? Math.max(0, cluster.doubtfulCount || 0) : 0);

  const removedParts: string[] = [];
  if (excludedDoubtful > 0) removedParts.push(`${excludedDoubtful} Doubtful`);
  if (excludedDead > 0) removedParts.push(`${excludedDead} Dead`);

  const suffix =
    removedParts.length > 0
      ? ` (${removedParts.join(' and ')} removed)`
      : includeDoubtful
        ? ' (0 Dead removed; Doubtful included)'
        : ' (0 Doubtful and 0 Dead removed)';

  return {
    deliverableCount,
    excludedDead,
    excludedDoubtful,
    summaryLine: `${deliverableCount} recipients in ${cluster.name}${suffix}`,
  };
}
