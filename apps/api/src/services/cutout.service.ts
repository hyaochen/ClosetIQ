// ---- P2 ---- Background removal via the rembg sidecar (HTTP, compose-internal only)
import path from 'node:path';
import fs from 'node:fs/promises';
import sharp from 'sharp';
import { prisma } from '../lib/prisma.js';
import { storagePath } from '../lib/storage.js';
import { invalidateHanger } from '../lib/hanger-files.js';


// Feature is on only when REMBG_URL is set. Without it uploads behave exactly as before.
export const rembgUrl = () => (process.env.REMBG_URL || '').replace(/\/$/, '');
export const cutoutEnabled = () => rembgUrl() !== '';
const rembgModel = () => process.env.REMBG_MODEL || 'bria-rmbg';
// bria-rmbg on 4 CPU threads: ~20 s for the first request (model load), ~10-12 s afterwards. 120 s leaves room for a busy host.
const timeoutMs = () => parseInt(process.env.CUTOUT_TIMEOUT_MS || '120000');

const SEND_MAX_EDGE = 1024; // long edge sent to rembg (the model works at low res anyway)
const OUT_MAX_EDGE = 1024; // long edge of the stored transparent cutout
const THUMB_EDGE = 300;
const ALPHA_THRESHOLD = 16;
const MIN_COVERAGE = 0.01; // less than 1% opaque pixels => mask is empty, treat as failure
// Stored cutouts replace the picture the user sees, so they are checked harder (8 real photos measured 0.32 - 0.66).
const MIN_STORED_COVERAGE = 0.02;
const MAX_STORED_COVERAGE = 0.95;
// bria-rmbg output is min-max stretched, so a picture without a subject still gets "coverage". Its mask is a soft
// haze though: the share of near-opaque pixels was 0 on gradient / noise images and at least 0.97 on the real photos.
const SOLID_ALPHA = 230;
const MIN_SOLID_SHARE = 0.5;
const MAX_TRYON_COVERAGE = 0.92; // mask over nearly the whole frame => the background was kept

class Queue {
  private running = 0;
  private waiting: Array<() => void> = [];
  constructor(private readonly concurrency: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running >= this.concurrency) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.running++;
    try {
      return await fn();
    } finally {
      this.running--;
      this.waiting.shift()?.();
    }
  }
}
// Single in-flight rembg call: the sidecar is CPU bound and has a memory cap.
const queue = new Queue(1);

/** rembg on an already prepared JPEG, through the same single slot as the cutouts (used by the hanger colour mask). */
export function rembgRemove(jpeg: Buffer): Promise<Buffer> {
  return queue.run(() => callRembg(jpeg));
}

