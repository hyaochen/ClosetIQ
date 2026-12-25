import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { garmentSource } from '../src/services/tryon.service.js';
import { coverageProblem } from '../src/services/cutout.service.js';
import { isHangerUserAllowed } from '../src/services/hanger.service.js';
import { hangerFilePaths } from '../src/lib/hanger-files.js';
import { correctColors, rgbToLab, labToRgb } from '../src/lib/hanger-color.js';
import { authPlugin } from '../src/plugins/auth.js';
import { hangerRoutes } from '../src/routes/hanger.js';
import { prisma } from '../src/lib/prisma.js';

test('試穿不吃衣架圖：有已選衣架圖時仍送去背圖', () => {
  const image = {
    displayPath: '使用者/display/外套.webp',
    originalPath: '使用者/original/外套.webp',
    cutoutPath: '使用者/cutout/外套.webp',
    cutoutStatus: 'DONE',
    hangerStatus: 'DONE',
    hangerPath: '使用者/hanger/外套-0.webp',
    hangerThumbPath: '使用者/hanger/外套-0-thumb.webp',
    hangerShow: true,
  };
  assert.deepEqual(garmentSource(image), { stored: '使用者/cutout/外套.webp' });
  for (const cutoutStatus of ['NONE', 'FAILED', 'SKIPPED']) {
    assert.ok(!JSON.stringify(garmentSource({ ...image, cutoutStatus })).includes('hanger'), cutoutStatus);
  }
});

test('去背覆蓋率門檻：太低或幾乎整張判失敗，8 張實測值全部通過', () => {
  assert.equal(coverageProblem(0), 'empty mask');
  assert.equal(coverageProblem(0.019), 'empty mask');
  assert.equal(coverageProblem(Number.NaN), 'empty mask');
  assert.equal(coverageProblem(0.96), 'background not removed');
  assert.equal(coverageProblem(1), 'background not removed');
  for (const real of [0.501, 0.565, 0.318, 0.505, 0.605, 0.656, 0.36, 0.596]) assert.equal(coverageProblem(real, 0.977), null);
  // 漸層與雜訊圖實測：覆蓋率看似合理，但遮罩整片半透明
  assert.equal(coverageProblem(0.764, 0), 'uncertain mask');
});

test('允許名單：有自己的變數就用它，沒設定沿用 AI 名單', () => {
  const saved = { a: process.env.AI_ALLOWED_USER_IDS, h: process.env.HANGER_ALLOWED_USER_IDS };
  try {
    process.env.AI_ALLOWED_USER_IDS = '甲, 乙';
    delete process.env.HANGER_ALLOWED_USER_IDS;
    assert.equal(isHangerUserAllowed('乙'), true);
    process.env.HANGER_ALLOWED_USER_IDS = '丙';
    assert.equal(isHangerUserAllowed('乙'), false);
    assert.equal(isHangerUserAllowed('丙'), true);
    process.env.HANGER_ALLOWED_USER_IDS = '';
    process.env.AI_ALLOWED_USER_IDS = '';
    assert.equal(isHangerUserAllowed('甲'), false);
  } finally {
    if (saved.a === undefined) delete process.env.AI_ALLOWED_USER_IDS;
    else process.env.AI_ALLOWED_USER_IDS = saved.a;
    if (saved.h === undefined) delete process.env.HANGER_ALLOWED_USER_IDS;
    else process.env.HANGER_ALLOWED_USER_IDS = saved.h;
  }
});

test('刪除時涵蓋所有候選與已選檔案', () => {
  assert.deepEqual(
    hangerFilePaths({
      hangerCandidates: [{ path: '甲.webp', thumbPath: '甲小.webp' }, { path: '乙.webp', thumbPath: '乙小.webp' }],
      hangerPath: '舊.webp',
      hangerThumbPath: '舊小.webp',
    }),
    ['甲.webp', '甲小.webp', '乙.webp', '乙小.webp', '舊.webp', '舊小.webp'],
  );
  assert.deepEqual(hangerFilePaths({ hangerCandidates: null }), []);
});

