// ---- T-CL-030 ---- File bookkeeping for the AI hanger pictures. Kept apart from the service so that
// the cutout and image services can invalidate / delete them without an import cycle.
import path from 'node:path';
import fs from 'node:fs/promises';
import { prisma } from './prisma.js';
import { storagePath } from './storage.js';

export interface HangerCandidate {
  path: string;
  thumbPath: string;
  seed: number;
  corrected: boolean;
}

export interface HangerFileSource {
  hangerCandidates?: unknown;
  hangerPath?: string | null;
  hangerThumbPath?: string | null;
}

export function parseCandidates(value: unknown): HangerCandidate[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (c): c is HangerCandidate => !!c && typeof (c as any).path === 'string' && typeof (c as any).thumbPath === 'string',
  );
}

/** Every file belonging to an image's hanger pictures (candidates and the picked one). */
export function hangerFilePaths(image: HangerFileSource): string[] {
  const all = parseCandidates(image.hangerCandidates).flatMap((c) => [c.path, c.thumbPath]);
  if (image.hangerPath) all.push(image.hangerPath);
  if (image.hangerThumbPath) all.push(image.hangerThumbPath);
  return [...new Set(all)];
}

export async function unlinkStored(paths: string[]): Promise<void> {
  for (const p of paths) await fs.unlink(path.join(storagePath(), p)).catch(() => {});
}

export const HANGER_RESET = {
  hangerStatus: 'NONE',
  hangerCandidates: [] as never[],
  hangerPath: null,
  hangerThumbPath: null,
  hangerShow: true,
  hangerJobId: null, // a still running job no longer matches, so its result is thrown away
  hangerError: null,
  hangerAt: null,
}; // hangerSeeds and hangerRejected are history, not pictures: not reset here

/** Drop all hanger pictures of one image (new cutout, "use the original", discard). */
export async function invalidateHanger(imageId: string): Promise<void> {
  const image = await prisma.clothingImage.findUnique({
    where: { id: imageId },
    select: { hangerStatus: true, hangerRejected: true, hangerCandidates: true, hangerPath: true, hangerThumbPath: true },
  });
  if (!image || (image.hangerStatus === 'NONE' && !image.hangerRejected)) return;
  // the input changed, so this is not a rejection any more: the batch may pick the photo up again
  await prisma.clothingImage.update({ where: { id: imageId }, data: { ...HANGER_RESET, hangerRejected: false } });
  await unlinkStored(hangerFilePaths(image));
}
