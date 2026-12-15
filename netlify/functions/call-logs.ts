/**
 * API Lịch sử cuộc gọi khám từ xa.
 *
 * Phục vụ khối "Lịch sử cuộc gọi khám từ xa" nằm ngay dưới mục CMS
 * "Danh sách Đăng ký Khám bệnh & Khám Từ xa". Mỗi bản ghi lưu đủ 5 nhóm thông
 * tin nghiệp vụ: thời gian + ngày gọi, điểm tiếp nhận cuộc gọi, cán bộ nhận
 * cuộc gọi, đơn thuốc đã kê trong lượt khám và toàn bộ nội dung trò chuyện.
 *
 *   GET  /api/call-logs?limit=&roomId=&station=&q=&patientId=   danh sách lịch sử
 *        (patientId: lịch sử khám và thuốc đã kê của một người bệnh)
 *   POST /api/call-logs { action: ... }
 *        start    mở bản ghi khi cán bộ bấm tiếp nhận cuộc gọi
 *        update   cập nhật đơn thuốc / hội thoại trong lúc đang khám
 *        finish   chốt bản ghi khi kết thúc cuộc gọi
 *        clinical ghi diễn biến lâm sàng vào lượt gọi mới nhất của một phòng
 *        rx       ghi chẩn đoán, thuốc đã kê, lời dặn (lúc in đơn) vào lượt gọi
 *                 mới nhất của một phòng
 *        delete   xoá một bản ghi (chỉ Quản trị viên)
 *        import   nhập lô lịch sử khám sức khỏe từ báo cáo (chỉ Quản trị viên),
 *                 tối đa 500 bản ghi/lần, trùng mã thì bỏ qua (nhập lại an toàn)
 *        purge-import  xoá toàn bộ bản ghi đã nhập từ báo cáo (chỉ Quản trị viên)
 *   GET  ...&patientName=  tra cứu theo họ tên khi người bệnh chưa có số BHYT/CCCD
 *
 * Bản ghi chứa bệnh sử và lời thoại của bệnh nhân, nên KHÔNG có tuyến công
 * khai: mọi lượt gọi đều phải kèm phiếu phiên còn hiệu lực. Cán bộ có quyền
 * nhận cuộc gọi (video) ghi và đọc được lịch sử; riêng thao tác xoá dành cho
 * Quản trị viên.
 */
import { db } from "../../db/index.js";
import { callLogs } from "../../db/schema.js";
import { and, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { authErrorResponse, requireAnyScope, requireScope, type AuthContext } from "../lib/auth.js";
import { boundStationOf, servesAllStations } from "../lib/guard.js";

const headers = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS"
};

/* Lịch sử khám sức khỏe nhập từ báo cáo của Trung tâm Y tế khu vực Bát Xát
   (khám trực tiếp, không phải cuộc gọi). Đánh dấu bằng operatorRole "import" và
   một mã phòng chung để có thể xoá toàn bộ khi cần nhập lại. */
const IMPORT_ROLE = "import";
const IMPORT_ROOM = "nhap-ksk-ttyt-kv-batxat";
const IMPORT_STATION_CODE = "TTYT-KV-BATXAT";
const IMPORT_STATION_NAME = "TTYT khu vực Bát Xát (khám sức khỏe)";
const IMPORT_BATCH_MAX = 500;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { headers, status });

const text = (value: unknown) => String(value === undefined || value === null ? "" : value).trim();

/** Cắt bớt trường văn bản dài để một bản ghi lỗi không làm phình cơ sở dữ liệu. */
const clamp = (value: unknown, max: number) => text(value).slice(0, max);

