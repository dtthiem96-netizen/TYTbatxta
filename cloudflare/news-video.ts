/**
 * Video kèm bản tin (dung lượng lớn) - chỉ có trên bản Cloudflare.
 *
 * Lối tải cũ (/api/cms, action "upload_chunk") gửi từng phần dạng base64 rồi
 * ghép cả tệp trong bộ nhớ. Worker chỉ có 128 MB nên video hơn khoảng 100 MB sẽ
 * làm sập lượt ghép. Ở đây dùng tải nhiều phần (multipart) của R2: mỗi phần đi
 * thẳng vào kho, R2 tự ghép, Worker không bao giờ giữ quá một phần.
 *
 *   POST /api/news-video?action=create    { size, mimeType, fileName }
 *        -> { id, uploadId, partSize }
 *   PUT  /api/news-video?action=part&id=&uploadId=&part=1..n   (thân: byte thô)
 *        -> { partNumber, etag }
 *   POST /api/news-video?action=complete  { id, uploadId, parts } -> { url }
 *   POST /api/news-video?action=abort     { id, uploadId }
 *
 * Mã tệp do máy chủ cấp (NV_...) nên không thể tải đè lên tệp đã có. Lượt tải bỏ
 * dở được R2 tự dọn sau 7 ngày.
 */
import type { Env, R2BucketLike } from "./runtime";
import { asMime, servedHeaders } from "../netlify/functions/video";
import { canEditContent, optionalAuth, plainText, safeId } from "../netlify/lib/guard";

export const MAX_NEWS_VIDEO_BYTES = 2 * 1024 * 1024 * 1024;
/** R2 đòi mọi phần (trừ phần cuối) bằng nhau và từ 5 MB trở lên. */
export const PART_SIZE = 8 * 1024 * 1024;

/* MOV của iPhone cùng họ khung chứa với MP4. Trình duyệt như Firefox từ chối
   phát kiểu "video/quicktime" nhưng phát được chính tệp đó khi ghi là MP4. */
