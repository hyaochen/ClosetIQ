// ---- T-CL-030 ---- AI hanger picture endpoints. Submit + poll: the Cloudflare tunnel cuts requests at 100 s.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { parseCandidates } from '../lib/hanger-files.js';
import {
  HANGER_CATEGORIES,
  HangerError,
  cancelHangerBatch,
  countHangerRemaining,
  discardHanger,
  getHangerBatch,
  hangerStatus,
  isHangerActive,
  rejectHangerCandidates,
  requestHanger,
  selectHanger,
  startHangerBatch,
} from '../services/hanger.service.js';

const selectionSchema = z.object({ index: z.number().int().min(0).max(9) });
const showSchema = z.object({ show: z.boolean() });
const batchSchema = z.object({ limit: z.coerce.number().int().min(1).max(200).optional().default(20) });

async function findOwnImage(imageId: string, userId: string) {
  const image = await prisma.clothingImage.findUnique({
    where: { id: imageId },
    include: { clothingItem: { select: { userId: true, category: true, name: true } } },
  });
  if (!image || image.clothingItem.userId !== userId) return null;
  return image;
}

type OwnImage = NonNullable<Awaited<ReturnType<typeof findOwnImage>>>;

function view(image: OwnImage) {
  const interrupted = image.hangerStatus === 'PENDING' && !isHangerActive(image.id);
  return {
    id: image.id,
    hangerStatus: interrupted ? 'FAILED' : image.hangerStatus,
    hangerError: interrupted ? '產生中斷，請再試一次' : image.hangerError,
    hangerCandidates: parseCandidates(image.hangerCandidates),
    hangerPath: image.hangerPath,
    hangerThumbPath: image.hangerThumbPath,
    hangerShow: image.hangerShow,
  };
}

function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof HangerError) return reply.status(err.status).send({ error: err.message });
  throw err;
}

export async function hangerRoutes(app: FastifyInstance) {
  app.addHook('onRequest', app.authenticate);

  // GET /api/hanger/status -> { enabled }: the UI shows generation only when enabled
  app.get('/api/hanger/status', async (request, reply) => reply.send(await hangerStatus(request.user.id)));

  // GET /api/images/:imageId/hanger - state and candidates (poll while PENDING)
  app.get('/api/images/:imageId/hanger', async (request, reply) => {
    const { imageId } = request.params as { imageId: string };
    const image = await findOwnImage(imageId, request.user.id);
    if (!image) return reply.status(404).send({ error: '找不到此圖片' });
    reply.header('Cache-Control', 'no-store');
    return reply.send({ image: view(image) });
  });

  // POST /api/images/:imageId/hanger - generate / regenerate, answers 202 at once
  app.post('/api/images/:imageId/hanger', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (request, reply) => {
    const { imageId } = request.params as { imageId: string };
    const image = await findOwnImage(imageId, request.user.id);
    if (!image) return reply.status(404).send({ error: '找不到此圖片' });
    if (!(await hangerStatus(request.user.id)).enabled) return reply.status(503).send({ error: '衣架圖服務目前無法使用' });
    if (!HANGER_CATEGORIES.includes(image.clothingItem.category)) {
      return reply.status(400).send({ error: '衣架圖目前支援上衣、外套、下身、洋裝' });
    }
    try {
      await requestHanger(imageId, request.user.id);
    } catch (err) {
      return fail(reply, err);
    }
    return reply.status(202).send({ image: { id: imageId, hangerStatus: 'PENDING' } });
  });

  // PUT /api/images/:imageId/hanger/selection { index } - pick a candidate
  app.put('/api/images/:imageId/hanger/selection', async (request, reply) => {
    const { imageId } = request.params as { imageId: string };
    const parsed = selectionSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: '參數錯誤' });
    if (!(await findOwnImage(imageId, request.user.id))) return reply.status(404).send({ error: '找不到此圖片' });
    try {
      await selectHanger(imageId, parsed.data.index);
    } catch (err) {
      return fail(reply, err);
    }
    return reply.send({ image: view((await findOwnImage(imageId, request.user.id))!) });
  });

  // PATCH /api/images/:imageId/hanger { show } - hanger picture or original photo
  app.patch('/api/images/:imageId/hanger', async (request, reply) => {
    const { imageId } = request.params as { imageId: string };
    const parsed = showSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: '參數錯誤' });
    if (!(await findOwnImage(imageId, request.user.id))) return reply.status(404).send({ error: '找不到此圖片' });
    await prisma.clothingImage.update({ where: { id: imageId }, data: { hangerShow: parsed.data.show } });
    return reply.send({ image: view((await findOwnImage(imageId, request.user.id))!) });
  });

  // DELETE /api/images/:imageId/hanger - discard candidates and the picked picture
  app.delete('/api/images/:imageId/hanger', async (request, reply) => {
    const { imageId } = request.params as { imageId: string };
    if (!(await findOwnImage(imageId, request.user.id))) return reply.status(404).send({ error: '找不到此圖片' });
    await discardHanger(imageId);
    return reply.send({ image: view((await findOwnImage(imageId, request.user.id))!) });
  });

  // DELETE /api/images/:imageId/hanger/candidates - "neither of these", an earlier pick stays
  app.delete('/api/images/:imageId/hanger/candidates', async (request, reply) => {
    const { imageId } = request.params as { imageId: string };
    if (!(await findOwnImage(imageId, request.user.id))) return reply.status(404).send({ error: '找不到此圖片' });
    try {
      await rejectHangerCandidates(imageId);
    } catch (err) {
      return fail(reply, err);
    }
    return reply.send({ image: view((await findOwnImage(imageId, request.user.id))!) });
  });

  // GET /api/hanger/batch - progress, how many are left, and what is waiting for a pick
  app.get('/api/hanger/batch', async (request, reply) => {
    const userId = request.user.id;
    const review = await prisma.clothingImage.findMany({
      where: { hangerStatus: 'READY', clothingItem: { userId, isActive: true } },
      orderBy: { hangerAt: 'asc' },
      take: 20,
      include: { clothingItem: { select: { userId: true, category: true, name: true } } },
    });
    reply.header('Cache-Control', 'no-store');
    return reply.send({
      enabled: (await hangerStatus(userId)).enabled,
      job: getHangerBatch(userId),
      remaining: await countHangerRemaining(userId),
      reviewTotal: await prisma.clothingImage.count({ where: { hangerStatus: 'READY', clothingItem: { userId, isActive: true } } }),
      review: review.map((r) => ({
        ...view(r),
        name: r.clothingItem.name,
        itemId: r.clothingItemId,
        referencePath: r.cutoutStatus === 'DONE' && r.cutoutPath ? r.cutoutPath : r.displayPath,
      })),
    });
  });

  // POST /api/hanger/batch { limit } - candidates for the caller's garments, newest first, one at a time
  app.post('/api/hanger/batch', { config: { rateLimit: { max: 3, timeWindow: '1 minute' } } }, async (request, reply) => {
    const parsed = batchSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: '參數錯誤' });
    if (!(await hangerStatus(request.user.id)).enabled) return reply.status(503).send({ error: '衣架圖服務目前無法使用' });
    return reply.status(202).send({ job: await startHangerBatch(request.user.id, parsed.data.limit) });
  });

  app.post('/api/hanger/batch/cancel', async (request, reply) => {
    const ok = cancelHangerBatch(request.user.id);
    return reply.send({ cancelled: ok, job: getHangerBatch(request.user.id) });
  });
}