const num = (value: unknown): number | null => {
  // null/undefined/chuỗi rỗng phải trả về null, KHÔNG phải 0: Number(null) === 0
  // sẽ ghi mốc thời gian rỗng thành 1970 và làm sai thời lượng cuộc gọi.
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * Cột clinical_notes (diễn biến lâm sàng) thêm ngày 01/12/2026 bằng bản di trú
 * 20261201085447_add_call_log_clinical_notes. Trên Cloudflare bản di trú không
 * tự chạy, nên lần đầu cần tới mã tự thêm cột (an toàn khi cột đã có).
 */
let clinicalNotesColumnReady = false;
async function ensureClinicalNotesColumn(): Promise<void> {
  if (clinicalNotesColumnReady) return;
  await db.execute(sql`ALTER TABLE "call_logs" ADD COLUMN IF NOT EXISTS "clinical_notes" text`);
  clinicalNotesColumnReady = true;
}

/**
 * Cán bộ trực (quyền video) được ghi và đọc lịch sử cuộc gọi; Quản trị viên
 * cũng vào được kể cả khi tài khoản không bật quyền nhận cuộc gọi.
 */
async function requireCallAccess(req: Request): Promise<AuthContext> {
  // Cán bộ điểm trạm (phiếu "station") ghi nhật ký cho cuộc gọi trạm mình nhận.
  return await requireAnyScope(req, ["video", "station", "admin"]);
}

/**
 * Chuẩn hoá nội dung trò chuyện về JSON gọn: chỉ giữ người nói, nội dung và
 * mốc thời gian. Ảnh/tệp đính kèm trong khung chat được rút thành nhãn văn bản
 * thay vì lưu nguyên chuỗi base64.
 */
function normalizeTranscript(raw: unknown): { json: string; count: number } {
  let list: unknown = raw;
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch (err) {
      list = [];
    }
  }
  if (!Array.isArray(list)) return { json: "[]", count: 0 };

  const cleaned = list.slice(-500).map((item: any) => {
    let body = text(item && item.text);
    // Ảnh/tệp gửi kèm đi vào chat dưới dạng thẻ HTML data-URI: thay bằng nhãn.
    body = body
      .replace(/<img[^>]*>/gi, "[Hình ảnh đính kèm]")
      .replace(/<a[^>]*>([\s\S]*?)<\/a>/gi, "[Tệp đính kèm: $1]")
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<[^>]+>/g, "")
      .trim();
    return {
      sender: clamp(item && item.sender, 120) || "Không rõ",
      text: body.slice(0, 2000),
      at: clamp(item && item.at, 40)
    };
  });

  return { json: JSON.stringify(cleaned), count: cleaned.length };
}

/** Dựng phần dữ liệu ghi xuống bảng từ nội dung mà giao diện gửi lên. */
function buildRecord(body: any, auth: AuthContext) {
  const startedAt = num(body.startedAt);
  const endedAt = num(body.endedAt);
  const transcript = body.chatTranscript === undefined ? null : normalizeTranscript(body.chatTranscript);

  const record: Record<string, unknown> = {
    roomId: clamp(body.roomId, 200),
    appointmentId: clamp(body.appointmentId, 120) || null,
    patientName: clamp(body.patientName, 200) || null,
    patientId: clamp(body.patientId, 60) || null,
    stationCode: clamp(body.stationCode, 60) || null,
    stationName: clamp(body.stationName, 200) || null,
    /* Cán bộ nhận cuộc gọi luôn lấy từ phiếu phiên, không lấy theo tên mà
       trình duyệt gửi lên: nhật ký phải trung thực với tài khoản đã đăng nhập. */
    operatorName: auth.user.name,
    operatorUsername: auth.user.username,
    operatorRole: auth.user.role,
    callDate: clamp(body.callDate, 40) || null,
    callTime: clamp(body.callTime, 40) || null,
    diagnosis: clamp(body.diagnosis, 4000) || null,
    treatmentPlan: clamp(body.treatmentPlan, 4000) || null,
    prescription: clamp(body.prescription, 8000) || null,
    doctorAdvice: clamp(body.doctorAdvice, 4000) || null,
    signerName: clamp(body.signerName, 200) || null,
    clinicalNotes: clamp(body.clinicalNotes, 8000) || null,
    vitalsJson: body.vitals ? JSON.stringify(body.vitals).slice(0, 4000) : null
  };

  if (startedAt !== null) record.startedAt = startedAt;
  if (endedAt !== null) record.endedAt = endedAt;
  if (startedAt !== null && endedAt !== null) {
    record.durationSec = Math.max(0, Math.round((endedAt - startedAt) / 1000));
  }
  if (transcript) {
    record.chatTranscript = transcript.json;
    record.chatCount = transcript.count;
  }

  // Bỏ các trường rỗng khi cập nhật để không xoá mất dữ liệu đã ghi trước đó.
  return record;
}