const VIDEO_TYPES: Record<string, string> = {
  "video/mp4": "video/mp4",
  "video/quicktime": "video/mp4",
  "video/webm": "video/webm"
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
const fail = (error: string, status: number) => json({ success: false, error }, status);

const storeKey = (id: string) => `videos/${id}`;
const isNewsVideoId = (id: string) => /^NV_[A-Za-z0-9-]+$/.test(id);

function newsVideoBucket(env: Env): R2BucketLike {
  if (!env.BLOBS) throw new Error("Chưa gắn kho tệp R2 cho Worker (binding BLOBS).");
  return env.BLOBS;
}

export async function handleNewsVideo(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST" && req.method !== "PUT") return fail("Method not allowed", 405);

  const ctx = await optionalAuth(req);
  if (!ctx) return fail("Vui lòng đăng nhập CMS để thực hiện thao tác này.", 401);
  if (!canEditContent(ctx)) return fail("Tài khoản không có quyền thực hiện thao tác này.", 403);

  const bucket = newsVideoBucket(env);
  const params = new URL(req.url).searchParams;
  const action = params.get("action");

  if (action === "part" && req.method === "PUT") {
    const id = safeId(params.get("id"));
    const uploadId = params.get("uploadId") || "";
    const part = Number(params.get("part"));
    const maxParts = Math.ceil(MAX_NEWS_VIDEO_BYTES / PART_SIZE);
    if (!isNewsVideoId(id) || !uploadId || !Number.isInteger(part) || part < 1 || part > maxParts) {
      return fail("Thiếu hoặc sai thông tin phần tệp.", 400);
    }
    if (Number(req.headers.get("content-length") || 0) > PART_SIZE) return fail("Phần tệp quá lớn.", 413);
    const data = await req.arrayBuffer();
    if (!data.byteLength) return fail("Phần tệp rỗng.", 400);
    if (data.byteLength > PART_SIZE) return fail("Phần tệp quá lớn.", 413);
    const done = await bucket.resumeMultipartUpload(storeKey(id), uploadId).uploadPart(part, data);
    return json({ success: true, partNumber: done.partNumber, etag: done.etag });
  }

  if (req.method !== "POST") return fail("Method not allowed", 405);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return fail("Nội dung yêu cầu không hợp lệ.", 400);

  if (action === "create") {
    const size = Number(body.size);
    const contentType = VIDEO_TYPES[String(body.mimeType || "").toLowerCase()];
    if (!contentType) return fail("Chỉ nhận video MP4, MOV hoặc WebM.", 415);
    if (!Number.isInteger(size) || size < 1) return fail("Tệp video rỗng.", 400);
    if (size > MAX_NEWS_VIDEO_BYTES) return fail("Video vượt quá 2 GB.", 413);
    const id = `NV_${crypto.randomUUID()}`;
    const metadata = {
      contentType,
      visibility: "public",
      uploadedBy: ctx.user.id,
      fileName: plainText(body.fileName, 200),
      uploadedAt: Date.now()
    };
    const upload = await bucket.createMultipartUpload(storeKey(id), {
      // Cùng cách ghi siêu dữ liệu với cloudflare/shims/blobs.ts.
      customMetadata: { nf: JSON.stringify(metadata) },
      httpMetadata: { contentType }
    });
    return json({ success: true, id, uploadId: upload.uploadId, partSize: PART_SIZE });
  }

  const id = safeId(body.id);
  const uploadId = typeof body.uploadId === "string" ? body.uploadId : "";
  if (!isNewsVideoId(id) || !uploadId) return fail("Thiếu hoặc sai mã lượt tải.", 400);

  if (action === "complete") {
    const parts = (Array.isArray(body.parts) ? body.parts : []).map((p: any) => ({
      partNumber: Number(p?.partNumber),
      etag: String(p?.etag || "")
    }));
    if (!parts.length || parts.some((p) => !Number.isInteger(p.partNumber) || !p.etag)) {
      return fail("Danh sách phần tệp không hợp lệ.", 400);
    }
    let size: number;
    try {
      size = (await bucket.resumeMultipartUpload(storeKey(id), uploadId).complete(parts)).size;
    } catch (err) {
      /* Lượt trước đã ghép xong nhưng phản hồi bị rớt giữa đường: trình duyệt
         gửi lại thì báo thành công thay vì bắt tải lại cả video. */
      const existing = await bucket.head(storeKey(id));
      if (!existing) throw err;
      size = existing.size;
    }
    if (size > MAX_NEWS_VIDEO_BYTES) {
      await bucket.delete(storeKey(id));
      return fail("Video vượt quá 2 GB.", 413);
    }
    return json({ success: true, url: `/api/video?id=${id}`, size });
  }

  if (action === "abort") {
    await bucket.resumeMultipartUpload(storeKey(id), uploadId).abort().catch(() => {});
    return json({ success: true });
  }

  return fail("Invalid action", 400);
}

/**
 * Phát video thẳng từ R2 (GET/HEAD /api/video), chỉ đọc đúng đoạn được xin nên
 * tệp 2 GB cũng không chiếm bộ nhớ Worker. Trả null khi không có tệp, để hàm gốc
 * trả lời lỗi như cũ.
 */
export async function streamVideo(req: Request, env: Env): Promise<Response | null> {
  if (req.method !== "GET" && req.method !== "HEAD") return null;
  const id = safeId(new URL(req.url).searchParams.get("id"), 200);
  if (!id) return null;
  const bucket = newsVideoBucket(env);
  const head = await bucket.head(storeKey(id));
  if (!head) return null;

  let stored: unknown;
  try {
    stored = JSON.parse(head.customMetadata?.nf || "{}")?.contentType;
  } catch {
    /* siêu dữ liệu hỏng: dùng kiểu mặc định */
  }
  const headers = new Headers({
    ...servedHeaders(asMime(stored, "video/mp4"), id),
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Cache-Control": "public, max-age=31536000, immutable",
    "Accept-Ranges": "bytes",
    ETag: `"${head.etag}"`
  });

  const size = head.size;
  let start = 0;
  let end = size - 1;
  const match = /^bytes=(\d*)-(\d*)$/.exec((req.headers.get("range") || "").trim());
  const partial = req.method === "GET" && match !== null && (match[1] !== "" || match[2] !== "");
  if (partial && match) {
    if (match[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(Number(match[2]), size - 1);
    } else {
      start = Math.max(size - Number(match[2]), 0);
    }
    if (start >= size || end < start) {
      headers.set("Content-Range", `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  }
  headers.set("Content-Length", String(end - start + 1));
  if (req.method === "HEAD") return new Response(null, { status: 200, headers });

  const obj = await bucket.get(storeKey(id), partial ? { range: { offset: start, length: end - start + 1 } } : undefined);
  if (!obj) return null;
  return new Response(obj.body, { status: partial ? 206 : 200, headers });
}
