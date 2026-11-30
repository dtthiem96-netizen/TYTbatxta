import { db } from "../../db/index.js";
import { telehealthPeers, telehealthRooms, telehealthSignals, appointments } from "../../db/schema.js";
import { and, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { ringPlan, ringTimeoutSec, stationFromRoomId, stationMapCached, stationRoomId, type StationRow } from "../lib/stations.js";
import { pushToDoctors, pushToStation } from "../lib/push.js";
import { authErrorResponse, requireAnyScope, scopesFor, type AuthContext } from "../lib/auth.js";
import { clientIp, throttle } from "../lib/guard.js";

/**
 * Signaling WebRTC không dùng WebSocket (Netlify không giữ kết nối socket lâu dài).
 * Mỗi thành viên trong phòng khám gửi/nhận bản tin signaling qua HTTP:
 *   - POST /api/signal  { action: 'join' | 'signal' | 'leave' | 'vitals' | 'notes' | 'complete', ... }
 *   - POST /api/signal  { action: 'standby', roomId: '__lobby__', peerId, name }
 *   - POST /api/signal  { action: 'accept', roomId, peerId, name }           (giành quyền tiếp nhận)
 *   - POST /api/signal  { action: 'decline', roomId, peerId }                (từ chối -> leo thang ngay)
 *   - POST /api/signal  { action: 'consult', roomId, peerId, note, cancel }  (điểm trạm mời/huỷ mời tuyến trên)
 *   - GET  /api/signal?roomId=...&peerId=...&cursor=...   (long-poll ngắn, trả về bản tin mới)
 *   - GET  /api/signal?action=rooms                       (danh sách phòng đang chờ bác sĩ)
 *   - GET  /api/signal?action=rooms&wait=1&sig=...        (long-poll hàng đợi: trả ngay khi hàng đợi đổi)
 *   - GET  /api/signal?action=on-duty                     (số cán bộ đang trực, cho màn hình người dân)
 *
 * PHÒNG KHÁM BA BÊN
 * -----------------
 * Một phòng khám chứa đồng thời ba vai: người dân gọi tới, Bảng điều khiển của
 * điểm trạm và Bác sĩ tuyến trên. Máy chủ không ghép cặp hai người nữa mà trả về
 * DANH SÁCH thành viên đang có trong phòng; bên vừa vào tự mở một kết nối ngang
 * hàng riêng tới từng người đã ở trong phòng (mô hình lưới - mesh). Nhờ đó mọi
 * bản tin offer/answer/ICE đều phải ghi rõ `to` là peerId người nhận, không còn
 * phát tán cho cả phòng như khi chỉ có hai bên.
 *
 * ĐIỀU HƯỚNG THEO ĐIỂM TRẠM
 * -------------------------
 * Mỗi cuộc gọi mang theo mã điểm trạm người dân đã chọn. Máy chủ không chạy tiến
 * trình nền nào để leo thang: trạng thái đổ chuông được SUY RA từ mốc thời gian
 * `ringing_since` ở mỗi lượt quét hàng đợi (xem ringPlan trong netlify/lib/stations.ts).
 * Nhờ vậy cơ chế hoạt động đúng trên nền serverless, nơi không có tiến trình nào
 * sống sót giữa hai lần gọi hàm.
 *
 * Việc tiếp nhận đi qua MỘT câu lệnh UPDATE có điều kiện: chỉ cuộc gọi còn ở
 * trạng thái chờ mới bị đổi sang ACCEPTED, nên khi hai cán bộ bấm cùng lúc thì
 * đúng một người thắng và người kia nhận được thông báo "đã có người tiếp nhận".
 *
 * "ĐÃ CÓ NGƯỜI NHẬN" KHÔNG PHẢI LÀ "PHÒNG ĐÃ ĐÓNG"
 * ------------------------------------------------
 * Lượt tiếp nhận chỉ chống HAI CÁN BỘ ĐIỂM TRẠM cùng lao vào một bệnh nhân. Bác
 * sĩ tuyến trên là bên thứ ba của chính buổi khám đó, không phải người tranh
 * lượt: khi cuộc gọi đã có cán bộ trạm nhận, tuyến trên vào phòng theo lối "hội
 * chẩn" (`consult`) - không đụng tới cột routing_state, không cướp lượt của ai,
 * và cả ba bên nằm trong CÙNG một `ROOM-XX`. Chính người đã nhận cuộc gọi mở
 * lại phòng của mình cũng đi qua lối này (rejoin) thay vì bị chặn.
 *
 * Chiều ngược lại là `action: 'consult'`: cán bộ điểm trạm đang khám bấm "Mời
 * bác sĩ tuyến trên", máy chủ ghi lời mời vào hồ sơ phòng và gõ cửa mọi tài
 * khoản có quyền `doctor`. Lời mời nằm trong bảng phòng chứ không trong hộp thư
 * signaling, nên bác sĩ mở Module muộn vài phút vẫn thấy nó còn treo.
 *
 * MỖI CÁN BỘ CHỈ VÀO ĐƯỢC PHÒNG GỌI CỦA ĐIỂM TRẠM ĐƯỢC CMS CHỈ ĐỊNH
 * -----------------------------------------------------------------
 * Người dân gọi tới thì không cần đăng nhập, nhưng ba hành động của phía cán bộ
 * - vào phòng với vai station/doctor, bật trực (standby) và tiếp nhận (accept) -
 * đều đòi phiếu phiên hợp lệ. Điểm trạm được lấy TỪ HỒ SƠ TÀI KHOẢN
 * (users.station_code do CMS Quản trị gán), không lấy từ nội dung yêu cầu, nên
 * sửa mã trạm hay vai trò trong lời gọi cũng không mở được phòng của trạm khác.
 * Tài khoản có phạm vi "doctor" (bác sĩ tuyến trên) hoặc "admin" là ngoại lệ có
 * chủ đích: tuyến trên phải hỗ trợ được mọi điểm trạm.
 */

// Phòng ảo giữ danh sách cán bộ/bác sĩ đang trực (không phải phòng khám thật).
const LOBBY_ROOM = "__lobby__";

/* =============================================================================
   VAI GIÁM SÁT NGẦM CỦA CMS QUẢN TRỊ - "cms_admin"
   -----------------------------------------------------------------------------
   Quản trị viên vào một phòng khám đang diễn ra để kiểm tra chất lượng buổi
   khám. Yêu cầu nghiệp vụ là ba bên còn lại KHÔNG được biết có người thứ tư:

     1. Không bản tin "peer-joined" / "peer-left"  -> máy người dân, điểm trạm và
        bác sĩ không phát chuông báo, không in dòng "… đã vào phòng" lên khung
        trao đổi, vì chúng chưa từng nhận được sự kiện nào.
     2. Không nằm trong danh sách thành viên trả về cho người khác -> khung hình,
        dải ô nhỏ, số đếm "N bên trong phòng khám" đều không đổi.
     3. Không phát luồng: micro và camera bị khoá cứng ngay tại MÁY CHỦ, không
        chỉ ở giao diện. Mọi lời mời/trả lời WebRTC do vai này gửi phải là
        recvonly/inactive, và mọi bản tin nghiệp vụ (chat, sinh hiệu, ghi chép,
        kết thúc lượt khám) đều bị từ chối.

   Điều kiện 3 phải nằm ở máy chủ mới có giá trị: khoá nút bấm trên giao diện chỉ
   ngăn được người dùng bình thường, không ngăn được một phiên đã sửa mã trang.
   ========================================================================== */
const GHOST_ROLE = "cms_admin";

function isGhostRole(role: unknown): boolean {
  return String(role || "") === GHOST_ROLE;
}

/** Bản tin WebRTC thuần tuý - vai giám sát chỉ được gửi đúng ba loại này. */
const RTC_SIGNAL_TYPES = ["offer", "answer", "ice"];

/**
 * Mô tả phiên (SDP) này có phát luồng đi hay không.
 *
 * Mỗi khối "m=" là một luồng. Không ghi hướng thì mặc định của WebRTC là
 * sendrecv, nên thiếu dòng hướng cũng bị tính là ĐANG PHÁT. Vai giám sát chỉ
 * được phép recvonly/inactive trên mọi khối, đó chính là "khoá cứng micro và
 * camera" ở tầng máy chủ.
 */
function sdpPublishesMedia(sdp: unknown): boolean {
  const sections = String(sdp || "").split(/^m=/m).slice(1);
  if (!sections.length) return false;
  return sections.some((section) => !/^a=(recvonly|inactive)\s*$/m.test(section));
}
const PEER_TTL_MS = 45_000;
const SIGNAL_TTL_MS = 180_000;
// Giữ dưới ngưỡng timeout 10s của Netlify Functions.
const POLL_WINDOW_MS = 7_000;
/*
 * Nhịp quét bản tin trong một lượt long-poll, thay đổi theo thời điểm.
 *
 * Toàn bộ việc bắt tay WebRTC (offer -> answer -> ICE) diễn ra trong khoảng một
 * giây đầu của lượt chờ; càng về sau thì kênh chỉ còn nằm im đợi sự kiện. Nên
 * quét rất dày ở đầu lượt để hình lên nhanh, rồi giãn ra để không phải hỏi cơ sở
 * dữ liệu vô ích - tổng số truy vấn mỗi lượt vẫn xấp xỉ mức cũ (nhịp cố định
 * 250ms), nhưng độ trễ bắt tay giảm khoảng ba lần.
 */
const POLL_FAST_INTERVAL_MS = 80;
const POLL_FAST_PHASE_MS = 1_200;
const POLL_SLOW_INTERVAL_MS = 300;

function pollInterval(elapsedMs: number) {
  return elapsedMs < POLL_FAST_PHASE_MS ? POLL_FAST_INTERVAL_MS : POLL_SLOW_INTERVAL_MS;
}

/** Thời gian được giữ yêu cầu chờ bản tin: mặc định POLL_WINDOW_MS, hold=0 là trả ngay. */
function holdWindow(url: URL) {
  const raw = url.searchParams.get("hold");
  if (raw === null) return POLL_WINDOW_MS;
  const ms = Number(raw);
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.min(ms, POLL_WINDOW_MS);
}

const headers = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store"
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { headers, status });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function pruneStale(now: number) {
  // Hai lệnh xoá không phụ thuộc nhau: chạy song song để lượt quét hàng đợi trả
  // về sớm hơn, cuộc gọi mới hiện lên máy cán bộ nhanh hơn tương ứng.
  await Promise.all([
    db.delete(telehealthPeers).where(lt(telehealthPeers.lastSeen, now - PEER_TTL_MS)),
    db.delete(telehealthSignals).where(lt(telehealthSignals.ts, now - SIGNAL_TTL_MS))
  ]);
}

