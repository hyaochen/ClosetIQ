import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tileFields } from '../src/lib/tile.js';

const base = { thumbnailPath: 'u/thumbnail/a-thumbnail.webp' };

test('tileFields: DONE with cutout uses the cutout thumbnail', () => {
  const r = tileFields({ ...base, cutoutStatus: 'DONE', cutoutPath: 'u/cutout/a.png', cutoutThumbPath: 'u/cutout/a-thumb.webp' });
  assert.deepEqual(r, { tileThumbPath: 'u/cutout/a-thumb.webp', tileCutout: true, tileHanger: false });
});

test('tileFields: DONE without a thumb falls back to the cutout file', () => {
  const r = tileFields({ ...base, cutoutStatus: 'DONE', cutoutPath: 'u/cutout/a.png', cutoutThumbPath: null });
  assert.deepEqual(r, { tileThumbPath: 'u/cutout/a.png', tileCutout: true, tileHanger: false });
});

test('tileFields: non-DONE statuses keep the original thumbnail', () => {
  for (const cutoutStatus of ['NONE', 'PENDING', 'FAILED', 'SKIPPED']) {
    const r = tileFields({ ...base, cutoutStatus, cutoutPath: 'u/cutout/a.png', cutoutThumbPath: 'u/cutout/a-thumb.webp' });
    assert.deepEqual(r, { tileThumbPath: base.thumbnailPath, tileCutout: false, tileHanger: false }, cutoutStatus);
  }
});

test('tileFields: no image gives null', () => {
  assert.deepEqual(tileFields(undefined), { tileThumbPath: null, tileCutout: false, tileHanger: false });
});

const cut = { ...base, cutoutStatus: 'DONE', cutoutPath: 'u/cutout/a.webp', cutoutThumbPath: 'u/cutout/a-thumb.webp' };
const hanger = { hangerPath: 'u/hanger/a-0.webp', hangerThumbPath: 'u/hanger/a-0-thumb.webp' };

test('tileFields: 使用者選定的衣架圖優先於去背圖', () => {
  assert.deepEqual(tileFields({ ...cut, ...hanger, hangerShow: true }), { tileThumbPath: 'u/hanger/a-0-thumb.webp', tileCutout: false, tileHanger: true });
});

test('tileFields: 切回原圖時不顯示衣架圖', () => {
  assert.deepEqual(tileFields({ ...cut, ...hanger, hangerShow: false }), { tileThumbPath: 'u/cutout/a-thumb.webp', tileCutout: true, tileHanger: false });
});

test('tileFields: 只有候選、還沒挑選時不顯示衣架圖', () => {
  assert.equal(tileFields({ ...cut, hangerPath: null, hangerShow: true }).tileHanger, false);
});
