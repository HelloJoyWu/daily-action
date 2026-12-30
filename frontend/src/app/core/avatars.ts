/** 內建頭像，圖檔在 public/avatars。代號存在資料庫，已經有人使用後不要改名或刪除 */
export const AVATARS = [
  { id: 'glasses', label: '戴眼鏡' },
  { id: 'hoodie', label: '連帽衣' },
  { id: 'bun', label: '丸子頭' },
  { id: 'wavy', label: '長捲髮' },
] as const;

/** 沒有這張圖時為 null，改用文字 */
export const avatarUrl = (id: string | null): string | null =>
  AVATARS.some((a) => a.id === id) ? `/avatars/${id}.webp` : null;