async function currentSeq(): Promise<number> {
  const rows = await db
    .select({ seq: sql<number>`coalesce(max(${telehealthSignals.seq}), 0)` })
    .from(telehealthSignals);
  return Number(rows[0]?.seq ?? 0);
}

async function activePeers(roomId: string, now: number) {
  return db
    .select()
    .from(telehealthPeers)
    .where(and(eq(telehealthPeers.roomId, roomId), gt(telehealthPeers.lastSeen, now - PEER_TTL_MS)));
}

/** Một bản ghi thành viên theo mã đầu cầu (dùng để biết vai thật của người gửi). */
async function getPeer(peerId: string) {
  const rows = await db.select().from(telehealthPeers).where(eq(telehealthPeers.id, peerId));
  return rows[0] || null;
}

/* CHỈ THÀNH VIÊN CỦA PHÒNG MỚI ĐỌC/GHI ĐƯỢC PHÒNG ĐÓ (chống IDOR)
   Trước Module 0, ai biết mã phòng cũng tự đặt một peerId bất kỳ rồi đọc được
   họ tên, số CCCD, sinh hiệu, ghi chép của người bệnh, hoặc ghi sinh hiệu giả
   vào phòng. Nay peerId phải là một thành viên đã vào phòng qua lệnh "join"
   (vai người dân, cán bộ hay giám sát đều ghi một dòng telehealth_peers). */
async function isRoomMember(roomId: string, peerId: string): Promise<boolean> {
  const peer = await getPeer(peerId);
  return Boolean(peer && peer.roomId === roomId);
}

const notInRoom = () =>
  json({ ok: false, code: "NOT_IN_ROOM", error: "Phiên kết nối không thuộc phòng khám này. Vui lòng vào lại phòng." }, 403);

/** Người dân bắt đầu cuộc gọi: 30 lượt vào phòng / 10 phút / IP. */
const PATIENT_JOIN_LIMIT = 30;
const PATIENT_JOIN_WINDOW_MS = 10 * 60 * 1000;

async function getRoom(roomId: string) {
  const rows = await db.select().from(telehealthRooms).where(eq(telehealthRooms.id, roomId));
  return rows[0] || null;
}

async function pushSignal(input: {
  roomId: string;
  fromPeer: string;
  toPeer?: string | null;
  type: string;
  payload?: unknown;
  now: number;
}) {
  await db.insert(telehealthSignals).values({
    roomId: input.roomId,
    fromPeer: input.fromPeer,
    toPeer: input.toPeer || null,
    type: input.type,
    payload: input.payload === undefined ? null : JSON.stringify(input.payload),
    ts: input.now
  });
}

async function touchRoom(roomId: string, patch: Record<string, unknown>, now: number) {
  const existing = await getRoom(roomId);
  if (existing) {
    await db
      .update(telehealthRooms)
      .set({ ...patch, updatedAt: now })
      .where(eq(telehealthRooms.id, roomId));
  } else {
    await db.insert(telehealthRooms).values({ id: roomId, updatedAt: now, ...patch } as never);
  }
}

/**
 * Số cán bộ/bác sĩ đang trực (đăng nhập CMS và mở kênh tiếp nhận cuộc gọi).
 *
 * Ngoài tổng số còn tách theo từng điểm trạm: màn hình người dân cần biết
 * "trạm này có người trực" chứ không phải "toàn hệ thống có người trực".
 */
async function countOnDuty(now: number) {
  const rows = await db
    .select()
    .from(telehealthPeers)
    .where(and(eq(telehealthPeers.roomId, LOBBY_ROOM), gt(telehealthPeers.lastSeen, now - PEER_TTL_MS)));

  const byStation: Record<string, number> = {};
  for (const row of rows) {
    const code = row.stationCode || "";
    if (!code) continue;
    byStation[code] = (byStation[code] || 0) + 1;
  }
  return { count: rows.length, names: rows.map((r) => r.name), byStation };
}

/** Trạng thái coi như "chưa ai nhận" - còn nằm trong tầm đổ chuông. */
const RINGING_STATES = ["WAITING", "RINGING", "ESCALATED"];