async function callRembg(jpeg: Buffer): Promise<Buffer> {
  const fd = new FormData();
  fd.append('file', new Blob([jpeg], { type: 'image/jpeg' }), 'in.jpg');
  fd.append('model', rembgModel());
  const res = await fetch(`${rembgUrl()}/api/remove`, {
    method: 'POST',
    body: fd,
    signal: AbortSignal.timeout(timeoutMs()),
  });
  if (!res.ok) throw new Error(`rembg HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

function rembgInput(src: Buffer): Promise<Buffer> {
  return sharp(src)
    .rotate()
    .resize(SEND_MAX_EDGE, SEND_MAX_EDGE, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#FFFFFF' })
    .jpeg({ quality: 90 })
    .toBuffer();
}

/**
 * Trimmed transparent PNG of a garment for virtual try-on, made in memory: nothing is stored and the image row is
 * untouched. null when rembg is off, fails, or the mask looks wrong; the caller then sends the photo as is.
 */
export async function cutoutForTryon(originalPath: string): Promise<Buffer | null> {
  if (!cutoutEnabled()) return null;
  try {
    return await queue.run(async () => {
      const src = await fs.readFile(path.join(storagePath(), originalPath));
      const { image, coverage } = await trimToSubject(await callRembg(await rembgInput(src)));
      return coverage < MIN_COVERAGE || coverage > MAX_TRYON_COVERAGE ? null : image;
    });
  } catch (err: any) {
    console.error(`[cutout] tryon garment failed: ${err?.name === 'TimeoutError' ? 'rembg timeout' : err?.message || 'unknown error'}`);
    return null;
  }
}

/** Crop to the opaque bounding box (+4% pad) so collage / card layouts can centre the garment. */
async function trimToSubject(png: Buffer): Promise<{ image: Buffer; coverage: number; solidShare: number }> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let opaque = 0;
  let solid = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > ALPHA_THRESHOLD) {
        opaque++;
        if (data[(y * width + x) * 4 + 3] > SOLID_ALPHA) solid++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const coverage = opaque / (width * height);
  if (maxX < 0) return { image: png, coverage: 0, solidShare: 0 };
  const solidShare = solid / opaque;
  const pad = Math.round(Math.max(maxX - minX, maxY - minY) * 0.04);
  const left = Math.max(0, minX - pad);
  const top = Math.max(0, minY - pad);
  const right = Math.min(width - 1, maxX + pad);
  const bottom = Math.min(height - 1, maxY + pad);
  const image = await sharp(png)
    .extract({ left, top, width: right - left + 1, height: bottom - top + 1 })
    .toBuffer();
  return { image, coverage, solidShare };
}

/** User chose the original photo: drop any cutout files and mark SKIPPED (a still-running job will discard its result). */
export async function skipCutout(imageId: string): Promise<void> {
  const image = await prisma.clothingImage.findUnique({ where: { id: imageId } });
  if (!image) return;
  const root = storagePath();
  for (const p of [image.cutoutPath, image.cutoutThumbPath]) {
    if (p) await fs.unlink(path.join(root, p)).catch(() => {});
  }
  await invalidateHanger(imageId); // the hanger picture was drawn from the cutout that is going away
  await prisma.clothingImage.update({
    where: { id: imageId },
    data: { cutoutStatus: 'SKIPPED', cutoutPath: null, cutoutThumbPath: null, cutoutError: null, cutoutAt: null },
  });
}

/** Why a stored cutout must be rejected, or null when it looks plausible. */
export function coverageProblem(coverage: number, solidShare = 1): string | null {
  if (!(coverage >= MIN_STORED_COVERAGE)) return 'empty mask';
  if (coverage > MAX_STORED_COVERAGE) return 'background not removed';
  if (solidShare < MIN_SOLID_SHARE) return 'uncertain mask';
  return null;
}

async function markFailed(imageId: string, reason: string) {
  await prisma.clothingImage
    .updateMany({ where: { id: imageId, cutoutStatus: 'PENDING' }, data: { cutoutStatus: 'FAILED', cutoutError: reason.slice(0, 200) } })
    .catch(() => {});
}

/**
 * Generate the cutout for one image. Never throws: failures are recorded as FAILED so that
 * uploads are never affected by a missing / slow / crashed rembg.
 */
export async function runCutout(imageId: string): Promise<void> {
  if (!cutoutEnabled()) return;
  try {
    await queue.run(async () => {
      const image = await prisma.clothingImage.findUnique({ where: { id: imageId } });
      if (!image) return; // deleted while queued
      if (image.cutoutStatus === 'SKIPPED') return; // user picked the original while it was queued
      await prisma.clothingImage.update({
        where: { id: imageId },
        data: { cutoutStatus: 'PENDING', cutoutError: null },
      });

      const root = storagePath();
      const src = await fs.readFile(path.join(root, image.originalPath));
      const cut = await callRembg(await rembgInput(src));
      const { image: trimmed, coverage, solidShare } = await trimToSubject(cut);
      const problem = coverageProblem(coverage, solidShare);
      if (problem) throw new Error(problem);

      // Same user dir layout as the other variants
      const userDir = image.originalPath.split('/')[0];
      const base = path.basename(image.originalPath).replace(/-original\.webp$/, '');
      await fs.mkdir(path.join(root, userDir, 'cutout'), { recursive: true });
      const cutoutPath = `${userDir}/cutout/${base}-cutout.webp`;
      const cutoutThumbPath = `${userDir}/cutout/${base}-cutout-thumb.webp`;

      await sharp(trimmed)
        .resize(OUT_MAX_EDGE, OUT_MAX_EDGE, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 85, alphaQuality: 100 })
        .toFile(path.join(root, cutoutPath));
      await sharp(trimmed)
        .resize(THUMB_EDGE, THUMB_EDGE, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 80, alphaQuality: 100 })
        .toFile(path.join(root, cutoutThumbPath));

      // The row may have been deleted, or switched to SKIPPED, while rembg was running
      const written = await prisma.clothingImage
        .updateMany({
          where: { id: imageId, cutoutStatus: 'PENDING' },
          data: { cutoutPath, cutoutThumbPath, cutoutStatus: 'DONE', cutoutError: null, cutoutAt: new Date() },
        })
        .catch(() => ({ count: 0 }));
      if (written.count === 0) {
        await fs.unlink(path.join(root, cutoutPath)).catch(() => {});
        await fs.unlink(path.join(root, cutoutThumbPath)).catch(() => {});
      }
    });
  } catch (err: any) {
    const reason = err?.name === 'TimeoutError' ? 'rembg timeout' : err?.message || 'unknown error';
    console.error(`[cutout] ${imageId} failed: ${reason}`);
    await markFailed(imageId, reason);
  }
}

/** Fire and forget; safe to call from request handlers. */
export function enqueueCutout(imageId: string): void {
  if (!cutoutEnabled()) return;
  void runCutout(imageId);
}

// ---- Backfill (per user, in-memory job state, cancellable) ----
export interface BackfillJob {
  total: number;
  done: number;
  failed: number;
  cancelled: boolean;
  running: boolean;
  startedAt: string;
}
const jobs = new Map<string, BackfillJob>();

export function getBackfillJob(userId: string): BackfillJob | null {
  return jobs.get(userId) ?? null;
}

export function cancelBackfill(userId: string): boolean {
  const job = jobs.get(userId);
  if (!job || !job.running) return false;
  job.cancelled = true;
  return true;
}

const STALE_PENDING_MS = 10 * 60 * 1000;

export async function startBackfill(userId: string, limit: number): Promise<BackfillJob> {
  const existing = jobs.get(userId);
  if (existing?.running) return existing;

  const staleBefore = new Date(Date.now() - STALE_PENDING_MS);
  // Only the caller's images. PENDING rows older than 10 minutes are orphans of a crash / restart.
  const targets = await prisma.clothingImage.findMany({
    where: {
      clothingItem: { userId },
      OR: [
        { cutoutStatus: { in: ['NONE', 'FAILED'] } },
        { cutoutStatus: 'PENDING', createdAt: { lt: staleBefore } },
      ],
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: { id: true },
  });

  const job: BackfillJob = {
    total: targets.length,
    done: 0,
    failed: 0,
    cancelled: false,
    running: targets.length > 0,
    startedAt: new Date().toISOString(),
  };
  jobs.set(userId, job);

  void (async () => {
    for (const t of targets) {
      if (job.cancelled) break;
      await runCutout(t.id);
      const after = await prisma.clothingImage.findUnique({
        where: { id: t.id },
        select: { cutoutStatus: true },
      });
      if (after?.cutoutStatus === 'FAILED') job.failed++;
      job.done++;
    }
    job.running = false;
  })();

  return job;
}

export async function countBackfillRemaining(userId: string): Promise<number> {
  return prisma.clothingImage.count({
    where: { clothingItem: { userId }, cutoutStatus: { in: ['NONE', 'FAILED'] } },
  });
}
