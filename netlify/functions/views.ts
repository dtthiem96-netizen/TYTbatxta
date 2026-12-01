/**
 * Lượt xem bản tin.
 *
 *   GET  /api/views                    ->  { views: { news: { "<id>": số lượt } } }
 *   POST /api/views { type, id }       ->  { views: số lượt mới, counted: true|false }
 *
 * Trang công khai gọi POST mỗi khi người dân mở cửa sổ đọc một bản tin. Chống
 * đếm khống: chỉ đếm bản tin có thật; mỗi IP chỉ được tính 1 lượt cho cùng một
 * bài trong 6 giờ và tối đa 60 lượt/giờ cho mọi bài (bấm đi bấm lại hay chạy
 * công cụ gọi dồn cũng không đẩy số lên được). Không lưu IP vào bảng lượt xem.
 * GET /api/cms cũng trả kèm lượt xem, nên CMS không cần gọi GET ở đây.
 */
import { eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { news } from "../../db/schema.js";
import { addView, readViews, VIEW_TYPES } from "../lib/content-views.js";
import { clientIp, safeId, throttle } from "../lib/guard.js";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { headers, status });

const SAME_ITEM_WINDOW_MS = 6 * 60 * 60 * 1000;
const PER_IP_LIMIT = 60;
const PER_IP_WINDOW_MS = 60 * 60 * 1000;

export default async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers, status: 204 });
  try {
    if (req.method === "GET") return json({ views: await readViews() });
    if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const type = String(body?.type || "");
    const id = safeId(body?.id);
    if (!VIEW_TYPES.has(type) || !id) return json({ error: "Nội dung yêu cầu không hợp lệ." }, 400);

    const found = await db.select({ id: news.id }).from(news).where(eq(news.id, id)).limit(1);
    if (!found.length) return json({ error: "Không tìm thấy bản tin." }, 404);

    const ip = clientIp(req);
    const wait = await throttle(`views:ip:${ip}`, PER_IP_LIMIT, PER_IP_WINDOW_MS);
    const repeat = wait ? 0 : await throttle(`views:${type}:${id}:${ip}`, 1, SAME_ITEM_WINDOW_MS);
    if (wait || repeat) {
      const current = (await readViews())[type]?.[id] ?? 0;
      return json({ views: current, counted: false });
    }
    return json({ views: await addView(type, id), counted: true });
  } catch (err: any) {
    console.error("views error:", err?.name || "Error", err?.cause?.code || err?.code || "");
    return json({ error: "Máy chủ không ghi nhận được lượt xem." }, 500);
  }
};

export const config = {
  path: "/api/views",
};