/** Danh sách phòng khám đang mở kèm thông tin để bác sĩ quyết định tiếp nhận. */
async function listRooms(now: number, stations: Map<string, StationRow>) {
  const peers = await db
    .select()
    .from(telehealthPeers)
    .where(gt(telehealthPeers.lastSeen, now - PEER_TTL_MS));

  const grouped = new Map<string, typeof peers>();
  for (const peer of peers) {
    if (peer.roomId === LOBBY_ROOM) continue;
    /* Quản trị đang giám sát ngầm không phải một bên tham gia: không tính vào số
       người trong phòng, không làm cuộc gọi trông như "đã có người tiếp nhận". */
    if (isGhostRole(peer.role)) continue;
    const entry = grouped.get(peer.roomId) || ([] as typeof peers);
    entry.push(peer);
    grouped.set(peer.roomId, entry);
  }

  const roomIds = Array.from(grouped.keys());
  if (!roomIds.length) return [];

  // Một truy vấn cho tất cả phòng thay vì mỗi phòng một lượt hỏi. Với hàng đợi
  // vài chục cuộc gọi, cách cũ (N+1) là phần chậm nhất của lượt quét hàng đợi.
  const roomRows = await db.select().from(telehealthRooms).where(inArray(telehealthRooms.id, roomIds));
  const roomById = new Map(roomRows.map((r) => [r.id, r]));

  const rooms = [];
  for (const [roomId, entry] of grouped.entries()) {
    const room = roomById.get(roomId) || null;
    const waiting = entry.filter((p) => p.role !== "doctor");
    const since = waiting.length ? Math.min(...waiting.map((p) => Number(p.lastSeen))) : now;

    /* Mã trạm lấy từ cột dữ liệu; cuộc gọi tạo trước khi có tính năng này thì
       đọc ngược từ quy ước đặt tên phòng cũ, nên hàng đợi không bị mất bản ghi. */
    const stationCode = room?.stationCode || stationFromRoomId(roomId, stations.keys());
    const station = stationCode ? stations.get(stationCode) || null : null;
    const routingState = String(room?.routingState || "WAITING").toUpperCase();

    // Chỉ cuộc gọi chưa ai nhận mới cần tính xem đang đổ chuông tới đâu.
    const plan = RINGING_STATES.includes(routingState)
      ? ringPlan(stationCode, Number(room?.ringingSince || since), stations, now)
      : null;

    rooms.push({
      roomId,
      patientName: room?.patientName || null,
      patientId: room?.patientId || null,
      symptoms: room?.symptoms || null,
      status: room?.status || "WAITING",
      vitals: room?.vitals ? JSON.parse(room.vitals) : null,
      // --- Điều hướng theo điểm trạm ---
      stationCode,
      stationName: station?.stationName || "",
      routingState,
      acceptedBy: room?.acceptedBy || "",
      acceptedName: room?.acceptedName || "",
      // Trạm đang đổ chuông ở thời điểm này (khác stationCode nghĩa là đã chuyển dự phòng).
      ringingStation: plan ? plan.stationCode : "",
      // Mức ưu tiên cao nhất đang được gọi: 1 = mới chỉ trực chính, 2 = đã lan sang trực phụ...
      ringMaxPriority: plan ? plan.maxPriority : 0,
      ringRemainingSec: plan ? plan.remainingSec : 0,
      ringingSince: Number(room?.ringingSince || since),
      escalated: plan ? plan.escalated : false,
      // Đã gọi hết vòng mà không ai nhận: hàng đợi tô đỏ và báo Quản trị.
      exhausted: plan ? plan.exhausted : false,
      hasDoctor: entry.some((p) => p.role === "doctor"),
      // Ai đang thực sự có mặt: Module Bác sĩ tuyến trên đọc ba cờ này để biết
      // nên "Tiếp nhận cuộc gọi" (chưa ai nhận) hay "Vào hội chẩn" (trạm đang khám).
      hasStation: entry.some((p) => p.role === "station"),
      hasPatient: entry.some((p) => p.role === "patient"),
      // --- Lời mời hội chẩn tuyến trên ---
      consultRequested: Boolean(room?.consultRequestedAt),
      consultRequestedAt: Number(room?.consultRequestedAt || 0),
      consultRequestedBy: room?.consultRequestedBy || "",
      consultNote: room?.consultNote || "",
      // Số bên đang có mặt trong phòng - màn hình tiếp nhận dùng để biết cuộc gọi
      // đã đủ ba bên (người dân + điểm trạm + tuyến trên) hay còn thiếu ai.
      participants: entry.length,
      since,
      waiting: waiting.map((p) => ({ name: p.name, role: p.role, since: Number(p.lastSeen) }))
    });
  }
  return rooms;
}

/**
 * Vân tay của hàng đợi: chỉ đổi khi có cuộc gọi vào/ra, đổi trạng thái, đổi số
 * bên tham gia hoặc đổi số cán bộ đang trực. Máy tiếp nhận gửi kèm vân tay của
 * lần quét trước; máy chủ giữ yêu cầu cho tới khi vân tay khác đi rồi mới trả
 * lời, nên cuộc gọi mới hiện ra gần như tức thì thay vì đợi hết một chu kỳ quét.
 */
function queueSignature(rooms: Array<Record<string, unknown>>, onDuty: { count: number; byStation: Record<string, number> }) {
  /* Có thêm trạng thái điều hướng, trạm đang đổ chuông và mức ưu tiên: một bước
     leo thang cũng làm vân tay đổi, nên máy đang chờ được đánh thức ngay khi
     cuộc gọi lan tới mình. Cố ý KHÔNG đưa ringRemainingSec vào - số giây đếm
     ngược đổi liên tục sẽ phá tác dụng của long-poll; giao diện tự đếm lùi. */
  const parts = rooms
    .map(
      (r) =>
        `${r.roomId}:${r.status}:${r.routingState}:${r.ringingStation || ""}:${r.ringMaxPriority || 0}:${
          r.hasDoctor ? 1 : 0
        }:${r.consultRequested ? 1 : 0}:${r.participants}`
    )
    .sort();
  const duty = Object.keys(onDuty.byStation)
    .sort()
    .map((code) => `${code}=${onDuty.byStation[code]}`)
    .join(";");
  return `${onDuty.count}|${duty}|${parts.join(",")}`;
}

async function fetchMessages(roomId: string, peerId: string, cursor: number) {
  const rows = await db
    .select()
    .from(telehealthSignals)
    .where(
      and(
        eq(telehealthSignals.roomId, roomId),
        gt(telehealthSignals.seq, cursor),
        or(eq(telehealthSignals.toPeer, peerId), isNull(telehealthSignals.toPeer))
      )
    )
    .orderBy(telehealthSignals.seq);

  const mine = rows.filter((row) => row.fromPeer !== peerId);
  if (!mine.length) return [];

  /* Bản tin do vai giám sát gửi được đóng dấu ngay tại máy chủ. Trình duyệt nhận
     lời mời kết nối từ một mã lạ sẽ dựa vào dấu này để mở kết nối ẨN: có nhận
     hình/tiếng gửi đi, nhưng không thêm ô hình, không đổi số đếm, không báo gì.
     Dấu do MÁY CHỦ đóng chứ không lấy theo lời khai của bên gửi - nếu tin lời
     khai thì bất kỳ ai cũng tự xưng là giám sát để ẩn mình khỏi phòng khám. */
  const ghosts = await db
    .select({ id: telehealthPeers.id })
    .from(telehealthPeers)
    .where(and(eq(telehealthPeers.roomId, roomId), eq(telehealthPeers.role, GHOST_ROLE)));
  const ghostIds = new Set(ghosts.map((g) => g.id));

  return mine.map((row) => ({
    seq: Number(row.seq),
    from: row.fromPeer,
    type: row.type,
    payload: row.payload ? JSON.parse(row.payload) : null,
    ...(ghostIds.has(row.fromPeer) ? { ghost: true } : {})
  }));
}

/** Một ảnh chụp hàng đợi kèm vân tay để so sánh giữa hai lượt quét. */
async function queueSnapshot(now: number) {
  const stations = await stationMapCached(now);
  const [rooms, onDuty] = await Promise.all([listRooms(now, stations), countOnDuty(now)]);
  return { rooms, onDuty, sig: queueSignature(rooms, onDuty) };
}

/** Thông tin phòng khám trả về cho mọi thành viên đang ở trong phòng. */
function roomView(
  room: NonNullable<Awaited<ReturnType<typeof getRoom>>>,
  stations: Map<string, StationRow>,
  now: number
) {
  const routingState = String(room.routingState || "WAITING").toUpperCase();

  /* Bậc thang leo thang được suy ra tại chỗ từ mốc bắt đầu đổ chuông, giống hệt
     cách hàng đợi của cán bộ tính - nhờ vậy hai màn hình luôn nói cùng một câu
     mà không cần đồng bộ thêm trạng thái nào. */
  const plan = RINGING_STATES.includes(routingState)
    ? ringPlan(room.stationCode || "", Number(room.ringingSince || now), stations, now)
    : null;
  const ringingCode = plan ? plan.stationCode : room.ringingStation || room.stationCode || "";

  return {
    status: room.status,
    patientName: room.patientName,
    patientId: room.patientId || "",
    vitals: room.vitals ? JSON.parse(room.vitals) : null,
    notes: room.notes || "",
    stationCode: room.stationCode || "",
    stationName: stations.get(room.stationCode || "")?.stationName || "",
    routingState,
    ringingStation: ringingCode,
    ringingStationName: stations.get(ringingCode)?.stationName || "",
    ringRemainingSec: plan ? plan.remainingSec : null,
    escalated: plan ? plan.escalated : false,
    exhausted: plan ? plan.exhausted : false,
    acceptedName: room.acceptedName || "",
    acceptedAt: room.acceptedAt || null,
    ringingSince: room.ringingSince || null,
    /* Lời mời hội chẩn đi kèm mọi lượt long-poll trong phòng: màn hình người dân
       và của cán bộ trạm biết "đang mời tuyến trên" kể cả khi bản tin
       `consult-requested` đã trôi qua trước lúc họ vào phòng. */
    consultRequested: Boolean(room.consultRequestedAt),
    consultRequestedBy: room.consultRequestedBy || "",
    consultNote: room.consultNote || ""
  };
}

