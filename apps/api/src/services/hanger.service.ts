// ---- T-CL-030 ---- AI hanger pictures through the host hanger-bridge (tools/hanger-bridge, FLUX.2 klein, local GPU).
//
// Display only: try-on (tryon.service garmentSource) and the collage canvas keep using the cutout.
// Flow per image: cutout (made first when missing) -> bridge returns 2 candidates -> colour correction against the
// cutout -> files saved -> READY; only the candidate the user picks becomes the wardrobe picture.
// One image is worked on at a time; job state is in memory, results are in the database.
import path from 'node:path';
import fs from 'node:fs/promises';
import { randomInt, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { prisma } from '../lib/prisma.js';
import { storagePath } from '../lib/storage.js';
import { correctColors, type Rgba } from '../lib/hanger-color.js';
import {
  HANGER_RESET,
  hangerFilePaths,
  parseCandidates,
  unlinkStored,
  type HangerCandidate,
} from '../lib/hanger-files.js';
import { cutoutEnabled, cutoutForTryon, rembgRemove, runCutout } from './cutout.service.js';

export const hangerUrl = () => (process.env.HANGER_BRIDGE_URL || 'http://host.docker.internal:8767').replace(/\/+$/, '');
const authHeader = () => ({ Authorization: `Bearer ${process.env.HANGER_BRIDGE_TOKEN || ''}` });
const hasToken = () => !!process.env.HANGER_BRIDGE_TOKEN && process.env.HANGER_BRIDGE_TOKEN.length >= 16;

export const HANGER_CATEGORIES = ['TOP', 'OUTERWEAR', 'BOTTOM', 'DRESS'];
export const MAX_QUEUED_PER_USER = 10;

/** HANGER_ALLOWED_USER_IDS, or AI_ALLOWED_USER_IDS when it is not set (comma separated; empty = nobody). */
export function isHangerUserAllowed(userId: string): boolean {
  const own = (process.env.HANGER_ALLOWED_USER_IDS || '').trim();
  const list = own || process.env.AI_ALLOWED_USER_IDS || '';
  return list.split(',').map((x) => x.trim()).filter(Boolean).includes(userId);
}

export class HangerError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// ---- availability ping, cached 60 s so no page waits on a dead bridge ----
const PING_TTL_MS = 60_000;
const PING_TIMEOUT_MS = 1_500;
let upCache = { at: 0, up: false };

export async function pingHangerCached(now = Date.now()): Promise<boolean> {
  if (now - upCache.at < PING_TTL_MS) return upCache.up;
  let up = false;
  try {
    const r = await fetch(`${hangerUrl()}/health`, { headers: authHeader(), signal: AbortSignal.timeout(PING_TIMEOUT_MS) });
    up = r.ok;
  } catch {
    up = false;
  }
  upCache = { at: Date.now(), up };
  return up;
}

/** test hook */
export function resetHangerPingCache() {
  upCache = { at: 0, up: false };
}

/** Generation is offered only to allowed accounts while the bridge answers (and cutouts work). */
export async function hangerStatus(userId: string): Promise<{ enabled: boolean }> {
  if (!cutoutEnabled() || !hasToken() || !isHangerUserAllowed(userId)) return { enabled: false };
  return { enabled: await pingHangerCached() };
}

interface BridgeCandidate {
  seed: number;
  image: string;
}

const MAX_SEED = 2 ** 31 - 1;
const SEED_HISTORY = 100;

/** Undefined on the first run (the bridge has a tested default pair), afterwards two seeds not used yet. */
function nextSeeds(used: number[]): number[] | undefined {
  if (!used.length) return undefined;
  const taken = new Set(used);
  const fresh: number[] = [];
  while (fresh.length < 2) {
    const seed = randomInt(1, MAX_SEED); // never 0: that seed came out yellow across the board
    if (!taken.has(seed)) {
      taken.add(seed);
      fresh.push(seed);
    }
  }
  return fresh;
}

async function callBridge(png: Buffer, category: string, seeds?: number[]): Promise<BridgeCandidate[]> {
  let res: Response;
  try {
    res = await fetch(`${hangerUrl()}/generate`, {
      method: 'POST',
      headers: { ...authHeader(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: png.toString('base64'), category, seeds }),
      signal: AbortSignal.timeout(parseInt(process.env.HANGER_JOB_TIMEOUT_MS || '') || 600_000),
    });
  } catch (err: any) {
    resetHangerPingCache();
    if (err?.name === 'TimeoutError') throw new HangerError(504, '產生逾時，主機可能正忙，請稍後再試');
    throw new HangerError(503, '衣架圖服務沒有回應');
  }
  if (!res.ok) {
    throw new HangerError(res.status, res.status === 429 ? '衣架圖服務忙碌中，請稍後再試' : '衣架圖產生失敗，請稍後再試');
  }
  const body = (await res.json()) as { candidates?: BridgeCandidate[] };
  if (!body.candidates?.length) throw new HangerError(502, '衣架圖產生失敗，請稍後再試');
  return body.candidates;
}

/** Correct one candidate against the cutout. Any problem keeps the picture as generated. */
async function correctCandidate(reference: Rgba, generated: Buffer): Promise<{ image: Buffer; corrected: boolean }> {
  try {
    const { data, info } = await sharp(generated).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
    const cut = await rembgRemove(await sharp(generated).removeAlpha().jpeg({ quality: 90 }).toBuffer());
    const alpha = await sharp(cut)
      .ensureAlpha()
      .resize(info.width, info.height, { fit: 'fill' })
      .extractChannel(3)
      .raw()
      .toBuffer();
    const r = correctColors(reference, { data, width: info.width, height: info.height }, alpha);
    if (!r.strength) return { image: generated, corrected: false };
    const image = await sharp(r.data, { raw: { width: info.width, height: info.height, channels: 3 } }).png().toBuffer();
    return { image, corrected: true };
  } catch (err: any) {
    console.error(`[hanger] colour correction skipped: ${err?.message || 'unknown error'}`);
    return { image: generated, corrected: false };
  }
}

/** The cutout the hanger picture is drawn from; creates it when missing. */
async function garmentPng(imageId: string): Promise<Buffer> {
  const read = () => prisma.clothingImage.findUnique({ where: { id: imageId } });
  let image = await read();
  if (!image) throw new HangerError(404, '找不到此圖片');
  // "use the original photo" is the user's choice: cut out in memory only, the stored state stays as it is
  if (image.cutoutStatus === 'SKIPPED') {
    const live = await cutoutForTryon(image.originalPath);
    if (!live) throw new HangerError(422, '去背失敗，無法產生衣架圖（可換一張背景單純的照片）');
    return sharp(live).png().toBuffer();
  }
  if (image.cutoutStatus !== 'DONE' || !image.cutoutPath) {
    await runCutout(imageId);
    image = await read();
  }
  if (!image || image.cutoutStatus !== 'DONE' || !image.cutoutPath) {
    const why = image?.cutoutError === 'rembg timeout' ? '去背逾時' : '去背失敗';
    throw new HangerError(422, `${why}，無法產生衣架圖（可換一張背景單純的照片）`);
  }
  return sharp(await fs.readFile(path.join(storagePath(), image.cutoutPath))).png().toBuffer();
}

/** Generate the candidates for one image. Never throws; returns the error when it failed. */
async function runHanger(imageId: string, jobId: string): Promise<HangerError | null> {
  const written: string[] = [];
  try {
    const row = await prisma.clothingImage.findUnique({
      where: { id: imageId },
      include: { clothingItem: { select: { category: true } } },
    });
    if (!row || row.hangerJobId !== jobId) return null; // deleted / discarded while queued

    const png = await garmentPng(imageId);
    const results = await callBridge(png, row.clothingItem.category, nextSeeds(row.hangerSeeds ?? []));
    const ref = await sharp(png).ensureAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
    const reference: Rgba = { data: ref.data, width: ref.info.width, height: ref.info.height };

    const userDir = row.originalPath.split('/')[0];
    const base = path.basename(row.originalPath).replace(/-original\.webp$/, '');
    await fs.mkdir(path.join(storagePath(), userDir, 'hanger'), { recursive: true });
    const candidates: HangerCandidate[] = [];
    for (const [i, c] of results.entries()) {
      const { image, corrected } = await correctCandidate(reference, Buffer.from(c.image, 'base64'));
      const name = `${userDir}/hanger/${base}-${jobId.slice(0, 8)}-${i}`;
      const candidate = { path: `${name}.webp`, thumbPath: `${name}-thumb.webp`, seed: c.seed, corrected };
      await sharp(image).webp({ quality: 88 }).toFile(path.join(storagePath(), candidate.path));
      written.push(candidate.path);
      await sharp(image).resize(300, 375, { fit: 'inside' }).webp({ quality: 80 }).toFile(path.join(storagePath(), candidate.thumbPath));
      written.push(candidate.thumbPath);
      candidates.push(candidate);
    }

    // re-read: the previous generation is removed, the picked picture stays until another one is picked
    const before = await prisma.clothingImage.findUnique({ where: { id: imageId } });
    const saved = await prisma.clothingImage.updateMany({
      where: { id: imageId, hangerJobId: jobId },
      data: {
        hangerStatus: 'READY',
        hangerCandidates: candidates as any,
        hangerSeeds: [...(before?.hangerSeeds ?? []), ...candidates.map((c) => c.seed)].slice(-SEED_HISTORY),
        hangerError: null,
        hangerAt: new Date(),
      },
    });
    if (saved.count === 0) {
      await unlinkStored(written);
    } else if (before) {
      const keep = new Set([before.hangerPath, before.hangerThumbPath]);
      await unlinkStored(parseCandidates(before.hangerCandidates).flatMap((c) => [c.path, c.thumbPath]).filter((p) => !keep.has(p)));
    }
    return null;
  } catch (err: any) {
    await unlinkStored(written);
    const failure = err instanceof HangerError ? err : new HangerError(500, '衣架圖產生失敗，請稍後再試');
    console.error(`[hanger] ${imageId} failed: ${err?.message || 'unknown error'}`);
    await prisma.clothingImage
      .updateMany({ where: { id: imageId, hangerJobId: jobId }, data: { hangerStatus: 'FAILED', hangerError: failure.message.slice(0, 200) } })
      .catch(() => {});
    return failure;
  }
}

// ---- single worker queue ----
let tail: Promise<unknown> = Promise.resolve();
const active = new Map<string, string>(); // imageId -> userId, queued or running

/** false after an api restart for a row still marked PENDING */
export const isHangerActive = (imageId: string) => active.has(imageId);

// The finished promise is wrapped in an object: returning it bare from an async function would make
// `await enqueue()` wait for the whole generation.
async function enqueue(imageId: string, userId: string): Promise<{ finished: Promise<HangerError | null> }> {
  const jobId = randomUUID();
  active.set(imageId, userId);
  try {
    await prisma.clothingImage.update({
      where: { id: imageId },
      data: { hangerStatus: 'PENDING', hangerJobId: jobId, hangerError: null, hangerAt: new Date() },
    });
  } catch (err) {
    active.delete(imageId);
    throw err;
  }
  const run = tail.then(() => runHanger(imageId, jobId)).finally(() => active.delete(imageId));
  tail = run.catch(() => {});
  return { finished: run };
}

/** Start (or restart) generation for one image. The caller has checked ownership. */
export async function requestHanger(imageId: string, userId: string): Promise<void> {
  if (active.has(imageId)) throw new HangerError(409, '這張照片正在產生中');
  if ([...active.values()].filter((u) => u === userId).length >= MAX_QUEUED_PER_USER) {
    throw new HangerError(429, '排隊中的衣架圖太多，請等前面的完成');
  }
  // asking by hand takes back an earlier "no"
  await prisma.clothingImage.update({ where: { id: imageId }, data: { hangerRejected: false } });
  await enqueue(imageId, userId);
}

/** The user picks candidate `index`: it becomes the wardrobe picture. */
export async function selectHanger(imageId: string, index: number): Promise<void> {
  const image = await prisma.clothingImage.findUnique({ where: { id: imageId } });
  if (!image) throw new HangerError(404, '找不到此圖片');
  if (active.has(imageId)) throw new HangerError(409, '這張照片正在產生中');
  const candidates = parseCandidates(image.hangerCandidates);
  const picked = candidates[index];
  if (!picked) throw new HangerError(400, '沒有這張候選圖');
  await prisma.clothingImage.update({
    where: { id: imageId },
    data: { hangerPath: picked.path, hangerThumbPath: picked.thumbPath, hangerStatus: 'DONE', hangerShow: true, hangerRejected: false, hangerError: null },
  });
  // an earlier pick that is no longer one of the candidates is not reachable any more
  const still = new Set(candidates.flatMap((c) => [c.path, c.thumbPath]));
  await unlinkStored([image.hangerPath, image.hangerThumbPath].filter((p): p is string => !!p && !still.has(p)));
}

/** "Neither of these": an earlier pick stays; without one the photo counts as turned down. */
export async function rejectHangerCandidates(imageId: string): Promise<void> {
  const image = await prisma.clothingImage.findUnique({ where: { id: imageId } });
  if (!image) return;
  if (active.has(imageId)) throw new HangerError(409, '這張照片正在產生中');
  if (!image.hangerPath) return discardHanger(imageId);
  await prisma.clothingImage.update({
    where: { id: imageId },
    data: { hangerStatus: 'DONE', hangerCandidates: [], hangerError: null },
  });
  const keep = new Set([image.hangerPath, image.hangerThumbPath]);
  await unlinkStored(parseCandidates(image.hangerCandidates).flatMap((c) => [c.path, c.thumbPath]).filter((p) => !keep.has(p)));
}

/** The user removes all hanger pictures of this image (also a "no" for the batch). */
export async function discardHanger(imageId: string): Promise<void> {
  const image = await prisma.clothingImage.findUnique({ where: { id: imageId } });
  if (!image) return;
  await prisma.clothingImage.update({ where: { id: imageId }, data: { ...HANGER_RESET, hangerRejected: true } });
  await unlinkStored(hangerFilePaths(image));
}

// ---- batch over the wardrobe (per user, in memory, cancellable). Candidates only: the user picks each one. ----
export interface HangerBatchJob {
  total: number;
  done: number;
  failed: number;
  cancelled: boolean;
  running: boolean;
  /** set when the batch gave up because the service went away */
  stopped: string | null;
  startedAt: string;
}
const jobs = new Map<string, HangerBatchJob>();

export const getHangerBatch = (userId: string) => jobs.get(userId) ?? null;

export function cancelHangerBatch(userId: string): boolean {
  const job = jobs.get(userId);
  if (!job || !job.running) return false;
  job.cancelled = true;
  return true;
}

/** Primary photos of garments in the wardrobe that have no hanger picture and no candidates waiting. */
function batchWhere(userId: string) {
  return {
    isPrimary: true,
    hangerPath: null,
    hangerRejected: false,
    hangerStatus: { in: ['NONE', 'FAILED', 'PENDING'] },
    id: { notIn: [...active.keys()] },
    clothingItem: { userId, isActive: true, category: { in: HANGER_CATEGORIES } },
  };
}

export const countHangerRemaining = (userId: string) => prisma.clothingImage.count({ where: batchWhere(userId) });

export async function startHangerBatch(userId: string, limit: number): Promise<HangerBatchJob> {
  const existing = jobs.get(userId);
  if (existing?.running) return existing;
  const job: HangerBatchJob = {
    total: 0,
    done: 0,
    failed: 0,
    cancelled: false,
    running: true,
    stopped: null,
    startedAt: new Date().toISOString(),
  };
  jobs.set(userId, job);
  const targets = await prisma.clothingImage.findMany({
    where: batchWhere(userId),
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: { id: true },
  });
  job.total = targets.length;
  job.running = targets.length > 0;

  void (async () => {
    for (const t of targets) {
      if (job.cancelled) break;
      if (active.has(t.id)) {
        job.done++;
        continue;
      }
      try {
        const failure = await (await enqueue(t.id, userId)).finished;
        if (failure) job.failed++;
        job.done++;
        // no point marking the rest of the wardrobe as failed while the service is down
        if (failure && [503, 504].includes(failure.status)) {
          job.stopped = failure.message;
          break;
        }
      } catch {
        job.failed++; // row deleted in between
        job.done++;
      }
    }
    job.running = false;
  })();
  return job;
}

/** test hook */
export function resetHangerJobs() {
  jobs.clear();
  active.clear();
  tail = Promise.resolve();
}