test('擁有者驗證：別人的圖片所有端點一律 404，且不寫入', async () => {
  process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-0000';
  let writes = 0;
  Object.defineProperty(prisma, 'clothingImage', {
    configurable: true,
    value: {
      findUnique: async () => ({ id: 'img', clothingItem: { userId: '主人', category: 'TOP', name: '藍色上衣' } }),
      update: async () => void writes++,
      updateMany: async () => void writes++,
    },
  });
  const app = Fastify();
  await app.register(authPlugin);
  await app.register(hangerRoutes);
  const headers = { authorization: `Bearer ${app.jwt.sign({ id: '別人', email: 'x@example.com' })}` };
  const calls = [
    { method: 'GET', url: '/api/images/img/hanger' },
    { method: 'POST', url: '/api/images/img/hanger' },
    { method: 'PUT', url: '/api/images/img/hanger/selection', payload: { index: 0 } },
    { method: 'PATCH', url: '/api/images/img/hanger', payload: { show: false } },
    { method: 'DELETE', url: '/api/images/img/hanger' },
    { method: 'DELETE', url: '/api/images/img/hanger/candidates' },
  ] as const;
  for (const c of calls) {
    const r = await app.inject({ ...c, headers });
    assert.equal(r.statusCode, 404, `${c.method} ${c.url}`);
    assert.equal((await app.inject(c)).statusCode, 401, `未登入 ${c.method} ${c.url}`);
  }
  assert.equal(writes, 0);
  await app.close();
});

// ---- colour correction on synthetic pictures ----
const W = 200;
const H = 250;
const WALL = [243, 240, 234];
const WOOD = [176, 136, 92];
const REAL = [60, 90, 150]; // the garment's true colour
const CAST = [84, 98, 134]; // how the generated picture painted it (too yellow / grey), within the shift limit

function scene(garment: number[]) {
  const ref = Buffer.alloc(120 * 150 * 4);
  for (let i = 0; i < 120 * 150; i++) ref.set([...REAL, 255], i * 4);
  const gen = Buffer.alloc(W * H * 3);
  const alpha = Buffer.alloc(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const inGarment = x >= 40 && x < 160 && y >= 60 && y < 220;
      const inHook = x >= 99 && x < 101 && y >= 20 && y < 60; // thin hanger hook
      gen.set(inGarment ? garment : inHook ? WOOD : WALL, (y * W + x) * 3);
      alpha[y * W + x] = inGarment || inHook ? 255 : 0;
    }
  }
  return { ref: { data: ref, width: 120, height: 150 }, gen: { data: gen, width: W, height: H }, alpha };
}
const at = (d: Buffer, x: number, y: number) => [...d.subarray((y * W + x) * 3, (y * W + x) * 3 + 3)];

test('校色：衣服拉回原色，牆與掛鉤不動', () => {
  const s = scene(CAST);
  const r = correctColors(s.ref, s.gen, s.alpha);
  assert.ok(r.strength > 0);
  assert.ok(r.after.whole < r.before.whole / 3, `${r.before.whole} -> ${r.after.whole}`);
  assert.ok(r.after.patch <= r.before.patch);
  const centre = at(r.data, 100, 140);
  REAL.forEach((v, i) => assert.ok(Math.abs(centre[i] - v) <= 6, `channel ${i}: ${centre[i]} vs ${v}`));
  assert.deepEqual(at(r.data, 10, 10), WALL);
  assert.deepEqual(at(r.data, 39, 140), WALL, '緊鄰衣服的背景也不可染色');
  assert.deepEqual(at(r.data, 100, 30), WOOD);
});

test('校色：本來就準的圖不動', () => {
  const s = scene(REAL);
  const r = correctColors(s.ref, s.gen, s.alpha);
  assert.equal(r.strength, 0);
  assert.ok(Buffer.from(s.gen.data).equals(r.data));
});

test('校色：色差過大時限幅，沒有參考像素時略過', () => {
  const s = scene([200, 40, 40]);
  const r = correctColors(s.ref, s.gen, s.alpha);
  const before = rgbToLab(200, 40, 40);
  const centre = at(r.data, 100, 140) as [number, number, number];
  const after = rgbToLab(...centre);
  assert.ok(Math.abs(after[1] - before[1]) <= 16 && Math.abs(after[2] - before[2]) <= 16);
  const empty = correctColors({ data: Buffer.alloc(120 * 150 * 4), width: 120, height: 150 }, s.gen, s.alpha);
  assert.equal(empty.strength, 0);
});

test('Lab 轉換往返', () => {
  for (const rgb of [[0, 0, 0], [255, 255, 255], [60, 90, 150], [200, 40, 40]] as [number, number, number][]) {
    labToRgb(...rgbToLab(...rgb)).forEach((v, i) => assert.ok(Math.abs(v - rgb[i]) <= 1));
  }
});