async function handleGet(req: Request) {
  const url = new URL(req.url);
  const now = Date.now();

  if (url.searchParams.get("action") === "rooms") {
    /* Hàng đợi mang họ tên, số CCCD, triệu chứng và sinh hiệu của mọi người
       đang gọi: chỉ cán bộ đã đăng nhập mới được xem. */
    if (!(await readOfficer(req))) {
      return json({ ok: false, code: "UNAUTHENTICATED", error: "Vui lòng đăng nhập để xem hàng đợi cuộc gọi." }, 401);
    }
    await pruneStale(now);
    let snap = await queueSnapshot(Date.now());

    // Long-poll hàng đợi: máy tiếp nhận gửi vân tay của lần quét trước, máy chủ
    // chỉ trả lời khi hàng đợi thực sự đổi (hoặc hết cửa sổ chờ). Cuộc gọi mới
    // đổ chuông sau vài trăm mili-giây thay vì đợi hết chu kỳ quét của trình duyệt.
    const wantWait = url.searchParams.get("wait") === "1";
    const knownSig = url.searchParams.get("sig");
    if (wantWait && knownSig !== null) {
      const deadline = now + POLL_WINDOW_MS;
      while (snap.sig === knownSig && Date.now() < deadline) {
        await sleep(pollInterval(Date.now() - now));
        snap = await queueSnapshot(Date.now());
      }
    }

    return json({
      ok: true,
      rooms: snap.rooms,
      sig: snap.sig,
      doctorsOnline: snap.onDuty.count,
      doctorNames: snap.onDuty.names,
      dutyByStation: snap.onDuty.byStation
    });
  }

  if (url.searchParams.get("action") === "on-duty") {
    // Màn hình người dân hỏi tuyến này để tô đèn "Đang trực" cho từng điểm trạm.
    const onDuty = await countOnDuty(now);
    return json({
      ok: true,
      doctorsOnline: onDuty.count,
      doctorNames: onDuty.names,
      dutyByStation: onDuty.byStation
    });
  }

  const roomId = url.searchParams.get("roomId");
  const peerId = url.searchParams.get("peerId");
  if (!roomId || !peerId) {
    return json({ error: "Thiếu roomId hoặc peerId" }, 400);
  }
  const cursor = Number(url.searchParams.get("cursor") || 0);
  if (!(await isRoomMember(roomId, peerId))) return notInRoom();

  // Báo còn sống và lấy bản tin cùng lúc: hai việc không phụ thuộc nhau, và lượt
  // hỏi đầu tiên chính là lượt mang offer/answer nên phải trả về sớm nhất có thể.
  const [, firstBatch] = await Promise.all([
    db.update(telehealthPeers).set({ lastSeen: now }).where(eq(telehealthPeers.id, peerId)),
    fetchMessages(roomId, peerId, cursor)
  ]);

  // Long-poll ngắn: chờ tối đa POLL_WINDOW_MS để trả bản tin ngay khi có,
  // giúp bắt tay WebRTC nhanh gần bằng WebSocket mà vẫn chạy trên serverless.
  // Máy khách gửi hold=0 khi mọi kết nối trong phòng đã thông: lúc đó trả lời
  // ngay, không giữ hàm chờ. Netlify tính credit theo thời gian hàm chạy, nên
  // giữ hàm suốt cả buổi khám là khoản tốn nhất của trang.
  const deadline = now + holdWindow(url);
  let messages = firstBatch;
  while (messages.length === 0 && Date.now() < deadline) {
    await sleep(pollInterval(Date.now() - now));
    messages = await fetchMessages(roomId, peerId, cursor);
  }

  const pollNow = Date.now();
  // Ba truy vấn khép lại một lượt long-poll, không cái nào cần kết quả của cái
  // kia: gộp lại còn một lượt chờ thay vì ba lượt nối tiếp.
  const [peers, room, onDuty, stations] = await Promise.all([
    activePeers(roomId, pollNow),
    getRoom(roomId),
    countOnDuty(pollNow),
    stationMapCached(pollNow)
  ]);
  const nextCursor = messages.length ? messages[messages.length - 1].seq : cursor;

  /* Chỉ chính Quản trị đang giám sát mới nhìn thấy đủ ba bên; ba bên kia nhận
     danh sách đã lọc sạch vai giám sát nên màn hình của họ không hề đổi. */
  const iAmGhost = isGhostRole(peers.find((p) => p.id === peerId)?.role);

  return json({
    ok: true,
    cursor: nextCursor,
    messages,
    doctorsOnline: onDuty.count,
    doctorNames: onDuty.names,
    room: room ? roomView(room, stations, pollNow) : null,
    // Toàn bộ thành viên đang có mặt (trừ chính mình): màn hình khám dùng danh
    // sách này để biết phải giữ bao nhiêu khung hình và ai vừa rời đi.
    peers: peers
      .filter((p) => p.id !== peerId && (iAmGhost || !isGhostRole(p.role)))
      .map((p) => ({ peerId: p.id, role: p.role, name: p.name }))
  });
}

// ---------------------------------------------------------------------------
//  Rào chắn "một cán bộ - một điểm trạm"
// ---------------------------------------------------------------------------

/**
 * Đọc phiếu phiên của phía cán bộ, trả về null nếu không có phiếu hợp lệ.
 *
 * Người dân gọi tới không hề đăng nhập nên tuyến /api/signal vẫn phải mở; hàm
 * này chỉ dùng để phân biệt "đây là cán bộ" với "đây là người dân", còn việc
 * bắt buộc phải có phiếu là do từng hành động tự quyết định.
 */
async function readOfficer(req: Request): Promise<AuthContext | null> {
  try {
    return await requireAnyScope(req, ["station", "doctor", "admin"]);
  } catch {
    return null;
  }
}

/**
 * Bác sĩ tuyến trên và Quản trị hỗ trợ mọi điểm trạm, không bị ràng vào một trạm.
 * Quyền đọc lại từ hồ sơ tài khoản chứ không lấy trong phiếu: Quản trị thu hồi
 * quyền bác sĩ tuyến trên là phiếu đang cầm mất hiệu lực ngay.
 */
function servesAllStations(ctx: AuthContext): boolean {
  const scopes = scopesFor(ctx.user);
  return scopes.includes("doctor") || scopes.includes("admin");
}

/**
 * Tài khoản CHỈ có quyền Bác sĩ tuyến trên với cuộc gọi này: không phải Quản trị,
 * và không phải cán bộ được gán đúng điểm trạm mà người dân đã gọi tới.
 *
 * Người dân không gọi thẳng lên tuyến trên: ca chỉ tới được phòng khám tuyến trên
 * khi cán bộ điểm trạm (hoặc Quản trị) bấm "Chuyển tuyến trên" (action consult),
 * hoặc khi điểm trạm đã tiếp nhận và đang khám. Hàm này là chốt chặn ở máy chủ để
 * một tài khoản tuyến trên không tự nhấc máy một cuộc gọi còn đang đổ chuông về trạm.
 */
function superiorOnlyFor(ctx: AuthContext, roomStation: string): boolean {
  const scopes = scopesFor(ctx.user);
  if (scopes.includes("admin")) return false;
  if (!scopes.includes("doctor")) return false;
  const bound = boundStation(ctx);
  const origin = String(roomStation || "").trim().toUpperCase();
  return !(scopes.includes("station") && bound && bound === origin);
}

function notTransferred() {
  return json({
    ok: false,
    code: "NOT_TRANSFERRED",
    error: "Cuộc gọi này chưa được điểm trạm chuyển lên tuyến trên. Bác sĩ tuyến trên chỉ vào khi cán bộ điểm trạm hoặc Quản trị bấm \"Chuyển tuyến trên\"."
  }, 403);
}

/** Điểm trạm CMS Quản trị đã chỉ định cho tài khoản này. */
function boundStation(ctx: AuthContext): string {
  return String(ctx.user.stationCode || "").trim().toUpperCase();
}

/**
 * Cán bộ này có được vào phòng gọi của điểm trạm đang xét hay không.
 *
 * Trả về null khi hợp lệ, hoặc thẳng một Response từ chối. Ngoài chính điểm
 * trạm của cuộc gọi, trạm đang đổ chuông theo bậc leo thang cũng được chấp
 * nhận: đó là trạm dự phòng do CMS cấu hình, nên cán bộ ở đó nhận cuộc gọi là
 * đúng thiết kế chứ không phải tự ý sang trạm khác.
 */
