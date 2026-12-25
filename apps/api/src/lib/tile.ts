// 衣物小圖（方塊縮圖）一律由後端決定：使用者選定且未切回原圖的 AI 衣架圖優先，其次去背縮圖，最後原縮圖。
// 前端不需要知道這些狀態，直接用 tileThumbPath / tileCutout / tileHanger 顯示。

/** Prisma select 片段：只回傳需要決定小圖的欄位 */
export const TILE_IMAGE_SELECT = {
  thumbnailPath: true,
  cutoutStatus: true,
  cutoutPath: true,
  cutoutThumbPath: true,
  hangerPath: true,
  hangerThumbPath: true,
  hangerShow: true,
} as const;

export interface TileImageSource {
  thumbnailPath: string;
  cutoutStatus?: string | null;
  cutoutPath?: string | null;
  cutoutThumbPath?: string | null;
  hangerPath?: string | null;
  hangerThumbPath?: string | null;
  hangerShow?: boolean | null;
}

export interface TileFields {
  /** 要顯示的小圖路徑（去背完成=去背縮圖，否則原縮圖；沒有圖=null） */
  tileThumbPath: string | null;
  /** 顯示的是去背圖（透明底，前端留邊距並用 contain） */
  tileCutout: boolean;
  /** 顯示的是 AI 衣架圖（前端要標「AI 示意」） */
  tileHanger: boolean;
}

export function tileFields(img?: TileImageSource | null): TileFields {
  if (!img) return { tileThumbPath: null, tileCutout: false, tileHanger: false };
  // 只有使用者選定的衣架圖才有 hangerPath；候選圖不會出現在衣櫃
  if (img.hangerPath && img.hangerShow !== false) {
    return { tileThumbPath: img.hangerThumbPath || img.hangerPath, tileCutout: false, tileHanger: true };
  }
  if (img.cutoutStatus === 'DONE' && img.cutoutPath) {
    return { tileThumbPath: img.cutoutThumbPath || img.cutoutPath, tileCutout: true, tileHanger: false };
  }
  return { tileThumbPath: img.thumbnailPath ?? null, tileCutout: false, tileHanger: false };
}