export default async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers, status: 204 });

  try {
    const auth = await requireCallAccess(req);
    await ensureClinicalNotesColumn();

    if (req.method === "GET") {
      const url = new URL(req.url);
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 200, 1), 500);
      const roomId = text(url.searchParams.get("roomId"));
      const station = text(url.searchParams.get("station"));
      const q = text(url.searchParams.get("q"));
      // Tra cứu lịch sử khám của một người bệnh theo số BHYT/CCCD (khớp đúng số).
      const patientId = clamp(url.searchParams.get("patientId"), 60).replace(/\s+/g, "");
      // Tra cứu theo họ tên (khớp đúng cả họ tên, không phân biệt hoa thường).
      const patientName = clamp(url.searchParams.get("patientName"), 200).replace(/\s+/g, " ");
      const lookup = Boolean(patientId || patientName);

      const filters: SQL[] = [];
      /* Cán bộ điểm trạm chỉ đọc nhật ký của trạm mình (hoặc cuộc gọi chính mình
         nhận). Bản ghi chứa đơn thuốc và toàn văn trò chuyện với người bệnh.
         Khi tra cứu lịch sử của một người bệnh cụ thể, cán bộ trạm được xem thêm
         lịch sử khám sức khỏe nhập từ báo cáo của TTYT khu vực (dùng chung). */
      if (!servesAllStations(auth)) {
        const own = [
          eq(callLogs.stationCode, boundStationOf(auth) || "__none__"),
          eq(callLogs.operatorUsername, auth.user.username)
        ];
        if (lookup) own.push(eq(callLogs.operatorRole, IMPORT_ROLE));
        filters.push(or(...own) as SQL);
      }
      if (patientName) filters.push(ilike(callLogs.patientName, patientName.replace(/[%_\\]/g, "\\$&")));
      if (roomId) filters.push(eq(callLogs.roomId, roomId));
      if (station) filters.push(eq(callLogs.stationCode, station));
      if (patientId) filters.push(ilike(callLogs.patientId, patientId.replace(/[%_\\]/g, "\\$&")));
      if (q) {
        const like = `%${q}%`;
        filters.push(
          or(
            ilike(callLogs.patientName, like),
            ilike(callLogs.operatorName, like),
            ilike(callLogs.roomId, like),
            ilike(callLogs.stationName, like)
          ) as SQL
        );
      }

      const rows = await db
        .select()
        .from(callLogs)
        .where(filters.length ? and(...filters) : undefined)
        .orderBy(desc(callLogs.ts))
        .limit(limit);

      return json({ success: true, callLogs: rows });
    }

    if (req.method === "POST") {
      const body = await req.json().catch(() => null);
      if (!body || typeof body !== "object") {
        return json({ success: false, error: "Nội dung yêu cầu không hợp lệ." }, 400);
      }

      const action = text((body as any).action) || "update";
      const id = clamp((body as any).id, 120);

      if (action === "import") {
        // Nhập hàng loạt hồ sơ khám: chỉ Quản trị viên.
        const admin = await requireScope(req, "admin");
        const list = Array.isArray((body as any).records) ? (body as any).records : null;
        if (!list || !list.length) return json({ success: false, error: "Không có bản ghi nào để nhập." }, 400);
        if (list.length > IMPORT_BATCH_MAX) {
          return json({ success: false, error: `Mỗi lần nhập tối đa ${IMPORT_BATCH_MAX} bản ghi.` }, 400);
        }
        const values = [] as any[];
        let invalid = 0;
        for (const r of list) {
          const rid = clamp(r && r.id, 120);
          const name = clamp(r && r.patientName, 200).replace(/\s+/g, " ");
          const at = num(r && r.examAt);
          if (!/^ksk-[a-z0-9]{8,40}$/.test(rid) || !name || at === null) { invalid++; continue; }
          const vitals = {
            ...(r.vitals && typeof r.vitals === "object" ? r.vitals : {}),
            dob: clamp(r.dob, 20), gender: clamp(r.gender, 20), address: clamp(r.address, 300),
            workplace: clamp(r.workplace, 300), source: clamp(r.source, 120)
          };
          values.push({
            id: rid,
            roomId: IMPORT_ROOM,
            patientName: name,
            patientId: clamp(r.patientId, 60).replace(/\s+/g, "").toUpperCase() || null,
            stationCode: IMPORT_STATION_CODE,
            stationName: IMPORT_STATION_NAME,
            operatorName: clamp(r.doctor, 200) || "Không rõ",
            operatorUsername: `nhap:${admin.user.username}`.slice(0, 120),
            operatorRole: IMPORT_ROLE,
            callDate: clamp(r.examDate, 40) || null,
            callTime: "Khám sức khỏe",
            startedAt: at,
            endedAt: at,
            durationSec: 0,
            diagnosis: clamp(r.diagnosis, 4000) || null,
            clinicalNotes: clamp(r.clinicalNotes, 8000) || null,
            vitalsJson: JSON.stringify(vitals).slice(0, 4000),
            chatTranscript: "[]",
            chatCount: 0,
            status: "COMPLETED",
            ts: at
          });
        }
        let inserted = 0;
        if (values.length) {
          const rows = await db.insert(callLogs).values(values).onConflictDoNothing().returning({ id: callLogs.id });
          inserted = rows.length;
        }
        return json({ success: true, received: list.length, inserted, skipped: values.length - inserted, invalid });
      }

      if (action === "purge-import") {
        await requireScope(req, "admin");
        const gone = await db.delete(callLogs)
          .where(and(eq(callLogs.operatorRole, IMPORT_ROLE), eq(callLogs.roomId, IMPORT_ROOM)))
          .returning({ id: callLogs.id });
        return json({ success: true, deleted: gone.length });
      }

      if (action === "delete") {
        // Xoá nhật ký là thao tác nhạy cảm: chỉ Quản trị viên được phép.
        await requireScope(req, "admin");
        if (!id) return json({ success: false, error: "Thiếu mã bản ghi cần xoá." }, 400);
        await db.delete(callLogs).where(eq(callLogs.id, id));
        return json({ success: true });
      }

      /* Diễn biến lâm sàng do cán bộ điểm trạm ghi ở bảng điều khiển trạm: máy
         trạm không giữ mã bản ghi nhật ký nên ghi theo mã phòng, vào lượt gọi
         mới nhất của phòng đó. Chỉ lưu hồ sơ, không in lên đơn thuốc. */
      if (action === "clinical" || action === "rx") {
        const roomId = clamp((body as any).roomId, 200);
        if (!roomId) return json({ success: false, error: "Thiếu mã phòng khám." }, 400);
        const latest = await db
          .select()
          .from(callLogs)
          .where(eq(callLogs.roomId, roomId))
          .orderBy(desc(callLogs.ts))
          .limit(1);
        if (!latest.length) return json({ success: false, code: "NOT_FOUND", error: "Chưa có lượt cuộc gọi của phòng này." }, 404);
        const row = latest[0];
        if (!servesAllStations(auth)) {
          const own = row.operatorUsername === auth.user.username
            || (row.stationCode && String(row.stationCode).toUpperCase() === boundStationOf(auth));
          if (!own) {
            return json({ success: false, code: "STATION_MISMATCH", error: "Nhật ký cuộc gọi này không thuộc điểm trạm của tài khoản." }, 403);
          }
        }
        if (action === "clinical") {
          const notes = clamp((body as any).clinicalNotes, 8000);
          await db.update(callLogs).set({ clinicalNotes: notes || null }).where(eq(callLogs.id, row.id));
          return json({ success: true, id: row.id });
        }
        /* Đơn chỉnh lần cuối trong cửa sổ in A5 là đơn người bệnh cầm về: ghi
           đè các trường có nội dung, trường bỏ trống giữ giá trị đã lưu. */
        const b = body as any;
        const patch: Record<string, unknown> = {};
        const put = (key: string, value: string) => { if (value) patch[key] = value; };
        put("diagnosis", clamp(b.diagnosis, 4000));
        put("treatmentPlan", clamp(b.treatmentPlan, 4000));
        put("prescription", clamp(b.prescription, 8000));
        put("doctorAdvice", clamp(b.doctorAdvice, 4000));
        put("signerName", clamp(b.signerName, 200));
        put("patientId", clamp(b.patientId, 60));
        put("patientName", clamp(b.patientName, 200));
        if (!Object.keys(patch).length) return json({ success: true, id: row.id, unchanged: true });
        await db.update(callLogs).set(patch as any).where(eq(callLogs.id, row.id));
        return json({ success: true, id: row.id });
      }

      if (!id) return json({ success: false, error: "Thiếu mã bản ghi lịch sử cuộc gọi." }, 400);
      const record = buildRecord(body, auth);
      if (!record.roomId) return json({ success: false, error: "Thiếu mã phòng khám." }, 400);

      const existing = await db.select().from(callLogs).where(eq(callLogs.id, id));
      if (existing.length && !servesAllStations(auth)) {
        const row = existing[0];
        const own = row.operatorUsername === auth.user.username
          || (row.stationCode && String(row.stationCode).toUpperCase() === boundStationOf(auth));
        if (!own) {
          return json({ success: false, code: "STATION_MISMATCH", error: "Nhật ký cuộc gọi này không thuộc điểm trạm của tài khoản." }, 403);
        }
      }

      if (action === "start") {
        if (existing.length) {
          return json({ success: true, id, already: true });
        }
        await db.insert(callLogs).values({
          ...(record as any),
          id,
          status: "IN_CALL",
          ts: Date.now()
        });
        return json({ success: true, id });
      }

      // update / finish: chỉ ghi đè các trường thực sự có nội dung.
      const patch: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(record)) {
        if (value !== null && value !== undefined && value !== "") patch[key] = value;
      }
      if (action === "finish") {
        patch.status = "COMPLETED";
        if (patch.endedAt === undefined) patch.endedAt = Date.now();
      }

      if (!existing.length) {
        await db.insert(callLogs).values({
          ...(patch as any),
          id,
          roomId: record.roomId as string,
          status: action === "finish" ? "COMPLETED" : "IN_CALL",
          ts: Date.now()
        });
        return json({ success: true, id, created: true });
      }

      await db.update(callLogs).set(patch as any).where(eq(callLogs.id, id));
      return json({ success: true, id });
    }

    return json({ success: false, error: "Method not allowed" }, 405);
  } catch (err: any) {
    const authResponse = authErrorResponse(err, headers);
    if (authResponse) return authResponse;
    console.error("call-logs", err?.name || "Error", err?.cause?.code || err?.code || "");
    return json({ success: false, error: "Lỗi máy chủ lịch sử cuộc gọi." }, 500);
  }
};

export const config = {
  path: "/api/call-logs"
};