function stationDenial(
  ctx: AuthContext,
  roomStation: string,
  ringingSince: number | null | undefined,
  stations: Map<string, StationRow>,
  now: number
): Response | null {
  if (servesAllStations(ctx)) return null;

  const bound = boundStation(ctx);
  if (!bound) {
    return json({
      ok: false,
      code: "NO_STATION_ASSIGNED",
      error: "Tài khoản chưa được CMS Quản trị chỉ định điểm trạm nào. Hãy liên hệ Quản trị viên để được gán vào phòng gọi của một điểm trạm."
    }, 403);
  }

  const origin = String(roomStation || "").trim().toUpperCase();
  // Cuộc gọi chưa xác định được điểm trạm thì không ai được nhận thay.
  if (!origin) {
    return json({
      ok: false,
      code: "STATION_MISMATCH",
      error: "Cuộc gọi này chưa gắn với điểm trạm nào nên không tiếp nhận được."
    }, 403);
  }
  if (origin === bound) return null;

  const ringing = ringPlan(origin, Number(ringingSince || now), stations, now).stationCode.toUpperCase();
  if (ringing === bound) return null;

  const originName = stations.get(origin)?.stationName || origin;
  const boundName = stations.get(bound)?.stationName || bound;
  return json({
    ok: false,
    code: "STATION_MISMATCH",
    error: `Tài khoản chỉ được trực phòng gọi của ${boundName}. Cuộc gọi này thuộc ${originName}, không mở được từ máy đang đăng nhập.`,
    boundStationCode: bound
  }, 403);
}

/**
 * Một cán bộ giành quyền tiếp nhận cuộc gọi - hoặc vào cùng phòng để hội chẩn.
 *
 * Toàn bộ chống nhận trùng nằm ở MỘT câu lệnh UPDATE ... WHERE routing_state IN
 * (chưa ai nhận) ... RETURNING. Cơ sở dữ liệu tự tuần tự hoá hai lệnh đến cùng
 * lúc, nên đúng một lệnh nhận về bản ghi và trở thành người thắng; không cần khoá
 * ngoài, cũng không có khe hở giữa lúc đọc và lúc ghi như cách kiểm tra hai bước.
 *
 * Danh tính người nhận lấy từ phiếu phiên chứ không từ nội dung yêu cầu, và
 * cuộc gọi phải thuộc đúng điểm trạm CMS đã chỉ định cho tài khoản.
 *
 * Thua lượt KHÔNG đồng nghĩa với bị chặn khỏi phòng: chính người đã nhận quay
 * lại, và Bác sĩ tuyến trên vào hội chẩn, đều được trả về `ok: true` (kèm cờ
 * `rejoin` / `consult`) để đi tiếp vào đúng `ROOM-XX` đang diễn ra.
 */
async function handleAccept(
  body: Record<string, any>,
  ctx: AuthContext,
  roomId: string,
  peerId: string,
  now: number
) {
  const userId = ctx.user.id;
  const name = String(body.name || ctx.user.name || "Cán bộ trực").trim();

  const room = await getRoom(roomId);
  if (!room) return json({ ok: false, code: "GONE", error: "Cuộc gọi không còn trong hàng đợi." }, 404);

  const stations = await stationMapCached(now);
  const denied = stationDenial(ctx, room.stationCode || "", room.ringingSince, stations, now);
  if (denied) return denied;

  // Tuyến trên không tự nhận cuộc gọi đang đổ chuông về điểm trạm.
  const stillRinging = RINGING_STATES.includes(String(room.routingState || "WAITING").toUpperCase());
  if (stillRinging && !room.consultRequestedAt && superiorOnlyFor(ctx, room.stationCode || "")) {
    return notTransferred();
  }

  const claimed = await db
    .update(telehealthRooms)
    .set({
      routingState: "ACCEPTED",
      acceptedBy: userId || peerId,
      acceptedName: name,
      acceptedAt: now,
      status: "IN_CALL",
      updatedAt: now
    })
    .where(and(eq(telehealthRooms.id, roomId), inArray(telehealthRooms.routingState, RINGING_STATES)))
    .returning();

  if (!claimed.length) {
    // Thua cuộc: đọc lại để biết ai đang giữ lượt trước khi quyết định từ chối.
    const taken = await getRoom(roomId);
    const holder = taken?.acceptedName || "cán bộ khác";
    const closed = ["ENDED", "CANCELLED", "MISSED"].includes(String(taken?.routingState || "").toUpperCase());

    /* MỘT LƯỢT TIẾP NHẬN, NHIỀU NGƯỜI TRONG PHÒNG
       Cột routing_state trả lời câu hỏi "ai chịu trách nhiệm cuộc gọi này", chứ
       không phải "phòng đã khoá". Hai trường hợp dưới đây vẫn phải vào được: */
    if (!closed && taken) {
      // 1) Chính người đã nhận mở lại phòng của mình (tải lại trang, đổi máy,
      //    quay về sau khi bấm "giữ máy"). Chặn ở đây là tự nhốt cán bộ ra ngoài.
      const mine = Boolean(userId) && String(taken.acceptedBy || "") === String(userId);
      if (mine) {
        return json({ ok: true, rejoin: true, acceptedName: taken.acceptedName || name, stationCode: taken.stationCode || "", roomId });
      }

      /* 2) Bác sĩ tuyến trên (và Quản trị) vào CÙNG phòng để hội chẩn. Họ không
            tranh lượt với cán bộ trạm: lượt vẫn thuộc về người đã nhận, chỉ có
            thêm một đầu cầu thứ ba. Đây chính là lối vào mà Module Bác sĩ tuyến
            trên ở chân trang dùng khi cuộc gọi đã được điểm trạm tiếp nhận. */
      if (servesAllStations(ctx)) {
        await pushSignal({
          roomId,
          fromPeer: peerId,
          type: "consult-joining",
          payload: { by: name, at: now },
          now
        });
        return json({
          ok: true,
          consult: true,
          acceptedName: taken.acceptedName || "",
          stationCode: taken.stationCode || "",
          roomId
        });
      }
    }

    return json(
      {
        ok: false,
        code: "ALREADY_TAKEN",
        acceptedName: taken?.acceptedName || "",
        error: `Cuộc gọi đã được ${holder} tiếp nhận.`
      },
      409
    );
  }

  /* Báo cho mọi máy đang mở phòng: người dân đổi màn hình chờ sang "đã kết nối",
     các máy trực khác tắt chuông. */
  await pushSignal({
    roomId,
    fromPeer: peerId,
    type: "call-accepted",
    payload: { by: name, stationCode: room.stationCode || "", at: now },
    now
  });

  return json({
    ok: true,
    acceptedName: name,
    // Phòng gọi của cuộc khám này - luôn là phòng của điểm trạm người dân đã chọn.
    stationCode: room.stationCode || "",
    roomId
  });
}

/**
 * Cán bộ bấm "Từ chối": đẩy cuộc gọi sang vòng leo thang kế tiếp ngay lập tức.
 *
 * Thay vì thêm một cột trạng thái nữa, chỉ cần lùi mốc `ringingSince` lại đúng
 * một chu kỳ đổ chuông - lượt quét kế tiếp tự suy ra là đã hết một vòng và mở
 * rộng sang mức ưu tiên tiếp theo. Một phép trừ, không có tiến trình nền nào.
 *
 * Từ chối cũng là can thiệp vào cuộc gọi của một điểm trạm, nên đi qua đúng rào
 * chắn như lúc tiếp nhận: cán bộ trạm khác không được đẩy leo thang hộ.
 */
