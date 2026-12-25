// Regenerate / reject behaviour through the real routes and service. Database, hanger-bridge and rembg are fakes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { authPlugin } from '../src/plugins/auth.js';
import { hangerRoutes } from '../src/routes/hanger.js';
import { prisma } from '../src/lib/prisma.js';
import { resetHangerJobs, resetHangerPingCache } from '../src/services/hanger.service.js';
import { invalidateHanger } from '../src/lib/hanger-files.js';

const USER = '甲';
let dir = '';
let app: FastifyInstance;
let headers: Record<string, string>;
let rows: any[] = [];
/** what the fake bridge was asked for */
let seedsAsked: (number[] | undefined)[] = [];
const realFetch = globalThis.fetch;

function matches(value: any, cond: any): boolean {
  if (cond === null || typeof cond !== 'object') return (value ?? null) === cond;
  if ('in' in cond) return cond.in.includes(value);
  if ('notIn' in cond) return !cond.notIn.includes(value);
  return Object.entries(cond).every(([k, c]) => matches(value?.[k], c));
}
const find = (where: any) => rows.filter((r) => matches(r, where));

function row(id: string) {
  return {
    id,
    isPrimary: true,
    originalPath: `${USER}/original/${id}-original.webp`,
    displayPath: `${USER}/display/${id}.webp`,
    cutoutPath: `${USER}/cutout/${id}.webp`,
    cutoutStatus: 'DONE',
    hangerStatus: 'NONE',
    hangerCandidates: null,
    hangerPath: null,
    hangerThumbPath: null,
    hangerShow: true,
    hangerSeeds: [],
    hangerRejected: false,
    hangerJobId: null,
    hangerError: null,
    hangerAt: null,
    createdAt: new Date(),
    clothingItemId: `item-${id}`,
    clothingItem: { userId: USER, category: 'TOP', name: '藍色上衣', isActive: true },
  };
}

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hanger-flow-'));
  Object.assign(process.env, {
    IMAGE_STORAGE_PATH: dir,
    JWT_SECRET: 'test-secret-test-secret-test-secret-0000',
    HANGER_BRIDGE_URL: 'http://bridge.test',
    HANGER_BRIDGE_TOKEN: 'x'.repeat(40),
    HANGER_ALLOWED_USER_IDS: USER,
    REMBG_URL: 'http://rembg.test',
  });
  const picture = await sharp({ create: { width: 40, height: 50, channels: 4, background: '#3c5a96' } }).png().toBuffer();
  await fs.mkdir(path.join(dir, USER, 'cutout'), { recursive: true });
  for (const id of ['a', 'b']) await fs.writeFile(path.join(dir, USER, 'cutout', `${id}.webp`), picture);
  globalThis.fetch = (async (url: any, init?: any) => {
    const u = String(url);
    if (u.startsWith('http://bridge.test/health')) return new Response('{}');
    if (u.startsWith('http://bridge.test/generate')) {
      const { seeds } = JSON.parse(init.body);
      seedsAsked.push(seeds);
      return new Response(JSON.stringify({ candidates: (seeds ?? [1, 4]).map((seed: number) => ({ seed, image: picture.toString('base64') })) }));
    }
    return new Response('no', { status: 500 }); // rembg: colour correction is skipped
  }) as typeof fetch;
  Object.defineProperty(prisma, 'clothingImage', {
    configurable: true,
    value: {
      findUnique: async ({ where }: any) => structuredClone(find(where)[0] ?? null),
      findMany: async ({ where }: any) => structuredClone(find(where)),
      count: async ({ where }: any) => find(where).length,
      update: async ({ where, data }: any) => Object.assign(find(where)[0], structuredClone(data)),
      updateMany: async ({ where, data }: any) => {
        const hit = find(where);
        for (const r of hit) Object.assign(r, structuredClone(data));
        return { count: hit.length };
      },
    },
  });
  app = Fastify();
  await app.register(authPlugin);
  await app.register(hangerRoutes);
  headers = { authorization: `Bearer ${app.jwt.sign({ id: USER, email: 'x@example.com' })}` };
});

after(async () => {
  globalThis.fetch = realFetch;
  await app.close();
  await fs.rm(dir, { recursive: true, force: true });
});

function reset() {
  rows = [row('a')];
  seedsAsked = [];
  resetHangerJobs();
  resetHangerPingCache();
}
const call = (method: any, url: string, payload?: object) => app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
async function settle() {
  for (let i = 0; i < 200 && rows.some((r) => r.hangerStatus === 'PENDING'); i++) await new Promise((r) => setTimeout(r, 10));
}
async function generate() {
  assert.equal((await call('POST', '/api/images/a/hanger')).statusCode, 202);
  await settle();
  assert.equal(rows[0].hangerStatus, 'READY', rows[0].hangerError);
}
const exists = (p: string) => fs.access(path.join(dir, p)).then(() => true, () => false);

test('重新產生換新種子；都不要之後再產生也不會回到預設', async () => {
  reset();
  await generate();
  await generate();
  await call('DELETE', '/api/images/a/hanger/candidates');
  await generate();
  await call('DELETE', '/api/images/a/hanger'); // remove everything, then once more
  await generate();
  assert.equal(seedsAsked[0], undefined, '第一次用 bridge 預設');
  const used = [1, 4];
  for (const seeds of seedsAsked.slice(1)) {
    assert.equal(seeds?.length, 2);
    for (const s of seeds!) {
      assert.ok(Number.isInteger(s) && s > 0 && s <= 2 ** 31 - 1, String(s));
      assert.ok(!used.includes(s), `種子 ${s} 用過了`);
      used.push(s);
    }
  }
});

test('拒絕過的不再進批次也不算件數；手動仍可產生；去背重做作廢的可再進批次', async () => {
  for (const url of ['/api/images/a/hanger/candidates', '/api/images/a/hanger']) {
    reset();
    await generate();
    assert.equal((await call('DELETE', url)).statusCode, 200);
    assert.equal((await call('GET', '/api/hanger/batch')).json().remaining, 0, url);
    assert.equal((await call('POST', '/api/hanger/batch', {})).json().job.total, 0, url);
    await generate();
  }
  reset();
  await generate();
  await invalidateHanger('a');
  assert.equal((await call('GET', '/api/hanger/batch')).json().remaining, 1);
});

test('有已選定圖時「兩張都不要」只丟新候選，選定圖與檔案保留', async () => {
  for (const pickedStillCandidate of [false, true]) {
    reset();
    await generate();
    assert.equal((await call('PUT', '/api/images/a/hanger/selection', { index: 0 })).statusCode, 200);
    const { hangerPath, hangerThumbPath } = rows[0];
    if (!pickedStillCandidate) await generate();
    const candidates: any[] = rows[0].hangerCandidates;
    const res = await call('DELETE', '/api/images/a/hanger/candidates');
    assert.equal(res.statusCode, 200);
    assert.equal(rows[0].hangerStatus, 'DONE');
    assert.equal(rows[0].hangerPath, hangerPath);
    assert.ok(await exists(hangerPath), '選定圖檔案還在');
    assert.ok(await exists(hangerThumbPath), '選定縮圖還在');
    assert.deepEqual(res.json().image.hangerCandidates, []);
    for (const c of candidates) if (c.path !== hangerPath) assert.ok(!(await exists(c.path)), `${c.path} 應刪除`);
  }
});

test('別人的圖片不能丟候選', async () => {
  reset();
  rows[0].clothingItem.userId = '乙';
  assert.equal((await call('DELETE', '/api/images/a/hanger/candidates')).statusCode, 404);
});
