/**
 * Lượt xem thật của bản tin (bảng content_views).
 *
 * Bảng được tạo bằng bản di trú 20261130072247_add_content_views, nhưng trên
 * Cloudflare các bản di trú không tự chạy (chỉ /api/migrate dựng bảng, và tuyến
 * đó đã tắt sau khi chuyển xong). Vì vậy lần đầu cần tới, mã tự chạy
 * CREATE TABLE IF NOT EXISTS - an toàn khi bảng đã có, không cần ai bấm gì.
 */
import { sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import { contentViews } from "../../db/schema.js";

export const VIEW_TYPES = new Set(["news"]);

let ensured = false;

async function ensureTable(): Promise<void> {
  if (ensured) return;
  await db.execute(sql`CREATE TABLE IF NOT EXISTS "content_views" (
    "key" text PRIMARY KEY,
    "count" bigint DEFAULT 0 NOT NULL,
    "updated_at" bigint
  )`);
  ensured = true;
}

/** Bảng mới chưa tồn tại (mã lỗi Postgres 42P01). */
function missingTable(err: any): boolean {
  const code = err?.cause?.code || err?.code;
  return code === "42P01";
}

/** { news: { "<id>": số lượt } } - lỗi thì trả rỗng, không làm hỏng trang. */
export async function readViews(): Promise<Record<string, Record<string, number>>> {
  const out: Record<string, Record<string, number>> = {};
  let rows: { key: string; count: number }[] = [];
  try {
    rows = await db.select({ key: contentViews.key, count: contentViews.count }).from(contentViews);
  } catch (err) {
    if (!missingTable(err)) console.warn("[views] Không đọc được lượt xem:", (err as any)?.cause?.code || (err as any)?.code || "");
    return out;
  }
  for (const r of rows) {
    const i = r.key.indexOf(":");
    if (i <= 0) continue;
    const type = r.key.slice(0, i);
    (out[type] ||= {})[r.key.slice(i + 1)] = Number(r.count) || 0;
  }
  return out;
}

/** Cộng 1 lượt xem, trả về tổng mới. */
export async function addView(type: string, id: string): Promise<number> {
  const run = () =>
    db
      .insert(contentViews)
      .values({ key: `${type}:${id}`, count: 1, updatedAt: Date.now() })
      .onConflictDoUpdate({
        target: contentViews.key,
        set: { count: sql`${contentViews.count} + 1`, updatedAt: Date.now() },
      })
      .returning({ count: contentViews.count });
  let rows;
  try {
    rows = await run();
  } catch (err) {
    if (!missingTable(err)) throw err;
    await ensureTable();
    rows = await run();
  }
  return Number(rows[0]?.count) || 1;
}