async function handleDecline(
  body: Record<string, any>,
  ctx: AuthContext,
  roomId: string,
  peerId: string,
  now: number
) {
  const room = await getRoom(roomId);
  if (!room) return json({ ok: true });
  if (String(room.routingState || "").toUpperCase() === "ACCEPTED") {
    return json({ ok: false, code: "ALREADY_TAKEN", error: "Cuộc gọi đã được tiếp nhận." }, 409);
  }

  const stations = await stationMapCached(now);
  const denied = stationDenial(ctx, room.stationCode || "", room.ringingSince, stations, now);
  if (denied) return denied;

  const timeoutMs = ringTimeoutSec(room.stationCode ? stations.get(room.stationCode) : null) * 1000;
  await db
    .update(telehealthRooms)
    .set({
      routingState: "ESCALATED",
      ringingSince: Number(room.ringingSince || now) - timeoutMs,
      escalationRound: Number(room.escalationRound || 0) + 1,
      updatedAt: now
    })
    .where(and(eq(telehealthRooms.id, roomId), inArray(telehealthRooms.routingState, RINGING_STATES)));

  // Vòng mới nghĩa là có thêm người phải biết: gõ cửa đúng nhóm vừa được mở rộng.
  const nextPlan = ringPlan(room.stationCode || "", Number(room.ringingSince || now) - timeoutMs, stations, now);
  try {
    await pushToStation(nextPlan.stationCode, nextPlan.maxPriority, now);
  } catch (err) {
    console.error("push on escalate failed", err);
  }

  await pushSignal({
    roomId,
    fromPeer: peerId,
    type: "call-declined",
    payload: { by: String(body.name || ctx.user.name || "").trim(), at: now },
    now
  });
  return json({ ok: true });
}

/**
 * Điểm trạm mời Bác sĩ tuyến trên vào cùng phòng khám đang diễn ra.
 *
 * Bậc leo thang chỉ chạy khi CHƯA ai tiếp nhận; một khi cán bộ trạm đã nhận
 * cuộc gọi thì không còn cơ chế nào kéo tuyến trên vào nữa - đó là lý do phải
 * có lối mời tường minh này.
 *
 * Lời mời được ghi vào hồ sơ phòng (chứ không chỉ bắn một bản tin signaling) vì
 * hộp thư signaling bị dọn theo hạn và chỉ tới được người ĐANG ở trong phòng.
 * Bác sĩ mở Module ở chân trang sau đó vài phút vẫn phải thấy lời mời còn treo
 * trong hàng đợi của mình. Cờ này được xoá trắng ngay khi có bác sĩ tuyến trên
 * thực sự vào phòng.
 */
async function handleConsult(
  body: Record<string, any>,
  ctx: AuthContext,
  roomId: string,
  peerId: string,
  now: number
) {
  const room = await getRoom(roomId);
  if (!room) return json({ ok: false, code: "GONE", error: "Cuộc gọi không còn trong hàng đợi." }, 404);

  const stations = await stationMapCached(now);
  const denied = stationDenial(ctx, room.stationCode || "", room.ringingSince, stations, now);
  if (denied) return denied;

  const by = String(body.name || ctx.user.name || "Cán bộ trực").trim();
  const cancel = body.cancel === true;

  if (cancel) {
    await touchRoom(roomId, { consultRequestedAt: null, consultRequestedBy: null, consultNote: null }, now);
    await pushSignal({ roomId, fromPeer: peerId, type: "consult-cancelled", payload: { by, at: now }, now });
    return json({ ok: true, consultRequested: false });
  }

  const note = String(body.note || "").trim().slice(0, 300);
  await touchRoom(roomId, { consultRequestedAt: now, consultRequestedBy: by, consultNote: note || null }, now);

  /* Bản tin trong phòng để người dân và các đầu cầu đang mở thấy ngay dòng
     "đang mời bác sĩ tuyến trên"; hàng đợi của tuyến trên thì đọc từ hồ sơ phòng. */
  await pushSignal({ roomId, fromPeer: peerId, type: "consult-requested", payload: { by, note, at: now }, now });

  /* Gõ cửa mọi tài khoản có quyền Bác sĩ tuyến trên. Hỏng ở đây không được phép
     làm hỏng lời mời: hàng đợi long-poll vẫn là kênh chính, thông báo đẩy chỉ để
     với tới máy đang đóng. */
  let push: Awaited<ReturnType<typeof pushToDoctors>> | null = null;
  try {
    push = await pushToDoctors(now);
  } catch (err) {
    console.error("push to doctors failed", err);
  }

  return json({ ok: true, consultRequested: true, notified: push ? push.sent : 0 });
}

/**
 * Quản trị viên vào phòng theo chế độ GIÁM SÁT NGẦM.
 *
 * Tách hẳn khỏi nhánh vào phòng thường vì gần như mọi tác dụng phụ đều phải bị
 * bỏ đi: không đặt trạng thái phòng, không khởi động đổ chuông, không gõ cửa
 * điểm trạm, và tuyệt đối không phát bản tin "peer-joined". Việc duy nhất còn
 * lại là ghi tên mình vào danh sách thành viên (để nhận được bản tin và để lượt
 * quét dọn tự gỡ khi mất kết nối) rồi xin danh sách ba bên đang khám.
 */
async function handleGhostJoin(
  officer: AuthContext | null,
  roomId: string,
  peerId: string,
  others: Array<{ id: string; role: string; name: string }>,
  now: number
) {
  if (!officer || !scopesFor(officer.user).includes("admin")) {
    return json({
      ok: false,
      code: "FORBIDDEN",
      error: "Chỉ tài khoản Quản trị viên hệ thống mới vào được chế độ giám sát phòng khám."
    }, 403);
  }

  const room = await getRoom(roomId);
  if (!room) {
    return json({ ok: false, code: "GONE", error: "Phòng khám này không còn hoạt động." }, 404);
  }

  await db
    .insert(telehealthPeers)
    .values({
      id: peerId,
      roomId,
      role: GHOST_ROLE,
      // Tên không bao giờ tới được máy của ba bên kia; chỉ dùng cho nhật ký máy chủ.
      name: `[Giám sát] ${officer.user.name || officer.user.username || "Quản trị"}`,
      lastSeen: now,
      stationCode: room.stationCode || null,
      userId: officer.user.id || null
    })
    .onConflictDoUpdate({
      target: telehealthPeers.id,
      set: { roomId, role: GHOST_ROLE, lastSeen: now }
    });

  const visible = others.filter((p) => !isGhostRole(p.role));
  const cursor = await currentSeq();
  const stations = await stationMapCached(now);

  return json({
    ok: true,
    cursor,
    silent: true,
    // Bên vào sau chào mời bên đã có mặt - vai giám sát luôn là bên vào sau, và
    // mọi lời mời của nó đều là recvonly (chỉ nhận, không phát).
    shouldOffer: visible.length > 0,
    offerTo: visible.map((p) => p.id),
    peers: visible.map((p) => ({ peerId: p.id, role: p.role, name: p.name })),
    room: roomView(room, stations, now)
  });
}

/**
 * Chặn mọi hành vi PHÁT của vai giám sát ngay tại máy chủ.
 *
 * Trả về null nếu người gửi không phải vai giám sát hoặc bản tin hợp lệ; ngược
 * lại trả về thẳng một Response từ chối.
 */
async function ghostDenial(peerId: string, action: string, type: string, payload: unknown): Promise<Response | null> {
  const sender = await getPeer(peerId);
  if (!sender || !isGhostRole(sender.role)) return null;

  if (action !== "signal" || !RTC_SIGNAL_TYPES.includes(type)) {
    return json({
      ok: false,
      code: "SILENT_AUDIT_READ_ONLY",
      error: "Chế độ giám sát chỉ được nhận luồng, không được phát bất kỳ nội dung nào vào phòng khám."
    }, 403);
  }

  if ((type === "offer" || type === "answer") && sdpPublishesMedia((payload as any)?.sdp)) {
    return json({
      ok: false,
      code: "SILENT_AUDIT_HARD_MUTE",
      error: "Micro và camera của tài khoản giám sát bị khoá cứng: mô tả phiên phải ở chế độ chỉ nhận (recvonly)."
    }, 403);
  }

  return null;
}

async function handlePost(req: Request) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return json({ error: "Body không hợp lệ" }, 400);
  }

  const { action, roomId, peerId } = body as Record<string, string>;
  if (!action) return json({ error: "Thiếu action" }, 400);
  if (!roomId || !peerId) return json({ error: "Thiếu roomId hoặc peerId" }, 400);

  const now = Date.now();

  /* Ba hành động của phía cán bộ đều phải có phiếu phiên. Đọc một lần ở đây rồi
     dùng lại, thay vì mỗi nhánh tự xác thực. */
  const officerActions =
    action === "join" || action === "standby" || action === "accept" || action === "decline" || action === "consult";
  const officer = officerActions ? await readOfficer(req) : null;

  /* RÀO CHẮN "CHỈ NHẬN, KHÔNG PHÁT" CỦA VAI GIÁM SÁT
     Đặt trước mọi nhánh xử lý để không nhánh nào phải tự nhớ kiểm tra. Ứng viên
     ICE là loại bản tin dày nhất trong một lượt bắt tay và không mang hướng
     luồng nào, nên được miễn vòng đọc bản ghi thành viên mà rào vẫn kín. */
  const guardedActions = ["signal", "vitals", "notes", "complete", "accept", "decline", "standby", "consult"];
  if (guardedActions.includes(action)) {
    const signalType = String((body as any).type || "");
    if (!(action === "signal" && signalType === "ice")) {
      const denied = await ghostDenial(peerId, action, signalType, (body as any).payload);
      if (denied) return denied;
    }
  }

  if ((action === "standby" || action === "accept" || action === "decline" || action === "consult") && !officer) {
    return json({
      ok: false,
      code: "UNAUTHENTICATED",
      error: "Phiên đăng nhập không còn hiệu lực. Vui lòng đăng nhập lại vào Bảng điều khiển điểm trạm."
    }, 401);
  }

  if (action === "join") {
    await pruneStale(now);
    /* Một phòng khám trực tiếp có tối đa ba vai: người dân đang gọi, bảng điều
       khiển của điểm trạm và bác sĩ tuyến trên. Vai chỉ dùng để hiển thị (đầu cầu
       nào lên khung hình lớn, ai đang trực); mọi phép đếm hàng đợi vẫn chỉ phân
       biệt "doctor" với phần còn lại nên thêm vai "patient" không đổi hành vi cũ. */
    const rawRole = String((body as any).role || "");
    const requestedRole =
      rawRole === "doctor" ? "doctor"
      : rawRole === "patient" ? "patient"
      : rawRole === GHOST_ROLE ? GHOST_ROLE
      : "station";
    const name = String((body as any).name || "Thành viên");

    const [existing, stations, roomBefore] = await Promise.all([
      activePeers(roomId, now),
      stationMapCached(now),
      getRoom(roomId)
    ]);
    const others = existing.filter((p) => p.id !== peerId);

    /* Giám sát ngầm đi lối riêng: không đụng tới trạng thái phòng, không phát
       bản tin nào - xem handleGhostJoin. */
    if (requestedRole === GHOST_ROLE) {
      return await handleGhostJoin(officer, roomId, peerId, others, now);
    }

    /* Chỉ người dân được vào phòng mà không đăng nhập. Vai của phía cán bộ do
       MÁY CHỦ quyết định theo quyền thật trong hồ sơ tài khoản: khai role
       "doctor" trong lời gọi không biến cán bộ điểm trạm thành bác sĩ tuyến
       trên, nên cũng không lách được rào chắn điểm trạm bên dưới. */
    if (requestedRole !== "patient" && !officer) {
      return json({
        ok: false,
        code: "UNAUTHENTICATED",
        error: "Phiên đăng nhập không còn hiệu lực. Vui lòng đăng nhập lại để vào phòng khám."
      }, 401);
    }

    if (!officer) {
      /* Người dân không đăng nhập: không được chiếm mã đầu cầu của cán bộ đang
         ở trong phòng (ghi đè vai), và có giới hạn tần suất để không ai dùng lối
         này quét dò mã phòng. */
      const current = await getPeer(peerId);
      if (current && current.userId) return notInRoom();
      /* Phòng cố định "room-<mã trạm>" là phòng làm việc của Bảng điều khiển
         trạm, tên đoán được. Người dân luôn gọi vào phòng phiên riêng
         (room-<mã trạm>-<thời điểm>-<ngẫu nhiên>), nên chặn vai ẩn danh vào
         phòng cố định để không ai ngồi chờ sẵn trong đó nghe lén. */
      const fixedRoom = Array.from(stations.keys()).some((code) => stationRoomId(code) === roomId.toLowerCase());
      if (fixedRoom) return notInRoom();
      const wait = await throttle(`signal-join:${clientIp(req)}`, PATIENT_JOIN_LIMIT, PATIENT_JOIN_WINDOW_MS);
      if (wait) {
        return json({ ok: false, code: "TOO_MANY_REQUESTS", error: "Thao tác quá nhanh. Vui lòng thử lại sau ít phút." }, 429);
      }
    }

    let role = requestedRole;
    let joinStation = String((body as any).stationCode || "").trim().toUpperCase();
    let joinUserId = String((body as any).userId || "").trim();

    if (officer && requestedRole !== "patient") {
      role = servesAllStations(officer) && requestedRole === "doctor" ? "doctor" : "station";
      joinUserId = officer.user.id;
      const denied = stationDenial(
        officer,
        String(roomBefore?.stationCode || stationFromRoomId(roomId, stations.keys()) || joinStation),
        roomBefore?.ringingSince,
        stations,
        now
      );
      if (denied) return denied;
      // Điểm trạm ghi vào phòng lấy từ hồ sơ tài khoản, trừ tuyến trên/Quản trị.
      if (!servesAllStations(officer)) joinStation = boundStation(officer);
    }

    await db
      .insert(telehealthPeers)
      .values({
        id: peerId,
        roomId,
        role,
        name,
        lastSeen: now,
        stationCode: joinStation || null,
        userId: joinUserId || null
      })
      .onConflictDoUpdate({
        target: telehealthPeers.id,
        set: { roomId, role, name, lastSeen: now, stationCode: joinStation || null, userId: joinUserId || null }
      });

    const roomPatch: Record<string, unknown> = {
      status: role === "doctor" ? "IN_CALL" : others.length ? "IN_CALL" : "WAITING"
    };

    /* KHỞI ĐỘNG ĐỔ CHUÔNG
       Người dân là bên mở cuộc gọi, nên chỉ lần vào phòng đầu tiên của một bên
       KHÔNG phải cán bộ mới đặt mốc `ringingSince`. Cán bộ vào sau (kể cả khi
       tải lại trang) không được phép làm đồng hồ leo thang chạy lại từ đầu. */
    const resolvedStation = joinStation || roomBefore?.stationCode || stationFromRoomId(roomId, stations.keys());
    if (resolvedStation && !roomBefore?.stationCode) roomPatch.stationCode = resolvedStation;
    /* Bác sĩ tuyến trên đã vào phòng: lời mời hội chẩn coi như đã được đáp, gỡ
       khỏi hàng đợi của những bác sĩ khác thay vì để nó treo mãi. */
    if (role === "doctor" && roomBefore?.consultRequestedAt) {
      roomPatch.consultRequestedAt = null;
      roomPatch.consultRequestedBy = null;
      roomPatch.consultNote = null;
    }

    const startsRinging = role !== "doctor" && !roomBefore?.ringingSince;
    if (startsRinging) {
      roomPatch.routingState = "RINGING";
      roomPatch.ringingStation = resolvedStation || null;
      roomPatch.ringingSince = now;
      roomPatch.escalationRound = 0;
    }
    if ((body as any).patientName) roomPatch.patientName = String((body as any).patientName);
    if ((body as any).symptoms) roomPatch.symptoms = String((body as any).symptoms);
    // Số căn cước công dân do người dân tự nhập ở màn hình đăng ký: lưu theo
    // phòng khám để điểm trạm và bác sĩ tuyến trên đọc lại được kể cả khi vào
    // sau, không phụ thuộc vào việc bắt được đúng bản tin patient-info.
    if ((body as any).patientId) roomPatch.patientId = String((body as any).patientId).trim().slice(0, 32);
    await touchRoom(roomId, roomPatch, now);

    /* Gõ cửa trực chính của trạm ngay khi cuộc gọi bắt đầu đổ chuông. Chỉ chạy ở
       lần vào phòng đầu tiên nên không có chuyện gửi lại mỗi lượt tải lại trang.
       Lỗi ở đây không được phép làm hỏng cuộc gọi: popup và chuông trong trình
       duyệt vẫn là kênh chính, thông báo đẩy chỉ để với tới máy đang đóng. */
    if (startsRinging && resolvedStation) {
      try {
        await pushToStation(resolvedStation, 1, now);
      } catch (err) {
        console.error("push on ring failed", err);
      }
    }

    const cursor = await currentSeq();
    await pushSignal({ roomId, fromPeer: peerId, type: "peer-joined", payload: { role, name }, now });

    const room = await getRoom(roomId);
    return json({
      ok: true,
      cursor,
      // Người vào sau chịu trách nhiệm tạo offer -> luôn chỉ có duy nhất một bên gọi.
      shouldOffer: others.length > 0,
      // Trong phòng ba bên, "một bên gọi" nghĩa là: người vừa vào mở một kết nối
      // riêng tới TỪNG người đã có mặt. Danh sách này chính là các đích cần chào
      // mời, còn người đang ở trong phòng chỉ việc ngồi yên chờ offer tới.
      offerTo: others.map((p) => p.id),
      peers: others.map((p) => ({ peerId: p.id, role: p.role, name: p.name })),
      room: room
        ? {
            status: room.status,
            patientName: room.patientName,
            patientId: room.patientId || "",
            vitals: room.vitals ? JSON.parse(room.vitals) : null,
            notes: room.notes || ""
          }
        : null
    });
  }

  if (action === "consult") {
    return await handleConsult(body as Record<string, any>, officer as AuthContext, roomId, peerId, now);
  }

  if (action === "standby") {
    // Cán bộ CMS mở kênh tiếp nhận: vừa báo đang trực, vừa lấy hàng đợi trong 1 lượt gọi.
    await pruneStale(now);
    const name = String((body as any).name || "Cán bộ trực");
    // Trạm và tài khoản của người trực: hai thông tin này quyết định cuộc gọi nào
    // được đổ chuông tới máy nào, và làm nên phép đếm "đang trực" của từng trạm.
    /* Trạm trực KHÔNG lấy theo nội dung yêu cầu: cán bộ điểm trạm luôn được
       tính là đang trực đúng điểm trạm CMS Quản trị chỉ định trong hồ sơ tài
       khoản. Bác sĩ tuyến trên không thuộc trạm nào nên vẫn dùng giá trị gửi lên. */
    const ctx = officer as AuthContext;
    const dutyStation = servesAllStations(ctx)
      ? String((body as any).stationCode || "").trim().toUpperCase()
      : boundStation(ctx);
    const dutyUserId = ctx.user.id;

    if (!servesAllStations(ctx) && !dutyStation) {
      return json({
        ok: false,
        code: "NO_STATION_ASSIGNED",
        error: "Tài khoản chưa được CMS Quản trị chỉ định điểm trạm nào nên chưa bật trực được."
      }, 403);
    }
    await db
      .insert(telehealthPeers)
      .values({
        id: peerId,
        roomId: LOBBY_ROOM,
        role: "doctor",
        name,
        lastSeen: now,
        stationCode: dutyStation || null,
        userId: dutyUserId || null
      })
      .onConflictDoUpdate({
        target: telehealthPeers.id,
        set: {
          roomId: LOBBY_ROOM,
          role: "doctor",
          name,
          lastSeen: now,
          stationCode: dutyStation || null,
          userId: dutyUserId || null
        }
      });

    let snap = await queueSnapshot(Date.now());
    // Giống long-poll hàng đợi ở nhánh GET: nếu máy tiếp nhận gửi kèm vân tay của
    // lần trước thì giữ yêu cầu lại cho tới khi có thay đổi thật.
    const knownSig = (body as any).sig;
    if (typeof knownSig === "string") {
      const deadline = now + POLL_WINDOW_MS;
      while (snap.sig === knownSig && Date.now() < deadline) {
        await sleep(pollInterval(Date.now() - now));
        snap = await queueSnapshot(Date.now());
      }
    }

    return json({
      ok: true,
      rooms: snap.rooms,
      sig: snap.sig,
      doctorsOnline: snap.onDuty.count,
      doctorNames: snap.onDuty.names,
      dutyByStation: snap.onDuty.byStation
    });
  }

  if (action === "accept") {
    return await handleAccept(body as Record<string, any>, officer as AuthContext, roomId, peerId, now);
  }
  if (action === "decline") {
    return await handleDecline(body as Record<string, any>, officer as AuthContext, roomId, peerId, now);
  }

  /* Các hành động trong phòng khám: chỉ thành viên của chính phòng đó. Rời phòng
     khi không còn là thành viên thì coi như đã rời, không báo lỗi. */
  if (["signal", "vitals", "notes", "complete", "leave"].includes(action) && !(await isRoomMember(roomId, peerId))) {
    return action === "leave" ? json({ ok: true }) : notInRoom();
  }

  if (action === "signal") {
    const type = String((body as any).type || "");
    if (!type) return json({ error: "Thiếu type" }, 400);
    if (type === "patient-info") {
      // Bản tin định danh bệnh nhân vừa chuyển tiếp, vừa đọng lại trong phòng.
      const payload = ((body as any).payload || {}) as Record<string, unknown>;
      const patch: Record<string, unknown> = {};
      const patientId = String(payload.patientId || "").trim();
      const patientName = String(payload.patientName || "").trim();
      if (patientId) patch.patientId = patientId.slice(0, 32);
      if (patientName) patch.patientName = patientName;
      if (Object.keys(patch).length) await touchRoom(roomId, patch, now);
    }
    await pushSignal({
      roomId,
      fromPeer: peerId,
      toPeer: (body as any).to || null,
      type,
      payload: (body as any).payload ?? null,
      now
    });
    return json({ ok: true });
  }

  if (action === "vitals") {
    const vitals = (body as any).vitals || {};
    await touchRoom(roomId, { vitals: JSON.stringify(vitals) }, now);
    await pushSignal({ roomId, fromPeer: peerId, type: "vitals", payload: vitals, now });
    return json({ ok: true });
  }

  if (action === "notes") {
    const notes = String((body as any).notes || "");
    await touchRoom(roomId, { notes }, now);
    await pushSignal({ roomId, fromPeer: peerId, type: "notes", payload: { notes }, now });
    return json({ ok: true });
  }

  if (action === "complete") {
    await touchRoom(roomId, { status: "COMPLETED", routingState: "ENDED" }, now);
    await pushSignal({ roomId, fromPeer: peerId, type: "call-ended", payload: { reason: "completed" }, now });
    /* Đổi trạng thái đăng ký khám là việc của cán bộ: người dân kết thúc cuộc
       gọi không được (và không cần) đánh dấu hồ sơ nào là đã khám xong. */
    const apptId = (body as any).appointmentId;
    if (apptId && (await readOfficer(req))) {
      await db.update(appointments).set({ status: "COMPLETED" }).where(eq(appointments.id, String(apptId)));
    }
    return json({ ok: true });
  }

  if (action === "leave") {
    /* Vai giám sát rời phòng cũng phải im lặng như lúc vào: không bản tin
       "peer-left", không đụng tới trạng thái phòng khám đang diễn ra. */
    const leaving = await getPeer(peerId);
    if (leaving && isGhostRole(leaving.role)) {
      await db.delete(telehealthPeers).where(eq(telehealthPeers.id, peerId));
      return json({ ok: true, silent: true });
    }

    await db.delete(telehealthPeers).where(eq(telehealthPeers.id, peerId));
    if (roomId === LOBBY_ROOM) {
      // Rời kênh trực: không phát bản tin vào phòng khám nào.
      return json({ ok: true });
    }
    await pushSignal({ roomId, fromPeer: peerId, type: "peer-left", payload: null, now });
    const remaining = await activePeers(roomId, now);
    if (remaining.length === 0) {
      const room = await getRoom(roomId);
      if (room && room.status !== "COMPLETED") {
        /* Phòng trống mà chưa ai kịp tiếp nhận nghĩa là người dân đã bỏ cuộc -
           ghi CANCELLED chứ không phải ENDED, để báo cáo tách được cuộc gọi lỡ
           với cuộc gọi đã khám xong. */
        const wasAccepted = String(room.routingState || "").toUpperCase() === "ACCEPTED";
        await touchRoom(roomId, { status: "ENDED", routingState: wasAccepted ? "ENDED" : "CANCELLED" }, now);
      }
    }
    return json({ ok: true });
  }

  return json({ error: "Action không hợp lệ" }, 400);
}

export default async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers, status: 204 });
  }

  try {
    if (req.method === "GET") return await handleGet(req);
    if (req.method === "POST") return await handlePost(req);
    return json({ error: "Method not allowed" }, 405);
  } catch (err: any) {
    const authResponse = authErrorResponse(err, headers);
    if (authResponse) return authResponse;
    console.error("signal error", err?.name || "Error", err?.cause?.code || err?.code || "");
    return json({ error: "Lỗi signaling" }, 500);
  }
};

export const config = {
  path: "/api/signal"
};
