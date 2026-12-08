// Telehealth Station Application Logic - Vanilla JS

/**
 * Danh sách điểm phòng khám / điểm trạm y tế khu vực.
 *
 * Danh mục gốc nằm ở `window.TELEHEALTH_STATIONS` (khai báo trong index.html) để
 * ô chọn điểm phòng khám của người dân, ô chọn điểm trạm khi đăng nhập và bảng
 * điều khiển này luôn dùng chung một danh sách. Mảng dưới đây chỉ là bản dự
 * phòng khi app.js được nạp trước trang chính.
 */
const STATIONS = (typeof window !== 'undefined' && Array.isArray(window.TELEHEALTH_STATIONS) && window.TELEHEALTH_STATIONS.length)
  ? window.TELEHEALTH_STATIONS
  : [
      { code: 'TYT-BATXAT-01', name: 'Trạm Y tế Bát Xát (Trung tâm)' },
      { code: 'TYT-BATXAT-BQ-02', name: 'Điểm phòng khám Bản Qua' },
      { code: 'TYT-BATXAT-BV-03', name: 'Điểm phòng khám Bản Vược' },
      { code: 'TYT-BATXAT-QK-04', name: 'Điểm phòng khám Quang Kim' },
      { code: 'TYT-BATXAT-PN-05', name: 'Điểm phòng khám Phìn Ngan' }
    ];

/** Phòng trực mặc định của một điểm trạm, ví dụ TYT-YTY-03 -> room-tyt-yty-03. */
function defaultRoomForStation(code) {
  return 'room-' + stationSlug(code);
}

function stationSlug(code) {
  return String(code || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/**
 * Suy ra điểm phòng khám đích từ mã phòng. Người dân gọi từ trang chính sẽ tạo
 * phòng dạng `room-<slug điểm khám>-<mã thời gian>`, nhờ vậy bảng điều khiển
 * biết cuộc gọi đang đổ chuông vào điểm nào mà không cần thêm cột trong CSDL.
 */
function stationFromRoomId(id) {
  const raw = String(id || '').toLowerCase();
  let best = null;
  for (const st of STATIONS) {
    const slug = stationSlug(st.code);
    if (raw === 'room-' + slug || raw.startsWith('room-' + slug + '-')) {
      if (!best || slug.length > stationSlug(best.code).length) best = st;
    }
  }
  return best;
}

function stationName(code) {
  const found = STATIONS.find(s => s.code === code);
  return found ? found.name : code;
}

/**
 * Tệp này là bộ máy dùng chung cho HAI module:
 *
 *   - Mod Bảng điều khiển điểm trạm (index.html): cán bộ y tế trực tại trạm.
 *   - Module Bác sĩ tuyến trên (bacsi.html): bác sĩ tuyến trên hội chẩn từ xa,
 *     đăng nhập bằng tài khoản riêng đã được CMS cấp quyền doctor_access.
 *
 * Trang nào nạp app.js thì đặt window.STATION_MODULE_SCOPE trước khi nạp; giữ
 * chung một bộ máy để hai module không bao giờ lệch nhau về nghiệp vụ (hàng đợi,
 * WebRTC, sinh hiệu, đơn thuốc, trợ lý AI, phiếu khám A5).
 */
const MODULE_SCOPE = (typeof window !== 'undefined' && window.STATION_MODULE_SCOPE === 'doctor')
  ? 'doctor'
  : 'station';
const IS_DOCTOR_MODULE = MODULE_SCOPE === 'doctor';

/* Cổng đăng nhập gửi lên /api/station-auth.
 *
 * Bảng điều khiển trạm y tế đã gộp hai mô-đun chân trang thành một cửa sổ hai
 * khu làm việc, nên nó dùng cổng "control": qua được cổng nếu tài khoản có
 * quyền trực khám tại điểm trạm HOẶC có vai trò Quản trị viên. Phiếu cấp ra
 * mang đúng phạm vi của tài khoản, giao diện chỉ mở khu nào người đó được phép,
 * và máy chủ vẫn kiểm tra lại phạm vi ở từng lệnh gọi API. */
const LOGIN_SCOPE = IS_DOCTOR_MODULE ? 'doctor' : 'control';

let stationCode = 'TYT-BATXAT-01';
let operatorName = IS_DOCTOR_MODULE ? 'Bác sĩ tuyến trên' : 'Y sĩ Nguyễn Văn A';
// signalRole() quy đổi vai trò này thành 'doctor' hoặc 'station' khi vào phòng khám.
let role = IS_DOCTOR_MODULE ? 'superior_doctor' : 'station_operator';
let roomId = defaultRoomForStation(stationCode);

/**
 * Gọi API của Module Bảng điều khiển kèm phiếu phiên (JWT) do /api/station-auth cấp.
 *
 * Các tuyến /api/vitals và /api/examination-report chỉ nhận yêu cầu có quyền
 * "station"; nếu máy chủ trả 401/403 (phiếu hết hạn, tài khoản bị khoá, hoặc
 * Quản trị vừa thu hồi ô "Quyền truy cập Mod Bảng điều khiển điểm trạm") thì
 * đóng module và bắt đăng nhập lại thay vì để cán bộ thao tác vào khoảng không.
 */
async function stationApiFetch(url, options) {
  const opts = Object.assign({}, options);
  const token = (typeof window.getStationToken === 'function') ? window.getStationToken() : '';
  opts.headers = Object.assign({}, opts.headers || {});
  if (token) opts.headers['Authorization'] = 'Bearer ' + token;

  const res = await fetch(url, opts);
  if (res.status === 401 || res.status === 403) {
    const data = await res.clone().json().catch(() => null);
    const message = (data && data.error) || 'Phiên làm việc không còn hiệu lực. Vui lòng đăng nhập lại.';
    if (typeof window.handleStationAuthFailure === 'function') {
      window.handleStationAuthFailure(message);
    }
    throw new Error(message);
  }
  return res;
}

// Signaling chạy qua HTTP long-poll (/api/signal) thay cho WebSocket:
// nền tảng serverless không giữ kết nối socket lâu dài, và đây cũng chính là
// giao thức mà màn hình Y sĩ/ Bác sĩ trong trang chính đang dùng.
const SIGNAL_URL = '/api/signal';
// Sàn nghỉ tối thiểu giữa hai lượt long-poll, chống quay vòng không nghỉ.
const POLL_MIN_GAP_MS = 500;

/* TIẾT KIỆM CREDIT NETLIFY.
   Gói Netlify tính tiền hàm theo THỜI GIAN hàm chạy (10 credit mỗi GB-giờ), kể
   cả lúc hàm chỉ ngồi chờ. Một lượt long-poll giữ hàm tới 7 giây, nên một màn
   hình hỏi liên tục kiểu đó tốn trọn một giờ hàm cho mỗi giờ mở - khoảng 10
   credit/giờ, đủ làm cạn gói Free 300 credit/tháng trong vài ngày.

   Vì vậy chỉ giữ long-poll ở đúng lúc cần tốc độ: lúc đang bắt tay WebRTC (có
   đầu cầu chưa nối xong). Khi mọi kết nối trong phòng đã thông, kênh signaling
   gần như im lặng, nên hỏi ngắn (hold=0, hàm trả về ngay) và nghỉ vài giây giữa
   hai lượt: tốn khoảng 1/30 so với trước. */
const SIGNAL_QUIET_GAP_MS = 2500;

/** Mọi đầu cầu trong phòng đều đã nối thông - không còn bắt tay nào đang chạy. */
window.teleSignalQuiet = function (mesh) {
  if (!mesh || typeof mesh.list !== 'function') return false;
  const links = mesh.list();
  return links.length > 0 && links.every(l => l && l.connected);
};

/** Thêm hold=0 khi phòng đã yên: máy chủ trả lời ngay thay vì giữ hàm chờ. */
window.teleSignalUrl = function (url, quiet) {
  return quiet ? `${url}&hold=0` : url;
};

/** Nghỉ giữa hai lượt hỏi ngắn. Có bản tin mới thì hỏi tiếp ngay. */
window.teleSignalRest = function (quiet, gotMessages) {
  if (!quiet || gotMessages) return Promise.resolve();
  return new Promise(r => setTimeout(r, SIGNAL_QUIET_GAP_MS));
};

/* Nhịp hỏi hàng đợi cho màn hình trực (CMS và Bảng điều khiển điểm trạm).
   Trước đây là long-poll liên tục (mỗi màn hình trực giữ một hàm chạy suốt), nay
   là lượt hỏi ngắn theo nhịp. Cuộc gọi mới vẫn báo ngay qua thông báo đẩy: Service
   Worker gửi QUEUE_CHANGED cho trang đang mở để trang hỏi lại tức thì. */
const STANDBY_POLL_VISIBLE_MS = 8000;
const STANDBY_POLL_HIDDEN_MS = 20000;
const STANDBY_POLL_RINGING_MS = 4000;

/**
 * Bộ hẹn giờ hỏi hàng đợi. Chạy nhịp trong một Web Worker nhỏ vì Chrome bóp hẹn
 * giờ của tab ẩn xuống một lần mỗi phút, lâu hơn hạn 45 giây máy chủ giữ trạng
 * thái "đang trực" - cán bộ để CMS ở tab nền sẽ bị người dân thấy là vắng mặt.
 * Hẹn giờ trong Worker không bị bóp như vậy. Không tạo được Worker thì quay về
 * setTimeout thường.
 *
 * run(): hàm hỏi một lượt, trả về Promise<boolean> (true = thành công).
 * opts.ringing(): true khi đang có cuộc gọi chờ tiếp nhận (hỏi dày hơn).
 */
window.createStandbyPoller = function (run, opts) {
  const options = opts || {};
  let stopped = false;
  let busy = false;
  let failures = 0;
  let timer = null;
  let worker = null;
  let onTick = null;

  try {
    const src = 'let t=null;onmessage=function(e){clearTimeout(t);if(e.data>0)t=setTimeout(function(){postMessage(1)},e.data)};';
    const blobUrl = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    worker = new Worker(blobUrl);
    URL.revokeObjectURL(blobUrl);
    worker.onmessage = () => { if (onTick) onTick(); };
    worker.onerror = () => { try { worker.terminate(); } catch (err) {} worker = null; };
  } catch (err) {
    worker = null;
  }

  function delay() {
    if (failures) return Math.min(2000 * Math.pow(2, failures - 1), 15000);
    let ringing = false;
    try { ringing = typeof options.ringing === 'function' && options.ringing(); } catch (err) {}
    if (ringing) return STANDBY_POLL_RINGING_MS;
    return document.visibilityState === 'hidden' ? STANDBY_POLL_HIDDEN_MS : STANDBY_POLL_VISIBLE_MS;
  }

  function schedule(ms) {
    if (stopped) return;
    if (timer) { clearTimeout(timer); timer = null; }
    if (worker) { worker.postMessage(ms); return; }
    timer = setTimeout(() => { timer = null; if (onTick) onTick(); }, ms);
  }

  async function tick() {
    if (stopped) return;
    if (busy) { schedule(delay()); return; }
    busy = true;
    let ok = false;
    try { ok = (await run()) !== false; } catch (err) { ok = false; }
    busy = false;
    failures = ok ? 0 : Math.min(failures + 1, 5);
    schedule(delay());
  }
  onTick = tick;

  function onVisible() {
    if (document.visibilityState === 'visible') tick();
  }
  document.addEventListener('visibilitychange', onVisible);

  tick();

  return {
    /** Hỏi lại ngay (thông báo đẩy báo có thay đổi, tab vừa hiện lại...). */
    kick() { tick(); },
    stop() {
      stopped = true;
      onTick = null;
      document.removeEventListener('visibilitychange', onVisible);
      if (timer) { clearTimeout(timer); timer = null; }
      if (worker) { try { worker.terminate(); } catch (err) {} worker = null; }
    }
  };
};

/* Thông báo đẩy về cuộc gọi mới: Service Worker gửi QUEUE_CHANGED cho mọi tab
   đang mở để màn hình trực hỏi lại hàng đợi ngay, không đợi tới nhịp kế tiếp. */
window.__standbyPollers = window.__standbyPollers || new Set();
if ('serviceWorker' in navigator) {
  try {
    navigator.serviceWorker.addEventListener('message', (event) => {
      const data = event.data || {};
      if (data.type !== 'QUEUE_CHANGED') return;
      window.__standbyPollers.forEach(p => { try { p.kick(); } catch (err) {} });
    });
  } catch (err) {}
}
let peerId = null;
/* Mã đầu cầu ở "sảnh" (__lobby__) - chỉ Module Bác sĩ tuyến trên dùng.
   Bảng điều khiển điểm trạm nằm trong trang chính, nơi CMS đã tự bật trực bằng
   mã riêng của nó; bật thêm ở đây sẽ đếm đôi số người trực của cùng một người. */
let dutyPeerId = null;
let signalCursor = 0;
let polling = false;
let pollToken = 0;
let remotePeerName = null;
let isConnected = false;
let rejoinTimer = null;
let rejoinAttempts = 0;

/**
 * Lưới kết nối tới các đầu cầu còn lại của phòng khám (xem window.TeleMesh).
 * Phòng khám ba bên nghĩa là lưới này giữ hai kết nối: một tới người dân đang
 * gọi, một tới bác sĩ tuyến trên.
 */
let peerMesh = null;
/** Đầu cầu đang chiếm khung hình lớn; những đầu cầu khác nằm ở dải ô nhỏ. */
let activePeerId = null;
let localStream = null;
/* Camera/micro mở sẵn ngay lúc bấm "Tiếp nhận", chạy song song với lượt xin quyền
   tiếp nhận ở máy chủ. Trước đây hai bước nối tiếp nhau: chờ máy chủ trả lời
   (một vòng mạng, lâu hơn nhiều khi hàm vừa "ngủ dậy") rồi mới bắt đầu mở camera
   (thường 1-2 giây) - nên hình lên chậm cả hai khoảng đó cộng lại. */
let cameraPrewarm = null;
/**
 * Luồng THỰC SỰ gửi đi: tiếng đã qua chuỗi lọc chống vang/chống hú của
 * CallAudio, kèm nguyên các track hình. Tách khỏi `localStream` vì `localStream`
 * phải luôn là luồng gốc của thiết bị - chỉ stop() đúng luồng đó thì đèn báo
 * camera/micro của máy mới tắt khi kết thúc cuộc gọi.
 */
let outboundStream = null;
let videoDevices = [];
let currentCamIndex = 0;

/**
 * Phiên khám từ xa chỉ mở khi cán bộ trực bấm nút ("Bắt đầu cuộc gọi" trên thanh
 * điều khiển, hoặc "Tiếp nhận" một cuộc gọi đang chờ trong hàng đợi).
 *
 * Trước thời điểm đó bảng điều khiển KHÔNG vào phòng signaling và KHÔNG xin
 * quyền camera/micro: mở bảng điều khiển để nhập sinh hiệu hay in phiếu khám
 * không phải là lý do để đèn camera của máy trạm sáng lên, và cũng không nên
 * làm điểm trạm hiện ra trong hàng đợi của tuyến trên như đang chờ hội chẩn.
 */
let callActive = false;

let isMicMuted = false;
let isVideoMuted = false;
let isListeningSTT = false;
let speechRecognition = null;

let callTimerSeconds = 0;
let callTimerInterval = null;

let currentVitals = {
  bpSys: 135,
  bpDia: 85,
  heartRate: 82,
  spo2: 97,
  temperature: 37.2,
  weight: 62
};

let cmsUsers = [];
let cmsSigners = [];
let loggedInCmsUser = null;
/* Bộ hỏi hàng đợi cuộc gọi (createStandbyPoller) và token để bỏ qua lượt hỏi
   của phiên cũ khi đăng xuất/đăng nhập lại. */
let queuePollInterval = null;
let queuePollToken = 0;
let queueSignature = null;

/* Số thẻ BHYT/CCCD của bệnh nhân đang khám.
   Nguồn gốc là ô "Số thẻ BHYT hoặc số CCCD" mà CHÍNH NGƯỜI DÂN nhập ở màn hình
   đặt lịch/gọi nhanh; số đó đi theo cuộc gọi (bản tin signaling patient-info và
   cột telehealth_rooms.patient_id) rồi hiện lên khung "Thông tin Căn cước công
   dân" của Bảng điều khiển. patientIdCardEdited bật khi cán bộ trạm tự sửa số -
   từ lúc đó dữ liệu về từ máy chủ không ghi đè lên tay cán bộ nữa. */
let patientIdCard = '';
let patientIdCardSource = '';
let patientIdCardEdited = false;

/** Kết quả phân tích gần nhất của Trợ lý AI lâm sàng (dùng khi xuất phiếu khám). */
let currentAIAnalysis = null;

// Initialize Application
let stationPanelStarted = false;
function startStationPanel() {
  // Chỉ khởi tạo một lần: nếu chạy hai lần sẽ có hai vòng long-poll và hai bộ
  // đếm thời gian cùng hoạt động, làm lưu lượng gọi /api/signal tăng gấp đôi.
  if (stationPanelStarted) return;
  stationPanelStarted = true;

  console.log('🚀 Initializing Telehealth Station Panel...');

  // Đồng bộ tên điểm trạm / cán bộ trực lên tiêu đề bảng điều khiển
  renderStationIdentity();

  // Tải dữ liệu tài khoản và bác sĩ từ CMS
  loadCmsData();

  // Hàng đợi cuộc gọi CỐ Ý không được quét ở đây. Người dân mở trang chủ không
  // phải là cán bộ trực, nên trình duyệt của họ không được tự động gọi sang
  // kênh tiếp nhận của điểm trạm. Vòng quét chỉ chạy khi Bảng điều khiển được
  // mở sau khi đăng nhập (window.openStationPanel gọi startQueuePolling).

  // Camera, micro và phòng khám từ xa CỐ Ý không được khởi động ở đây: chúng chỉ
  // mở khi cán bộ trực bấm "Bắt đầu cuộc gọi" hoặc "Tiếp nhận" một cuộc gọi chờ.
  updateCallControlsUI();
  updateConnectionBadge(false, 'Chưa kết nối - bấm "Bắt đầu cuộc gọi"');

  // Initialize Speech-to-Text Engine
  initSpeechRecognition();

  // Đẩy ghi chép lâm sàng gõ tay sang tuyến trên theo nhịp
  const notesEl = document.getElementById('clinical-notes');
  if (notesEl) notesEl.addEventListener('input', scheduleNotesSync);
}

// app.js được nạp với thuộc tính defer nên thường chạy trước DOMContentLoaded,
// nhưng nếu tệp bị nạp muộn (bộ nhớ đệm, chèn động) thì sự kiện đã đi qua và
// bảng điều khiển sẽ không bao giờ khởi tạo - nên xét luôn cả readyState.
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startStationPanel, { once: true });
} else {
  // Hoãn sang microtask kế tiếp để mọi khai báo let/const ở cuối tệp kịp khởi
  // tạo trước khi khởi động (nếu gọi ngay tại đây sẽ vướng vùng chết TDZ).
  Promise.resolve().then(startStationPanel);
}

/**
 * Hiển thị điểm trạm được CMS chỉ định và cán bộ trực trên mọi vị trí liên quan.
 *
 * Không còn ô chọn trạm nào: điểm trạm là thuộc tính của tài khoản, nên ở đây
 * chỉ có việc CHIẾU nó ra màn hình chứ không có đường nào đổi được.
 */
function renderStationIdentity() {
  const elCode = document.getElementById('display-station-code');
  if (elCode) {
    elCode.textContent = stationCode;
    elCode.title = stationName(stationCode);
  }

  const elOp = document.getElementById('display-operator-name');
  if (elOp) elOp.textContent = operatorName;

  /* Điểm trạm cố định hiện ở đầu Bảng điều khiển và trong hộp đăng nhập. Đây là
     nhãn chứ không phải ô chọn: nơi trực do CMS Quản trị gán cho tài khoản, cán
     bộ không tự đổi được. Chưa đăng nhập thì chưa biết trạm nào nên giấu đi. */
  ['bound-station-name', 'login-bound-station-name'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = stationCode ? `${stationName(stationCode)} [${stationCode}]` : 'Chưa được CMS Quản trị chỉ định';
    if (id === 'bound-station-name') el.classList.toggle('hidden', !stationCode);
  });
  const roomEl = document.getElementById('bound-station-room');
  if (roomEl) {
    // Phòng gọi cố định của điểm trạm - cũng chính là phòng người dân vào khi chọn trạm này.
    roomEl.textContent = stationCode ? defaultRoomForStation(stationCode) : '';
    roomEl.classList.toggle('hidden', !stationCode);
  }

  /* Riêng module Bác sĩ tuyến trên vẫn còn ô chọn điểm trạm, vì tuyến trên hỗ trợ
     MỌI điểm trạm - ô đó chỉ để ưu tiên hàng đợi chứ không phải nơi trực cố định.
     Bảng điều khiển trạm không còn hai ô này nên vòng lặp bên dưới không tìm thấy gì. */
  if (IS_DOCTOR_MODULE) {
    ['input-station-code', 'station-switcher'].forEach(id => {
      const sel = document.getElementById(id);
      if (sel && sel.value !== stationCode) sel.value = stationCode;
    });
  }
}

/* ===========================================================================
   PHIÊN GỌI KHÁM TỪ XA - MỞ VÀ ĐÓNG BẰNG THAO TÁC CỦA CÁN BỘ TRỰC
   =========================================================================== */

/**
 * Mở phiên khám từ xa: xin quyền camera/micro rồi mới vào phòng signaling.
 * Đây là lối vào DUY NHẤT bật thiết bị thu hình/thu tiếng của điểm trạm.
 */
async function startTeleconsultation(targetRoomId) {
  if (callActive) {
    appendChatMessage('Hệ thống', 'Cuộc gọi đang diễn ra.');
    return;
  }

  if (targetRoomId) roomId = targetRoomId;
  if (!roomId) roomId = defaultRoomForStation(stationCode);

  callActive = true;
  CallAudio.prime();
  // Lời mời hội chẩn của lượt khám trước không được dính sang bệnh nhân mới.
  consultRequested = false;
  consultRequestedBy = '';
  updateCallControlsUI();
  updateConnectionBadge(false, 'Đang mở camera và micro...');
  appendChatMessage('Hệ thống', 'Đang xin quyền camera và micro của thiết bị...');
  // Mỗi lượt gọi là một bệnh nhân khác: dòng chảy điều phối phải bắt đầu lại từ
  // Giai đoạn 1, không để tóm tắt của ca trước dính sang ca sau.
  resetCoordinator();

  await initLocalCamera();

  // Cán bộ trực có thể đã bấm "Kết thúc cuộc gọi" trong lúc trình duyệt còn đang
  // hỏi quyền truy cập - khi đó phải trả lại thiết bị chứ không vào phòng khám.
  if (!callActive) {
    releaseLocalMedia();
    return;
  }

  startCallTimer();
  await joinRoom();
}

/**
 * Đóng phiên khám: rời phòng signaling, đóng kết nối ngang hàng và TẮT HẲN
 * camera/micro (gọi track.stop() nên đèn báo camera của máy cũng tắt theo).
 */
function endTeleconsultation(options) {
  const silent = options && options.silent;
  const wasActive = callActive;
  stationLogFinish();
  callActive = false;
  consultRequested = false;
  consultRequestedBy = '';

  stopPolling();
  if (rejoinTimer) {
    clearTimeout(rejoinTimer);
    rejoinTimer = null;
  }
  rejoinAttempts = 0;

  if (roomId && peerId) {
    fetch(SIGNAL_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'leave', roomId, peerId }),
      keepalive: true
    }).catch(() => {});
  }
  peerId = null;

  // Đóng TẤT CẢ kết nối trong lưới: cả người dân lẫn bác sĩ tuyến trên.
  closePeerMesh();

  releaseLocalMedia();
  stopCallTimer();
  stopSpeechToText();

  isConnected = false;
  remotePeerName = null;
  showRemotePlaceholder();
  updateCallControlsUI();
  updateConnectionBadge(false, 'Chưa kết nối - bấm "Bắt đầu cuộc gọi"');

  /* Kết thúc cuộc gọi là thoát hẳn khỏi chức năng gọi điện: bảng điều khiển
     không được nằm lại ở dạng khung nổi hay bị ẩn sau thẻ khôi phục, vì lúc đó
     không còn cuộc gọi nào để chạy nền nữa. */
  if (window.TeleWin) window.TeleWin.exit('modal-station-panel');

  if (wasActive && !silent) {
    appendChatMessage('Hệ thống', 'Đã kết thúc cuộc gọi. Camera và micro của điểm trạm đã tắt.');
  }
}

/** Trả camera/micro về cho hệ điều hành và xoá hình xem trước tại chỗ. */
function releaseLocalMedia() {
  discardCameraPrewarm();
  try { CallAudio.release(); } catch (err) {}
  if (localStream) {
    localStream.getTracks().forEach(track => {
      try { track.stop(); } catch (err) {}
    });
    localStream = null;
  }
  outboundStream = null;
  videoDevices = [];
  currentCamIndex = 0;
  isMicMuted = false;
  isVideoMuted = false;

  const localVideo = document.getElementById('local-video');
  if (localVideo) localVideo.srcObject = null;
  const remoteVideo = document.getElementById('remote-video');
  if (remoteVideo) {
    try { CallAudio.detachRemote(remoteVideo); } catch (err) {}
  }
  renderAudioPanel();
}

/**
 * Đồng bộ thanh điều khiển với trạng thái phiên gọi: lúc chưa gọi thì hiện nút
 * "Bắt đầu cuộc gọi", khoá các nút camera/micro và bật tấm che khung hình tại
 * chỗ để không ai tưởng camera đang chạy.
 */
function updateCallControlsUI() {
  const startBtn = document.getElementById('btn-start-call');
  if (startBtn) startBtn.classList.toggle('hidden', callActive);

  const endBtn = document.getElementById('btn-end-call');
  if (endBtn) endBtn.classList.toggle('hidden', !callActive);

  /* Nút "Kết thúc cuộc gọi" trên thanh tiêu đề của module: luôn nhìn thấy dù cán
     bộ đã cuộn xuống phần sinh hiệu hay biên bản, không phải tìm lại thanh điều
     khiển dưới khung hình. Nút dùng display:flex nên phải gỡ cả lớp `hidden`. */
  const endBtnHeader = document.getElementById('btn-end-call-header');
  if (endBtnHeader) {
    endBtnHeader.classList.toggle('hidden', !callActive);
    endBtnHeader.classList.toggle('flex', callActive);
  }

  ['btn-toggle-camera', 'btn-toggle-mic', 'btn-toggle-video'].forEach(id => {
    const btn = document.getElementById(id);
    if (!btn) return;
    btn.disabled = !callActive;
    btn.classList.toggle('opacity-40', !callActive);
    btn.classList.toggle('cursor-not-allowed', !callActive);
  });

  const idleCover = document.getElementById('local-media-idle');
  if (idleCover) idleCover.classList.toggle('hidden', callActive);

  // Nút mời tuyến trên chỉ có nghĩa khi đang có bệnh nhân trong phòng.
  updateConsultInviteButton();

  const camStatus = document.getElementById('camera-status-text');
  if (camStatus && !callActive) {
    camStatus.textContent = 'Camera & micro đang TẮT - chỉ bật khi bắt đầu cuộc gọi khám từ xa.';
  }
}

// Load CMS Users & Prescription Signers
async function loadCmsData() {
  try {
    /* Trang chủ đã bắn sẵn lượt gọi /api/cms ngay khi trình duyệt đọc tới khối
       kịch bản của nó, sớm hơn hẳn thời điểm bảng điều khiển khởi động. Dùng lại
       đúng kết quả đó: dữ liệu thường đã về sẵn (hiện tức thì) và cả trang chỉ
       tốn một lượt đi - về mạng thay vì hai. Module Bác sĩ tuyến trên (bacsi.html)
       không có sẵn lời hứa này nên vẫn tự gọi như cũ. */
    const shared = (typeof window !== 'undefined') ? window.cmsBootstrapPromise : null;
    const token = (typeof window.getStationToken === 'function') ? window.getStationToken() : '';
    /* Có phiếu phiên thì đọc thẳng bản dành cho cán bộ (kèm chữ ký số người ký
       đơn); lượt nạp sẵn đầu trang là ẩn danh nên không có phần đó. */
    const data = token
      ? await fetch('/api/cms', { headers: { 'Authorization': 'Bearer ' + token } }).then(res => res.ok ? res.json() : null)
      : shared
        ? await shared
        : await fetch('/api/cms').then(res => res.ok ? res.json() : null);

    if (data) {
      if (data.users && Array.isArray(data.users)) cmsUsers = data.users;
      if (data.prescriptionSigners && Array.isArray(data.prescriptionSigners)) cmsSigners = data.prescriptionSigners;

      populateCmsAccountsDropdown();
      syncConsultingDoctorsList();
    }
  } catch (err) {
    console.warn('Không tải được dữ liệu CMS:', err.message);
  }
}

/* Cổng đăng nhập Bảng điều khiển / Module Bác sĩ tuyến trên.
   Trước đây ô tài khoản là danh sách chọn dựng từ data.users của /api/cms lượt
   ẩn danh - tức là bất kỳ ai mở trang cũng đọc được toàn bộ tên đăng nhập, vai
   trò và mã điểm trạm. Máy chủ nay chỉ trả danh sách tài khoản cho Quản trị
   viên, nên cán bộ tự gõ tên đăng nhập; quyền module và điểm trạm vẫn do
   /api/station-auth quyết định khi xác thực. Hàm giữ tên cũ vì còn được gọi từ
   window. */
function populateCmsAccountsDropdown() {
  const inputEl = document.getElementById('input-cms-account');
  if (!inputEl || inputEl.value) return;
  const remembered = (typeof window.getStationSession === 'function' && window.getStationSession()) || null;
  if (remembered && remembered.username) inputEl.value = remembered.username;
}

function onCmsAccountSelect(username) {
  if (!username) return;
  const found = cmsUsers.find(u => u.username === username);
  if (found) {
    loggedInCmsUser = found;
    operatorName = found.name;
    const nameInput = document.getElementById('input-operator-name');
    if (nameInput) nameInput.value = found.name;
  }
  /* Xem trước điểm trạm mà CMS Quản trị đã gắn cho tài khoản này. Cán bộ không
     chọn nơi trực nữa, nên phải thấy ngay mình sẽ trực phòng gọi của trạm nào -
     và thấy luôn nếu chưa được gán để đi hỏi Quản trị thay vì đăng nhập rồi bị
     máy chủ từ chối. Giá trị chốt vẫn là do máy chủ trả về lúc đăng nhập. */
  const el = document.getElementById('login-bound-station-name');
  if (el && found) {
    const code = String(found.stationCode || '').trim();
    el.textContent = code
      ? `${stationName(code)} [${code}]`
      : 'Chưa được CMS Quản trị gán điểm trạm';
  }
}

/* Quét hàng đợi các cuộc gọi từ người dân (User Video Calls).

   Từng là vòng long-poll liên tục (máy chủ giữ yêu cầu tới khi hàng đợi đổi).
   Cách đó báo cuộc gọi tức thì nhưng giữ một hàm Netlify chạy suốt thời gian màn
   hình trực mở, và chính nó làm cạn credit Netlify. Nay hỏi ngắn: 8 giây khi tab
   đang mở, 4 giây khi có cuộc gọi đang đổ chuông, 20 giây khi tab ẩn; thông báo
   đẩy về cuộc gọi mới làm trang hỏi lại ngay. */
function startQueuePolling() {
  stopQueuePolling();
  paintStationRingToggle();
  requestCallNotificationPermission();
  // Mở khoá âm thanh trong cú bấm đăng nhập để chuông kêu được về sau.
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx && !stationRingCtx) stationRingCtx = new Ctx();
    if (stationRingCtx && stationRingCtx.state === 'suspended') stationRingCtx.resume().catch(() => {});
  } catch (e) {}
  queuePollToken += 1;
  const token = queuePollToken;
  /* Hỏi ngắn theo nhịp (xem createStandbyPoller): một màn hình trực không còn
     giữ một hàm Netlify chạy suốt như vòng long-poll cũ. */
  queuePollInterval = window.createStandbyPoller(async () => {
    if (queuePollToken !== token) return true;
    await refreshIncomingCallsQueue(false);
    return true;
  }, { ringing: () => pendingCallQueue.some(r => r && !r.hasDoctor) });
  window.__standbyPollers.add(queuePollInterval);
}

/* ---------------------------------------------------------------------------
   THÔNG BÁO CUỘC GỌI ĐẾN PHÒNG KHÁM ĐIỂM TRẠM

   Trước đây Bảng điều khiển chỉ lặng lẽ thêm một dòng vào hàng đợi: cán bộ quay
   đi làm việc khác là lỡ cuộc gọi. Nay có bốn lớp báo, tắt hết ngay khi ca đã
   có người nhận:
     1. Khung hàng đợi phát sáng nhấp nháy + dải "Có cuộc gọi đến" ghi rõ tên.
     2. Chuông đổ lặp lại mỗi 3 giây (WebAudio, không cần tệp âm thanh). Đang
        khám một ca khác thì chỉ "ting" một lần cho ca mới, tránh lọt vào micro.
     3. Tiêu đề tab nháy "📞 Cuộc gọi đến" để thấy được cả khi đang ở tab khác.
     4. Thông báo hệ điều hành (nếu cán bộ cho phép) khi trang đang bị ẩn.
   Module Bác sĩ tuyến trên dùng cùng cơ chế cho ca điểm trạm chuyển lên.
   --------------------------------------------------------------------------- */
const RING_PREF_KEY = 'tyt-station-ring';
let stationRingOn = (() => {
  try { return localStorage.getItem(RING_PREF_KEY) !== 'off'; } catch (e) { return true; }
})();
let stationRingTimer = null;
let stationRingCtx = null;
let stationTitleTimer = null;
let stationBaseTitle = '';
let stationRingKnown = new Set();

/** Các ca đang cần máy này nghe máy. */
function ringingCalls() {
  if (IS_DOCTOR_MODULE) {
    return pendingCallQueue.filter(r => r && r.consultRequested && !(r.roomId === roomId && callActive));
  }
  return pendingCallQueue.filter(r => r && !r.hasDoctor && r.routingState !== 'ACCEPTED' && isCallForThisStation(r));
}

function playStationRingTone() {
  if (!stationRingOn) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!stationRingCtx || stationRingCtx.state === 'closed') stationRingCtx = new Ctx();
    const ctx = stationRingCtx;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    // Hai nhịp "tít-tít" như chuông điện thoại: 880 Hz rồi 660 Hz.
    [[0, 880], [0.18, 660], [0.6, 880], [0.78, 660]].forEach(([offset, freq]) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const t = ctx.currentTime + offset;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.18);
    });
  } catch (err) {
    console.warn('Không phát được chuông báo cuộc gọi:', err && err.message);
  }
}

function stopStationRing() {
  if (stationRingTimer) { clearInterval(stationRingTimer); stationRingTimer = null; }
  if (stationTitleTimer) {
    clearInterval(stationTitleTimer);
    stationTitleTimer = null;
    if (stationBaseTitle) document.title = stationBaseTitle;
  }
}

function startStationRing(count) {
  // Tiêu đề tab nháy cả khi đã tắt tiếng chuông.
  if (!stationTitleTimer) {
    stationBaseTitle = document.title;
    let on = false;
    stationTitleTimer = setInterval(() => {
      on = !on;
      document.title = on ? `📞 (${ringingCalls().length || count}) Cuộc gọi đến` : stationBaseTitle;
    }, 1000);
  }
  // Đang khám ca khác: không đổ chuông liên tục (tiếng chuông sẽ lọt vào micro).
  if (callActive) {
    if (stationRingTimer) { clearInterval(stationRingTimer); stationRingTimer = null; }
    return;
  }
  if (stationRingTimer || !stationRingOn) return;
  playStationRingTone();
  stationRingTimer = setInterval(() => {
    if (!stationRingOn || callActive) { clearInterval(stationRingTimer); stationRingTimer = null; return; }
    playStationRingTone();
  }, 3000);
}

function notifyNewCalls(fresh) {
  if (!fresh.length) return;
  const r = fresh[0];
  const who = r.patientName || 'Bệnh nhân';
  const text = IS_DOCTOR_MODULE
    ? `Điểm trạm chuyển ca ${who} lên tuyến trên`
    : `${who} đang gọi khám từ xa`;
  if (callActive) playStationRingTone();
  if (typeof window.showToast === 'function') window.showToast(text);
  try {
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      const n = new Notification(IS_DOCTOR_MODULE ? 'Ca chuyển tuyến trên' : 'Cuộc gọi khám từ xa', {
        body: `${text}${r.symptoms ? ' - ' + r.symptoms : ''}`,
        tag: 'tyt-call-' + r.roomId,
        requireInteraction: true
      });
      n.onclick = () => { try { window.focus(); n.close(); } catch (e) {} };
    }
  } catch (e) { /* trình duyệt không cho tạo thông báo: đã có chuông và tiêu đề nháy */ }
}

/** Vẽ lại dải báo cuộc gọi đến và bật/tắt chuông theo hàng đợi mới nhất. */
function updateIncomingCallAlert() {
  const calls = ringingCalls();
  const box = document.getElementById('station-queue-box');
  const alertEl = document.getElementById('station-incoming-alert');
  const textEl = document.getElementById('station-incoming-alert-text');
  const subEl = document.getElementById('station-incoming-alert-sub');

  const ids = new Set(calls.map(r => r.roomId));
  const fresh = calls.filter(r => !stationRingKnown.has(r.roomId));
  stationRingKnown = ids;

  if (!calls.length) {
    stopStationRing();
    if (box) box.classList.remove('tele-ringing');
    if (alertEl) alertEl.classList.add('hidden');
    return;
  }

  const first = calls.slice().sort((a, b) => Number(a.since || 0) - Number(b.since || 0))[0];
  const who = first.patientName || 'Bệnh nhân';
  if (box) box.classList.add('tele-ringing');
  if (alertEl) alertEl.classList.remove('hidden');
  if (textEl) {
    textEl.textContent = IS_DOCTOR_MODULE
      ? (calls.length > 1 ? `${calls.length} ca điểm trạm chuyển lên` : `Điểm trạm chuyển ca: ${who}`)
      : (calls.length > 1 ? `${calls.length} cuộc gọi đang chờ - ${who}` : `Cuộc gọi đến: ${who}`);
  }
  if (subEl) {
    const waited = queueWaitedLabel(first.since);
    subEl.textContent = (IS_DOCTOR_MODULE
      ? `${first.consultRequestedBy ? 'Do ' + first.consultRequestedBy + ' chuyển. ' : ''}Bấm "Nhận lời mời hội chẩn" để vào phòng.`
      : `${waited ? 'Đã chờ ' + waited + '. ' : ''}Bấm "Tiếp nhận cuộc gọi" để nghe máy.`);
  }

  /* Bảng điều khiển đang ẩn hoặc thu nhỏ (khung nổi không có cột hàng đợi) thì
     mở lại cỡ thường khi có cuộc gọi MỚI, để cán bộ thấy và bấm nghe ngay. Đang
     khám ca khác thì không giật màn hình. */
  if (fresh.length && !IS_DOCTOR_MODULE && !callActive && window.TeleWin && typeof window.TeleWin.state === 'function') {
    const st = window.TeleWin.state('modal-station-panel');
    if (st === 'hidden' || st === 'min') {
      try { window.TeleWin.set('modal-station-panel', 'normal'); } catch (e) {}
    }
  }

  notifyNewCalls(fresh);
  startStationRing(calls.length);
}

/** Nút chuông ở đầu khung hàng đợi. */
function toggleStationRingSound() {
  stationRingOn = !stationRingOn;
  try { localStorage.setItem(RING_PREF_KEY, stationRingOn ? 'on' : 'off'); } catch (e) {}
  paintStationRingToggle();
  if (!stationRingOn) {
    if (stationRingTimer) { clearInterval(stationRingTimer); stationRingTimer = null; }
  } else {
    playStationRingTone();
    if (ringingCalls().length) startStationRing(ringingCalls().length);
  }
  if (typeof window.showToast === 'function') {
    window.showToast(stationRingOn ? 'Đã bật chuông báo cuộc gọi đến.' : 'Đã tắt tiếng chuông (vẫn nháy khung và tiêu đề tab).');
  }
}

function paintStationRingToggle() {
  const icon = document.getElementById('station-ring-icon');
  const btn = document.getElementById('station-ring-toggle');
  if (icon) icon.className = stationRingOn ? 'fas fa-bell' : 'fas fa-bell-slash';
  if (btn) {
    btn.classList.toggle('text-emerald-300', stationRingOn);
    btn.classList.toggle('text-slate-500', !stationRingOn);
    btn.title = stationRingOn ? 'Chuông báo cuộc gọi đang BẬT - bấm để tắt tiếng' : 'Chuông báo cuộc gọi đang TẮT - bấm để bật';
  }
}

/** Xin quyền thông báo hệ điều hành ngay trong cú bấm đăng nhập/bật trực. */
function requestCallNotificationPermission() {
  try {
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
  } catch (e) {}
}

/** Dừng quét hàng đợi khi cán bộ đăng xuất khỏi Bảng điều khiển. */
function stopQueuePolling() {
  if (queuePollInterval) {
    window.__standbyPollers.delete(queuePollInterval);
    queuePollInterval.stop();
  }
  queuePollInterval = null;
  queuePollToken += 1;
  stopStationRing();
  stationRingKnown = new Set();

  /* Rời sảnh trực ngay thay vì đợi bản ghi hết hạn: bác sĩ tuyến trên đăng xuất
     mà vẫn còn hiện "đang trực" thì điểm trạm sẽ mời hội chẩn vào chỗ trống. */
  if (dutyPeerId) {
    const leavingPeerId = dutyPeerId;
    dutyPeerId = null;
    fetch(SIGNAL_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'leave', roomId: '__lobby__', peerId: leavingPeerId }),
      keepalive: true
    }).catch(() => {});
  }
}

/** Hàng đợi lần quét gần nhất - nút "Tiếp nhận nhanh" đọc lại từ đây. */
let pendingCallQueue = [];

/* Lời mời hội chẩn của CHÍNH phòng khám đang mở: điểm trạm bấm "Mời bác sĩ
   tuyến trên" thì cờ này bật, và tắt khi tuyến trên đã vào phòng hoặc khi cán
   bộ rút lời mời. Nút mời đọc cờ này để đổi nhãn. */
let consultRequested = false;
let consultRequestedBy = '';

/** Bọc chuỗi để nhúng an toàn vào thuộc tính onclick trong chuỗi HTML. */
function queueAttr(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, '\\&#39;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Bọc chuỗi để hiển thị trong nội dung HTML. */
function queueText(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Thời gian người dân đã chờ máy, hiển thị dạng "2 phút 05 giây". */
function queueWaitedLabel(since) {
  const started = Number(since);
  if (!started) return '';
  const secs = Math.max(0, Math.floor((Date.now() - started) / 1000));
  const mm = Math.floor(secs / 60);
  const ss = String(secs % 60).padStart(2, '0');
  return mm > 0 ? `${mm} phút ${ss} giây` : `${ss} giây`;
}

/**
 * Cập nhật nút "Tiếp nhận cuộc gọi" đặt ngay dưới khung hàng đợi.
 *
 * Nút bấm được là khi có ít nhất một cuộc gọi chưa ai tiếp nhận; ưu tiên cuộc
 * gọi đổ chuông đúng vào điểm trạm cán bộ đang trực, sau đó tới cuộc chờ lâu nhất.
 */
function updateQueueAcceptButton() {
  const btn = document.getElementById('station-queue-accept-btn');
  const label = document.getElementById('station-queue-accept-label');
  const next = nextPendingCall();

  if (btn) btn.disabled = !next;
  if (!label) return;

  if (!next) {
    label.textContent = IS_DOCTOR_MODULE ? 'Chưa có ca nào cần tuyến trên' : 'Chưa có cuộc gọi chờ';
    return;
  }
  const pName = next.patientName || 'Bệnh nhân';
  const mode = queueCallMode(next);
  if (mode === 'current') {
    label.textContent = `Đang kết nối với ${pName}`;
  } else if (mode === 'consult') {
    label.textContent = next.consultRequested
      ? `Điểm trạm mời hội chẩn - ${pName}`
      : `Tham gia hội chẩn - ${pName}`;
  } else if (isMineToRejoin(next)) {
    label.textContent = `Vào lại phòng khám - ${pName}`;
  } else {
    label.textContent = `Tiếp nhận cuộc gọi - ${pName}`;
  }
}

/** Điểm trạm đích của một cuộc gọi trong hàng đợi. */
function queueStationCode(r) {
  // Cột station_code của máy chủ là nguồn đúng; chỉ suy từ mã phòng cho những
  // cuộc gọi tạo trước khi có cột này.
  if (r && r.stationCode) return r.stationCode;
  const target = stationFromRoomId(r && r.roomId);
  return target ? target.code : '';
}

/**
 * Cuộc gọi thuộc phạm vi tiếp nhận của màn hình đang mở.
 *
 * Bảng điều khiển điểm trạm CHỈ thấy cuộc gọi của điểm trạm CMS Quản trị đã gán
 * cho tài khoản - kể cả cuộc gọi đang đổ chuông sang trạm này theo bậc leo thang
 * dự phòng. Module Bác sĩ tuyến trên thì ngược lại: hỗ trợ mọi điểm trạm nên
 * không lọc. Đây là bản lọc của giao diện; máy chủ vẫn từ chối lần nữa ở
 * /api/signal nếu có ai gọi thẳng vào phòng của trạm khác.
 */
function isCallForThisStation(r) {
  /* Người dân KHÔNG gọi thẳng lên tuyến trên. Module Bác sĩ tuyến trên chỉ thấy
     ca mà cán bộ điểm trạm (hoặc Quản trị) đã bấm "Chuyển tuyến trên", cộng với
     chính phòng bác sĩ đang ngồi. Máy chủ cũng chặn tài khoản chỉ có quyền tuyến
     trên tự nhận một cuộc gọi chưa được chuyển (xem handleAccept). */
  if (IS_DOCTOR_MODULE) return Boolean(r && (r.consultRequested || (r.roomId === roomId && callActive)));
  if (!stationCode) return false;
  if (queueStationCode(r) === stationCode) return true;
  // Trạm dự phòng: máy chủ đã chuyển chuông sang đây thì cán bộ ở đây được nhận.
  return Boolean(r && r.ringingStation && r.ringingStation === stationCode);
}

/**
 * Việc mà màn hình đang mở có thể làm với một cuộc gọi trong hàng đợi.
 *
 *   'current' - chính là phòng đang mở trên máy này.
 *   'joined'  - đã có bác sĩ tuyến trên khác trong phòng (chỉ tuyến trên thấy).
 *   'consult' - phòng đã có điểm trạm tiếp nhận, tuyến trên vào theo lối hội chẩn.
 *   'accept'  - cuộc gọi còn trống, bấm là giành lượt tiếp nhận.
 *
 * Đây là chỗ sửa cái gốc của việc "Module Bác sĩ tuyến trên không vào chung
 * phòng được": trước đây mọi phòng đã ACCEPTED đều bị loại khỏi tầm với của
 * tuyến trên, mà đó lại đúng là lúc điểm trạm đang khám và cần hội chẩn nhất.
 * Lượt tiếp nhận độc quyền chỉ để hai CÁN BỘ ĐIỂM TRẠM không cùng lao vào một
 * bệnh nhân - tuyến trên là bên thứ ba của chính buổi khám đó.
 */
function queueCallMode(r) {
  if (!r) return 'accept';
  if (r.roomId === roomId && callActive) return 'current';
  if (!IS_DOCTOR_MODULE) return 'accept';
  if (r.hasDoctor) return 'joined';
  if (r.routingState === 'ACCEPTED' || r.hasStation) return 'consult';
  return 'accept';
}

/**
 * Cuộc gọi sẽ được nhận khi bấm nút tiếp nhận nhanh.
 *
 * Ưu tiên cuộc đã leo thang (người dân chờ lâu nhất và chưa ai nhận), sau đó
 * tới cuộc chờ lâu nhất - trong phạm vi điểm trạm của tài khoản.
 *
 * Với Module Bác sĩ tuyến trên, thứ tự khác hẳn: lời mời hội chẩn của điểm trạm
 * đứng trên tất cả, vì đó là cuộc đang có người thật sự chờ tuyến trên trả lời.
 */
function nextPendingCall() {
  const byWait = (a, b) => Number(a.since || 0) - Number(b.since || 0);

  if (IS_DOCTOR_MODULE) {
    // Chỉ bỏ qua phòng đã có một bác sĩ tuyến trên khác ngồi trong đó.
    const reachable = pendingCallQueue.filter(r => queueCallMode(r) !== 'joined');
    if (!reachable.length) return null;

    const invited = reachable.filter(r => r.consultRequested);
    if (invited.length) return invited.slice().sort(byWait)[0];

    const unattended = reachable.filter(r => queueCallMode(r) === 'accept');
    const pool = unattended.length ? unattended : reachable;
    const escalatedFirst = pool.filter(r => r.escalated || r.exhausted);
    return (escalatedFirst.length ? escalatedFirst : pool).slice().sort(byWait)[0];
  }

  const waiting = pendingCallQueue
    .filter(r => !r.hasDoctor && r.routingState !== 'ACCEPTED')
    .filter(isCallForThisStation);
  if (!waiting.length) {
    // Không còn ai chờ: nếu có ca CHÍNH cán bộ này đã nhận mà đang ở ngoài phòng
    // (tải lại trang, lỡ đóng) thì nút nhanh dẫn vào lại đúng phòng đó.
    return pendingCallQueue.find(r => isMineToRejoin(r)) || null;
  }

  const escalated = waiting.filter(r => r.escalated || r.exhausted);
  if (escalated.length) return escalated.slice().sort(byWait)[0];

  return waiting.slice().sort(byWait)[0];
}

/** Ca đã do chính cán bộ đang đăng nhập tiếp nhận nhưng máy này chưa ở trong phòng. */
function isMineToRejoin(r) {
  if (IS_DOCTOR_MODULE || !r || r.routingState !== 'ACCEPTED') return false;
  if (r.roomId === roomId && callActive) return false;
  return Boolean(r.acceptedName) && String(r.acceptedName).trim() === String(operatorName || '').trim();
}

/** Ca đã có cán bộ KHÁC tiếp nhận - điểm trạm không bấm vào được nữa. */
function isTakenByOther(r) {
  if (IS_DOCTOR_MODULE || !r || r.routingState !== 'ACCEPTED') return false;
  if (r.roomId === roomId && callActive) return false;
  return !isMineToRejoin(r);
}

/** Nút "Tiếp nhận cuộc gọi" của khung "Cuộc gọi chờ từ Người dân". */
function acceptNextPatientCall() {
  const next = nextPendingCall();
  if (!next) {
    showAlertBanner('Hiện chưa có cuộc gọi nào của người dân đang chờ tiếp nhận.');
    return;
  }
  acceptPatientCall(next.roomId, next.patientName || 'Bệnh nhân', next.symptoms || '', next.patientId || '')
    .catch(err => console.warn('Lỗi tiếp nhận cuộc gọi:', err && err.message));
}

/**
 * Quét hàng đợi một lượt.
 *
 * Module Bác sĩ tuyến trên đi bằng lệnh "standby": một lượt gọi vừa báo "tôi
 * đang trực" (ghi tên vào sảnh __lobby__ để màn hình người dân và điểm trạm đếm
 * được số tuyến trên đang online), vừa lấy về hàng đợi. Trước đây module này chỉ
 * GET danh sách phòng, nên với phần còn lại của hệ thống thì bác sĩ tuyến trên
 * là vô hình - không ai biết có người bên kia để mà mời hội chẩn.
 *
 * Bảng điều khiển điểm trạm vẫn GET như cũ: nó nằm trong trang chính, nơi CMS đã
 * bật trực bằng mã đầu cầu riêng, bật thêm lần nữa sẽ đếm đôi.
 */
async function refreshIncomingCallsQueue(wait) {
  const token = (typeof window.getStationToken === 'function') ? window.getStationToken() : '';
  const canWait = Boolean(wait) && queueSignature !== null;
  let data = null;

  if (IS_DOCTOR_MODULE && token) {
    if (!dutyPeerId) dutyPeerId = 'duty-' + newPeerId();
    const res = await fetch(SIGNAL_URL, {
      method: 'POST',
      headers: signalHeaders(),
      body: JSON.stringify({
        action: 'standby',
        roomId: '__lobby__',
        peerId: dutyPeerId,
        name: `${operatorName} (Bác sĩ tuyến trên)`,
        /* Tuyến trên không trực một điểm trạm nào: gửi mã rỗng để không bị cộng
           nhầm vào số cán bộ đang trực của trạm nào cả, nhưng vẫn được tính vào
           tổng số người trực toàn hệ thống. */
        stationCode: '',
        sig: canWait ? queueSignature : undefined
      })
    });
    /* Phiếu phiên hết hạn: báo để bác sĩ đăng nhập lại, nhưng KHÔNG để hàng đợi
       chết cứng - rơi xuống đường GET vô danh bên dưới thì màn hình vẫn thấy
       người dân đang gọi thay vì đứng im không giải thích. */
    if (res.status === 401 || res.status === 403) {
      dutyPeerId = null;
      if (typeof window.handleStationAuthFailure === 'function') {
        const info = await res.json().catch(() => null);
        window.handleStationAuthFailure((info && info.error) || 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.');
      }
    } else if (!res.ok) {
      throw new Error('standby ' + res.status);
    } else {
      data = await res.json();
    }
  }

  if (!data) {
    const params = new URLSearchParams({ action: 'rooms' });
    // Chỉ chờ dài khi đã biết chữ ký lần trước, để lượt đầu luôn trả về tức thì.
    if (canWait) {
      params.set('wait', '1');
      params.set('sig', queueSignature);
    }
    // Hàng đợi mang dữ liệu người bệnh: máy chủ chỉ trả cho phiếu cán bộ hợp lệ.
    const res = await fetch(`/api/signal?${params.toString()}`, { headers: signalHeaders() });
    if (!res.ok) throw new Error('rooms ' + res.status);
    data = await res.json();
  }

  if (typeof data.sig === 'string') queueSignature = data.sig;
  /* Hàng đợi hiển thị đã cắt theo điểm trạm được chỉ định: cán bộ không nhìn
     thấy - và do đó không bấm nhầm vào - cuộc gọi của điểm trạm khác. */
  const rooms = (data.rooms || [])
    .filter(r => r.roomId !== '__lobby__')
    .filter(isCallForThisStation);
  pendingCallQueue = rooms;
  updateIncomingCallAlert();

  const countEl = document.getElementById('station-queue-count');
  const listEl = document.getElementById('station-queue-list');
  if (countEl) countEl.textContent = `${rooms.length} cuộc gọi`;

  updateQueueAcceptButton();

  if (!listEl) return;
  if (rooms.length === 0) {
    listEl.innerHTML = IS_DOCTOR_MODULE
      ? '<div class="text-[11px] text-slate-400 italic">Hiện không có người dân nào đang gọi. Đang chờ kết nối...</div>'
      : `<div class="text-[11px] text-slate-400 italic">Hiện không có người dân nào gọi tới ${queueText(stationName(stationCode) || stationCode)}. Đang chờ kết nối...</div>`;
    return;
  }

  listEl.innerHTML = rooms.map(r => {
      const pName = r.patientName || 'Bệnh nhân';
      const isCurrent = r.roomId === roomId && callActive;
      // Người dân đã chọn điểm phòng khám nào thì hiện đúng tên điểm đó, và tô
      // đậm khi cuộc gọi đang đổ chuông vào chính điểm trạm cán bộ đang trực.
      const targetCode = queueStationCode(r);
      const targetName = r.stationName || stationName(targetCode) || '';
      const forMe = Boolean(targetCode) && targetCode === stationCode;
      const targetBadge = targetName
        ? `<span class="text-[9px] px-1.5 py-0.5 rounded font-bold ${forMe ? 'bg-emerald-700 text-emerald-100' : 'bg-slate-700 text-slate-300'}">
             <i class="fa-solid fa-location-dot"></i> ${queueText(targetName)}
           </span>`
        : '';

      /* Đồng hồ đếm ngược của bậc leo thang: cán bộ biết còn bao nhiêu giây nữa
         cuộc gọi sẽ lan sang người khác, và cuộc nào đã hết vòng mà vẫn chưa ai
         nhận thì tô đỏ - đó là cuộc phải xử lý trước. */
      let routingBadge = '';
      if (r.exhausted) {
        routingBadge = '<span class="text-[9px] px-1.5 py-0.5 rounded font-bold bg-rose-900/80 text-rose-200"><i class="fa-solid fa-circle-exclamation"></i> Chưa ai tiếp nhận</span>';
      } else if (r.escalated) {
        routingBadge = `<span class="text-[9px] px-1.5 py-0.5 rounded font-bold bg-amber-900/80 text-amber-200"><i class="fa-solid fa-arrow-up-right-dots"></i> Đã chuyển tiếp${typeof r.ringRemainingSec === 'number' ? ' · ' + r.ringRemainingSec + 's' : ''}</span>`;
      } else if (typeof r.ringRemainingSec === 'number' && !r.hasDoctor) {
        routingBadge = `<span class="text-[9px] px-1.5 py-0.5 rounded font-bold bg-blue-900/80 text-blue-200"><i class="fa-regular fa-hourglass-half"></i> Còn ${r.ringRemainingSec}s</span>`;
      }
      if (r.routingState === 'ACCEPTED' && r.acceptedName) {
        routingBadge = `<span class="text-[9px] px-1.5 py-0.5 rounded font-bold bg-emerald-900/80 text-emerald-200"><i class="fa-solid fa-user-check"></i> ${queueText(r.acceptedName)} đã nhận</span>`;
      }

      /* Lời mời hội chẩn nằm trong bản ghi phòng khám chứ không phải trong hộp
         thư signaling, nên bác sĩ tuyến trên mở module sau đó vài phút vẫn thấy
         nguyên lời mời - không phụ thuộc vào việc lúc mời máy có đang mở hay không. */
      const consultBadge = r.consultRequested
        ? `<span class="text-[9px] px-1.5 py-0.5 rounded font-bold bg-violet-900/80 text-violet-200 animate-pulse" title="${queueText(r.consultNote || 'Điểm trạm đề nghị bác sĩ tuyến trên cùng vào phòng')}"><i class="fa-solid fa-user-doctor"></i> Mời hội chẩn${r.consultRequestedBy ? ' · ' + queueText(r.consultRequestedBy) : ''}</span>`
        : '';

      const mode = queueCallMode(r);
      const rejoin = isMineToRejoin(r);
      const taken = isTakenByOther(r);
      const waited = queueWaitedLabel(r.since);
      // Thẻ xếp dọc: tên bệnh nhân, triệu chứng rồi tới nút tiếp nhận chiếm trọn
      // bề ngang. Cách xếp ngang trước đây làm nút bị đẩy khuất khỏi cột hẹp của
      // Bảng điều khiển khi tên bệnh nhân hoặc tên điểm trạm dài.
      return `
        <div class="bg-slate-900 border ${isCurrent ? 'border-emerald-500' : (forMe ? 'border-emerald-700' : 'border-slate-700')} p-2.5 rounded-xl text-xs shadow space-y-2">
          <div class="flex items-start gap-2">
            <i class="fa-solid fa-user text-blue-400 mt-0.5"></i>
            <div class="min-w-0 flex-1">
              <div class="font-bold text-white text-[12px] break-words">${queueText(pName)}</div>
              <div class="mt-0.5 flex flex-wrap items-center gap-1">
                ${targetBadge}
                ${consultBadge}
                ${routingBadge}
                ${waited ? `<span class="text-[9px] px-1.5 py-0.5 rounded font-bold bg-amber-900/70 text-amber-200"><i class="fa-regular fa-clock"></i> Chờ ${waited}</span>` : ''}
                ${r.hasDoctor ? '<span class="text-[9px] px-1.5 py-0.5 rounded font-bold bg-slate-700 text-slate-300"><i class="fa-solid fa-user-doctor"></i> Đã có tuyến trên</span>' : ''}
              </div>
              <div class="text-[10px] text-slate-400 mt-1 break-words">${queueText(r.symptoms || 'Khám sức khỏe tổng quát')}</div>
              ${r.patientId ? `<div class="text-[10px] text-cyan-300 font-mono mt-0.5 break-all"><i class="fa-solid fa-id-card"></i> ${queueText(r.patientId)}</div>` : ''}
            </div>
          </div>
          <button type="button"
            ${(mode === 'joined' || taken) ? 'disabled' : `onclick="acceptPatientCall('${queueAttr(r.roomId)}', '${queueAttr(pName)}', '${queueAttr(r.symptoms || '')}', '${queueAttr(r.patientId || '')}')"`}
            title="${mode === 'consult'
              ? `Vào chung phòng khám của ${queueText(pName)} cùng điểm trạm - không cắt ngang cuộc gọi đang diễn ra`
              : (mode === 'joined'
                  ? 'Đã có một bác sĩ tuyến trên khác trong phòng khám này'
                  : taken ? `Cuộc gọi đã được ${queueText(r.acceptedName || 'cán bộ khác')} tiếp nhận`
                  : rejoin ? `Quay lại phòng khám của ${queueText(pName)} mà chính bạn đã tiếp nhận`
                  : `Tiếp nhận cuộc gọi của ${queueText(pName)} - lúc này mới mở camera và micro`)}"
            class="${mode === 'current' ? 'bg-emerald-600 hover:bg-emerald-500'
              : mode === 'consult' ? 'bg-violet-600 hover:bg-violet-500'
              : (mode === 'joined' || taken) ? 'bg-slate-700 cursor-not-allowed opacity-70'
              : rejoin ? 'bg-emerald-700 hover:bg-emerald-600'
              : 'bg-blue-600 hover:bg-blue-500'} w-full text-white font-bold px-3 py-2 rounded-lg text-[11px] transition flex items-center justify-center gap-1.5">
            <i class="fa-solid ${mode === 'consult' ? 'fa-user-doctor' : mode === 'joined' ? 'fa-user-check' : 'fa-headset'}"></i> ${
              mode === 'current' ? 'Đang kết nối'
              : mode === 'consult' ? (r.consultRequested ? 'Nhận lời mời hội chẩn' : 'Tham gia hội chẩn')
              : mode === 'joined' ? 'Đã có tuyến trên trong phòng'
              : taken ? 'Đã có cán bộ tiếp nhận'
              : rejoin ? 'Vào lại phòng khám'
              : 'Tiếp nhận cuộc gọi'}
          </button>
        </div>
      `;
  }).join('');
}

/* ---------------------------------------------------------------------------
   THÔNG TIN CĂN CƯỚC CÔNG DÂN CHUYỂN TỪ NGƯỜI DÂN SANG

   Người dân bắt buộc nhập số thẻ BHYT/CCCD khi đặt lịch (booking-idcard) hoặc
   khi gọi nhanh (quick-call-idcard). Số đó được gửi kèm lúc vào phòng khám và
   qua bản tin signaling `patient-info`, nên Bảng điều khiển hiển thị được ngay
   mà cán bộ trạm không phải hỏi lại bệnh nhân. Cán bộ vẫn sửa được khi đối
   chiếu giấy tờ thấy sai lệch - sửa tay thì dữ liệu về sau không ghi đè nữa.
   --------------------------------------------------------------------------- */

/** Chỉ giữ chữ và số: số thẻ BHYT có chữ đầu (VD HS4...), CCCD toàn chữ số. */
function normalizeIdCard(value) {
  return String(value || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase().slice(0, 32);
}

/** Vẽ lại ô nhập, nhãn nguồn dữ liệu và thẻ HUD trên khung hình khám. */
function renderPatientIdCard() {
  const input = document.getElementById('station-patient-idcard');
  // Không giật chữ dưới tay cán bộ khi họ đang gõ trong chính ô này.
  if (input && document.activeElement !== input && input.value !== patientIdCard) {
    input.value = patientIdCard;
  }

  const badge = document.getElementById('station-idcard-source');
  if (badge) {
    const known = Boolean(patientIdCard);
    badge.textContent = known ? (patientIdCardSource || 'Đã tiếp nhận') : 'Chưa có dữ liệu';
    badge.className = known
      ? 'text-[10px] bg-cyan-950 text-cyan-300 border border-cyan-800 px-2 py-0.5 rounded-full font-bold'
      : 'text-[10px] bg-slate-800 text-slate-400 border border-slate-700 px-2 py-0.5 rounded-full font-bold';
  }

  const hudWrap = document.getElementById('hud-patient-idcard-wrap');
  const hudValue = document.getElementById('hud-patient-idcard');
  if (hudValue) hudValue.textContent = patientIdCard || '—';
  if (hudWrap) hudWrap.classList.toggle('hidden', !patientIdCard);
}

/**
 * Ghi nhận số căn cước nhận được từ nơi khác (hàng đợi cuộc gọi, bản tin
 * patient-info của người dân, bản ghi phòng khám trả về khi vào phòng).
 * Trả về true khi giá trị thực sự đổi.
 */
function applyPatientIdCard(value, source) {
  const normalized = normalizeIdCard(value);
  if (!normalized) return false;
  // Cán bộ đã đối chiếu giấy tờ và sửa tay thì giữ nguyên số của cán bộ.
  if (patientIdCardEdited && patientIdCard && normalized !== patientIdCard) return false;
  if (normalized === patientIdCard) {
    if (source) patientIdCardSource = source;
    renderPatientIdCard();
    return false;
  }
  patientIdCard = normalized;
  patientIdCardSource = source || 'Người dân tự nhập';
  renderPatientIdCard();
  return true;
}

/** Xoá thông tin định danh khi chuyển sang bệnh nhân/cuộc gọi khác. */
function resetPatientIdCard() {
  patientIdCard = '';
  patientIdCardSource = '';
  patientIdCardEdited = false;
  const input = document.getElementById('station-patient-idcard');
  if (input) input.value = '';
  renderPatientIdCard();
}

/** Cán bộ trạm tự gõ/sửa số căn cước trong khung Bảng điều khiển. */
function onStationIdCardInput() {
  const input = document.getElementById('station-patient-idcard');
  if (!input) return;
  const normalized = normalizeIdCard(input.value);
  if (input.value !== normalized) input.value = normalized;
  patientIdCard = normalized;
  patientIdCardEdited = true;
  patientIdCardSource = normalized ? 'Cán bộ trạm đối chiếu' : '';
  renderPatientIdCard();
}

/** Sao chép số căn cước để tra cứu trên cổng BHYT/VNeID. */
function copyStationIdCard() {
  if (!patientIdCard) {
    showAlertBanner('Chưa có số thẻ BHYT/CCCD của bệnh nhân để sao chép.');
    return;
  }
  const done = () => appendChatMessage('Hệ thống', `Đã sao chép số định danh bệnh nhân: ${patientIdCard}`);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(patientIdCard).then(done).catch(() => {
      appendChatMessage('Hệ thống', `Trình duyệt không cho sao chép tự động. Số định danh: ${patientIdCard}`);
    });
  } else {
    appendChatMessage('Hệ thống', `Số định danh bệnh nhân: ${patientIdCard}`);
  }
}

/** Chuyển thông tin căn cước sang màn hình bác sĩ tuyến trên đang trong phòng. */
function syncStationIdCard() {
  if (!patientIdCard) {
    showAlertBanner('Chưa có số thẻ BHYT/CCCD để chuyển lên tuyến trên.');
    return;
  }
  if (!roomId || !peerId || !callActive) {
    appendChatMessage('Hệ thống', 'Số định danh đã lưu tại trạm; sẽ tự chuyển lên tuyến trên ngay khi vào cuộc gọi.');
    return;
  }
  sendSignal('patient-info', {
    patientId: patientIdCard,
    patientName: document.getElementById('patient-name')?.value || ''
  });
  appendChatMessage('Hệ thống', `Đã chuyển thông tin căn cước công dân (${patientIdCard}) sang bác sĩ tuyến trên.`);
}

// Tiếp nhận cuộc gọi từ giao diện người dân gọi
/**
 * Xin quyền tiếp nhận ở máy chủ trước khi mở phòng khám.
 *
 * Một cuộc gọi đổ chuông đồng thời ở nhiều máy (trực chính, trực phụ, bác sĩ
 * tuyến trên). Máy chủ chỉ trao cho đúng một người bằng một lệnh cập nhật có
 * điều kiện; ai bấm sau nhận lại tên người đã nhận. Không có bước này thì hai
 * cán bộ có thể cùng lao vào một bệnh nhân.
 *
 * Máy chủ đối chiếu điểm trạm của cuộc gọi với điểm trạm CMS Quản trị đã gán
 * cho tài khoản; lệch trạm thì trả 403 và cán bộ KHÔNG được vào phòng.
 *
 * Trả về { ok } - ok=false nghĩa là đừng vào phòng nữa.
 */
async function claimPatientCall(targetRoomId) {
  let denied = false;
  try {
    const headers = { 'Content-Type': 'application/json' };
    const token = (typeof window.getStationToken === 'function') ? window.getStationToken() : '';
    if (token) headers['Authorization'] = 'Bearer ' + token;

    const res = await fetch(SIGNAL_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'accept',
        roomId: targetRoomId,
        peerId: peerId || newPeerId(),
        name: operatorName
      })
    });
    const data = await res.json().catch(() => null);

    if (!res.ok || !data || data.ok !== true) {
      if (data && data.code === 'ALREADY_TAKEN') {
        showAlertBanner(data.error || 'Cuộc gọi đã được cán bộ khác tiếp nhận.');
        refreshIncomingCallsQueue(false).catch(() => {});
        return { ok: false };
      }
      if (data && data.code === 'GONE') {
        showAlertBanner('Người dân đã ngắt máy, cuộc gọi không còn trong hàng đợi.');
        refreshIncomingCallsQueue(false).catch(() => {});
        return { ok: false };
      }
      /* Máy chủ từ chối vì lệch điểm trạm hoặc phiên hết hạn: đây là câu trả lời
         DỨT KHOÁT, không phải sự cố mạng, nên tuyệt đối không đi tiếp vào nhánh
         "vẫn cho vào phòng" bên dưới. */
      if (res.status === 401 || res.status === 403) {
        denied = true;
        const message = (data && data.error) || 'Tài khoản không được phép tiếp nhận cuộc gọi này.';
        showAlertBanner(message);
        if (res.status === 401 && typeof window.handleStationAuthFailure === 'function') {
          window.handleStationAuthFailure(message);
        }
        refreshIncomingCallsQueue(false).catch(() => {});
        return { ok: false };
      }
      throw new Error((data && data.error) || 'accept ' + res.status);
    }
    /* Máy chủ phân biệt ba lối vào cùng một phòng:
         - lượt tiếp nhận vừa giành được (mặc định),
         - `rejoin`  : chính cán bộ đã nhận cuộc này quay lại phòng của mình,
         - `consult` : phòng đã có điểm trạm, người bấm là bác sĩ tuyến trên nên
                       được vào làm bên thứ ba mà không đụng tới lượt tiếp nhận.
       Cả ba đều đi tiếp vào phòng; chỉ khác câu thông báo hiện cho cán bộ. */
    return { ok: true, consult: data.consult === true, rejoin: data.rejoin === true, acceptedName: data.acceptedName || '' };
  } catch (err) {
    if (denied) return { ok: false };
    /* Mất mạng đúng lúc bấm: vẫn cho vào phòng. Kết nối WebRTC không phụ thuộc
       vào lượt ghi nhận này, mà người dân thì đang chờ - chặn ở đây thiệt hại
       lớn hơn là ghi nhận thiếu một dòng trạng thái. */
    console.warn('Không ghi nhận được lượt tiếp nhận:', err && err.message);
    return { ok: true, offline: true };
  }
}

async function acceptPatientCall(targetRoomId, patientName, symptoms, patientIdCardValue) {
  if (!targetRoomId) return;

  // Đánh thức bộ xử lý tiếng ngay trong cú bấm (xem CallAudio.prime).
  CallAudio.prime();
  // Mở camera song song với lượt xin quyền tiếp nhận (xem cameraPrewarm).
  prewarmLocalCamera();
  const claim = await claimPatientCall(targetRoomId);
  if (!claim.ok) { discardCameraPrewarm(); return; }
  if (claim.offline) {
    showAlertBanner('Không liên lạc được máy chủ điều phối, vẫn đang kết nối trực tiếp với người dân.');
  }

  // Tiếp nhận cuộc gọi thì bảng điều khiển phải hiện lại đầy đủ, kể cả khi cán
  // bộ đang để nó ở dạng khung nổi hoặc đã ẩn để làm việc khác.
  if (window.TeleWin) window.TeleWin.set('modal-station-panel', 'normal');

  const previousPeerId = peerId;
  const previousRoomId = roomId;

  roomId = targetRoomId;

  // Cập nhật thông tin bệnh nhân trên giao diện điểm trạm
  const pNameInput = document.getElementById('patient-name');
  const pSymInput = document.getElementById('patient-symptoms');
  if (pNameInput) pNameInput.value = patientName || 'Bệnh nhân';
  if (pSymInput) pSymInput.value = symptoms || '';

  const hudName = document.getElementById('hud-patient-name');
  if (hudName) hudName.textContent = patientName || 'Bệnh nhân';

  // Cuộc gọi mới là bệnh nhân mới: xoá định danh của lượt khám trước rồi nhận
  // lại số căn cước người dân đã nhập, kèm theo cuộc gọi này.
  if (targetRoomId !== previousRoomId) resetPatientIdCard();
  applyPatientIdCard(patientIdCardValue, 'Người dân tự nhập');

  // Mở bản ghi lịch sử cuộc gọi của điểm trạm (bác sĩ vào hội chẩn thì không).
  if (!claim.consult) {
    if (stationLog && stationLog.roomId !== targetRoomId) stationLogFinish();
    stationLogBegin();
  }

  // Rời phòng cũ nếu đang ở phòng khác
  if (previousPeerId && previousRoomId && previousRoomId !== targetRoomId) {
    fetch(SIGNAL_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'leave', roomId: previousRoomId, peerId: previousPeerId })
    }).catch(() => {});
  }

  // Bấm "Tiếp nhận" chính là thao tác vào cuộc gọi: đến đây mới mở camera/micro.
  if (callActive) {
    joinRoom();
  } else {
    startTeleconsultation(targetRoomId);
  }
  if (claim.consult) {
    showAlertBanner(`Đang vào phòng khám của ${patientName} cùng ${claim.acceptedName || 'điểm trạm'} để hội chẩn.`);
  } else if (claim.rejoin) {
    showAlertBanner(`Đã quay lại phòng khám của ${patientName}.`);
  } else {
    showAlertBanner(`Đã tiếp nhận và kết nối với bệnh nhân: ${patientName}`);
  }
  // Nhãn nút tiếp nhận phải đổi ngay, không đợi tới nhịp quét hàng đợi kế tiếp.
  updateQueueAcceptButton();
}

/* ---------------------------------------------------------------------------
   MỜI BÁC SĨ TUYẾN TRÊN VÀO CHÍNH PHÒNG KHÁM ĐANG MỞ

   Trước đây hai bên chỉ gặp nhau nếu bác sĩ tuyến trên tình cờ giành được lượt
   tiếp nhận trước điểm trạm - mà điểm trạm gần như luôn bấm trước, nên trên thực
   tế tuyến trên không bao giờ vào chung phòng với người dân. Lời mời ở đây đảo
   lại chiều: điểm trạm đang khám thấy ca khó thì kéo tuyến trên vào, người dân
   không phải gọi lại lần nữa và cũng không đổi mã phòng.

   Lời mời ghi thẳng vào bản ghi phòng khám (không phải hộp thư signaling vốn bị
   dọn định kỳ) rồi mới gõ cửa Web Push, nên tuyến trên mở máy sau vẫn thấy.
   --------------------------------------------------------------------------- */

/** Ghi nhận trạng thái mời hội chẩn của phòng đang mở rồi vẽ lại nút. */
function applyConsultState(requested, by) {
  const next = Boolean(requested);
  const changed = next !== consultRequested;
  consultRequested = next;
  consultRequestedBy = next ? String(by || '') : '';
  updateConsultInviteButton();
  return changed;
}

/** Nút "Mời bác sĩ tuyến trên" trên thanh điều khiển cuộc gọi của điểm trạm. */
function updateConsultInviteButton() {
  const btn = document.getElementById('station-invite-doctor-btn');
  if (!btn) return;
  // Module Bác sĩ tuyến trên không tự mời chính mình.
  if (IS_DOCTOR_MODULE) {
    btn.classList.add('hidden');
    return;
  }
  /* Chỉ bật/tắt vài lớp thay vì viết đè className: bộ lớp gốc nằm trong HTML
     cùng một khuôn với các nút khác của thanh điều khiển cuộc gọi. */
  btn.classList.toggle('hidden', !callActive);
  btn.disabled = !callActive || !roomId;
  btn.title = consultRequested
    ? `Đã mời bác sĩ tuyến trên${consultRequestedBy ? ' (' + consultRequestedBy + ')' : ''} - bấm để rút lời mời`
    : 'Chuyển ca đang khám lên phòng khám tuyến trên (gửi kèm số BHYT/CCCD và sinh hiệu)';
  btn.classList.toggle('bg-violet-600', consultRequested);
  btn.classList.toggle('hover:bg-violet-500', consultRequested);
  btn.classList.toggle('animate-pulse', consultRequested);
  btn.classList.toggle('bg-slate-800', !consultRequested);
  btn.classList.toggle('hover:bg-slate-700', !consultRequested);

  const label = document.getElementById('station-invite-doctor-label');
  if (label) label.textContent = consultRequested ? 'Đã chuyển tuyến trên' : 'Chuyển tuyến trên';
  // Nút "Chuyển tuyến trên" trong khung Ghi chép & Đơn thuốc.
  const rxLabel = document.getElementById('station-rx-transfer-label');
  if (rxLabel) rxLabel.textContent = consultRequested ? 'Đã chuyển tuyến (bấm để rút)' : 'Chuyển tuyến trên';
}

/** Bấm nút: chưa mời thì mời, đã mời thì rút lời mời. */
async function inviteSuperiorDoctor() {
  if (!roomId || !callActive) {
    showAlertBanner('Hãy tiếp nhận một cuộc gọi trước khi chuyển lên tuyến trên.');
    return;
  }
  const cancel = consultRequested;
  const note = cancel
    ? ''
    : String(document.getElementById('patient-symptoms')?.value || '').trim();

  // Đổi nhãn ngay để cán bộ không bấm hai lần trong lúc chờ máy chủ trả lời.
  applyConsultState(!cancel, cancel ? '' : operatorName);

  try {
    const res = await fetch(SIGNAL_URL, {
      method: 'POST',
      headers: signalHeaders(),
      body: JSON.stringify({
        action: 'consult',
        roomId,
        peerId: peerId || newPeerId(),
        name: operatorName,
        note,
        cancel
      })
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.ok !== true) {
      applyConsultState(cancel, cancel ? operatorName : '');
      showAlertBanner((data && data.error) || 'Không gửi được lời mời hội chẩn, vui lòng thử lại.');
      return;
    }
    applyConsultState(data.consultRequested === true, data.consultRequested ? operatorName : '');
    if (cancel) {
      appendChatMessage('Hệ thống', 'Đã rút yêu cầu chuyển tuyến trên.');
    } else {
      appendChatMessage(
        'Hệ thống',
        data.notified
          ? `Đã chuyển ca lên phòng khám tuyến trên (đã báo tới ${data.notified} thiết bị).`
          : 'Đã chuyển ca lên phòng khám tuyến trên. Ca hiện trong hàng đợi của Module Bác sĩ tuyến trên.'
      );
      /* Gửi luôn số BHYT/CCCD và sinh hiệu để bác sĩ tuyến trên vào phòng là có
         đủ dữ liệu, cán bộ trạm không phải bấm thêm từng nút. */
      try { if (patientIdCard) syncStationIdCard(); } catch (e) {}
      Promise.resolve().then(() => sendVitalsToDoctor()).catch(() => {});
    }
  } catch (err) {
    applyConsultState(cancel, cancel ? operatorName : '');
    showAlertBanner('Mất kết nối tới máy chủ điều phối, chưa gửi được lời mời hội chẩn.');
    console.warn('Lỗi mời hội chẩn:', err && err.message);
  }
}

// Đồng bộ danh sách Bác sĩ tư vấn & được cấp quyền nhận cuộc gọi Video + Ký số
function syncConsultingDoctorsList() {
  const doctors = cmsUsers.filter(u => u.canReceiveVideo === 'true');
  console.log('🩺 Danh sách Bác sĩ tư vấn được phân quyền khám video & ký số:', doctors);
}

// 1. HTTP Signaling & WebRTC Logic
function newPeerId() {
  return `${IS_DOCTOR_MODULE ? 'doctor' : 'station'}-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
}

/** Vai trò gửi lên máy chủ chỉ có 'station' hoặc 'doctor'. */
function signalRole() {
  return role === 'superior_doctor' ? 'doctor' : 'station';
}

/**
 * Gửi một lệnh signaling kèm phiếu phiên.
 *
 * Máy chủ đọc điểm trạm của cán bộ TỪ PHIẾU chứ không từ nội dung gửi lên, nên
 * thiếu phiếu là không vào được phòng khám nào - kể cả phòng của chính mình.
 */
/* Phiếu phiên đi kèm mọi lệnh gọi /api/signal. Máy chủ đọc điểm trạm được CMS
   Quản trị gán từ phiếu này chứ không tin mã trạm trình duyệt gửi lên, nên cán
   bộ không thể trực phòng gọi của điểm trạm khác. */
function signalHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  const token = (typeof window.getStationToken === 'function') ? window.getStationToken() : '';
  if (token) headers['Authorization'] = 'Bearer ' + token;
  return headers;
}

async function signalPost(body) {
  const res = await fetch(SIGNAL_URL, {
    method: 'POST',
    headers: signalHeaders(),
    body: JSON.stringify(Object.assign({ roomId, peerId }, body))
  });
  if (!res.ok) {
    const data = await res.clone().json().catch(() => null);
    if (res.status === 401 || res.status === 403) {
      const message = (data && data.error) || 'Phiên làm việc không còn hiệu lực. Vui lòng đăng nhập lại.';
      if (typeof window.handleStationAuthFailure === 'function') window.handleStationAuthFailure(message);
      throw new Error(message);
    }
    throw new Error('Signaling lỗi ' + res.status);
  }
  return res.json();
}

function sendSignal(type, payload, to) {
  if (!roomId || !peerId) return Promise.resolve();
  return signalPost({ action: 'signal', type, payload: payload === undefined ? null : payload, to: to || null })
    .catch(err => console.warn(`Không gửi được bản tin "${type}":`, err.message));
}

async function joinRoom() {
  // Rào chắn cuối cùng: không bao giờ đăng ký điểm trạm vào phòng signaling khi
  // cán bộ trực chưa bấm nút gọi. Mọi lối gọi tới đây (đổi điểm trạm, đăng nhập,
  // thử kết nối lại, gọi tay từ console) đều bị chặn nếu chưa có phiên gọi.
  if (!callActive) {
    console.warn('Bỏ qua joinRoom(): chưa bắt đầu cuộc gọi khám từ xa.');
    updateConnectionBadge(false, 'Chưa kết nối - bấm "Bắt đầu cuộc gọi"');
    return;
  }

  stopPolling();
  if (rejoinTimer) {
    clearTimeout(rejoinTimer);
    rejoinTimer = null;
  }
  peerId = newPeerId();
  signalCursor = 0;
  isConnected = false;

  initPeerMesh();

  try {
    const joined = await signalPost({
      action: 'join',
      role: signalRole(),
      name: `${operatorName} (${stationCode})`,
      patientName: document.getElementById('patient-name')?.value || 'Bệnh nhân',
      symptoms: document.getElementById('patient-symptoms')?.value || '',
      patientId: patientIdCard
    });

    rejoinAttempts = 0;
    signalCursor = joined.cursor || 0;
    updateConnectionBadge(true, 'Đã vào phòng khám - chờ tiếp nhận');
    appendChatMessage('Hệ thống', `Đã vào phòng khám [${roomId}].`);

    if (joined.room && joined.room.patientId) applyPatientIdCard(joined.room.patientId, 'Người dân tự nhập');
    if (joined.room && joined.room.vitals) updateVitalsUIFromRemote(joined.room.vitals);
    if (joined.room && joined.room.notes) {
      const notesEl = document.getElementById('clinical-notes');
      if (notesEl && !notesEl.value) notesEl.value = joined.room.notes;
    }

    // Bắt đầu nhận bản tin trước khi chào mời để không bỏ lỡ answer.
    polling = true;
    pollToken += 1;
    pollLoop(pollToken);

    // Người vào sau chào mời TẤT CẢ đầu cầu đã có trong phòng: một phòng khám
    // ba bên cần hai kết nối trên mỗi máy, không phải một.
    const existing = joined.peers || [];
    if (existing.length) {
      remotePeerName = existing[0].name;
      const ten = existing.map(p => p.name || 'đầu cầu').join(', ');
      appendChatMessage('Hệ thống', `${ten} đang trong phòng - đang bắt tay kết nối...`);
      offerToExistingPeers(existing);
    } else {
      appendChatMessage('Hệ thống', 'Đang chờ Y sĩ/ Bác sĩ tiếp nhận cuộc gọi...');
    }
  } catch (err) {
    console.error('Không vào được phòng khám:', err);
    scheduleRejoin();
  }
}

/**
 * Thử vào lại phòng khám với thời gian chờ tăng dần (3s -> 6s -> 12s -> 24s,
 * tối đa 30s). Lịch cũ luôn bị huỷ trước khi đặt lịch mới để không có nhiều
 * vòng joinRoom cùng chạy song song, gây nhân đôi lưu lượng gọi /api/signal.
 */
function scheduleRejoin() {
  if (rejoinTimer) clearTimeout(rejoinTimer);
  // Không tự vào lại phòng khi cuộc gọi đã kết thúc - nếu không thì nút "Kết
  // thúc cuộc gọi" sẽ bị một hẹn giờ cũ kéo ngược vào phòng khám.
  if (!callActive) return;
  const delay = Math.min(3000 * Math.pow(2, rejoinAttempts), 30000);
  rejoinAttempts += 1;
  updateConnectionBadge(false, `Mất kết nối - thử lại sau ${Math.round(delay / 1000)}s...`);
  rejoinTimer = setTimeout(() => {
    rejoinTimer = null;
    joinRoom();
  }, delay);
}

function stopPolling() {
  polling = false;
  pollToken += 1;
}

async function pollLoop(token) {
  let backoff = 0;
  while (polling && pollToken === token) {
    try {
      // Phòng đã nối thông hết: hỏi ngắn, không giữ hàm chờ (xem teleSignalQuiet).
      const quiet = window.teleSignalQuiet(peerMesh);
      const url = window.teleSignalUrl(`${SIGNAL_URL}?roomId=${encodeURIComponent(roomId)}&peerId=${encodeURIComponent(peerId)}&cursor=${signalCursor}`, quiet);
      const startedAt = Date.now();
      const res = await fetch(url);
      if (!res.ok) throw new Error('poll ' + res.status);
      const data = await res.json();
      if (!polling || pollToken !== token) return;

      backoff = 0;
      if (typeof data.cursor === 'number') signalCursor = data.cursor;
      if (data.room && data.room.patientId) applyPatientIdCard(data.room.patientId, 'Người dân tự nhập');
      /* Lời mời hội chẩn nằm trong bản ghi phòng khám nên lượt hỏi tin nào cũng
         mang về trạng thái đúng - kể cả khi người mời là máy khác, hoặc khi máy
         này vừa tải lại trang giữa buổi khám. */
      if (data.room) applyConsultState(data.room.consultRequested === true, data.room.consultRequestedBy || '');

      const messages = data.messages || [];
      for (const msg of messages) {
        await handleSignalMessage(msg);
      }

      /* Danh sách đầu cầu do máy chủ trả về là bản gốc đáng tin: nếu một bản tin
         "peer-joined" bị rơi (đổi mạng, tab ngủ), đối chiếu ở đây vẫn dựng lại
         đủ kết nối cho phòng ba bên thay vì để một ô hình trống mãi. */
      if (peerMesh && Array.isArray(data.peers)) {
        if (peerMesh.sync(data.peers)) renderPeerLayout();
      }
      updateConnectionBadge(true, isConnected ? peerConnectionSummary() : 'Đã vào phòng khám - chờ tiếp nhận');

      // /api/signal giữ mỗi yêu cầu tới 7 giây trước khi trả về rỗng. Nếu nó
      // trả ngay mà không có bản tin nào (hàm bị cấu hình sai, phản hồi đổi
      // dạng...) thì vòng lặp này sẽ quay không nghỉ và gọi hàm hàng trăm lần
      // mỗi phút - nên đặt sàn nghỉ tối thiểu giữa hai lượt hỏi.
      if (quiet) {
        await window.teleSignalRest(true, messages.length > 0);
      } else if (!messages.length && Date.now() - startedAt < POLL_MIN_GAP_MS) {
        await new Promise(r => setTimeout(r, POLL_MIN_GAP_MS));
      }
    } catch (err) {
      if (!polling || pollToken !== token) return;
      console.warn('Mất tín hiệu signaling, đang thử lại...', err.message);
      updateConnectionBadge(false, 'Mất kết nối - đang thử lại...');
      // Giãn dần nhịp thử lại (2s -> 4s -> 8s, tối đa 15s) để một hàm
      // /api/signal đang lỗi không bị dội hàng trăm yêu cầu mỗi phút.
      backoff = backoff ? Math.min(backoff * 2, 15000) : 2000;
      await new Promise(r => setTimeout(r, backoff));
    }
  }
}

async function handleSignalMessage(msg) {
  if (!msg || !msg.type) return;

  switch (msg.type) {
    case 'peer-joined': {
      remotePeerName = (msg.payload && msg.payload.name) || 'Y sĩ/ Bác sĩ';
      appendChatMessage('Hệ thống', `${remotePeerName} đã tham gia phòng khám.`);
      // Chỉ ghi nhận đầu cầu mới; bên vừa vào phòng mới là bên gửi offer.
      registerJoinedPeer(msg);

      /* Giai đoạn 2 của phiên điều phối: bác sĩ tuyến trên vừa vào phòng thì bản
         tóm tắt SBAR phải có mặt ngay, không đợi cán bộ trạm nhớ ra mà bấm nút.
         Chỉ điểm trạm dựng bản này (điểm trạm là nơi giữ sinh hiệu và bệnh sử);
         tuyến trên nhận qua bản tin "coordinator" nên hai màn hình khớp nhau. */
      const joinedRole = msg.payload && msg.payload.role;
      if (!IS_DOCTOR_MODULE && joinedRole === 'doctor' && handoffSentForPeer !== msg.from) {
        handoffSentForPeer = msg.from;
        runCoordinator('handoff');
      }
      break;
    }

    // Ba loại bản tin WebRTC đều đi chung một đường: lưới tự tìm đúng kết nối
    // theo msg.from nên phòng ba bên không còn cảnh hai máy cùng trả lời một offer.
    case 'offer':
    case 'answer':
    case 'ice':
      if (peerMesh) await peerMesh.handle(msg);
      renderPeerLayout();
      break;

    case 'chat':
      appendChatMessage(
        (msg.payload && msg.payload.sender) || remotePeerName || 'Trạm Y tế Bát Xát',
        (msg.payload && msg.payload.text) || '',
        new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
      );
      break;

    case 'vitals':
      updateVitalsUIFromRemote(msg.payload);
      break;

    /* Người dân (hoặc bác sĩ tuyến trên) chuyển thông tin định danh sang: số
       thẻ BHYT/CCCD hiện ngay trên khung "Thông tin Căn cước công dân". */
    case 'patient-info': {
      const info = msg.payload || {};
      if (applyPatientIdCard(info.patientId, 'Người dân tự nhập')) {
        appendChatMessage('Hệ thống', `Đã nhận thông tin căn cước công dân của bệnh nhân: ${patientIdCard}`);
        stationLogSoon();
      }
      const remoteName = String(info.patientName || '').trim();
      const nameInput = document.getElementById('patient-name');
      if (remoteName && nameInput && !nameInput.value.trim()) {
        nameInput.value = remoteName;
        const hud = document.getElementById('hud-patient-name');
        if (hud) hud.textContent = remoteName;
      }
      break;
    }

    case 'notes': {
      const text = msg.payload && msg.payload.notes;
      const notesEl = document.getElementById('clinical-notes');
      if (text && notesEl) notesEl.value = text;
      break;
    }

    case 'advice': {
      const advice = msg.payload && msg.payload.advice;
      if (advice) appendChatMessage('Chỉ định', advice);
      break;
    }

    /* Kết quả một lượt AI điều phối do đầu bên kia dựng. Vẽ lại nguyên văn thay
       vì tự gọi lại máy chủ: hai bác sĩ và bệnh nhân phải cùng đọc một bản, và
       một lượt điều phối chỉ nên tốn một lượt gọi mô hình. */
    case 'coordinator':
      renderCoordinatorResult(msg.payload, true);
      break;

    /* Kết luận hội chẩn của đầu bên kia (chẩn đoán, đơn thuốc, lời dặn). Bác sĩ
       tuyến trên chốt bên module riêng thì điểm trạm thấy ngay, và ngược lại -
       nhờ đó phiếu khám A5 in ra ở hai đầu luôn khớp nhau. */
    case 'doctor_dx': {
      const dx = msg.payload || {};
      const fill = (id, value) => {
        const el = document.getElementById(id);
        // Không ghi đè ô mà người dùng đang gõ dở.
        if (el && value && document.activeElement !== el) el.value = value;
      };
      fill('station-dx-diagnosis', dx.diagnosis);
      fill('station-dx-drugs', dx.drugs);
      fill('station-doctor-advice', dx.advice);
      if (dx.signerId && typeof window.selectPrescriptionSigner === 'function') {
        window.selectPrescriptionSigner(dx.signerId, false);
      }
      if (dx.diagnosis) appendChatMessage('Kết luận hội chẩn', dx.diagnosis);
      stationLogSoon();
      break;
    }

    /* Đầu bên kia đổi người ký số đơn thuốc - hai đầu phải cùng một chữ ký. */
    case 'signer': {
      const signerId = msg.payload && msg.payload.signerId;
      if (typeof window.selectPrescriptionSigner === 'function') {
        window.selectPrescriptionSigner(signerId || '', false);
      }
      break;
    }

    /* Một đầu cầu rời đi KHÔNG có nghĩa là cuộc gọi kết thúc: phòng ba bên vẫn
       còn hai người nói chuyện với nhau. Chỉ gỡ đúng kết nối của người vừa rời. */
    case 'peer-left': {
      const tenRoi = (msg.payload && msg.payload.name) || peerLinkName(msg.from) || 'Một đầu cầu';
      unregisterPeer(msg.from);
      appendChatMessage('Hệ thống', `${tenRoi} đã rời phòng khám.`);
      if (!isConnected) {
        remotePeerName = null;
        showRemotePlaceholder();
        updateConnectionBadge(false, 'Tuyến trên đã rời phòng khám');
      } else {
        updateConnectionBadge(true, peerConnectionSummary());
      }
      break;
    }

    /* Điểm trạm bấm "Mời bác sĩ tuyến trên". Bản tin này chỉ để hai đầu đang mở
       máy biết ngay lập tức; bản lưu bền vẫn nằm ở bản ghi phòng khám, nên bác
       sĩ tuyến trên mở module muộn hơn vẫn thấy lời mời trong hàng đợi. */
    case 'consult-requested': {
      const by = (msg.payload && msg.payload.by) || 'Điểm trạm';
      const note = (msg.payload && msg.payload.note) || '';
      applyConsultState(true, by);
      appendChatMessage('Hệ thống', `${by} đề nghị mời bác sĩ tuyến trên cùng hội chẩn${note ? ': ' + note : '.'}`);
      break;
    }

    case 'consult-cancelled': {
      const by = (msg.payload && msg.payload.by) || 'Điểm trạm';
      applyConsultState(false, '');
      appendChatMessage('Hệ thống', `${by} đã rút lời mời hội chẩn tuyến trên.`);
      break;
    }

    /* Bác sĩ tuyến trên vừa bấm vào phòng nhưng chưa kịp thiết lập WebRTC: báo
       trước để điểm trạm và người dân không tưởng là bấm hụt.
       Lượt "accept" gửi đi bằng một mã đầu cầu khác với mã dùng để hỏi tin (mã
       hỏi tin chỉ sinh ra ở joinRoom), nên chính bác sĩ vừa bấm cũng nhận lại
       bản tin này - bỏ qua để không tự báo mình đang vào phòng. */
    case 'consult-joining': {
      if (IS_DOCTOR_MODULE) break;
      const by = (msg.payload && msg.payload.by) || 'Bác sĩ tuyến trên';
      appendChatMessage('Hệ thống', `${by} đang vào phòng khám để hội chẩn...`);
      updateConnectionBadge(isConnected, `${by} đang vào phòng...`);
      break;
    }

    /* Tuyến trên đã chốt "Hoàn thành lượt khám": buổi khám khép lại hoàn toàn,
       nên điểm trạm cũng thoát hẳn khỏi chức năng gọi - trả camera/micro về cho
       máy và đưa bảng điều khiển ra khỏi trạng thái khung nổi/ẩn. */
    case 'call-ended':
      isConnected = false;
      remotePeerName = null;
      appendChatMessage('Hệ thống', 'Tuyến trên đã hoàn thành lượt khám. Đang thoát khỏi cuộc gọi...');
      closePeerMesh();
      showRemotePlaceholder();
      updateConnectionBadge(false, 'Tuyến trên đã kết thúc lượt khám');
      setTimeout(() => endTeleconsultation(), 1200);
      break;

    default:
      break;
  }
}

function showRemotePlaceholder() {
  const remoteVideo = document.getElementById('remote-video');
  const remotePlaceholder = document.getElementById('remote-placeholder');
  if (remoteVideo) {
    remoteVideo.srcObject = null;
    remoteVideo.classList.add('hidden');
  }
  if (remotePlaceholder) remotePlaceholder.classList.remove('hidden');
  // Dải ô nhỏ và số đầu cầu cũng phải sạch theo, nếu không màn hình còn treo lại
  // ô của người đã rời phòng.
  const strip = document.getElementById('peer-strip');
  if (strip && typeof window.renderPeerStrip === 'function') {
    window.renderPeerStrip(strip, [], { activeId: null });
  }
  const countEl = document.getElementById('peer-count-badge');
  if (countEl) countEl.classList.add('hidden');
}

// Rời phòng gọn gàng khi đóng tab để tuyến trên không thấy trạm "treo" trong hàng đợi.
window.addEventListener('pagehide', () => {
  if (!roomId || !peerId) return;
  try {
    fetch(SIGNAL_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'leave', roomId, peerId }),
      keepalive: true
    }).catch(() => {});
  } catch (err) {}
});

function updateConnectionBadge(connected, text) {
  const badge = document.getElementById('connection-badge');
  const badgeText = document.getElementById('connection-status-text');

  if (badge) {
    badge.className = connected
      ? 'inline-flex items-center space-x-1 bg-emerald-950/80 border border-emerald-800/80 text-emerald-400 text-[10px] px-2 py-0.5 rounded-full'
      : 'inline-flex items-center space-x-1 bg-red-950/80 border border-red-800/80 text-red-400 text-[10px] px-2 py-0.5 rounded-full';
  }
  if (badgeText) badgeText.textContent = text;
}

/**
 * WebRTC chỉ tồn tại trên origin an toàn (https hoặc localhost) và trên trình
 * duyệt đủ mới. Kiểm tra trước để phần còn lại của bảng điều khiển (sinh hiệu,
 * trợ lý AI, phiếu khám A5) vẫn chạy khi không gọi được video.
 */
function webRTCSupported() {
  return typeof RTCPeerConnection === 'function'
    && typeof RTCSessionDescription === 'function'
    && typeof RTCIceCandidate === 'function';
}

let webRTCWarningShown = false;
function warnWebRTCUnavailable() {
  updateConnectionBadge(false, 'Trình duyệt không hỗ trợ gọi video');
  if (webRTCWarningShown) return;
  webRTCWarningShown = true;
  console.warn('WebRTC không khả dụng: cần trang https (hoặc localhost) và trình duyệt hỗ trợ.');
  appendChatMessage(
    'Hệ thống',
    'Thiết bị/trình duyệt này chưa gọi được video (cần truy cập bằng https). '
    + 'Các chức năng nhập sinh hiệu, trợ lý AI và in phiếu khám A5 vẫn dùng bình thường.'
  );
}

/* ===========================================================================
   BỘ XỬ LÝ ÂM THANH CUỘC GỌI (window.CallAudio)
   ---------------------------------------------------------------------------
   Phòng khám của điểm trạm là môi trường tệ nhất cho âm thanh hội thoại: mic và
   loa ngoài đặt cạnh nhau (cán bộ và bệnh nhân cùng nghe chung một loa), tường
   gạch trần phẳng gây vang, cộng thêm tiếng quạt, tiếng máy nén khí, tiếng
   người chờ khám ngoài hành lang. Ba hiện tượng người dùng phản ánh:

     1. Độ vang  - tiếng loa dội lại vào mic rồi truyền ngược sang đầu kia, đầu
                   kia nghe thấy chính mình chậm vài trăm ms.
     2. Tiếng hú - vòng lặp loa -> mic -> loa đạt hệ số khuếch đại >= 1 ở một
                   tần số nào đó và tự dao động, thành tiếng rít chói.
     3. Tạp âm   - mic thu cả tiếng nền phòng khám lẫn hành lang, lời thoại bị
                   lẫn trong nền ồn.

   Bốn lớp xử lý dưới đây giải quyết lần lượt:

     Lớp 1 - Ràng buộc thu: xin trình duyệt bật khử vọng (AEC), khử ồn (NS),
             tự cân mức (AGC) và tách giọng nói (voiceIsolation) ngay tại tầng
             thu của hệ điều hành. Đây là lớp mạnh nhất nhưng không đủ.
     Lớp 2 - Chuỗi lọc Web Audio trên đường TIẾNG ĐI: cắt trầm (quạt, rung bàn),
             cắt cao (rít, xì), nén động (kéo lời bệnh nhân ngồi xa lên ngang
             lời cán bộ ngồi gần mic), rồi cổng tạp âm (noise gate) đóng lại khi
             chỉ còn tiếng nền.
     Lớp 3 - Chống hú chủ động: theo dõi phổ tần của mic; khi phát hiện một đỉnh
             hẹp bám lì ở một tần số (dấu hiệu kinh điển của vòng hú), lập tức
             cắm bộ lọc chuông (notch) đúng tần số đó và ghìm mic trong chốc lát
             để bẻ gãy vòng lặp trước khi tai người kịp nghe thấy tiếng rít.
     Lớp 4 - Né vọng (ducking): khi đầu bên kia đang nói, hạ nhẹ mic của mình.
             Vòng loa -> mic không bao giờ khép kín được nữa nên hết vang.

   Toàn bộ chạy trong try/catch: trình duyệt cũ hoặc môi trường không có Web
   Audio sẽ dùng thẳng luồng mic gốc, cuộc gọi vẫn hoạt động bình thường.
   =========================================================================== */

/** Ba mức lọc tạp âm. Số liệu chọn theo dải tiếng nói 300-3400 Hz của điện thoại. */
const CALL_AUDIO_PROFILES = {
  off: {
    label: 'Tắt (giữ nguyên tiếng thu)',
    highpass: 20, lowpass: 20000,
    gate: false, gateMargin: 0, gateFloorDb: -120, gateFloorGain: 1, gateHoldMs: 0,
    compress: false, makeup: 1
  },
  medium: {
    label: 'Vừa (khuyến nghị)',
    highpass: 100, lowpass: 9000,
    gate: true, gateMargin: 9, gateFloorDb: -58, gateFloorGain: 0.18, gateHoldMs: 280,
    compress: true, makeup: 1.25
  },
  strong: {
    label: 'Mạnh (phòng khám ồn)',
    highpass: 145, lowpass: 7200,
    gate: true, gateMargin: 6, gateFloorDb: -50, gateFloorGain: 0.05, gateHoldMs: 220,
    compress: true, makeup: 1.5
  }
};

const CallAudio = (function createCallAudioEngine() {
  const STORAGE_KEY = 'tyt_call_audio_v1';

  const settings = {
    profile: 'medium',
    antiHowl: true,
    duck: true,
    speakerVolume: 1,
    micDeviceId: '',
    speakerDeviceId: ''
  };

  /*
   * Né vọng (lớp 4). Bộ khử vọng của trình duyệt không bao giờ khử sạch, nhất là
   * trong phòng trạm tường gạch, trần phẳng: phần dư cộng với đuôi vang của
   * phòng (kéo dài nửa giây sau khi loa đã im) vẫn quay ngược sang đầu kia,
   * nghe thành "vang vọng". Vì vậy khi đầu kia đang nói, và thêm một quãng sau
   * khi họ ngừng, mic bên này được hạ sâu; chỉ khi người bên này nói to hẳn
   * (nói chen) thì mới hạ nhẹ để hai bên vẫn ngắt lời nhau được.
   */
  const DUCK_REMOTE_DB = -50;        // đầu kia to hơn mức này = đang nói
  const DUCK_TAIL_MS = 450;          // giữ né thêm sau khi đầu kia ngừng: đuôi vang của phòng
  const DUCK_GAIN = 0.12;            // khoảng -18 dB khi chỉ đầu kia nói
  const DOUBLE_TALK_GAIN = 0.5;      // khoảng -6 dB khi cả hai cùng nói
  const DOUBLE_TALK_MARGIN_DB = 22;  // bên này to hơn nền ồn chừng này = đang nói thật, không phải tiếng vọng

  const metrics = {
    micLevel: 0,        // 0..1, mức tiếng vào mic sau khi lọc
    remoteLevel: 0,     // 0..1, mức tiếng ra loa
    noiseFloorDb: -70,  // ước lượng nền ồn phòng khám
    gateOpen: false,
    ducking: false,
    howling: false,
    howlHz: 0,
    howlCount: 0,
    active: false,
    processing: false,  // true khi tiếng đi thực sự chạy qua chuỗi lọc
    bypassed: false,    // true khi đã chuyển sang gửi thẳng tiếng micro gốc
    micSilent: false    // true khi micro không đưa ra tín hiệu nào suốt vài giây
  };

  let ctx = null;
  let chain = null;          // chuỗi xử lý tiếng đi
  let rawStream = null;      // luồng gốc từ thiết bị (giữ để stop() đúng nguồn)
  let monitor = null;        // bộ đo tiếng về từ đầu bên kia
  let ticker = null;
  let notifyTimer = null;
  let muted = false;
  const remoteElements = new Set();
  const listeners = new Set();

  /* ---------------------------------------------------------------- tiện ích */

  function profile() {
    return CALL_AUDIO_PROFILES[settings.profile] || CALL_AUDIO_PROFILES.medium;
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved && typeof saved === 'object') {
        if (CALL_AUDIO_PROFILES[saved.profile]) settings.profile = saved.profile;
        if (typeof saved.antiHowl === 'boolean') settings.antiHowl = saved.antiHowl;
        if (typeof saved.duck === 'boolean') settings.duck = saved.duck;
        if (typeof saved.speakerVolume === 'number') {
          settings.speakerVolume = Math.min(1, Math.max(0, saved.speakerVolume));
        }
        if (typeof saved.micDeviceId === 'string') settings.micDeviceId = saved.micDeviceId;
        if (typeof saved.speakerDeviceId === 'string') settings.speakerDeviceId = saved.speakerDeviceId;
      }
    } catch (err) {
      // localStorage bị chặn (chế độ riêng tư) - dùng giá trị mặc định.
    }
  }

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch (err) {}
  }

  /** Báo cho giao diện biết trạng thái mới (tối đa ~7 lần/giây, đủ mượt cho mắt). */
  function notify(force) {
    if (!force && notifyTimer) return;
    if (!force) {
      notifyTimer = setTimeout(() => { notifyTimer = null; emit(); }, 140);
      return;
    }
    emit();
  }

  function emit() {
    listeners.forEach(fn => {
      try { fn(getState()); } catch (err) {}
    });
  }

  function getState() {
    return Object.assign({}, settings, metrics, {
      profileLabel: profile().label,
      // Đang gọi mà bộ xử lý tiếng bị trình duyệt tạm dừng = đầu kia không nghe thấy gì.
      suspended: !!(chain && !metrics.bypassed && ctx && ctx.state !== 'running')
    });
  }

  function ensureContext() {
    if (ctx) return ctx;
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (typeof Ctor !== 'function') return null;
    try {
      // 48 kHz là tần số lấy mẫu gốc của Opus/WebRTC: khớp sẵn thì không phải
      // đổi tần số lấy mẫu giữa chừng, tránh méo tiếng và tốn CPU vô ích.
      // KHÔNG ép tần số lấy mẫu: Safari (iPhone/iPad, nhất là khi dùng tai nghe
      // Bluetooth) và Firefox không chịu nối micro vào một bộ xử lý chạy khác tần
      // số của phần cứng - Firefox báo lỗi, còn Safari lặng lẽ trả về tiếng câm.
      ctx = new Ctor({ latencyHint: 'interactive' });
    } catch (err) {
      try { ctx = new Ctor(); } catch (err2) { ctx = null; }
    }
    if (ctx) {
      try { ctx.onstatechange = () => notify(true); } catch (err) {}
    }
    return ctx;
  }

  /*
   * MICRO "IM LẶNG" VÌ BỘ XỬ LÝ ÂM THANH BỊ TẠM DỪNG
   *
   * Tiếng mic đi qua chuỗi lọc Web Audio rồi mới sang đầu kia. Trình duyệt (rõ
   * nhất là Safari trên iPad/iPhone/Mac) chỉ cho bộ xử lý này chạy nếu nó được
   * tạo hoặc "đánh thức" ngay trong một cú bấm của người dùng. Trước đây bộ xử
   * lý được tạo SAU khi chờ máy chủ và chờ mở camera - lúc đó cú bấm "Tiếp nhận"
   * đã hết hiệu lực, bộ xử lý nằm ở trạng thái tạm dừng và đầu kia nhận được
   * một luồng tiếng câm: "micro không bắt âm thanh".
   *
   * Nay: (1) prime() tạo và đánh thức bộ xử lý ngay trong cú bấm tiếp nhận/bắt
   * đầu gọi; (2) bất kỳ cú bấm/phím nào sau đó cũng đánh thức lại nếu nó vẫn bị
   * dừng; (3) trạng thái "bị tạm dừng" được báo lên giao diện để cán bộ biết.
   */
  function prime() {
    const c = ensureContext();
    if (c && c.state === 'suspended' && typeof c.resume === 'function') c.resume().catch(() => {});
  }

  if (typeof document !== 'undefined' && document.addEventListener) {
    const wake = () => {
      if (ctx && ctx.state !== 'running' && ctx.state !== 'closed' && typeof ctx.resume === 'function') {
        ctx.resume().catch(() => {});
      }
      /* Tiếng của đầu bên kia phát qua thẻ <video>. Nếu trình duyệt chặn phát
         có tiếng (chưa có thao tác nào đủ "mới"), khung hình đứng yên và KHÔNG có
         tiếng - cú bấm kế tiếp ở bất kỳ đâu sẽ phát lại. */
      try {
        document.querySelectorAll('video').forEach(v => {
          if (v.srcObject && v.paused && !v.muted) v.play().catch(() => {});
        });
      } catch (err) {}
    };
    ['pointerdown', 'touchend', 'keydown'].forEach(ev => {
      try { document.addEventListener(ev, wake, { capture: true, passive: true }); } catch (err) {}
    });
  }

  function resumeContext() {
    if (ctx && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      ctx.resume().catch(() => {});
    }
  }

  /* ------------------------------------------------- Lớp 1: ràng buộc khi thu */

  /**
   * Ràng buộc micro gửi cho getUserMedia.
   *
   * Các khoá không phải chuẩn W3C (voiceIsolation, googX) được đặt trong
   * `advanced`: trình duyệt hỗ trợ thì áp dụng, không hỗ trợ thì bỏ qua trong im
   * lặng. Nếu đặt ở tầng ngoài, một trình duyệt không biết khoá đó sẽ ném
   * OverconstrainedError và cuộc gọi mất luôn tiếng - cái giá quá đắt cho một
   * tuỳ chọn chỉ mang tính tối ưu.
   */
  function constraints() {
    const base = {
      echoCancellation: true,
      noiseSuppression: settings.profile !== 'off',
      autoGainControl: true,
      // Mic một kênh: bộ khử vọng của trình duyệt so sánh tín hiệu thu với tín
      // hiệu phát ra loa, luồng stereo làm phép so sánh đó lệch pha và khử hụt.
      channelCount: 1,
      sampleRate: 48000,
      sampleSize: 16
    };
    if (settings.micDeviceId) base.deviceId = { exact: settings.micDeviceId };
    base.advanced = [
      { echoCancellation: { exact: true } },
      { voiceIsolation: true },
      { noiseSuppression: { exact: settings.profile !== 'off' } },
      { latency: { ideal: 0.01 } }
    ];
    return base;
  }

  /* ------------------------------------------- Lớp 2+3: chuỗi lọc tiếng đi ra */

  /**
   * Dựng chuỗi xử lý cho luồng mic và trả về luồng ĐÃ LỌC để đưa vào WebRTC.
   * Luồng gốc vẫn được giữ nguyên (không đụng tới track hình) để hàm kết thúc
   * cuộc gọi vẫn stop() đúng thiết bị và tắt được đèn báo camera.
   */
  function attachLocal(stream) {
    detachLocal();
    rawStream = stream || null;
    if (!stream) return stream;

    const audioTracks = typeof stream.getAudioTracks === 'function' ? stream.getAudioTracks() : [];
    if (!audioTracks.length) {
      metrics.active = true;
      startTicker();
      return stream;
    }

    const audioCtx = ensureContext();
    if (!audioCtx || typeof audioCtx.createMediaStreamSource !== 'function'
        || typeof audioCtx.createMediaStreamDestination !== 'function') {
      // Không có Web Audio: vẫn gọi được, chỉ là mất lớp lọc bổ sung.
      metrics.active = true;
      metrics.processing = false;
      startTicker();
      notify(true);
      return stream;
    }

    try {
      const p = profile();
      const micOnly = new MediaStream(audioTracks);
      const source = audioCtx.createMediaStreamSource(micOnly);

      // Cắt trầm: tiếng quạt, tiếng điều hoà, rung mặt bàn khi đặt máy đo.
      const highpass = audioCtx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = p.highpass;
      highpass.Q.value = 0.7;

      // Bộ lọc chuông dự phòng cho lớp chống hú: mặc định 0 dB (không đụng gì
      // vào tiếng), chỉ hạ sâu đúng tần số hú khi phát hiện vòng lặp.
      const notch = audioCtx.createBiquadFilter();
      notch.type = 'peaking';
      notch.frequency.value = 2000;
      notch.Q.value = 9;
      notch.gain.value = 0;

      // Cắt cao: tiếng xì nền và tiếng rít kim loại nằm trên dải lời nói.
      const lowpass = audioCtx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = p.lowpass;
      lowpass.Q.value = 0.7;

      // Nén động: cán bộ ngồi sát mic, bệnh nhân ngồi xa hơn cả mét. Không nén
      // thì đầu kia nghe cán bộ rõ mồn một còn bệnh nhân thì lí nhí.
      const comp = audioCtx.createDynamicsCompressor();
      comp.threshold.value = p.compress ? -28 : 0;
      comp.knee.value = 12;
      comp.ratio.value = p.compress ? 3.5 : 1;
      comp.attack.value = 0.005;
      comp.release.value = 0.15;

      // Cổng tạp âm + né vọng: một núm khuếch đại duy nhất do vòng đo điều khiển.
      const gate = audioCtx.createGain();
      gate.gain.value = 1;

      const makeup = audioCtx.createGain();
      makeup.gain.value = p.makeup;

      // Bộ phân tích đặt SAU khi lọc: nền ồn đã được cắt bớt nên ngưỡng mở cổng
      // bám sát tiếng nói thật, không bị tiếng quạt kéo lên.
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.5;

      // Bộ đo thứ hai đặt NGAY sau micro, trước mọi bộ lọc: phân biệt được micro
      // không thu gì (lỗi thiết bị/quyền) với bộ lọc làm mất tiếng (lỗi phần mềm).
      const rawAnalyser = audioCtx.createAnalyser();
      rawAnalyser.fftSize = 2048;

      const dest = audioCtx.createMediaStreamDestination();

      source.connect(rawAnalyser);
      source.connect(highpass);
      highpass.connect(notch);
      notch.connect(lowpass);
      lowpass.connect(analyser);
      lowpass.connect(comp);
      comp.connect(gate);
      gate.connect(makeup);
      makeup.connect(dest);

      chain = {
        source, highpass, notch, lowpass, comp, gate, makeup, analyser, rawAnalyser, dest,
        rawData: new Float32Array(rawAnalyser.fftSize),
        silentMs: 0,
        micOnly,
        freqData: new Float32Array(analyser.frequencyBinCount),
        timeData: new Float32Array(analyser.fftSize),
        binHz: audioCtx.sampleRate / analyser.fftSize,
        noiseFloorDb: -70,
        calibrateUntil: Date.now() + 1200,
        openUntil: 0,
        howlBin: -1,
        howlStableMs: 0,
        howlUntil: 0,
        notchUntil: 0,
        lastTick: 0
      };

      // Luồng gửi đi = tiếng đã lọc + nguyên các track hình của luồng gốc.
      const outbound = new MediaStream();
      dest.stream.getAudioTracks().forEach(t => {
        try { t.contentHint = 'speech'; } catch (e) {}
        outbound.addTrack(t);
      });
      if (typeof stream.getVideoTracks === 'function') {
        stream.getVideoTracks().forEach(t => outbound.addTrack(t));
      }

      chain.outbound = outbound;
      chain.filteredTrack = outbound.getAudioTracks()[0] || null;
      chain.rawTrack = audioTracks[0];
      chain.attachedAt = Date.now();
      chain.deadMs = 0;

      metrics.active = true;
      metrics.processing = true;
      metrics.bypassed = false;
      resumeContext();
      startTicker();
      notify(true);
      return outbound;
    } catch (err) {
      console.warn('Không dựng được chuỗi lọc âm thanh, dùng tiếng thu gốc:', err && err.message);
      chain = null;
      metrics.active = true;
      metrics.processing = false;
      startTicker();
      notify(true);
      return stream;
    }
  }

  function detachLocal() {
    stopTicker();
    if (chain) {
      try { chain.source.disconnect(); } catch (e) {}
      try { chain.dest.stream.getTracks().forEach(t => t.stop()); } catch (e) {}
      chain = null;
    }
    rawStream = null;
    muted = false;
    metrics.active = false;
    metrics.processing = false;
    metrics.bypassed = false;
    metrics.micSilent = false;
    metrics.micLevel = 0;
    metrics.remoteLevel = 0;
    metrics.gateOpen = false;
    metrics.ducking = false;
    metrics.howling = false;
    metrics.howlHz = 0;
    notify(true);
  }

  /* ------------------------------------ Lớp 4: đo tiếng về để né vọng/chống hú */

  /**
   * Gắn luồng tiếng về vào phần tử phát, đồng thời trích một nhánh chỉ để ĐO.
   * Nhánh đo đi qua một núm khuếch đại bằng 0 rồi mới ra loa: bắt buộc phải nối
   * tới destination thì đồ thị mới được chạy, nhưng gain 0 nên không phát ra
   * tiếng - nếu để gain 1 thì mỗi câu của bác sĩ sẽ nghe thành hai lần.
   */
  function attachRemote(element, stream) {
    if (element) {
      remoteElements.add(element);
      applySpeakerToElement(element);
    }
    if (!stream || typeof stream.getAudioTracks !== 'function') return;
    if (!stream.getAudioTracks().length) return;

    const audioCtx = ensureContext();
    if (!audioCtx || typeof audioCtx.createMediaStreamSource !== 'function') return;

    try {
      if (monitor) {
        try { monitor.source.disconnect(); } catch (e) {}
        try { monitor.mute.disconnect(); } catch (e) {}
      }
      const monoStream = new MediaStream(stream.getAudioTracks());
      const source = audioCtx.createMediaStreamSource(monoStream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.6;
      const mute = audioCtx.createGain();
      mute.gain.value = 0;

      source.connect(analyser);
      analyser.connect(mute);
      mute.connect(audioCtx.destination);

      monitor = { source, analyser, mute, data: new Float32Array(analyser.fftSize) };
      resumeContext();
    } catch (err) {
      monitor = null;
    }
  }

  function detachRemote(element) {
    if (element) remoteElements.delete(element);
    if (!remoteElements.size && monitor) {
      try { monitor.source.disconnect(); } catch (e) {}
      try { monitor.mute.disconnect(); } catch (e) {}
      monitor = null;
    }
  }

  /* --------------------------------------------------------- vòng đo & điều khiển */

  function startTicker() {
    stopTicker();
    // setInterval chứ không phải requestAnimationFrame: cán bộ trực hay chuyển
    // tab sang tra cứu thuốc, rAF sẽ đứng hình và cổng tạp âm kẹt ở trạng thái
    // cuối - đúng lúc cần nó làm việc nhất thì nó ngủ.
    ticker = setInterval(tick, 45);
  }

  function stopTicker() {
    if (ticker) { clearInterval(ticker); ticker = null; }
  }

  /** Quy dBFS ra 0..1 cho vạch mức: -70 dB (lặng) -> 0, -20 dB (nói to) -> 1.
      Thang tuyến tính cũ (rms x 6) khiến giọng nói thường chỉ nhích vài phần
      trăm, trông như micro "không chạy". */
  function levelFromDb(db) {
    return Math.max(0, Math.min(1, (db + 70) / 50));
  }

  /** Mức hiệu dụng (RMS) của một khung mẫu, quy ra dBFS. */
  function rmsDb(analyser, buffer) {
    if (!analyser || typeof analyser.getFloatTimeDomainData !== 'function') return { db: -120, rms: 0 };
    analyser.getFloatTimeDomainData(buffer);
    let sum = 0;
    for (let i = 0; i < buffer.length; i++) sum += buffer[i] * buffer[i];
    const rms = Math.sqrt(sum / buffer.length);
    return { db: rms > 0 ? 20 * Math.log10(rms) : -120, rms };
  }

  /*
   * LỐI DỰ PHÒNG: CHUYỂN SANG MICRO TRỰC TIẾP
   *
   * Tiếng gửi đi chỉ có khi bộ xử lý Web Audio chạy thật. Có những máy mà nó
   * không chạy: trình duyệt giữ ở trạng thái tạm dừng, hoặc chạy nhưng trả về
   * tiếng câm tuyệt đối (lỗi tần số lấy mẫu trên Safari, tai nghe Bluetooth).
   * Khi đó người bên kia không nghe thấy gì dù micro vẫn thu bình thường.
   *
   * Sau 2,5 giây kể từ lúc vào cuộc gọi, nếu bộ xử lý vẫn tạm dừng, hoặc đầu
   * ra im lặng tuyệt đối (đúng bằng 0, điều mà micro thật không bao giờ cho ra)
   * suốt 2,5 giây, thì gửi thẳng tiếng micro gốc - vẫn có khử vọng, khử ồn và
   * tự cân mức của chính trình duyệt - trên MỌI kết nối đang mở.
   */
  function bypassFilters(reason) {
    if (!chain || metrics.bypassed) return;
    const from = chain.filteredTrack;
    const to = chain.rawTrack;
    if (!to) return;
    console.warn('Bộ lọc âm thanh không chạy (' + reason + ') - chuyển sang tiếng micro trực tiếp.');
    try {
      if (from) chain.outbound.removeTrack(from);
      chain.outbound.addTrack(to);
    } catch (err) {}
    try {
      (window.__teleMeshes || new Set()).forEach(mesh => {
        try { mesh.swapTrack(from, to); } catch (e) {}
      });
    } catch (err) {}
    to.enabled = !muted;
    metrics.bypassed = true;
    metrics.processing = false;
    metrics.gateOpen = true;
    notify(true);
  }

  function tick() {
    if (!chain) return;
    const now = Date.now();
    const dt = chain.lastTick ? now - chain.lastTick : 45;
    chain.lastTick = now;

    const ctxDown = !ctx || ctx.state !== 'running';

    let raw = { db: -120, rms: 0 };
    try { raw = rmsDb(chain.rawAnalyser, chain.rawData); } catch (err) {}

    // Micro không đưa ra tín hiệu nào (đúng bằng 0) trong khi bộ xử lý vẫn chạy:
    // lỗi ở thiết bị/quyền micro, không phải ở bộ lọc - báo cho người dùng.
    if (!ctxDown) {
      chain.silentMs = raw.rms === 0 ? chain.silentMs + dt : 0;
      const silent = chain.silentMs > 3000;
      if (silent !== !!metrics.micSilent) { metrics.micSilent = silent; notify(true); }
    }

    if (metrics.bypassed) {
      // Không còn bộ lọc: vạch mức đo thẳng tiếng micro (nếu bộ xử lý còn chạy).
      metrics.micLevel = ctxDown ? 0 : levelFromDb(raw.db);
      notify(false);
      return;
    }

    let mic;
    try {
      mic = rmsDb(chain.analyser, chain.timeData);
    } catch (err) {
      return;
    }

    // Bộ lọc hỏng: bộ xử lý bị tạm dừng, hoặc micro có tiếng mà đầu ra lọc im bặt.
    const filterDead = ctxDown || (raw.rms > 0 && mic.rms === 0);
    chain.deadMs = filterDead ? chain.deadMs + dt : 0;
    if (now - chain.attachedAt > 2500 && chain.deadMs > 2500) {
      bypassFilters(ctxDown ? 'trình duyệt tạm dừng bộ xử lý' : 'bộ lọc trả về tiếng câm');
      return;
    }
    metrics.micLevel = levelFromDb(mic.db);

    // Nền ồn: tụt nhanh theo chỗ lặng, dâng lên rất chậm. Nhờ vậy ngưỡng mở cổng
    // tự bám theo phòng khám lúc vắng lẫn lúc đông mà không cần chỉnh tay.
    // Riêng hơn một giây đầu là lúc "đo phòng": cho nền dâng nhanh để cổng biết
    // ngay tiếng quạt, tiếng hành lang ồn cỡ nào. Không có đoạn này thì nền phải
    // bò từ -70 dB lên cả hai chục giây, và suốt hai chục giây đó tạp âm phòng
    // khám vẫn đi thẳng sang đầu bên kia.
    const calibrating = now < (chain.calibrateUntil || 0);
    const riseRate = calibrating ? 0.08 : 0.0015;
    if (mic.db < chain.noiseFloorDb) chain.noiseFloorDb = chain.noiseFloorDb * 0.9 + mic.db * 0.1;
    else chain.noiseFloorDb = chain.noiseFloorDb * (1 - riseRate) + mic.db * riseRate;
    chain.noiseFloorDb = Math.max(-95, Math.min(-25, chain.noiseFloorDb));
    metrics.noiseFloorDb = chain.noiseFloorDb;

    let remote = { db: -120, rms: 0 };
    if (monitor) {
      try { remote = rmsDb(monitor.analyser, monitor.data); } catch (err) {}
    }
    metrics.remoteLevel = Math.min(1, remote.rms * 6);

    const p = profile();
    let target = 1;

    // --- Cổng tạp âm ---------------------------------------------------------
    if (p.gate) {
      const openAt = Math.max(chain.noiseFloorDb + p.gateMargin, p.gateFloorDb);
      if (mic.db > openAt) chain.openUntil = now + p.gateHoldMs;
      metrics.gateOpen = now < chain.openUntil;
      if (!metrics.gateOpen) target = p.gateFloorGain;
    } else {
      metrics.gateOpen = true;
    }

    // --- Né vọng khi đầu bên kia đang nói -----------------------------------
    // Đây là thứ cắt đứt tiếng vang: loa đang phát (và thêm DUCK_TAIL_MS sau đó,
    // lúc phòng còn dội) thì mic bị hạ sâu, nên tiếng loa dội lại không đủ sức
    // quay ngược sang đầu kia. Trước đây chỉ hạ còn 40% và nhả ngay khi đầu kia
    // ngắt hơi giữa hai chữ, nên đuôi vang của phòng vẫn lọt qua nguyên vẹn.
    metrics.ducking = false;
    if (settings.duck) {
      if (remote.db > DUCK_REMOTE_DB) chain.duckUntil = now + DUCK_TAIL_MS;
      if (now < (chain.duckUntil || 0)) {
        metrics.ducking = true;
        const nearTalk = mic.db > chain.noiseFloorDb + DOUBLE_TALK_MARGIN_DB;
        target *= nearTalk ? DOUBLE_TALK_GAIN : DUCK_GAIN;
      }
    }

    // --- Chống hú ------------------------------------------------------------
    if (settings.antiHowl) target = applyHowlGuard(now, dt, mic, target);
    else { metrics.howling = false; metrics.howlHz = 0; }

    if (muted) target = 0;

    try {
      const t = ctx.currentTime;
      // Mở nhanh (12ms) để không cụt chữ đầu, đóng chậm (140ms) để đuôi câu
      // không bị cắt ngang nghe như máy bộ đàm. Riêng lúc né vọng thì hạ nhanh
      // (30ms): tiếng loa dội vào mic gần như tức thì, hạ chậm là lọt mất câu đầu.
      const tc = target >= 0.99 ? 0.012 : (metrics.ducking ? 0.03 : 0.14);
      chain.gate.gain.setTargetAtTime(target, t, tc);
    } catch (err) {}

    notify(false);
  }

  /**
   * Nhận diện vòng hú: tiếng hú là một đỉnh phổ RẤT hẹp, rất cao so với phần
   * còn lại, và bám lì ở nguyên một tần số - khác hẳn giọng người vốn trượt
   * liên tục qua nhiều tần số. Bắt được đúng đặc điểm đó thì can thiệp được
   * trong khoảng 300 ms, tức là trước khi nó kịp rít lên thành tiếng.
   */
  function applyHowlGuard(now, dt, mic, target) {
    let peakBin = -1;
    let peakDb = -160;
    let sum = 0;
    let count = 0;

    try {
      if (typeof chain.analyser.getFloatFrequencyData !== 'function') return target;
      chain.analyser.getFloatFrequencyData(chain.freqData);
    } catch (err) {
      return target;
    }

    const minBin = Math.max(1, Math.floor(300 / chain.binHz));
    const maxBin = Math.min(chain.freqData.length - 1, Math.floor(6000 / chain.binHz));
    for (let i = minBin; i <= maxBin; i++) {
      const v = chain.freqData[i];
      if (!isFinite(v)) continue;
      sum += v; count++;
      if (v > peakDb) { peakDb = v; peakBin = i; }
    }
    if (!count || peakBin < 0) return target;

    const mean = sum / count;
    const prominence = peakDb - mean;
    const sameTone = chain.howlBin >= 0 && Math.abs(peakBin - chain.howlBin) <= 2;

    // Đỉnh phải vừa cao tuyệt đối, vừa nhô hẳn lên khỏi mặt bằng phổ.
    if (peakDb > -38 && prominence > 20) {
      chain.howlStableMs = sameTone ? chain.howlStableMs + dt : 0;
      chain.howlBin = peakBin;
    } else {
      chain.howlStableMs = 0;
      chain.howlBin = -1;
    }

    if (chain.howlStableMs > 320) {
      const hz = Math.round(peakBin * chain.binHz);
      if (!metrics.howling) {
        metrics.howlCount++;
        console.warn(`Phát hiện hú loa ở ~${hz} Hz - đã cắm bộ lọc chuông và ghìm mic.`);
      }
      metrics.howling = true;
      metrics.howlHz = hz;
      chain.howlUntil = now + 900;
      chain.notchUntil = now + 6000;
      chain.howlStableMs = 0;
      try {
        const t = ctx.currentTime;
        chain.notch.frequency.setTargetAtTime(hz, t, 0.01);
        chain.notch.gain.setTargetAtTime(-30, t, 0.02);
      } catch (err) {}
      // Hạ luôn loa một nấc: chỉ chặn ở mic thì hú sẽ quay lại ngay khi buông.
      setSpeakerVolume(Math.max(0.3, settings.speakerVolume * 0.85), true);
      notify(true);
    }

    if (now < chain.howlUntil) return Math.min(target, 0.05);

    if (metrics.howling && now >= chain.howlUntil) {
      metrics.howling = false;
      notify(true);
    }
    // Bộ lọc chuông được gỡ dần sau vài giây yên tĩnh, trả lại độ trong cho tiếng.
    if (chain.notchUntil && now > chain.notchUntil) {
      chain.notchUntil = 0;
      metrics.howlHz = 0;
      try { chain.notch.gain.setTargetAtTime(0, ctx.currentTime, 0.4); } catch (err) {}
    }
    return target;
  }

  /* --------------------------------------------------------------- điều khiển */

  function setMuted(value) {
    muted = !!value;
    if (rawStream && typeof rawStream.getAudioTracks === 'function') {
      rawStream.getAudioTracks().forEach(t => { t.enabled = !muted; });
    }
    if (chain) {
      try { chain.gate.gain.setTargetAtTime(muted ? 0 : 1, ctx.currentTime, 0.01); } catch (err) {}
    }
    notify(true);
  }

  function setProfile(name) {
    if (!CALL_AUDIO_PROFILES[name]) return;
    settings.profile = name;
    save();
    if (chain) {
      const p = profile();
      try {
        const t = ctx.currentTime;
        chain.highpass.frequency.setTargetAtTime(p.highpass, t, 0.05);
        chain.lowpass.frequency.setTargetAtTime(p.lowpass, t, 0.05);
        chain.comp.threshold.setTargetAtTime(p.compress ? -28 : 0, t, 0.05);
        chain.comp.ratio.setTargetAtTime(p.compress ? 3.5 : 1, t, 0.05);
        chain.makeup.gain.setTargetAtTime(p.makeup, t, 0.05);
      } catch (err) {}
      chain.noiseFloorDb = -70;
      chain.calibrateUntil = Date.now() + 1200;
    }
    notify(true);
  }

  function setAntiHowl(value) {
    settings.antiHowl = !!value;
    save();
    if (!settings.antiHowl && chain) {
      chain.howlStableMs = 0;
      chain.howlUntil = 0;
      chain.notchUntil = 0;
      try { chain.notch.gain.setTargetAtTime(0, ctx.currentTime, 0.1); } catch (err) {}
    }
    notify(true);
  }

  function setDuck(value) {
    settings.duck = !!value;
    save();
    notify(true);
  }

  function applySpeakerToElement(el) {
    if (!el) return;
    try { el.volume = settings.speakerVolume; } catch (err) {}
    if (settings.speakerDeviceId && typeof el.setSinkId === 'function') {
      el.setSinkId(settings.speakerDeviceId).catch(() => {});
    }
  }

  function setSpeakerVolume(value, internal) {
    const v = Math.min(1, Math.max(0, Number(value)));
    if (!isFinite(v)) return;
    settings.speakerVolume = v;
    remoteElements.forEach(applySpeakerToElement);
    if (!internal) save();
    notify(true);
  }

  /** Đổi loa phát (chỉ Chrome/Edge có setSinkId; nơi khác giữ loa mặc định). */
  function setSpeakerDevice(deviceId) {
    settings.speakerDeviceId = deviceId || '';
    save();
    remoteElements.forEach(applySpeakerToElement);
    notify(true);
  }

  /**
   * Đổi micro giữa cuộc gọi. CỐ Ý chỉ xin thiết bị khi đang có phiên xử lý chạy:
   * ngoài cuộc gọi thì hàm này không bao giờ chạm tới getUserMedia, giữ đúng
   * nguyên tắc "chưa bấm gọi thì không mở thiết bị" của bảng điều khiển.
   */
  async function setMicDevice(deviceId) {
    settings.micDeviceId = deviceId || '';
    save();
    if (!metrics.active || !rawStream) { notify(true); return null; }

    try {
      const fresh = await navigator.mediaDevices.getUserMedia({ audio: constraints() });
      const newTrack = fresh.getAudioTracks()[0];
      if (!newTrack) return null;
      try { newTrack.contentHint = 'speech'; } catch (e) {}

      // Trả micro cũ về hệ điều hành rồi mới thay nguồn của chuỗi lọc.
      rawStream.getAudioTracks().forEach(t => {
        try { rawStream.removeTrack(t); } catch (e) {}
        try { t.stop(); } catch (e) {}
      });
      try { rawStream.addTrack(newTrack); } catch (e) {}
      newTrack.enabled = !muted;

      if (chain && ctx) {
        try { chain.source.disconnect(); } catch (e) {}
        chain.micOnly = new MediaStream([newTrack]);
        chain.source = ctx.createMediaStreamSource(chain.micOnly);
        chain.source.connect(chain.rawAnalyser);
        chain.source.connect(chain.highpass);
        chain.noiseFloorDb = -70;
        chain.calibrateUntil = Date.now() + 1200;
        chain.silentMs = 0;
        metrics.micSilent = false;
        const oldRaw = chain.rawTrack;
        chain.rawTrack = newTrack;
        // Đã chuyển sang micro trực tiếp thì phải thay luôn track đang gửi đi.
        if (metrics.bypassed) {
          try { chain.outbound.removeTrack(oldRaw); chain.outbound.addTrack(newTrack); } catch (e) {}
          try { (window.__teleMeshes || new Set()).forEach(m => { try { m.swapTrack(oldRaw, newTrack); } catch (e) {} }); } catch (e) {}
        }
      }
      notify(true);
      // Chuỗi lọc vẫn phát ra đúng track cũ nên WebRTC không cần thương lượng lại.
      return chain ? null : newTrack;
    } catch (err) {
      console.warn('Không đổi được micro:', err && err.message);
      notify(true);
      return null;
    }
  }

  /** Danh sách mic/loa để đổ vào ô chọn (nhãn chỉ hiện sau khi đã cấp quyền). */
  async function listDevices() {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return {
        mics: devices.filter(d => d.kind === 'audioinput'),
        speakers: devices.filter(d => d.kind === 'audiooutput')
      };
    } catch (err) {
      return { mics: [], speakers: [] };
    }
  }

  function release() {
    detachLocal();
    remoteElements.clear();
    if (monitor) {
      try { monitor.source.disconnect(); } catch (e) {}
      try { monitor.mute.disconnect(); } catch (e) {}
      monitor = null;
    }
    metrics.howlCount = 0;
  }

  function onUpdate(fn) {
    if (typeof fn === 'function') listeners.add(fn);
    return () => listeners.delete(fn);
  }

  load();

  return {
    profiles: CALL_AUDIO_PROFILES,
    constraints,
    prime,
    attachLocal,
    detachLocal,
    attachRemote,
    detachRemote,
    setMuted,
    setProfile,
    setAntiHowl,
    setDuck,
    setSpeakerVolume,
    setSpeakerDevice,
    setMicDevice,
    listDevices,
    getState,
    onUpdate,
    release,
    supportsOutputSelection: () => typeof HTMLMediaElement !== 'undefined'
      && typeof HTMLMediaElement.prototype.setSinkId === 'function'
  };
})();

if (typeof window !== 'undefined') window.CallAudio = CallAudio;

/* ---------------------------------------------------------------------------
   Bảng "Âm thanh cuộc gọi" trên thanh điều khiển của điểm trạm.
   Cán bộ trực cần nhìn thấy máy đang làm gì với tiếng của mình - vạch mức mic
   cho biết cổng tạp âm có đang cắt nhầm lời nói không, dòng trạng thái cho biết
   vì sao mic vừa bị ghìm (né tiếng bác sĩ, hay vừa chặn một cú hú).
   --------------------------------------------------------------------------- */

let audioPanelOpen = false;

function toggleAudioSettings() {
  const panel = document.getElementById('audio-settings-panel');
  if (!panel) return;
  audioPanelOpen = panel.classList.contains('hidden');
  panel.classList.toggle('hidden', !audioPanelOpen);
  const btn = document.getElementById('btn-audio-settings');
  if (btn) {
    btn.className = audioPanelOpen
      ? 'px-3 h-10 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-1.5 transition shadow border border-blue-500'
      : 'px-3 h-10 rounded-xl bg-slate-800 hover:bg-slate-700 text-blue-300 text-xs font-bold flex items-center gap-1.5 transition shadow border border-slate-700';
  }
  if (audioPanelOpen) {
    refreshAudioDeviceOptions();
    renderAudioPanel();
  }
}

/** Đổ danh sách mic/loa vào hai ô chọn. Nhãn thiết bị chỉ có sau khi được cấp quyền. */
async function refreshAudioDeviceOptions() {
  const micSel = document.getElementById('audio-mic-select');
  const spkSel = document.getElementById('audio-speaker-select');
  if (!micSel && !spkSel) return;

  const { mics, speakers } = await CallAudio.listDevices();
  const state = CallAudio.getState();

  const fill = (sel, list, current, emptyLabel) => {
    if (!sel) return;
    // Dựng bằng DOM chứ không nối chuỗi HTML: nhãn thiết bị là dữ liệu do hệ
    // điều hành/USB cung cấp, không phải nguồn đáng tin để nhét thẳng vào trang.
    sel.textContent = '';
    const first = document.createElement('option');
    first.value = '';
    first.textContent = 'Thiết bị mặc định của máy';
    sel.appendChild(first);
    list.forEach((d, i) => {
      const opt = document.createElement('option');
      opt.value = d.deviceId || '';
      opt.textContent = d.label || `${emptyLabel} ${i + 1}`;
      sel.appendChild(opt);
    });
    sel.value = current || '';
  };

  fill(micSel, mics, state.micDeviceId, 'Micro');
  fill(spkSel, speakers, state.speakerDeviceId, 'Loa');

  const spkWrap = document.getElementById('audio-speaker-select-wrap');
  if (spkWrap) {
    // Firefox/Safari chưa cho trang tự chọn loa: ẩn ô đi còn hơn để một ô bấm
    // vào không có tác dụng gì.
    spkWrap.classList.toggle('hidden', !CallAudio.supportsOutputSelection() || !speakers.length);
  }
}

/** Vẽ lại toàn bộ bảng theo trạng thái hiện tại của bộ xử lý âm thanh. */
function renderAudioPanel(state) {
  const s = state || CallAudio.getState();

  const profileSel = document.getElementById('audio-profile-select');
  if (profileSel && profileSel.value !== s.profile) profileSel.value = s.profile;

  const howlBox = document.getElementById('audio-anti-howl');
  if (howlBox) howlBox.checked = !!s.antiHowl;

  const duckBox = document.getElementById('audio-duck');
  if (duckBox) duckBox.checked = !!s.duck;

  const range = document.getElementById('audio-speaker-range');
  const rangeVal = document.getElementById('audio-speaker-value');
  const pct = Math.round(s.speakerVolume * 100);
  if (range && document.activeElement !== range) range.value = String(pct);
  if (rangeVal) rangeVal.textContent = `${pct}%`;

  const meter = document.getElementById('audio-mic-meter');
  if (meter) {
    meter.style.width = `${Math.round(Math.min(1, s.micLevel) * 100)}%`;
    meter.className = s.howling
      ? 'h-full rounded-full bg-rose-500 transition-all duration-75'
      : (s.gateOpen
        ? 'h-full rounded-full bg-emerald-500 transition-all duration-75'
        : 'h-full rounded-full bg-slate-600 transition-all duration-75');
  }

  const status = document.getElementById('audio-status-text');
  if (status) {
    let text;
    if (!s.active) text = 'Chưa gọi - bộ lọc sẽ chạy khi bắt đầu cuộc gọi.';
    else if (s.micSilent) text = 'Micro không thu được âm thanh - kiểm tra micro đã cắm, chưa bị tắt tiếng trong máy, hoặc chọn micro khác.';
    else if (s.suspended) text = 'Trình duyệt đang tạm dừng micro - bấm vào bất kỳ đâu trên trang để bật lại.';
    else if (s.bypassed) text = 'Đang gửi thẳng tiếng micro (bộ lọc của trang không chạy trên trình duyệt này).';
    else if (s.howling) text = `Vừa chặn một cú hú ở ~${s.howlHz} Hz - đã hạ loa một nấc.`;
    else if (s.ducking) text = 'Bác sĩ đang nói - mic hạ tạm để không dội tiếng ngược lại.';
    else if (s.gateOpen) text = 'Đang truyền lời thoại.';
    else text = `Đang chặn tiếng nền phòng khám (nền ~${Math.round(s.noiseFloorDb)} dB).`;
    status.textContent = text;
  }

  const note = document.getElementById('audio-howl-note');
  if (note) {
    note.classList.toggle('hidden', !s.howlCount);
    if (s.howlCount) {
      note.textContent = `Đã tự chặn ${s.howlCount} lần hú trong phiên này. Nếu còn hú, hạ âm lượng loa hoặc kéo loa ra xa micro.`;
    }
  }

  const engine = document.getElementById('audio-engine-note');
  if (engine && s.active && !s.processing) {
    engine.classList.remove('hidden');
  } else if (engine) {
    engine.classList.add('hidden');
  }
}

function setCallNoiseProfile(value) {
  CallAudio.setProfile(value);
  const label = (CallAudio.profiles[value] || {}).label || value;
  appendChatMessage('Hệ thống', `Mức lọc tạp âm micro: ${label}.`);
}

function setCallAntiHowl(checked) {
  CallAudio.setAntiHowl(checked);
  appendChatMessage('Hệ thống', checked
    ? 'Đã bật chống hú/chống vang tự động.'
    : 'Đã tắt chống hú - chỉ nên tắt khi cán bộ và bệnh nhân đều dùng tai nghe.');
}

function setCallDuck(checked) {
  CallAudio.setDuck(checked);
}

function setCallSpeakerVolume(value) {
  CallAudio.setSpeakerVolume(Number(value) / 100);
}

function setCallMicDevice(deviceId) {
  CallAudio.setMicDevice(deviceId);
}

function setCallSpeakerDevice(deviceId) {
  CallAudio.setSpeakerDevice(deviceId);
}

// Bảng chỉ vẽ lại khi đang mở, để vòng đo 45ms không phải đụng vào DOM vô ích.
CallAudio.onUpdate((state) => {
  if (audioPanelOpen) renderAudioPanel(state);
});

/* =============================================================================
   LƯỚI KẾT NỐI BA BÊN - window.TeleMesh
   -----------------------------------------------------------------------------
   Một buổi khám từ xa của trạm có ba đầu cầu cùng lúc:

     1. Người dân gọi tới      - camera điện thoại/máy tính của người bệnh.
     2. Bảng điều khiển trạm   - camera toàn cảnh phòng khám và camera soi cận
                                 cảnh do cán bộ y tế điều khiển.
     3. Bác sĩ tuyến trên      - màn hình hội chẩn của tuyến trên.

   Bản trước chỉ giữ DUY NHẤT một RTCPeerConnection cho mỗi máy, nên phòng khám
   thực chất chỉ ghép được hai người: bên thứ ba vào phòng là bản tin offer bị
   phát cho cả hai bên còn lại, hai bên cùng trả lời trên cùng một kết nối và
   hình của một trong ba bên biến mất.

   Mô-đun này thay bằng LƯỚI (mesh): mỗi máy giữ một kết nối ngang hàng RIÊNG tới
   từng người còn lại trong phòng. Ba bên nghĩa là mỗi máy giữ hai kết nối, ai
   cũng thấy và nghe được hai người kia. Quy tắc chống va chạm:

     - Người VỪA VÀO phòng chào mời (offer) tới từng người ĐÃ CÓ trong phòng;
       người đang ở trong phòng chỉ ngồi yên chờ. Vì vậy mỗi cặp chỉ có đúng một
       bên chào mời, không có cảnh hai bên cùng gọi nhau.
     - Trường hợp hiếm mà hai bên vẫn cùng chào mời (hai máy vào phòng đúng một
       khoảnh khắc, hoặc thương lượng lại giữa cuộc gọi khi đổi camera), áp dụng
       "perfect negotiation": bên có mã peerId nhỏ hơn là bên lịch sự, chịu huỷ
       lời mời của mình để nhận lời mời của bên kia. Không bao giờ có vòng lặp
       cùng huỷ - cùng gọi lại.

   Mô-đun không đụng tới giao diện: nó báo ra ngoài qua các hàm onStream /
   onPeersChanged / onStateChange, còn vẽ khung hình ở đâu là việc của từng màn
   hình (bảng điều khiển trạm, màn hình người dân, màn hình bác sĩ tuyến trên).

   KẾT NỐI ẨN (giám sát ngầm của CMS Quản trị)
   -------------------------------------------
   Quản trị viên vào xem một buổi khám vẫn phải mở kết nối ngang hàng thật thì
   mới nhận được hình và tiếng - không có cách nào nhận luồng mà không bắt tay.
   Nên thay vì giấu kết nối, ta giấu SỰ TỒN TẠI của nó: kết nối được đánh dấu
   `hidden`, và từ đó

     - list() KHÔNG trả về nó, nên dải ô hình, số đếm "N bên trong phòng khám"
       và ô hình lớn đều không thấy;
     - onStream / onStateChange / onPeersChanged KHÔNG được gọi cho nó, nên
       không có tiếng "toast", không có dòng trạng thái, không có gì nhấp nháy;
     - connectedCount() không tính nó, nên một cuộc gọi chưa ai nghe không bao
       giờ bị hiểu nhầm là "đã kết nối" chỉ vì Quản trị đang xem.

   Dấu `hidden` chỉ được đặt từ cờ `ghost` do MÁY CHỦ đóng vào bản tin (xem
   netlify/functions/signal.ts), không phải từ lời khai của bên gửi.
   ========================================================================== */
/* ==========================================================================
   CHẤT LƯỢNG ĐƯỜNG TRUYỀN KHÁM TỪ XA
   --------------------------------------------------------------------------
   Mỗi 3 giây đọc getStats() của các kết nối đang thông, tính độ trễ khứ hồi
   (RTT), tỷ lệ mất gói, băng thông gửi/nhận và loại đường đi (nối thẳng hay
   chuyển tiếp qua TURN). Kết quả hiện ở một nhãn nhỏ góc trên màn hình trong
   lúc gọi, để cán bộ biết ngay hình giật là do mạng chứ không phải do máy, và
   phát sự kiện window 'tele-quality' cho màn hình nào muốn tự hiển thị.
   Kết nối ẩn (giám sát) không được tính và không làm nhãn hiện ra.
   ========================================================================== */
window.TeleQuality = (function () {
  const meshes = new Map(); // id lưới -> tóm tắt mới nhất
  let pill = null;

  function grade(s) {
    if (s.rttMs == null && s.lossPct == null) return 'unknown';
    const rtt = s.rttMs == null ? 0 : s.rttMs;
    const loss = s.lossPct == null ? 0 : s.lossPct;
    if (rtt < 250 && loss < 2) return 'good';
    if (rtt < 500 && loss < 8) return 'fair';
    return 'poor';
  }
  const LABEL = { good: 'Tốt', fair: 'Trung bình', poor: 'Yếu', unknown: 'Đang đo' };
  const COLOR = { good: '#059669', fair: '#d97706', poor: '#dc2626', unknown: '#475569' };
  const mbps = (kbps) => kbps == null ? '–' : (kbps >= 1000 ? (kbps / 1000).toFixed(1) + ' Mb/s' : Math.round(kbps) + ' kb/s');

  function render() {
    const all = Array.from(meshes.values()).filter(Boolean);
    if (!all.length) { if (pill) pill.style.display = 'none'; return; }
    // Hiện kết nối tệ nhất: một bên yếu là cả buổi khám bị ảnh hưởng.
    const order = { poor: 3, fair: 2, unknown: 1, good: 0 };
    const worst = all.sort((a, b) => order[b.grade] - order[a.grade])[0];
    if (!pill) {
      pill = document.createElement('div');
      pill.id = 'tele-quality-pill';
      pill.setAttribute('role', 'status');
      pill.setAttribute('aria-live', 'polite');
      pill.style.cssText = 'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:10050;' +
        'background:rgba(15,23,42,.92);color:#fff;font:600 12px/1.3 Inter,system-ui,sans-serif;' +
        'padding:6px 12px;border-radius:999px;box-shadow:0 4px 14px rgba(0,0,0,.25);pointer-events:none;' +
        'max-width:calc(100vw - 24px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
      document.body.appendChild(pill);
    }
    const parts = [
      `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${COLOR[worst.grade]};margin-right:6px"></span>Đường truyền: <b>${LABEL[worst.grade]}</b>`,
      worst.rttMs != null ? `${Math.round(worst.rttMs)} ms` : null,
      `↑ ${mbps(worst.sendKbps)} ↓ ${mbps(worst.recvKbps)}`,
      worst.lossPct != null ? `mất gói ${worst.lossPct.toFixed(1)}%` : null,
      worst.relay ? 'qua máy chủ chuyển tiếp' : null,
      worst.limited === 'bandwidth' ? 'đang hạ chất lượng hình vì mạng chậm' : (worst.limited === 'cpu' ? 'máy đang quá tải' : null)
    ].filter(Boolean);
    pill.innerHTML = parts.join(' · ');
    pill.title = parts.join(' · ').replace(/<[^>]+>/g, '');
    pill.style.display = 'block';
  }

  /** Đọc số liệu của một RTCPeerConnection; prev giữ mốc lần trước để tính chênh lệch. */
  async function sample(pc, prev) {
    const out = { rttMs: null, lossPct: null, sendKbps: null, recvKbps: null, relay: false, limited: null, availKbps: null };
    let report;
    try { report = await pc.getStats(); } catch (err) { return { out, mark: prev }; }
    const now = performance.now();
    const mark = { t: now, sent: 0, recv: 0, lost: 0, got: 0 };
    let pairId = null;
    report.forEach(r => { if (r.type === 'transport' && r.selectedCandidatePairId) pairId = r.selectedCandidatePairId; });
    report.forEach(r => {
      if (r.type === 'candidate-pair' && (r.id === pairId || (!pairId && r.nominated && r.state === 'succeeded'))) {
        if (typeof r.currentRoundTripTime === 'number') out.rttMs = r.currentRoundTripTime * 1000;
        if (typeof r.availableOutgoingBitrate === 'number') out.availKbps = r.availableOutgoingBitrate / 1000;
        const local = report.get(r.localCandidateId);
        const remote = report.get(r.remoteCandidateId);
        out.relay = !!((local && local.candidateType === 'relay') || (remote && remote.candidateType === 'relay'));
      }
      if (r.type === 'outbound-rtp' && !r.isRemote) {
        mark.sent += r.bytesSent || 0;
        if (r.kind === 'video' && r.qualityLimitationReason && r.qualityLimitationReason !== 'none') out.limited = r.qualityLimitationReason;
      }
      if (r.type === 'inbound-rtp' && !r.isRemote) {
        mark.recv += r.bytesReceived || 0;
        mark.lost += Math.max(0, r.packetsLost || 0);
        mark.got += r.packetsReceived || 0;
      }
    });
    if (prev && now > prev.t) {
      const sec = (now - prev.t) / 1000;
      out.sendKbps = Math.max(0, (mark.sent - prev.sent) * 8 / 1000 / sec);
      out.recvKbps = Math.max(0, (mark.recv - prev.recv) * 8 / 1000 / sec);
      const lost = mark.lost - prev.lost, got = mark.got - prev.got;
      if (lost + got > 20) out.lossPct = Math.max(0, lost * 100 / (lost + got));
    }
    return { out, mark };
  }

  let seq = 0;
  return {
    /** Gắn bộ đo vào một lưới; getLinks() trả về các kết nối đang có. */
    watch(getLinks) {
      const id = ++seq;
      const marks = new WeakMap();
      let timer = null;
      async function tick() {
        const links = getLinks().filter(l => l && l.pc && !l.hidden && l.connected);
        if (!links.length) { meshes.delete(id); render(); return; }
        let worst = null;
        for (const link of links) {
          const { out, mark } = await sample(link.pc, marks.get(link.pc));
          marks.set(link.pc, mark);
          out.grade = grade(out);
          out.peer = link.name;
          if (!worst || ({ poor: 3, fair: 2, unknown: 1, good: 0 })[out.grade] > ({ poor: 3, fair: 2, unknown: 1, good: 0 })[worst.grade]) worst = out;
        }
        meshes.set(id, worst);
        render();
        try { window.dispatchEvent(new CustomEvent('tele-quality', { detail: worst })); } catch (err) {}
      }
      return {
        start() { if (!timer) timer = setInterval(tick, 3000); },
        stop() { if (timer) { clearInterval(timer); timer = null; } meshes.delete(id); render(); }
      };
    }
  };
})();

window.TeleMesh = function createPeerMesh(config) {
  const cfg = Object.assign({
    selfId: '',
    iceConfig: {},
    getSendStream: () => null,
    send: () => Promise.resolve(),
    onStream: () => {},
    onPeersChanged: () => {},
    onStateChange: () => {},
    iceBatchMs: 40,
    maxBitrate: 1500000
  }, config || {});

  const links = new Map();
  const quality = window.TeleQuality ? window.TeleQuality.watch(() => Array.from(links.values())) : null;

  const supported = typeof RTCPeerConnection === 'function'
    && typeof RTCSessionDescription === 'function'
    && typeof RTCIceCandidate === 'function';

  /* Ưu tiên giữ số khung hình khi băng thông tụt (mạng 3G/4G vùng cao) thay vì
     mặc định hạ khung hình làm hình giật từng nấc. */
  function tuneVideoSender(pc) {
    if (!pc || !pc.getSenders) return;
    const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
    if (!sender || !sender.getParameters) return;
    try {
      const params = sender.getParameters();
      params.degradationPreference = 'maintain-framerate';
      if (!params.encodings || !params.encodings.length) params.encodings = [{}];
      params.encodings[0].maxBitrate = cfg.maxBitrate;
      params.encodings[0].maxFramerate = 30;
      sender.setParameters(params).catch(() => {});
    } catch (err) { /* trình duyệt cũ: giữ nguyên tham số mặc định */ }
  }

  /* Gom ứng viên ICE trong vài chục mili-giây rồi gửi một lô. Mỗi bản tin
     signaling là một chặng HTTP; với ba bên thì số chặng nhân lên theo số kết
     nối, nên gom lô là cách rút ngắn thời gian lên hình rõ rệt nhất. */
  function queueIce(link, cand) {
    link.iceQueue.push(cand);
    if (link.iceTimer) return;
    link.iceTimer = setTimeout(() => flushIce(link), cfg.iceBatchMs);
  }

  function flushIce(link) {
    if (link.iceTimer) { clearTimeout(link.iceTimer); link.iceTimer = null; }
    if (!link.iceQueue.length) return;
    cfg.send('ice', link.iceQueue.splice(0), link.peerId);
  }

  async function drainCandidates(link) {
    const list = link.pending.splice(0);
    for (const cand of list) {
      try { await link.pc.addIceCandidate(cand); } catch (err) { /* ứng viên lỗi thời */ }
    }
  }

  /** Lấy (hoặc mở mới) kết nối riêng tới một thành viên của phòng khám. */
  function ensure(peerId, info) {
    if (!peerId || peerId === cfg.selfId || !supported) return null;

    const known = links.get(peerId);
    if (known) {
      if (info && info.name) known.name = info.name;
      if (info && info.role) known.role = info.role;
      // Đã ẩn thì ẩn vĩnh viễn: một bản tin sau đó thiếu cờ cũng không lộ ra được.
      if (info && info.hidden) known.hidden = true;
      return known;
    }

    let pc;
    try {
      pc = new RTCPeerConnection(cfg.iceConfig);
    } catch (err) {
      console.error('Không mở được kết nối ngang hàng:', err);
      return null;
    }

    const link = {
      peerId,
      pc,
      name: (info && info.name) || 'Thành viên',
      role: (info && info.role) || 'station',
      stream: new MediaStream(),
      pending: [],
      iceQueue: [],
      iceTimer: null,
      makingOffer: false,
      ignoreOffer: false,
      negotiationArmed: false,
      connected: false,
      /* Kết nối của vai giám sát ngầm: vẫn nhận luồng, nhưng không xuất hiện ở
         bất kỳ đâu trên giao diện của ba bên đang khám. */
      hidden: !!(info && info.hidden),
      // Bên có mã nhỏ hơn là bên "lịch sự": nhường khi hai lời mời gặp nhau.
      polite: String(cfg.selfId) < String(peerId)
    };
    links.set(peerId, link);

    const sendStream = cfg.getSendStream();
    if (sendStream && sendStream.getTracks().length) {
      sendStream.getTracks().forEach(track => {
        try { pc.addTrack(track, sendStream); } catch (err) {}
      });
      tuneVideoSender(pc);
    } else {
      // Máy không có camera/micro vẫn phải XEM và NGHE được hai đầu cầu kia.
      try {
        pc.addTransceiver('video', { direction: 'recvonly' });
        pc.addTransceiver('audio', { direction: 'recvonly' });
      } catch (err) {}
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate) queueIce(link, ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate);
      else flushIce(link);
    };

    pc.ontrack = (ev) => {
      // Bỏ bộ đệm phát lại cho HÌNH để khung hình gần thời gian thực. Cố ý không
      // đụng tới TIẾNG: ép bộ đệm chống rung của tiếng về 0 thì mỗi gói về trễ
      // thành một tiếng lụp bụp.
      try {
        if (ev.receiver && ev.track && ev.track.kind === 'video') ev.receiver.playoutDelayHint = 0;
      } catch (err) {}
      const incoming = (ev.streams && ev.streams[0]) ? ev.streams[0] : null;
      if (incoming) link.stream = incoming;
      else { try { link.stream.addTrack(ev.track); } catch (err) {} }
      notify(link, () => cfg.onStream(link));
    };

    pc.onnegotiationneeded = () => {
      // Chỉ thương lượng lại SAU khi cặp này đã kết nối được một lần (ví dụ cán
      // bộ trạm cắm thêm camera soi giữa buổi khám). Lần bắt tay đầu tiên luôn
      // do joinRoom() chủ động gọi, nếu để sự kiện này tự chạy thì cả hai bên
      // cùng chào mời ngay giây đầu.
      if (!link.negotiationArmed) return;
      offer(link, false);
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      link.connected = state === 'connected';
      if (state === 'connected') { link.negotiationArmed = true; if (quality && !link.hidden) quality.start(); }
      notify(link, () => cfg.onStateChange(link, state));
      if (state === 'failed') {
        try { pc.restartIce(); } catch (err) {}
        if (link.negotiationArmed) offer(link, true);
      }
    };

    notify(link, () => cfg.onPeersChanged(list()));
    return link;
  }

  async function offer(link, iceRestart) {
    if (!link || !link.pc) return;
    try {
      link.makingOffer = true;
      const desc = await link.pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
      // setLocalDescription có thể chạy sau một lượt chờ; trong lúc đó lời mời
      // của đầu bên kia có thể đã tới và làm đổi trạng thái.
      if (link.pc.signalingState !== 'stable') return;
      await link.pc.setLocalDescription(desc);
      await cfg.send('offer', { type: link.pc.localDescription.type, sdp: link.pc.localDescription.sdp }, link.peerId);
    } catch (err) {
      console.warn('Không gửi được lời mời kết nối tới', link.peerId, err && err.message);
    } finally {
      link.makingOffer = false;
    }
  }

  /** Mọi kết nối đang giữ, kể cả kết nối ẩn - chỉ dùng bên trong mô-đun. */
  function all() {
    return Array.from(links.values());
  }

  /**
   * Danh sách kết nối dành cho GIAO DIỆN: đã bỏ kết nối ẩn của vai giám sát.
   * Mọi nơi vẽ khung hình, đếm số bên hay chọn ô hình lớn đều đi qua đây, nên
   * chỉ cần lọc một chỗ là Quản trị viên biến mất khỏi toàn bộ màn hình.
   */
  function list() {
    return all().filter(link => !link.hidden);
  }

  /**
   * Gọi hàm báo ra giao diện, TRỪ khi sự kiện thuộc về một kết nối ẩn.
   * Im lặng ở đây chính là "không âm báo, không thông báo vào phòng".
   */
  function notify(link, fn) {
    if (link && link.hidden) return;
    fn();
  }

  function remove(peerId) {
    const link = links.get(peerId);
    if (!link) return;
    if (link.iceTimer) { clearTimeout(link.iceTimer); link.iceTimer = null; }
    try {
      link.pc.ontrack = null;
      link.pc.onicecandidate = null;
      link.pc.onnegotiationneeded = null;
      link.pc.onconnectionstatechange = null;
      link.pc.close();
    } catch (err) {}
    links.delete(peerId);
    if (quality && !Array.from(links.values()).some(l => l.connected && !l.hidden)) quality.stop();
    notify(link, () => cfg.onPeersChanged(list()));
  }

  const api = {
    supported,

    /** Ghi nhận một thành viên và (tuỳ chọn) chủ động chào mời kết nối tới họ. */
    add(peerId, info, shouldOffer) {
      const link = ensure(peerId, info);
      if (link && shouldOffer) offer(link, false);
      return link;
    },

    /**
     * Đối chiếu danh sách thành viên do máy chủ trả về với lưới đang giữ: ai mới
     * thì mở kết nối, ai đã rời phòng (hết hạn nhịp sống) thì đóng lại. Đây là
     * lưới an toàn cho trường hợp bản tin peer-joined / peer-left bị rơi.
     * @returns {boolean} true nếu lưới vừa thay đổi (cần vẽ lại khung hình).
     */
    sync(peers, shouldOfferToNew) {
      const seen = new Set();
      let changed = false;
      (peers || []).forEach(p => {
        const id = p && (p.peerId || p.id);
        if (!id || id === cfg.selfId) return;
        seen.add(id);
        const isNew = !links.has(id);
        if (isNew) changed = true;
        this.add(id, { name: p.name, role: p.role }, isNew && shouldOfferToNew);
      });
      all().forEach(link => {
        /* Máy chủ cố tình KHÔNG kê vai giám sát trong danh sách thành viên trả
           về cho ba bên đang khám. Nếu đối chiếu máy móc thì vòng này sẽ cắt
           đúng kết nối ấy sau mỗi lượt quét, và Quản trị viên mất hình liên tục
           - nên kết nối ẩn được miễn khỏi phép đối chiếu. */
        if (link.hidden) return;
        if (!seen.has(link.peerId)) { remove(link.peerId); changed = true; }
      });
      return changed;
    },

    /**
     * Xử lý bản tin offer/answer/ice đến từ một thành viên cụ thể.
     * @returns {Promise<boolean>} true nếu bản tin thuộc về lưới (đã xử lý xong).
     */
    async handle(msg) {
      if (!msg || !msg.from) return false;
      const type = msg.type;
      if (type !== 'offer' && type !== 'answer' && type !== 'ice') return false;
      if (!supported) return true;

      /* Lời mời tới từ một mã lạ (bản tin peer-joined về muộn hoặc bị rơi) vẫn
         phải mở kết nối, nếu không bên đó sẽ không bao giờ lên hình.

         Với vai giám sát ngầm thì đây là lối vào DUY NHẤT: máy chủ không hề phát
         bản tin "peer-joined" cho nó, nên máy này chỉ biết tới nó qua đúng lời
         mời recvonly này - và mở ra ở dạng ẩn nhờ cờ `ghost` do máy chủ đóng. */
      const link = links.get(msg.from)
        || (type === 'offer' ? ensure(msg.from, { hidden: msg.ghost === true }) : null);
      if (!link || !link.pc) return true;
      const pc = link.pc;

      if (type === 'offer') {
        if (!msg.payload) return true;
        const collision = link.makingOffer || pc.signalingState !== 'stable';
        link.ignoreOffer = !link.polite && collision;
        if (link.ignoreOffer) return true;
        try {
          if (collision) {
            await Promise.all([
              pc.setLocalDescription({ type: 'rollback' }).catch(() => {}),
              pc.setRemoteDescription(msg.payload)
            ]);
          } else {
            await pc.setRemoteDescription(msg.payload);
          }
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          await cfg.send('answer', { type: pc.localDescription.type, sdp: pc.localDescription.sdp }, link.peerId);
          await drainCandidates(link);
        } catch (err) {
          console.warn('Lỗi xử lý lời mời kết nối:', err && err.message);
        }
        return true;
      }

      if (type === 'answer') {
        try {
          if (pc.signalingState === 'have-local-offer') {
            await pc.setRemoteDescription(msg.payload);
            await drainCandidates(link);
          }
        } catch (err) {
          console.warn('Lỗi xử lý trả lời kết nối:', err && err.message);
        }
        return true;
      }

      // Chấp nhận cả bản tin cũ (một ứng viên) lẫn bản tin gom lô (mảng ứng viên).
      const raw = Array.isArray(msg.payload) ? msg.payload : [msg.payload];
      const ready = pc.remoteDescription && pc.remoteDescription.type;
      for (const item of raw) {
        if (!item) continue;
        let cand;
        try { cand = new RTCIceCandidate(item); } catch (err) { continue; }
        if (ready) {
          try { await pc.addIceCandidate(cand); } catch (err) { /* ứng viên lỗi thời */ }
        } else {
          // Ứng viên tới trước mô tả phiên thì phải xếp hàng, nếu không sẽ mất.
          link.pending.push(cand);
        }
      }
      return true;
    },

    /** Thay track hình đang gửi trên MỌI kết nối (đổi camera giữa buổi khám). */
    replaceVideoTrack(track) {
      links.forEach(link => {
        const sender = link.pc.getSenders && link.pc.getSenders().find(s => s.track && s.track.kind === 'video');
        if (sender && sender.replaceTrack) sender.replaceTrack(track).catch(() => {});
        else if (track) { try { link.pc.addTrack(track, link.stream); } catch (err) {} }
        tuneVideoSender(link.pc);
      });
    },

    /** Đổi đúng track `from` sang `to` trên mọi kết nối (lối dự phòng của CallAudio). */
    swapTrack(from, to) {
      links.forEach(link => {
        const senders = (link.pc.getSenders && link.pc.getSenders()) || [];
        senders.forEach(sender => {
          if (sender.track && sender.track === from && sender.replaceTrack) sender.replaceTrack(to).catch(() => {});
        });
      });
    },

    /** Thay track tiếng đang gửi trên MỌI kết nối (đổi micro, bật lại sau khi lọc). */
    replaceAudioTrack(track) {
      links.forEach(link => {
        const sender = link.pc.getSenders && link.pc.getSenders().find(s => s.track && s.track.kind === 'audio');
        if (sender && sender.replaceTrack) sender.replaceTrack(track).catch(() => {});
      });
    },

    /** Đưa toàn bộ track của luồng gửi lên các kết nối chưa có track nào. */
    attachSendStream(stream) {
      if (!stream) return;
      links.forEach(link => {
        const senders = (link.pc.getSenders && link.pc.getSenders()) || [];
        const hasTrack = senders.some(s => s.track);
        if (hasTrack) return;
        stream.getTracks().forEach(track => {
          const sender = senders.find(s => !s.track && s.replaceTrack);
          if (sender) sender.replaceTrack(track).catch(() => {});
          else { try { link.pc.addTrack(track, stream); } catch (err) {} }
        });
        tuneVideoSender(link.pc);
      });
    },

    tune() { links.forEach(link => tuneVideoSender(link.pc)); },

    get(peerId) { return links.get(peerId) || null; },
    has(peerId) { return links.has(peerId); },
    list,
    remove,
    size() { return list().length; },
    connectedCount() { return list().filter(l => l.connected).length; },

    /** Thành viên nào nên chiếm khung hình lớn: ưu tiên vai trò, rồi tới ai đã kết nối. */
    primary(preferredRole) {
      const all = list();
      return all.find(l => l.connected && l.role === preferredRole)
        || all.find(l => l.connected)
        || all.find(l => l.role === preferredRole)
        || all[0]
        || null;
    },

    close() {
      all().forEach(link => remove(link.peerId));
      try { window.__teleMeshes.delete(api); } catch (err) {}
    }
  };

  // Sổ các lưới đang mở: CallAudio dùng để đổi track tiếng trên mọi kết nối khi
  // phải chuyển sang micro trực tiếp (xem bypassFilters).
  window.__teleMeshes = window.__teleMeshes || new Set();
  window.__teleMeshes.add(api);
  return api;
};

/* =============================================================================
   DẢI KHUNG HÌNH CÁC ĐẦU CẦU - window.renderPeerStrip
   -----------------------------------------------------------------------------
   Vẽ mỗi thành viên còn lại của phòng khám thành một ô hình nhỏ nằm dưới khung
   hình chính. Ô đang được phóng to có viền xanh; bấm vào ô khác là đổi người
   chiếm khung lớn.

   Ô được TÁI SỬ DỤNG theo peerId chứ không vẽ lại toàn bộ dải mỗi lần: gán lại
   srcObject cho một thẻ <video> đang phát sẽ làm hình chớp đen và mất khoảng một
   giây để phát lại - với cuộc gọi ba bên thì mỗi lần có người vào/ra là cả dải
   chớp theo.
   ========================================================================== */
window.renderPeerStrip = function renderPeerStrip(container, links, options) {
  if (!container) return;
  const opts = options || {};
  const tiles = container.__peerTiles || (container.__peerTiles = new Map());
  const alive = new Set();

  const roleLabel = (link) => {
    if (link.role === 'doctor') return 'Bác sĩ tuyến trên';
    if (link.role === 'patient') return 'Người bệnh';
    return 'Điểm trạm';
  };

  (links || []).forEach(link => {
    alive.add(link.peerId);
    let tile = tiles.get(link.peerId);
    if (!tile) {
      const wrap = document.createElement('button');
      wrap.type = 'button';
      wrap.className = 'tele-peer-tile relative w-28 h-16 rounded-lg overflow-hidden bg-slate-900 border-2 border-slate-700 shadow-lg shrink-0 transition';
      const video = document.createElement('video');
      video.autoplay = true;
      video.playsInline = true;
      video.className = 'w-full h-full object-cover';
      const label = document.createElement('span');
      label.className = 'absolute bottom-0 inset-x-0 bg-slate-950/85 text-[8px] font-bold text-slate-200 px-1 py-0.5 truncate text-left';
      const dot = document.createElement('span');
      dot.className = 'absolute top-1 right-1 w-1.5 h-1.5 rounded-full';
      wrap.appendChild(video);
      wrap.appendChild(label);
      wrap.appendChild(dot);
      wrap.addEventListener('click', () => {
        if (typeof opts.onSelect === 'function') opts.onSelect(link.peerId);
      });
      container.appendChild(wrap);
      tile = { wrap, video, label, dot };
      tiles.set(link.peerId, tile);
    }

    if (tile.video.srcObject !== link.stream) {
      tile.video.srcObject = link.stream;
      tile.video.play().catch(() => {});
    }
    /* Ô đang chiếm khung lớn phải CÂM: khung lớn đã phát tiếng của người đó rồi,
       để cả hai cùng phát là nghe đúp và tự tạo vòng vọng trong phòng khám. */
    tile.video.muted = opts.muteAll === true || link.peerId === opts.activeId;
    tile.label.textContent = `${roleLabel(link)} · ${link.name || ''}`.slice(0, 34);
    tile.label.title = link.name || '';
    tile.dot.className = 'absolute top-1 right-1 w-1.5 h-1.5 rounded-full '
      + (link.connected ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse');
    tile.wrap.className = 'tele-peer-tile relative w-28 h-16 rounded-lg overflow-hidden bg-slate-900 shadow-lg shrink-0 transition border-2 '
      + (link.peerId === opts.activeId ? 'border-emerald-500 ring-2 ring-emerald-500/40' : 'border-slate-700 hover:border-blue-500');
    tile.wrap.title = link.peerId === opts.activeId
      ? `${link.name || ''} - đang hiện ở khung hình lớn`
      : `Bấm để phóng to khung hình của ${link.name || ''}`;
  });

  tiles.forEach((tile, peerId) => {
    if (alive.has(peerId)) return;
    try { tile.video.srcObject = null; } catch (err) {}
    if (tile.wrap.parentNode) tile.wrap.parentNode.removeChild(tile.wrap);
    tiles.delete(peerId);
  });

  // Một mình trong phòng thì không có gì để xếp - ẩn hẳn dải cho gọn khung hình.
  container.classList.toggle('hidden', tiles.size === 0);
};

// 2. WebRTC Audio/Video Connection Setup - LƯỚI BA BÊN
/*
 * Bảng điều khiển của điểm trạm giữ MỘT kết nối riêng tới từng đầu cầu còn lại
 * (người dân đang gọi và bác sĩ tuyến trên). `peerMesh` là lưới đó; `activePeerId`
 * là đầu cầu đang chiếm khung hình lớn, những đầu cầu còn lại nằm ở dải ô nhỏ
 * bên dưới và vẫn phát tiếng bình thường.
 */

const TELE_ICE_CONFIG = {
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:global.stun.twilio.com:3478' }
  ],
  // Thu sẵn nhiều ứng viên đường truyền hơn ngay khi mở kết nối, và dồn mọi
  // luồng vào một cổng: bắt tay xong sớm hơn nên hình lên nhanh hơn.
  iceCandidatePoolSize: 8,
  bundlePolicy: 'max-bundle',
  rtcpMuxPolicy: 'require'
};

/* Thay danh sách STUN mặc định bằng danh sách do máy chủ cấp (/api/ice), có thêm
   TURN khi đã cấu hình - mạng 4G/CGNAT không nối thẳng được thì luồng hình đi
   qua máy chủ chuyển tiếp. Trang chính đã khởi động lượt tải này sớm hơn
   (window.tytIceServersPromise); trang bác sĩ thì tải ở đây. Lỗi mạng giữ nguyên STUN. */
window.tytIceServersPromise = window.tytIceServersPromise || fetch('/api/ice', { cache: 'no-store' })
  .then(res => (res.ok ? res.json() : null))
  .catch(() => null);
window.tytIceServersPromise.then(data => {
  if (data && Array.isArray(data.iceServers) && data.iceServers.length) TELE_ICE_CONFIG.iceServers = data.iceServers;
});

/** Vai trò mà khung hình lớn của màn hình này ưu tiên hiển thị. */
function preferredPrimaryRole() {
  /* Cả bảng điều khiển điểm trạm lẫn module bác sĩ tuyến trên đều lấy NGƯỜI BỆNH
     làm khung hình lớn - đó là người đang được khám. Đầu cầu còn lại nằm ở dải ô
     nhỏ và bấm vào là đổi chỗ, nên không ai bị khuất. Khung lớn cũng giữ nguyên
     đầu cầu đã chọn, nên người thứ ba vào phòng không làm nhảy hình đang xem. */
  return 'patient';
}

/** @returns {boolean} true nếu đã dựng được lưới kết nối. */
function initPeerMesh() {
  closePeerMesh();

  if (!webRTCSupported()) {
    warnWebRTCUnavailable();
    return false;
  }

  peerMesh = window.TeleMesh({
    selfId: peerId,
    iceConfig: TELE_ICE_CONFIG,
    getSendStream: () => outboundStream || localStream,
    send: (type, payload, to) => sendSignal(type, payload, to),
    onStream: (link) => {
      // Đầu cầu đầu tiên có hình sẽ tự chiếm khung lớn; các đầu cầu sau xếp vào
      // dải ô nhỏ cho tới khi cán bộ trực bấm chọn.
      if (!activePeerId || !peerMesh.has(activePeerId)) activePeerId = link.peerId;
      renderPeerLayout();
    },
    onPeersChanged: () => {
      if (activePeerId && !peerMesh.has(activePeerId)) activePeerId = null;
      renderPeerLayout();
    },
    onStateChange: (link, state) => {
      if (state === 'connected') {
        isConnected = true;
        if (!activePeerId) activePeerId = link.peerId;
        updateConnectionBadge(true, peerConnectionSummary());
      } else if (state === 'failed' || state === 'closed') {
        isConnected = peerMesh ? peerMesh.connectedCount() > 0 : false;
      }
      renderPeerLayout();
    }
  });

  return peerMesh.supported;
}

function closePeerMesh() {
  if (peerMesh) {
    try { peerMesh.close(); } catch (err) {}
    peerMesh = null;
  }
  activePeerId = null;
}

/** Dòng trạng thái tóm tắt: đang nối được với ai trong phòng khám ba bên. */
function peerConnectionSummary() {
  if (!peerMesh || !peerMesh.size()) return 'Đã vào phòng khám - chờ tiếp nhận';
  const names = peerMesh.list().filter(l => l.connected).map(l => l.name);
  if (!names.length) return 'Đang bắt tay kết nối với các đầu cầu...';
  if (names.length === 1) return `Đang kết nối với ${names[0]}`;
  return `Phòng khám ${names.length + 1} bên - đang kết nối đủ`;
}

/**
 * Vẽ lại toàn bộ khung hình: đầu cầu đang chọn lên khung lớn, những đầu cầu còn
 * lại xuống dải ô nhỏ. Được gọi mỗi khi có người vào/ra hoặc có luồng hình mới.
 */
function renderPeerLayout() {
  const remoteVideo = document.getElementById('remote-video');
  const remotePlaceholder = document.getElementById('remote-placeholder');
  const strip = document.getElementById('peer-strip');
  const links = peerMesh ? peerMesh.list() : [];

  if (!activePeerId || !links.some(l => l.peerId === activePeerId)) {
    const primary = peerMesh && peerMesh.primary(preferredPrimaryRole());
    activePeerId = primary ? primary.peerId : null;
  }

  const active = activePeerId && peerMesh ? peerMesh.get(activePeerId) : null;

  if (remoteVideo) {
    if (active && active.stream && active.stream.getTracks().length) {
      if (remoteVideo.srcObject !== active.stream) {
        remoteVideo.srcObject = active.stream;
        remoteVideo.playsInline = true;
        remoteVideo.play().catch(() => {});
        // Gắn loa vào bộ đo: mic tự né khi đầu bên kia đang nói, và lớp chống hú
        // biết được lúc nào tiếng đang quay vòng qua loa ngoài của phòng khám.
        try { CallAudio.attachRemote(remoteVideo, active.stream); } catch (err) {}
      }
      remoteVideo.classList.remove('hidden');
      if (remotePlaceholder) remotePlaceholder.classList.add('hidden');
    } else {
      remoteVideo.srcObject = null;
      remoteVideo.classList.add('hidden');
      if (remotePlaceholder) remotePlaceholder.classList.remove('hidden');
    }
  }

  if (strip && typeof window.renderPeerStrip === 'function') {
    window.renderPeerStrip(strip, links, {
      activeId: activePeerId,
      onSelect: (id) => {
        activePeerId = id;
        renderPeerLayout();
      }
    });
  }

  const countEl = document.getElementById('peer-count-badge');
  if (countEl) {
    const total = links.length + 1;
    // Ghi vào ô chữ bên trong để không xoá mất biểu tượng của thẻ.
    const label = countEl.querySelector('span') || countEl;
    label.textContent = `${total} bên trong phòng khám`;
    countEl.classList.toggle('hidden', links.length === 0);
  }
}
window.renderPeerLayout = renderPeerLayout;

/* =============================================================================
   GÓC THU HÌNH RỘNG - áp dụng cho mọi camera của bảng điều khiển điểm trạm
   -----------------------------------------------------------------------------
   Một buổi khám ở trạm thường có ít nhất ba người trong phòng: cán bộ trực,
   người bệnh và người nhà đi kèm. Nếu camera mở ở khuôn hẹp thì tuyến trên chỉ
   thấy được một người, phải liên tục nhắc "dịch máy sang trái/phải".

     - Khung 16:9 và bề ngang lớn: đa số webcam chỉ mở hết bề ngang cảm biến ở
       chế độ màn ảnh rộng; chế độ 4:3 hay 640x480 là khuôn đã bị cắt hai bên.
     - resizeMode 'none': không cho trình duyệt cắt-phóng để chiều theo kích
       thước yêu cầu.
     - Không tốn thêm băng thông: trần bitrate ở tuneVideoSender() giữ nguyên,
       bộ mã hoá tự thu nhỏ ảnh cho vừa đường truyền - thu rộng rồi nén lại,
       chứ không cắt bớt người ngồi ngoài rìa.
   ========================================================================== */
const WIDE_VIDEO_CONSTRAINTS = {
  width: { ideal: 1920, max: 1920 },
  height: { ideal: 1080, max: 1080 },
  aspectRatio: { ideal: 16 / 9 },
  frameRate: { ideal: 30, min: 15 },
  resizeMode: 'none'
};

/** Ràng buộc hình góc rộng, kèm phần chỉ định thiết bị nếu có. */
function wideVideoConstraints(extra) {
  return Object.assign({}, WIDE_VIDEO_CONSTRAINTS, extra || {});
}

/**
 * Nới góc nhìn ngay trên track vừa mở.
 *
 * Ràng buộc lúc getUserMedia mới chỉ chọn được chế độ khuôn hình. Nhiều camera
 * (camera soi cận cảnh, camera sau điện thoại, webcam hội nghị) vẫn giữ mức
 * phóng to của lần dùng trước. Kéo zoom về mức nhỏ nhất và ép lại bề ngang lớn
 * nhất mà thiết bị khai báo là cách duy nhất lấy lại phần khung đã bị cắt.
 */
async function widenTrackFieldOfView(track) {
  if (!track || typeof track.getCapabilities !== 'function' || typeof track.applyConstraints !== 'function') return;
  let caps = {};
  try { caps = track.getCapabilities() || {}; } catch (e) { return; }
  const advanced = [];
  if (caps.zoom && typeof caps.zoom.min === 'number') advanced.push({ zoom: caps.zoom.min });
  if (Array.isArray(caps.resizeMode) && caps.resizeMode.includes('none')) advanced.push({ resizeMode: 'none' });
  const wanted = {};
  const maxW = caps.width && caps.width.max;
  if (typeof maxW === 'number' && maxW > 0) {
    const w = Math.min(maxW, 1920);
    wanted.width = { ideal: w };
    wanted.height = { ideal: Math.round(w * 9 / 16) };
  }
  if (advanced.length) wanted.advanced = advanced;
  if (!Object.keys(wanted).length) return;
  try { await track.applyConstraints(wanted); } catch (e) { /* thiết bị không cho thì giữ nguyên */ }
}

/** Áp thông số luồng hình cho mọi kết nối trong lưới. */
function tuneVideoSender() {
  if (peerMesh) peerMesh.tune();
}

/** Mở lời mời kết nối tới một danh sách đầu cầu đã có sẵn trong phòng. */
function offerToExistingPeers(peers) {
  if (!peerMesh || !peers || !peers.length) return;
  // Chào mời SONG SONG chứ không lần lượt: với ba bên, chờ xong cặp thứ nhất mới
  // gọi cặp thứ hai làm khung hình của đầu cầu sau lên chậm hơn hẳn.
  peers.forEach(p => peerMesh.add(p.peerId || p.id, { name: p.name, role: p.role }, true));
  renderPeerLayout();
}

/** Ghi nhận đầu cầu vừa vào phòng - bên vào sau mới là bên chào mời. */
function registerJoinedPeer(msg) {
  if (!peerMesh) return;
  const info = msg.payload || {};
  peerMesh.add(msg.from, { name: info.name, role: info.role }, false);
  renderPeerLayout();
}

/** Tên hiển thị của một đầu cầu trong lưới (dùng khi họ rời phòng). */
function peerLinkName(id) {
  if (!peerMesh) return null;
  const link = peerMesh.get(id);
  return link ? link.name : null;
}

/** Đầu cầu rời phòng: đóng đúng kết nối của họ, hai bên còn lại giữ nguyên. */
function unregisterPeer(peerIdLeft) {
  if (!peerMesh) return;
  peerMesh.remove(peerIdLeft);
  isConnected = peerMesh.connectedCount() > 0;
  renderPeerLayout();
}

/** Bắt đầu mở camera/micro sớm (không chặn). Chỉ dùng cho lượt mở đầu tiên. */
function prewarmLocalCamera() {
  if (cameraPrewarm || localStream || callActive) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
  cameraPrewarm = navigator.mediaDevices.getUserMedia({
    audio: CallAudio.constraints(),
    video: wideVideoConstraints()
  }).catch(() => null);
}

/** Máy chủ không trao cuộc gọi: trả lại camera/micro đã mở sẵn. */
function discardCameraPrewarm() {
  const pending = cameraPrewarm;
  cameraPrewarm = null;
  if (pending) pending.then(stream => {
    if (stream) stream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
  });
}

// 3. Local Camera & Dual-Camera Switcher Logic
async function initLocalCamera(deviceId = null) {
  // Chỉ mở thiết bị khi đang trong phiên gọi. Đây là nơi duy nhất gọi
  // getUserMedia trong bảng điều khiển, nên rào ở đây là rào được tất cả.
  if (!callActive) {
    console.warn('Bỏ qua initLocalCamera(): chưa bắt đầu cuộc gọi khám từ xa.');
    discardCameraPrewarm();
    return;
  }

  // Đổi camera GIỮA cuộc gọi thì chỉ xin lại track hình, giữ nguyên track tiếng.
  //
  // Hai lý do, cả hai đều liên quan trực tiếp tới tiếng vang:
  //   - Bộ khử vọng của trình duyệt phải học đặc tính âm học của phòng (loa cách
  //     mic bao xa, tường dội thế nào). Mở lại micro là xoá sạch phần đã học đó,
  //     nên vài giây sau mỗi lần chuyển camera là đầu bên kia lại nghe vọng.
  //   - Bản cũ mở luồng mới mà không tắt luồng cũ, nên sau mỗi lần chuyển là có
  //     thêm một micro đang thu song song trong cùng căn phòng.
  const keepAudio = !!(deviceId && localStream && localStream.getAudioTracks().length);

  if (keepAudio) {
    try {
      const camOnly = await navigator.mediaDevices.getUserMedia({
        video: wideVideoConstraints({ deviceId: { exact: deviceId } })
      }).catch(() => navigator.mediaDevices.getUserMedia({
        // Camera không nhận nổi khuôn rộng thì vẫn phải mở được, đừng để việc
        // chuyển camera giữa buổi khám thất bại chỉ vì một ràng buộc phụ.
        video: { deviceId: { exact: deviceId }, frameRate: { ideal: 30, min: 15 } }
      }));
      const newVideo = camOnly.getVideoTracks()[0];
      localStream.getVideoTracks().forEach(t => {
        try { localStream.removeTrack(t); } catch (e) {}
        try { t.stop(); } catch (e) {}
      });
      if (newVideo) {
        try { newVideo.contentHint = 'motion'; } catch (e) {}
        widenTrackFieldOfView(newVideo);
        try { localStream.addTrack(newVideo); } catch (e) {}
        newVideo.enabled = !isVideoMuted;
        if (outboundStream && outboundStream !== localStream) {
          outboundStream.getVideoTracks().forEach(t => {
            try { outboundStream.removeTrack(t); } catch (e) {}
          });
          try { outboundStream.addTrack(newVideo); } catch (e) {}
        }
        // Thay hình trên MỌI kết nối trong lưới: đổi camera ở trạm thì cả người
        // dân lẫn bác sĩ tuyến trên cùng thấy khuôn hình mới.
        if (peerMesh) peerMesh.replaceVideoTrack(newVideo);
      }
      const previewEl = document.getElementById('local-video');
      if (previewEl) {
        previewEl.srcObject = localStream;
        previewEl.play().catch(() => {});
      }
      tuneVideoSender();
      return;
    } catch (err) {
      console.warn('Không đổi được riêng camera, mở lại toàn bộ thiết bị:', err && err.message);
    }
  }

  // Mở lại toàn bộ thiết bị: trả luồng cũ về hệ điều hành trước đã.
  if (localStream) {
    localStream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
  }
  CallAudio.detachLocal();

  // Luồng đã mở sẵn lúc bấm "Tiếp nhận" thì dùng luôn, khỏi xin lại thiết bị.
  const warmed = (!deviceId && cameraPrewarm) ? await cameraPrewarm : null;
  cameraPrewarm = null;

  if (warmed) {
    localStream = warmed;
  } else try {
    // Xin đúng một cấu hình ngay từ đầu (khuôn góc rộng + trần số khung hình)
    // để trình duyệt không phải khởi động camera lần hai - đây là khâu chiếm
    // nhiều thời gian nhất khi bắt đầu cuộc gọi.
    const constraints = {
      // Ràng buộc tiếng do CallAudio dựng: khử vọng, khử ồn, tự cân mức và tách
      // giọng nói ngay tại tầng thu, một kênh 48 kHz cho khớp bộ khử vọng.
      audio: CallAudio.constraints(),
      video: deviceId
        ? wideVideoConstraints({ deviceId: { exact: deviceId } })
        : wideVideoConstraints()
    };

    localStream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (err) {
    console.warn('⚠️ Camera access warning, attempting audio-only fallback:', err.message);
    try {
      // Trước khi bỏ hẳn hình, thử lại với ràng buộc tối thiểu: có thể camera
      // chỉ không đáp ứng nổi khuôn rộng chứ không phải bị từ chối quyền.
      localStream = await navigator.mediaDevices.getUserMedia({
        audio: CallAudio.constraints(),
        video: deviceId ? { deviceId: { exact: deviceId } } : true
      });
    } catch (errWide) {
      try {
        localStream = await navigator.mediaDevices.getUserMedia({ audio: CallAudio.constraints() });
      } catch (err2) {
        console.warn('⚠️ Audio/Video access unavailable:', err2.message);
        localStream = null;
      }
    }
  }

  if (localStream) {
    // Báo cho bộ mã hoá biết đây là hình chuyển động và tiếng nói, để nó chọn
    // đúng thuật toán nén thay vì đoán mò.
    localStream.getVideoTracks().forEach(t => {
      try { t.contentHint = 'motion'; } catch (e) {}
      widenTrackFieldOfView(t);
    });
    localStream.getAudioTracks().forEach(t => { try { t.contentHint = 'speech'; } catch (e) {} });

    // Tiếng đi vòng qua chuỗi lọc trước khi ra khỏi máy; hình giữ nguyên.
    outboundStream = CallAudio.attachLocal(localStream) || localStream;
    CallAudio.setMuted(isMicMuted);
    refreshAudioDeviceOptions();

    const localVideo = document.getElementById('local-video');
    if (localVideo) {
      // Ô xem trước tại chỗ BẮT BUỘC phải câm: phát tiếng mic của chính mình ra
      // loa là tự tạo ra một vòng loa -> mic, hú ngay trong ba giây đầu.
      localVideo.srcObject = localStream;
      localVideo.playsInline = true;
      localVideo.muted = true;
      localVideo.volume = 0;
      localVideo.play().catch(() => {});
    }

    try {
      // List available video devices for camera switching
      const devices = await navigator.mediaDevices.enumerateDevices();
      videoDevices = devices.filter(d => d.kind === 'videoinput');
      console.log(`📷 Detected ${videoDevices.length} camera inputs:`, videoDevices);
    } catch (e) {
      videoDevices = [];
    }

    // Thay hình/tiếng trên toàn bộ lưới nếu cuộc gọi đang chạy.
    if (peerMesh && peerMesh.size()) {
      const videoTrack = localStream.getVideoTracks()[0];
      // Track tiếng gửi đi phải lấy từ luồng ĐÃ LỌC, không phải mic thô - nếu
      // lấy nhầm mic thô thì mỗi lần đổi camera là mất sạch lớp chống vang.
      const audioTrack = (outboundStream && outboundStream.getAudioTracks()[0])
        || localStream.getAudioTracks()[0];

      // Luồng gửi đi đổi thì lưới phải biết, nếu không kết nối mở SAU lúc này
      // sẽ vẫn bám vào luồng cũ đã tắt.
      peerMesh.attachSendStream(outboundStream || localStream);
      if (videoTrack) peerMesh.replaceVideoTrack(videoTrack);
      if (audioTrack) peerMesh.replaceAudioTrack(audioTrack);
      tuneVideoSender();
    }
  }
}

// Switch between Wide Angle Camera and Close-Up Lesion/Dermatoscope Camera
async function toggleCameraDevice() {
  if (!callActive) {
    appendChatMessage('Hệ thống', 'Chưa có cuộc gọi nào đang diễn ra - bấm "Bắt đầu cuộc gọi" để bật camera.');
    return;
  }

  if (videoDevices.length <= 1) {
    // Simulated toggle if only 1 device is physically available on client hardware
    currentCamIndex = currentCamIndex === 0 ? 1 : 0;
  } else {
    currentCamIndex = (currentCamIndex + 1) % videoDevices.length;
  }

  const isCloseup = currentCamIndex === 1;
  const label = isCloseup ? 'Camera 2: Cận Cảnh Tổn Thương / Họng / Da' : 'Camera 1: Toàn Cảnh Phòng Khám';

  // Update UI Labels safely
  const camLabel = document.getElementById('cam-label');
  if (camLabel) camLabel.textContent = isCloseup ? 'Cận cảnh' : 'Góc rộng';

  const pipLabel = document.getElementById('pip-label');
  if (pipLabel) pipLabel.textContent = isCloseup ? 'Cam Cận Cảnh' : 'Cam Toàn Cảnh';

  const camStatus = document.getElementById('camera-status-text');
  if (camStatus) camStatus.textContent = `Camera: ${isCloseup ? 'Cận Cảnh Soi Tổn Thương' : 'Góc Rộng Phòng Khám'}`;
  
  const badge = document.getElementById('active-cam-mode-badge');
  if (badge) {
    badge.innerHTML = `<i class="fa-solid fa-video"></i> ${label}`;
    badge.className = isCloseup ? 'bg-amber-950 text-amber-400 border border-amber-800 px-2.5 py-0.5 rounded-full font-medium text-[11px]' : 'bg-emerald-950 text-emerald-400 border border-emerald-800 px-2.5 py-0.5 rounded-full font-medium text-[11px]';
  }

  // Play audio tone trigger
  playBeepTone(600, 100);

  // Re-acquire camera stream if multiple physical devices exist
  if (videoDevices[currentCamIndex]?.deviceId) {
    await initLocalCamera(videoDevices[currentCamIndex].deviceId);
  }

  // Báo cho tuyến trên biết điểm trạm vừa đổi góc quay để bác sĩ đọc đúng hình.
  sendSignal('chat', {
    sender: 'Điểm trạm',
    text: `Đã chuyển camera: ${label}`
  });

  appendChatMessage('Hệ thống', `Chuyển sang: ${label}`);
}

// Toggle Microphone
function toggleMic() {
  if (!callActive || !localStream) {
    appendChatMessage('Hệ thống', 'Micro chỉ hoạt động trong cuộc gọi - bấm "Bắt đầu cuộc gọi" trước.');
    return;
  }
  const audioTrack = localStream.getAudioTracks()[0];
  if (audioTrack) {
    isMicMuted = !isMicMuted;
    audioTrack.enabled = !isMicMuted;
    // Ngắt luôn ở đầu ra của chuỗi lọc: track thô tắt rồi nhưng đuôi vang còn
    // đọng trong bộ nén/bộ lọc vẫn kịp thoát ra ngoài thêm một nhịp nữa.
    try { CallAudio.setMuted(isMicMuted); } catch (e) {}

    const micBtn = document.getElementById('btn-toggle-mic') || document.getElementById('mic-btn');
    const micIcon = document.getElementById('icon-mic') || micBtn?.querySelector('i');

    if (micBtn) {
      if (isMicMuted) {
        micBtn.className = 'w-10 h-10 rounded-xl bg-red-900 hover:bg-red-800 text-white flex items-center justify-center text-sm transition shadow border border-red-700';
        if (micIcon) micIcon.className = 'fa-solid fa-microphone-slash text-red-300 text-sm';
      } else {
        micBtn.className = 'w-10 h-10 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-400 flex items-center justify-center text-sm transition shadow border border-slate-700';
        if (micIcon) micIcon.className = 'fa-solid fa-microphone text-emerald-400 text-sm';
      }
    }
  }
}

// Toggle Video Stream
function toggleVideo() {
  if (!callActive || !localStream) {
    appendChatMessage('Hệ thống', 'Camera chỉ hoạt động trong cuộc gọi - bấm "Bắt đầu cuộc gọi" trước.');
    return;
  }
  const videoTrack = localStream.getVideoTracks()[0];
  if (videoTrack) {
    isVideoMuted = !isVideoMuted;
    videoTrack.enabled = !isVideoMuted;

    const videoBtn = document.getElementById('btn-toggle-video') || document.getElementById('video-btn');
    const videoIcon = document.getElementById('icon-video') || videoBtn?.querySelector('i');

    if (videoBtn) {
      if (isVideoMuted) {
        videoBtn.className = 'w-10 h-10 rounded-xl bg-red-900 hover:bg-red-800 text-white flex items-center justify-center text-sm transition shadow border border-red-700';
        if (videoIcon) videoIcon.className = 'fa-solid fa-video-slash text-red-300 text-sm';
      } else {
        videoBtn.className = 'w-10 h-10 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-400 flex items-center justify-center text-sm transition shadow border border-slate-700';
        if (videoIcon) videoIcon.className = 'fa-solid fa-video text-blue-400 text-sm';
      }
    }
  }
}

// 4. Speech-to-Text (SpeechRecognition) Engine
let notesSyncTimer = null;

/** Đồng bộ ghi chép lâm sàng lên phòng khám (gộp nhịp để không spam khi đang đọc chính tả). */
function scheduleNotesSync() {
  if (notesSyncTimer) clearTimeout(notesSyncTimer);
  notesSyncTimer = setTimeout(() => {
    const notesInput = document.getElementById('clinical-notes');
    if (!notesInput || !roomId || !peerId) return;
    signalPost({ action: 'notes', notes: notesInput.value })
      .catch(err => console.warn('Không đồng bộ được ghi chép:', err.message));
    saveClinicalNotesToCallLog(notesInput.value);
  }, 1200);
}

/**
 * Diễn biến lâm sàng chỉ lưu vào lịch sử cuộc gọi (để trích xuất kiểm tra),
 * không in lên đơn thuốc. Ghi theo mã phòng vào lượt gọi mới nhất; chưa có
 * lượt gọi nào (CMS chưa tiếp nhận) thì bỏ qua, lần lưu sau sẽ ghi lại.
 */
async function saveClinicalNotesToCallLog(text) {
  const notes = String(text || '').trim();
  if (!notes || !roomId) return false;
  try {
    // Gọi fetch trực tiếp, không qua stationApiFetch: lượt ghi phụ này bị từ chối
    // (403) thì không được đăng xuất cán bộ giữa ca khám.
    const token = (typeof window.getStationToken === 'function') ? window.getStationToken() : '';
    const res = await fetch('/api/call-logs', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
      body: JSON.stringify({ action: 'clinical', roomId, clinicalNotes: notes })
    });
    return res.ok;
  } catch (err) {
    console.warn('Không lưu được diễn biến lâm sàng vào lịch sử cuộc gọi:', err.message);
    return false;
  }
}

/* ---------------------------------------------------------------------------
   NHẬT KÝ CUỘC GỌI CỦA ĐIỂM TRẠM

   Trước 08/12/2026 chỉ CMS ghi lịch sử cuộc gọi, nên lượt khám do cán bộ điểm
   trạm tiếp nhận không có dòng nào (và đơn thuốc kê ở trạm không được lưu).
   Nay trạm tự mở một bản ghi khi bấm "Tiếp nhận", cập nhật mỗi khi chẩn đoán,
   đơn thuốc, lời dặn đổi, và chốt khi kết thúc cuộc gọi.
   --------------------------------------------------------------------------- */
let stationLog = null;          // { id, roomId, startedAt, callDate, callTime }
const stationChatLog = [];
let stationLogTimer = null;

function stationLogBegin() {
  if (IS_DOCTOR_MODULE || !roomId) return;
  if (stationLog && stationLog.roomId === roomId) return; // quay lại đúng phòng cũ
  const now = new Date();
  stationLog = {
    id: 'ST-' + now.getTime().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
    roomId,
    startedAt: now.getTime(),
    callDate: now.toLocaleDateString('vi-VN'),
    callTime: now.toLocaleTimeString('vi-VN')
  };
  stationChatLog.length = 0;
  stationLogSave('start');
}

function stationSignerName() {
  const sel = document.getElementById('station-prescription-signer');
  if (!sel || !sel.value) return '';
  const opt = sel.options[sel.selectedIndex];
  return opt ? String(opt.textContent || '').trim() : '';
}

function stationLogPayload(action, override) {
  const val = (id) => document.getElementById(id)?.value?.trim() || '';
  const o = override || {};
  return {
    action,
    id: stationLog.id,
    roomId: stationLog.roomId,
    patientName: o.patientName || val('patient-name'),
    patientId: o.patientId || patientIdCard || '',
    stationCode: stationCode || '',
    stationName: stationName(stationCode) || '',
    callDate: stationLog.callDate,
    callTime: stationLog.callTime,
    startedAt: stationLog.startedAt,
    endedAt: action === 'finish' ? Date.now() : null,
    diagnosis: o.diagnosis || val('station-dx-diagnosis'),
    treatmentPlan: o.treatmentPlan || '',
    prescription: o.prescription || val('station-dx-drugs'),
    doctorAdvice: o.doctorAdvice || val('station-doctor-advice'),
    signerName: o.signerName || stationSignerName(),
    clinicalNotes: val('clinical-notes'),
    vitals: currentVitals || {},
    chatTranscript: stationChatLog.slice(-500)
  };
}

/** Ghi nhật ký; lỗi chỉ ghi ra console, không bao giờ làm gián đoạn cuộc gọi. */
async function stationLogSave(action, override) {
  if (!stationLog) return false;
  if (stationLogTimer) { clearTimeout(stationLogTimer); stationLogTimer = null; }
  try {
    const token = (typeof window.getStationToken === 'function') ? window.getStationToken() : '';
    const res = await fetch('/api/call-logs', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
      body: JSON.stringify(stationLogPayload(action, override)),
      keepalive: action === 'finish'
    });
    return res.ok;
  } catch (err) {
    console.warn('Không ghi được lịch sử cuộc gọi của điểm trạm:', err && err.message);
    return false;
  }
}

/** Gộp nhịp cập nhật khi cán bộ đang gõ đơn. */
function stationLogSoon() {
  if (!stationLog) return;
  if (stationLogTimer) clearTimeout(stationLogTimer);
  stationLogTimer = setTimeout(() => stationLogSave('update'), 1500);
}

function stationLogFinish() {
  if (!stationLog) return;
  stationLogSave('finish');
  stationLog = null;
}

/** Đơn đã chốt trong cửa sổ in A5 (mở từ bảng điểm trạm) ghi vào nhật ký. */
window.stationReportToCallLog = function(rx) {
  const r = rx || {};
  if (stationLog) {
    return stationLogSave('update', {
      diagnosis: r.diagnosis, prescription: r.prescription, doctorAdvice: r.advice,
      treatmentPlan: r.treatmentPlan, signerName: r.signerName, patientId: r.patientId, patientName: r.patientName
    });
  }
  if (!roomId) return Promise.resolve(false);
  const token = (typeof window.getStationToken === 'function') ? window.getStationToken() : '';
  return fetch('/api/call-logs', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
    body: JSON.stringify({
      action: 'rx', roomId, diagnosis: r.diagnosis, prescription: r.prescription, doctorAdvice: r.advice,
      treatmentPlan: r.treatmentPlan, signerName: r.signerName, patientId: r.patientId, patientName: r.patientName
    })
  }).then(res => res.ok).catch(() => false);
};

/** Đơn thuốc dạng dễ đọc cho người bệnh: "1. Tên - SL: ..." rồi cách dùng. */
function stationDrugsForPatient(text) {
  const raw = String(text || '').trim();
  if (!raw) return '';
  const R = window.RxEditor;
  if (!R || typeof R.parseText !== 'function') return raw;
  const items = typeof R.forPrint === 'function' ? R.forPrint(R.parseText(raw)) : R.parseText(raw);
  if (!items.length) return raw;
  return items.map((it, i) => {
    const head = `${i + 1}. ${it.name}${it.qty ? ' - SL: ' + it.qty : ''}`;
    return it.dose ? `${head}\n   ${it.dose}` : head;
  }).join('\n');
}

function stationDx() {
  const val = (id) => document.getElementById(id)?.value?.trim() || '';
  const signerId = document.getElementById('station-prescription-signer')?.value || '';
  return {
    diagnosis: val('station-dx-diagnosis'),
    drugs: val('station-dx-drugs'),
    advice: val('station-doctor-advice'),
    signerId
  };
}

/**
 * Ô chẩn đoán / đơn thuốc / lời dặn của bảng điểm trạm vừa đổi: báo bác sĩ
 * tuyến trên (nếu có trong phòng) và cập nhật nhật ký cuộc gọi.
 */
window.stationPrescriptionChanged = function() {
  if (IS_DOCTOR_MODULE) return;
  const dx = stationDx();
  if (callActive && peerId) {
    sendSignal('doctor_dx', {
      diagnosis: dx.diagnosis,
      plan: 'Khám và tư vấn trực tiếp từ điểm trạm',
      drugs: dx.drugs,
      advice: dx.advice,
      signerId: dx.signerId
    });
  }
  stationLogSoon();
};

/** Nút "Gửi đơn cho người bệnh": đơn hiện ngay ở khung "Kết luận" bên người dân. */
function stationSendPrescriptionToPatient() {
  const dx = stationDx();
  if (!callActive || !peerId) {
    showAlertBanner('Chưa có cuộc gọi đang diễn ra để gửi đơn cho người bệnh.', 'WARNING');
    return;
  }
  if (!dx.diagnosis && !dx.drugs && !dx.advice) {
    showAlertBanner('Chưa có chẩn đoán, thuốc hay lời dặn để gửi.', 'WARNING');
    return;
  }
  const drugs = stationDrugsForPatient(dx.drugs);
  // notes để trống: bản tin này chỉ mang kết luận, không ghi đè ghi chép lâm sàng của đầu bên kia.
  sendSignal('notes', {
    notes: '',
    dx: { diagnosis: dx.diagnosis, plan: 'Khám và tư vấn trực tiếp từ điểm trạm', drugs },
    signerId: dx.signerId
  });
  if (dx.advice) sendSignal('advice', { advice: dx.advice });
  window.stationPrescriptionChanged();
  stationLogSave('update');
  appendChatMessage('Hệ thống', 'Đã gửi chẩn đoán, đơn thuốc và lời dặn sang màn hình của người bệnh.');
}

/** Nút "Kết thúc & lưu đơn": chốt nhật ký, báo hoàn thành lượt khám rồi rời cuộc gọi. */
async function stationFinishAndArchive() {
  if (!callActive) {
    showAlertBanner('Không có cuộc gọi nào đang diễn ra.', 'WARNING');
    return;
  }
  if (!window.confirm('Kết thúc cuộc gọi với người bệnh và lưu đơn vào lịch sử cuộc gọi?')) return;
  if (stationLog) await stationLogSave('finish');
  stationLog = null;
  if (peerId) {
    try { await signalPost({ action: 'complete' }); } catch (err) {
      console.warn('Không cập nhật được trạng thái phòng khám:', err && err.message);
    }
  }
  endTeleconsultation();
  appendChatMessage('Hệ thống', 'Đã kết thúc lượt khám và lưu đơn vào lịch sử cuộc gọi.');
}

/** Ô "Diễn biến lâm sàng" trong cửa sổ Đơn thuốc A5: lưu hồ sơ, không in. */
window.saveReportClinicalNotes = function(text) {
  if (window.__rptOpenedBy === 'cms' && typeof window.cmsSaveClinicalNotes === 'function') {
    return window.cmsSaveClinicalNotes(text);
  }
  return saveClinicalNotesToCallLog(text);
};

function initSpeechRecognition() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

  if (SpeechRecognition) {
    speechRecognition = new SpeechRecognition();
    speechRecognition.lang = 'vi-VN';
    speechRecognition.continuous = true;
    speechRecognition.interimResults = true;

    speechRecognition.onresult = (event) => {
      let transcript = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }

      const notesInput = document.getElementById('clinical-notes');
      if (notesInput) {
        notesInput.value = (notesInput.value + ' ' + transcript).trim();

        // Đẩy nội dung vừa đọc sang màn hình tuyến trên
        scheduleNotesSync();
      }
    };

    speechRecognition.onerror = (err) => {
      console.warn('SpeechRecognition error:', err.error);
      stopSpeechToText();
    };

    speechRecognition.onend = () => {
      if (isListeningSTT) {
        speechRecognition.start(); // Keep listening continuously
      }
    };
  } else {
    console.warn('SpeechRecognition API not natively supported in this browser.');
  }
}

function toggleSpeechToText() {
  if (!speechRecognition) {
    alert('Trình duyệt hiện tại chưa hỗ trợ API Speech-to-Text trực tiếp. Vui lòng sử dụng Chrome / Edge.');
    return;
  }

  if (isListeningSTT) {
    stopSpeechToText();
  } else {
    // Chuyển lời nói thành văn bản cũng là một đường mở micro, nên áp cùng một
    // quy tắc: chỉ thu âm khi cán bộ trực đã vào cuộc gọi khám từ xa.
    if (!callActive) {
      appendChatMessage('Hệ thống', 'Chức năng thu âm chỉ bật trong cuộc gọi - bấm "Bắt đầu cuộc gọi" trước.');
      return;
    }
    startSpeechToText();
  }
}

function startSpeechToText() {
  isListeningSTT = true;
  speechRecognition.start();

  const sttText = document.getElementById('stt-btn-text');
  if (sttText) sttText.textContent = 'Đang thu âm...';

  const sttBtn = document.getElementById('stt-btn');
  if (sttBtn) sttBtn.className = 'bg-red-900/90 hover:bg-red-800 text-red-200 border border-red-600 text-[10px] px-2 py-1 rounded flex items-center gap-1 transition animate-pulse';

  const sttStatus = document.getElementById('stt-status');
  if (sttStatus) sttStatus.classList.remove('hidden');

  playBeepTone(800, 150);
}

function stopSpeechToText() {
  isListeningSTT = false;
  if (speechRecognition) speechRecognition.stop();

  const sttText = document.getElementById('stt-btn-text');
  if (sttText) sttText.textContent = 'Giọng nói (STT)';

  const sttBtn = document.getElementById('stt-btn');
  if (sttBtn) sttBtn.className = 'bg-slate-700 hover:bg-slate-600 text-emerald-400 border border-emerald-500/40 text-[10px] px-2 py-1 rounded flex items-center gap-1 transition';

  const sttStatus = document.getElementById('stt-status');
  if (sttStatus) sttStatus.classList.add('hidden');
}

// 5. Patient Vitals Submission & Real-time Sync
async function sendVitalsToDoctor() {
  const patientName = document.getElementById('patient-name')?.value || 'Bệnh nhân';
  const patientAge = document.getElementById('patient-age')?.value || '45';
  const patientGender = document.getElementById('patient-gender')?.value || 'Nam';

  const bpSys = document.getElementById('vitals-bp-sys')?.value || 120;
  const bpDia = document.getElementById('vitals-bp-dia')?.value || 80;
  const heartRate = document.getElementById('vitals-hr')?.value || 75;
  const spo2 = document.getElementById('vitals-spo2')?.value || 98;
  const temperature = document.getElementById('vitals-temp')?.value || 36.8;
  const weight = document.getElementById('vitals-weight')?.value || 60;
  const symptoms = document.getElementById('patient-symptoms')?.value || '';

  currentVitals = { bpSys, bpDia, heartRate, spo2, temperature, weight };

  // Update UI local cards
  updateVitalsCards(currentVitals);

  // Bật biểu ngữ cảnh báo ngay tại trạm, không phải chờ máy chủ trả lời.
  const localEval = evaluateVitalsLocally(currentVitals);
  if (localEval.alerts.length) {
    showAlertBanner(localEval.alerts.map(a => a.msg).join(' '), localEval.status);
  } else {
    closeAlertBanner();
  }

  playBeepTone(1000, 150);

  try {
    const response = await stationApiFetch('/api/vitals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roomId,
        peerId,
        stationCode,
        operatorName,
        patientName,
        patientAge,
        patientGender,
        bpSys,
        bpDia,
        heartRate,
        spo2,
        temperature,
        weight,
        symptoms,
        patientId: patientIdCard
      })
    });

    const result = await response.json();
    if (result.success) {
      appendChatMessage('Sinh hiệu', `Đã đồng bộ chỉ số: HA ${bpSys}/${bpDia} mmHg, SpO2 ${spo2}%, Tim ${heartRate} bpm.`);

      // Sinh hiệu và định danh bệnh nhân luôn đi cùng nhau lên màn hình tuyến trên.
      if (patientIdCard && callActive && peerId) {
        sendSignal('patient-info', { patientId: patientIdCard, patientName });
      }

      // Ưu tiên kết quả đánh giá của máy chủ nếu có.
      const evaluation = result.data?.evaluation;
      if (evaluation?.alerts?.length) {
        showAlertBanner(evaluation.alerts.map(a => a.msg).join(' '), evaluation.status);
      }

      // Automatically trigger AI Co-pilot analysis on new vitals submit
      requestAIConsultation();

      /* Sinh hiệu ở mức cấp cứu là lúc AI điều phối phải lên tiếng với CẢ HAI
         bác sĩ ngay, kèm lời trấn an cho bệnh nhân. Chỉ chạy ở mức CRITICAL:
         mỗi lượt là một lượt gọi mô hình có tính phí, không bắn theo mọi lần đo. */
      const serverStatus = evaluation?.status || localEval.status;
      if (serverStatus === 'CRITICAL') runCoordinator('intake');
    }
  } catch (err) {
    console.error('Error submitting vitals:', err);
    appendChatMessage('Hệ thống', 'Không gửi được sinh hiệu lên máy chủ, chỉ số vẫn được lưu tại màn hình trạm.');
  }
}

/**
 * Đánh giá sinh hiệu ngay tại trình duyệt, dùng đúng ngưỡng của /api/vitals.
 * Nhờ vậy biểu ngữ cảnh báo vẫn bật kịp khi đường truyền tới máy chủ bị chậm.
 */
function evaluateVitalsLocally(v) {
  const alerts = [];
  let status = 'NORMAL';

  const num = (x) => Number(String(x).replace(',', '.'));
  const critical = (msg) => { alerts.push({ level: 'CRITICAL', msg }); status = 'CRITICAL'; };
  const warn = (msg) => { alerts.push({ level: 'WARNING', msg }); if (status !== 'CRITICAL') status = 'WARNING'; };

  const spo2 = num(v.spo2);
  const sys = num(v.bpSys);
  const dia = num(v.bpDia);
  const hr = num(v.heartRate);
  const temp = num(v.temperature);

  if (Number.isFinite(spo2)) {
    if (spo2 < 92) critical(`CẢNH BÁO CẤP CỨU: SpO2 giảm nguy hiểm (${spo2}% < 92%). Cần thở Oxy hỗ trợ ngay!`);
    else if (spo2 < 95) warn(`SpO2 thấp (${spo2}%). Theo dõi sát đường hô hấp.`);
  }
  if (Number.isFinite(sys) && Number.isFinite(dia)) {
    if (sys >= 160 || dia >= 100) critical(`CẢNH BÁO CẤP CỨU: Cơn tăng huyết áp (${sys}/${dia} mmHg). Nguy cơ biến cố tim mạch/đột quỵ!`);
    else if (sys >= 140 || sys < 90 || dia >= 90 || dia < 60) warn(`Huyết áp bất thường: ${sys}/${dia} mmHg.`);
  }
  if (Number.isFinite(hr)) {
    if (hr >= 130 || hr <= 45) critical(`CẢNH BÁO CẤP CỨU: Nhịp tim ${hr} bpm ngoài ngưỡng an toàn.`);
    else if (hr > 100 || hr < 55) warn(`Nhịp tim bất thường: ${hr} bpm.`);
  }
  if (Number.isFinite(temp)) {
    if (temp >= 39.5 || temp <= 35) critical(`CẢNH BÁO CẤP CỨU: Nhiệt độ ${temp}°C. Nguy cơ sốt cao/hạ nhiệt độ.`);
    else if (temp >= 38.5) warn(`Sốt cao: ${temp}°C.`);
  }

  return { status, alerts };
}

/** Đổi màu thẻ sinh hiệu theo mức nguy hiểm: bình thường / cảnh báo / cấp cứu. */
function paintVitalCard(cardId, level) {
  const card = document.getElementById(cardId);
  if (!card) return;
  if (level === 'CRITICAL') {
    card.className = 'bg-red-950/90 p-2.5 rounded-xl border-2 border-red-600 text-center animate-pulse';
  } else if (level === 'WARNING') {
    card.className = 'bg-amber-950/90 p-2.5 rounded-xl border-2 border-amber-600 text-center';
  } else {
    card.className = 'bg-slate-900 p-2.5 rounded-xl border border-slate-800 text-center';
  }
}

function levelFor(value, warnFn, criticalFn) {
  const n = Number(String(value).replace(',', '.'));
  if (!Number.isFinite(n)) return 'NORMAL';
  if (criticalFn(n)) return 'CRITICAL';
  if (warnFn(n)) return 'WARNING';
  return 'NORMAL';
}

function updateVitalsCards(v) {
  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };

  // Thẻ sinh hiệu ở cột nhập liệu
  setText('display-bp', `${v.bpSys}/${v.bpDia}`);
  setText('display-hr', `${v.heartRate} bpm`);
  setText('display-spo2', `${v.spo2}%`);
  setText('display-temp', `${v.temperature}°C`);

  // Thẻ HUD chồng trên khung hình khám
  setText('hud-bp', `${v.bpSys}/${v.bpDia}`);
  setText('hud-hr', v.heartRate);
  setText('hud-spo2', `${v.spo2}%`);
  setText('hud-temp', `${v.temperature}°C`);

  const pName = document.getElementById('patient-name')?.value || 'Bệnh nhân';
  const pAge = document.getElementById('patient-age')?.value || '';
  const pGender = document.getElementById('patient-gender')?.value || '';
  const detail = [pAge ? `${pAge}T` : '', pGender].filter(Boolean).join(' · ');
  setText('hud-patient-name', detail ? `${pName} (${detail})` : pName);

  // Tô màu cảnh báo cho từng thẻ chỉ số
  paintVitalCard('card-spo2', levelFor(v.spo2, n => n < 95, n => n < 92));
  paintVitalCard('card-hr', levelFor(v.heartRate, n => n > 100 || n < 55, n => n >= 130 || n <= 45));
  paintVitalCard('card-temp', levelFor(v.temperature, n => n >= 38.5, n => n >= 39.5 || n <= 35));

  const sys = Number(v.bpSys);
  const dia = Number(v.bpDia);
  let bpLevel = 'NORMAL';
  if (sys >= 160 || dia >= 100) bpLevel = 'CRITICAL';
  else if (sys >= 140 || sys < 90 || dia >= 90 || dia < 60) bpLevel = 'WARNING';
  paintVitalCard('card-bp', bpLevel);
}

/**
 * Nhận sinh hiệu từ đầu bên kia. Bản tin dùng đúng định dạng của màn hình
 * Y sĩ/ Bác sĩ: { bp: "135/85", hr, spo2, temp, weight, at }.
 */
function updateVitalsUIFromRemote(v) {
  if (!v) return;

  const [bpSys, bpDia] = String(v.bp || '').split('/');
  const merged = {
    bpSys: bpSys || currentVitals.bpSys,
    bpDia: bpDia || currentVitals.bpDia,
    heartRate: v.hr || currentVitals.heartRate,
    spo2: v.spo2 || currentVitals.spo2,
    temperature: v.temp || currentVitals.temperature,
    weight: v.weight || currentVitals.weight
  };

  currentVitals = merged;

  const setValue = (id, value) => {
    const el = document.getElementById(id);
    if (el && value !== undefined && value !== null && value !== '') el.value = value;
  };

  setValue('vitals-bp-sys', merged.bpSys);
  setValue('vitals-bp-dia', merged.bpDia);
  setValue('vitals-hr', merged.heartRate);
  setValue('vitals-spo2', merged.spo2);
  setValue('vitals-temp', merged.temperature);
  setValue('vitals-weight', merged.weight);

  updateVitalsCards(merged);
}

// 6. Clinical AI Co-Pilot Assistant Integration
async function requestAIConsultation() {
  const patientName = document.getElementById('patient-name')?.value || 'Bệnh nhân';
  const patientAge = document.getElementById('patient-age')?.value || '45';
  const patientGender = document.getElementById('patient-gender')?.value || 'Nam';

  const notes = document.getElementById('clinical-notes')?.value || '';
  const symptoms = document.getElementById('patient-symptoms')?.value || '';

  try {
    const response = await fetch('/api/clinical-ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vitals: currentVitals,
        symptoms,
        notes,
        patientName,
        patientAge,
        patientGender
      })
    });

    const result = await response.json().catch(() => null);
    if (result && result.success && result.data) {
      currentAIAnalysis = result.data;
      renderAIResults(result.data);
      appendChatMessage('Hệ thống', 'AI Co-Pilot đã cập nhật gợi ý chẩn đoán và cảnh báo.');
    } else {
      showAlertBanner((result && (result.error || result.message)) || 'AI Co-Pilot chưa trả kết quả, vui lòng thử lại.', 'WARNING');
    }
  } catch (err) {
    console.error('AI Co-pilot fetch error:', err);
    showAlertBanner('Không kết nối được AI Co-Pilot. Buổi khám vẫn tiếp tục bình thường.', 'WARNING');
  }
}

function renderAIResults(data) {
  // Red Flag Alerts
  const redFlagsContainer = document.getElementById('ai-red-flags');
  if (redFlagsContainer) {
    if (data.redFlags && data.redFlags.length > 0) {
      redFlagsContainer.innerHTML = data.redFlags.map(f => `<div>${f}</div>`).join('');
      redFlagsContainer.classList.remove('hidden');
    } else {
      redFlagsContainer.classList.add('hidden');
    }
  }

  // Diagnostic List
  const diagList = document.getElementById('ai-diagnosis-list');
  if (diagList && data.diagnosisList) {
    diagList.innerHTML = data.diagnosisList.map(d => `<li>${d}</li>`).join('');
  }

  // Paraclinicals List
  const paraList = document.getElementById('ai-paraclinicals-list');
  if (paraList && data.paraclinicals) {
    paraList.innerHTML = data.paraclinicals.map(p => `<li>${p}</li>`).join('');
  }

  // Prescriptions List
  const rxList = document.getElementById('ai-prescription-list');
  if (rxList && data.prescriptions) {
    rxList.innerHTML = data.prescriptions.map(rx => `
      <div class="bg-slate-800/80 p-1.5 rounded border border-slate-700/60">
        <div class="font-semibold text-emerald-300">${rx.name}</div>
        <div class="text-[10px] text-slate-300">${rx.dosage} (${rx.note || ''})</div>
      </div>
    `).join('');
  }

  const confidenceEl = document.getElementById('ai-confidence');
  if (confidenceEl) confidenceEl.textContent = `Độ tin cậy AI: ${data.aiConfidence || '94%'}`;
}

// 6B. AI Điều phối Khám đa bên (Multi-Party AI Medical Coordinator)
/*
 * Một buổi khám từ xa ở đây luôn có ba bên ngồi ba nơi: bệnh nhân, cán bộ y tế
 * điểm trạm và bác sĩ chuyên khoa tuyến trên. Trợ lý AI Co-Pilot ở mục 6 chỉ
 * phục vụ cán bộ trạm; phần này lo việc còn lại - dựng nội dung ĐÃ GẮN NHÃN
 * người nhận rồi phát đúng chỗ:
 *
 *   [Chung]        - thông báo cả ba bên cùng theo dõi.
 *   [Gửi Bệnh nhân] - lời mộc mạc, không thuật ngữ, đẩy luôn vào khung hội thoại
 *                     để bệnh nhân ngồi cạnh cán bộ trạm đọc/nghe được.
 *   [Gửi Bác sĩ...] - SBAR/SOAP cho hai bác sĩ, KHÔNG đẩy vào khung hội thoại
 *                     chung mà chỉ hiện trong bảng điều phối của hai đầu.
 *
 * Bốn giai đoạn khớp với /api/ai-coordinator: intake -> handoff -> explain ->
 * wrapup. Mỗi kết quả được phát sang đầu bên kia bằng bản tin signaling
 * "coordinator" nên hai màn hình luôn nhìn thấy cùng một nội dung điều phối.
 */

/** Giai đoạn đang chạy của phiên điều phối (1..4). */
let coordinatorPhase = 1;
let coordinatorBusy = false;
/** Kết quả gần nhất - nút "Chèn dự thảo vào đơn" đọc lại từ đây. */
let lastCoordinatorData = null;
/** Chống bắn trùng bản tóm tắt bàn giao khi tuyến trên vào/ra phòng liên tục. */
let handoffSentForPeer = null;

const COORDINATOR_AUDIENCE = {
  all: { label: 'CHUNG', cls: 'border-sky-500/60 bg-sky-950/40 text-sky-200' },
  patient: { label: 'GỬI BỆNH NHÂN', cls: 'border-emerald-500/60 bg-emerald-950/40 text-emerald-200' },
  clinician: { label: 'GỬI BÁC SĨ', cls: 'border-indigo-500/60 bg-indigo-950/40 text-indigo-200' }
};

/** Gom toàn bộ bối cảnh buổi khám đang mở để gửi lên máy chủ. */
function coordinatorContext() {
  const val = (id) => document.getElementById(id)?.value?.trim() || '';
  return {
    patient: {
      name: val('patient-name') || 'Bệnh nhân',
      age: val('patient-age'),
      gender: val('patient-gender')
    },
    vitals: currentVitals,
    symptoms: val('patient-symptoms'),
    notes: val('clinical-notes'),
    history: val('patient-history'),
    conclusion: {
      diagnosis: val('station-dx-diagnosis'),
      drugs: val('station-dx-drugs'),
      advice: val('station-doctor-advice')
    },
    doctorName: remotePeerName || '',
    stationLabel: `${stationCode} - ${stationName(stationCode)}`
  };
}

/** Cập nhật thẻ giai đoạn trên đầu bảng điều phối. */
function renderCoordinatorPhase(phase, label) {
  coordinatorPhase = phase || coordinatorPhase;
  const badge = document.getElementById('coordinator-phase');
  if (badge) badge.textContent = `GĐ ${coordinatorPhase}/4`;
  const labelEl = document.getElementById('coordinator-phase-label');
  if (labelEl && label) labelEl.textContent = label;
}

/** Một thẻ thông điệp trong dòng chảy điều phối. Nội dung luôn đi qua textContent. */
function appendCoordinatorEntry(entry) {
  const stream = document.getElementById('coordinator-stream');
  if (!stream) return;

  const empty = document.getElementById('coordinator-empty');
  if (empty) empty.remove();

  const meta = COORDINATOR_AUDIENCE[entry.audience] || COORDINATOR_AUDIENCE.all;
  const card = document.createElement('div');
  card.className = `border rounded-xl px-2.5 py-2 space-y-1 ${meta.cls}`;

  const head = document.createElement('div');
  head.className = 'flex items-center justify-between gap-2';

  const tag = document.createElement('span');
  tag.className = 'text-[9px] font-black tracking-wider';
  tag.textContent = entry.label || `[${meta.label}]`;
  head.appendChild(tag);

  const time = document.createElement('span');
  time.className = 'text-[9px] opacity-70 font-mono shrink-0';
  time.textContent = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  head.appendChild(time);

  const body = document.createElement('p');
  body.className = 'text-[11px] leading-relaxed whitespace-pre-line text-slate-100';
  body.textContent = entry.text || '';

  card.appendChild(head);
  card.appendChild(body);
  stream.appendChild(card);
  stream.scrollTop = stream.scrollHeight;
}

/** Bảng SBAR bàn giao cho tuyến trên (kèm số từ để thấy rõ trần 150 từ). */
function renderCoordinatorSbar(sbar, wordCount) {
  const box = document.getElementById('coordinator-sbar');
  if (!box) return;
  if (!sbar) {
    box.classList.add('hidden');
    return;
  }
  const rows = [
    ['S - Tình huống', sbar.situation],
    ['B - Bối cảnh', sbar.background],
    ['A - Nhận định', sbar.assessment],
    ['R - Đề xuất', sbar.recommendation]
  ];
  box.innerHTML = '';
  const title = document.createElement('div');
  title.className = 'text-[9px] font-black tracking-wider text-indigo-300 flex justify-between';
  const titleText = document.createElement('span');
  titleText.textContent = 'TÓM TẮT SBAR CHO TUYẾN TRÊN';
  const counter = document.createElement('span');
  counter.className = 'font-mono opacity-80';
  counter.textContent = `${wordCount || 0}/150 từ`;
  title.appendChild(titleText);
  title.appendChild(counter);
  box.appendChild(title);

  for (const [label, value] of rows) {
    const row = document.createElement('p');
    row.className = 'text-[11px] leading-relaxed text-slate-200';
    const strong = document.createElement('span');
    strong.className = 'font-bold text-indigo-300';
    strong.textContent = `${label}: `;
    row.appendChild(strong);
    row.appendChild(document.createTextNode(value || '--'));
    box.appendChild(row);
  }
  box.classList.remove('hidden');
}

/** Toa thuốc & hướng dẫn DỰ THẢO của giai đoạn 4, chờ hai bác sĩ duyệt/ký số. */
function renderCoordinatorDraft(draft) {
  const box = document.getElementById('coordinator-draft');
  if (!box) return;
  if (!draft) {
    box.classList.add('hidden');
    return;
  }
  const lines = [
    ['Chẩn đoán (theo Bác sĩ)', draft.diagnosis],
    ['Thuốc', (draft.prescription || []).map(rx => rx.name).filter(Boolean).join('; ')],
    ['Lời dặn', draft.advice],
    ['Theo dõi/tái khám', draft.followUp]
  ];
  box.innerHTML = '';
  const title = document.createElement('div');
  title.className = 'text-[9px] font-black tracking-wider text-amber-300';
  title.textContent = 'TOA THUỐC & HƯỚNG DẪN (DỰ THẢO - CHỜ BÁC SĨ DUYỆT/KÝ SỐ)';
  box.appendChild(title);
  for (const [label, value] of lines) {
    const row = document.createElement('p');
    row.className = 'text-[11px] leading-relaxed text-slate-200';
    const strong = document.createElement('span');
    strong.className = 'font-bold text-amber-300';
    strong.textContent = `${label}: `;
    row.appendChild(strong);
    row.appendChild(document.createTextNode(value || 'chưa có'));
    box.appendChild(row);
  }
  box.classList.remove('hidden');
}

/**
 * Vẽ toàn bộ kết quả một lượt điều phối.
 *
 * @param {object} data   phần data của /api/ai-coordinator
 * @param {boolean} remote true nếu nội dung do đầu bên kia phát sang
 */
function renderCoordinatorResult(data, remote) {
  if (!data) return;
  lastCoordinatorData = data;
  renderCoordinatorPhase(data.phase, data.stageLabel);

  for (const msg of data.messages || []) {
    appendCoordinatorEntry({
      audience: msg.audience,
      label: remote ? `${msg.label} · từ đầu bên kia` : msg.label,
      text: msg.text
    });
    // Lời dành cho bệnh nhân phải hiện ở khung hội thoại chung: bệnh nhân ngồi
    // cạnh cán bộ trạm và chỉ nhìn được khung đó, không nhìn bảng điều phối.
    if (msg.audience === 'patient' && !remote) {
      appendChatMessage('Trợ lý AI → Bệnh nhân', msg.text);
    }
  }

  renderCoordinatorSbar(data.sbar, data.sbarWordCount);
  renderCoordinatorDraft(data.draft);

  const flagsBox = document.getElementById('coordinator-red-flags');
  if (flagsBox) {
    flagsBox.innerHTML = '';
    if (data.emergency && (data.redFlags || []).length) {
      for (const flag of data.redFlags) {
        const row = document.createElement('div');
        row.textContent = `⚠️ ${flag}`;
        flagsBox.appendChild(row);
      }
      flagsBox.classList.remove('hidden');
      // Cảnh báo cấp cứu phải đập vào mắt cả hai bác sĩ, không nằm im trong bảng.
      showAlertBanner(data.redFlags.join(' '), 'CRITICAL');
      playBeepTone(1200, 220);
    } else {
      flagsBox.classList.add('hidden');
    }
  }

  const note = document.getElementById('coordinator-source');
  if (note) {
    const via = data.source === 'rules' || data.source === 'rules-fallback'
      ? 'bộ luật lâm sàng tại chỗ'
      : `mô hình ${data.model || 'Gemini'}`;
    note.textContent = `${data.disclaimer || ''} (Nguồn: ${via})`;
  }
}

/** Bật/tắt trạng thái đang chạy cho cả cụm nút của bảng điều phối. */
function setCoordinatorBusy(busy) {
  coordinatorBusy = busy;
  const spinner = document.getElementById('coordinator-busy');
  if (spinner) spinner.classList.toggle('hidden', !busy);
  document.querySelectorAll('[data-coordinator-btn]').forEach(btn => {
    btn.disabled = busy;
    btn.classList.toggle('opacity-50', busy);
  });
}

/**
 * Chạy một giai đoạn điều phối và phát kết quả sang đầu bên kia.
 *
 * @param {'intake'|'handoff'|'explain'|'wrapup'} stage
 * @param {object} [extra] trường bổ sung theo giai đoạn (VD { term } cho explain)
 */
async function runCoordinator(stage, extra) {
  if (coordinatorBusy) return null;
  setCoordinatorBusy(true);
  try {
    const payload = Object.assign({ stage }, coordinatorContext(), extra || {});
    const response = await stationApiFetch('/api/ai-coordinator', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const result = await response.json();
    if (!result.success || !result.data) {
      appendCoordinatorEntry({
        audience: 'all',
        label: '[Chung]',
        text: result.message || 'Chưa dựng được nội dung điều phối. Vui lòng thử lại.'
      });
      return null;
    }
    renderCoordinatorResult(result.data, false);
    // Đầu bên kia nhận đúng nội dung này, không phải một bản dựng lại khác.
    if (callActive && peerId) sendSignal('coordinator', result.data);
    return result.data;
  } catch (err) {
    console.error('AI điều phối lỗi:', err);
    appendCoordinatorEntry({
      audience: 'all',
      label: '[Chung]',
      text: 'Không liên hệ được Trợ lý AI điều phối. Buổi khám vẫn tiếp tục bình thường.'
    });
    return null;
  } finally {
    setCoordinatorBusy(false);
  }
}

/** Giai đoạn 3: dịch một thuật ngữ bác sĩ vừa dùng sang lời bệnh nhân hiểu được. */
function explainTermForPatient() {
  const input = document.getElementById('coordinator-term');
  const term = input?.value?.trim();
  if (!term) {
    appendCoordinatorEntry({
      audience: 'all',
      label: '[Chung]',
      text: 'Nhập thuật ngữ bác sĩ vừa dùng để Trợ lý AI giải thích cho bệnh nhân.'
    });
    return;
  }
  if (input) input.value = '';
  runCoordinator('explain', { term });
}

/** Chèn dự thảo của giai đoạn 4 vào các ô đơn thuốc - chỉ điền vào ô còn trống. */
function applyCoordinatorDraft() {
  const draft = lastCoordinatorData?.draft;
  if (!draft) return;
  const fill = (id, value) => {
    const el = document.getElementById(id);
    if (el && value && !el.value.trim()) {
      el.value = value;
      return true;
    }
    return false;
  };
  const drugs = (draft.prescription || [])
    .map((rx, idx) => `${idx + 1}. ${rx.name}${rx.dosage ? ' - ' + rx.dosage : ''}`)
    .join('\n');

  const filled = [
    fill('station-dx-diagnosis', draft.diagnosis),
    fill('station-dx-drugs', drugs),
    fill('station-doctor-advice', draft.advice)
  ].some(Boolean);

  appendCoordinatorEntry({
    audience: 'all',
    label: '[Chung]',
    text: filled
      ? 'Đã chèn dự thảo vào ô đơn thuốc. Bác sĩ kiểm tra lại rồi ký số trước khi in phiếu.'
      : 'Các ô đơn thuốc đã có nội dung - dự thảo không ghi đè lên phần bác sĩ đã nhập.'
  });
  if (filled && typeof window.syncStationPrescriptionData === 'function') {
    window.syncStationPrescriptionData();
  }
}

/** Xoá dòng chảy điều phối khi chuyển sang bệnh nhân khác. */
function resetCoordinator() {
  lastCoordinatorData = null;
  handoffSentForPeer = null;
  coordinatorPhase = 1;
  const stream = document.getElementById('coordinator-stream');
  if (stream) stream.innerHTML = '';
  ['coordinator-sbar', 'coordinator-draft', 'coordinator-red-flags'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.innerHTML = '';
      el.classList.add('hidden');
    }
  });
  renderCoordinatorPhase(1, 'Giai đoạn 1 - Tiếp nhận & Chuẩn bị');
}

// 7. Finish Consultation & Export Examination Sheet Report
async function finishAndExportReport() {
  const val = (id) => document.getElementById(id)?.value?.trim() || '';

  const patientName = val('patient-name') || 'Bệnh nhân';
  const patientAge = val('patient-age') || '';
  const patientGender = val('patient-gender') || 'Nam';
  const symptoms = val('patient-symptoms') || 'Chưa ghi nhận';
  const clinicalNotes = val('clinical-notes');

  // Kết luận do cán bộ trạm / bác sĩ tư vấn gõ trực tiếp được ưu tiên hơn gợi ý của AI.
  const manualDiagnosis = val('station-dx-diagnosis');
  const manualDrugs = val('station-dx-drugs');
  const manualAdvice = val('station-doctor-advice');

  const aiDiagnosis = currentAIAnalysis?.diagnosisList?.length
    ? currentAIAnalysis.diagnosisList.join('; ')
    : '';
  const aiPrescription = currentAIAnalysis?.prescriptions?.length
    ? currentAIAnalysis.prescriptions.map((rx, idx) => `${idx + 1}. ${rx.name} - ${rx.dosage}`).join('\n')
    : ''; // không kê sẵn thuốc mẫu: đơn chỉ in thuốc bác sĩ đã kê

  const diagnosisText = manualDiagnosis || aiDiagnosis;
  const prescriptionText = manualDrugs || aiPrescription;
  const treatmentPlan = 'Điều trị nội khoa tại điểm trạm / Theo dõi 48 giờ';

  let reportData = null;
  try {
    const response = await stationApiFetch('/api/examination-report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roomId,
        stationCode,
        operatorName,
        patientName,
        patientAge,
        patientGender,
        vitals: currentVitals,
        patientId: patientIdCard,
        clinicalNotes,
        diagnosis: diagnosisText,
        icd10: currentAIAnalysis?.icd10Codes?.join(', ') || 'J06.9',
        treatmentPlan,
        prescription: prescriptionText,
        doctorNotes: manualAdvice
      })
    });
    const result = await response.json();
    if (result.success) reportData = result.data;
  } catch (err) {
    console.error('Error exporting report:', err);
  }

  // Diễn biến lâm sàng vào lịch sử cuộc gọi (không in trên đơn thuốc).
  if (val('clinical-notes')) saveClinicalNotesToCallLog(val('clinical-notes'));

  // Phiếu khám vẫn phải in được kể cả khi không lưu được lên máy chủ.
  renderReportModal({
    reportData,
    patientName,
    patientIdCard,
    patientAge,
    patientGender,
    symptoms,
    clinicalNotes,
    diagnosisText,
    prescriptionText,
    treatmentPlan,
    advice: manualAdvice
  });

  /* Giai đoạn 4 của phiên điều phối: dựng "Toa thuốc & Hướng dẫn điều trị dự
     thảo" từ ĐÚNG kết luận vừa chốt, kèm lời dặn mộc mạc cho bệnh nhân. Chạy
     song song với cửa sổ phiếu khám - bác sĩ không phải chờ AI mới in được. */
  runCoordinator('wrapup');

  if (!reportData) {
    appendChatMessage('Hệ thống', 'Chưa lưu được phiếu khám lên máy chủ - bản in A5 vẫn sẵn sàng để in.');
  }

  /* In đơn KHÔNG kết thúc lượt khám: trước đây bước này gửi "complete", máy chủ
     phát "call-ended" và cửa sổ gọi của người dân tự đóng giữa chừng. Kết thúc
     lượt khám nay là nút riêng "Kết thúc & lưu đơn". */
  stationLogSave('update');
}

/** Đổ toàn bộ dữ liệu buổi khám vào cửa sổ Phiếu khám & Đơn thuốc khổ A5. */
function renderReportModal(ctx) {
  window.__rptOpenedBy = 'station';
  const setText = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  };
  const setVal = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.value = value;
  };

  const code = ctx.reportData?.reportCode || `PK-${Date.now().toString().slice(-6)}`;
  setText('rpt-code', String(code).startsWith('PK-') ? code : `PK-${code}`);
  setText('rpt-date', `Ngày: ${new Date().toLocaleDateString('vi-VN')}`);
  setText('rpt-station', `${stationCode} - ${stationName(stationCode)}`);

  // Thông tin bệnh nhân & cán bộ (các ô cho phép sửa trực tiếp trước khi in)
  setVal('rpt-edit-patient-name', ctx.patientName);
  // Số thẻ BHYT/CCCD in trên đơn thuốc lấy đúng số người dân đã nhập, chỉ để
  // trống khi thực sự chưa nhận được - không bao giờ in số mẫu sẵn có.
  setVal('rpt-edit-idcard', ctx.patientIdCard || '');
  // Phụ lục I - Thông tư 26/2025/TT-BYT tách riêng tuổi và giới tính, thêm ngày
  // sinh, cân nặng, địa chỉ; phần nào chưa có dữ liệu thì để cán bộ điền tay.
  setVal('rpt-edit-age-gender', ctx.patientAge ? `${ctx.patientAge} tuổi` : '');
  const genderEl = document.getElementById('rpt-edit-gender');
  if (genderEl && ctx.patientGender) genderEl.value = ctx.patientGender;
  if (ctx.patientDob) setVal('rpt-edit-dob', ctx.patientDob);
  if (ctx.patientAddress) setVal('rpt-edit-address', ctx.patientAddress);
  setVal('rpt-edit-operator', operatorName);
  setText('rpt-sig-operator-name', operatorName);

  setVal('rpt-edit-symptoms', ctx.symptoms);
  setVal('rpt-edit-clinical-notes', ctx.clinicalNotes);

  // Sinh hiệu
  const v = currentVitals;
  setText('rpt-val-bp', `${v.bpSys}/${v.bpDia}`);
  setText('rpt-val-hr', `${v.heartRate} bpm`);
  setText('rpt-val-spo2', `${v.spo2}%`);
  setText('rpt-val-temp', `${v.temperature}°C`);
  setText('rpt-val-weight', `${v.weight || 60} kg`);
  const rptWeight = document.getElementById('rpt-edit-weight');
  if (rptWeight && !rptWeight.value.trim()) rptWeight.value = String(v.weight || 60);

  // Chẩn đoán, hướng xử trí, đơn thuốc, lời dặn
  setVal('rpt-edit-diagnosis', ctx.diagnosisText);
  setVal('rpt-edit-treatment', ctx.reportData?.treatmentPlan || ctx.treatmentPlan);
  setVal('rpt-edit-prescription', ctx.prescriptionText);
  if (ctx.advice) setVal('rpt-edit-advice', ctx.advice);

  // Chữ ký số của Bác sĩ kê đơn (do engine liên thông trong trang chính quản lý)
  if (typeof window.renderSignerSelectors === 'function') window.renderSignerSelectors();
  if (typeof window.renderActiveSignerPreview === 'function') window.renderActiveSignerPreview();

  openReportModal();
}

/**
 * window.openModal() ẩn mọi .modal-content trước khi mở cửa sổ mới, nên phiếu
 * khám sẽ che mất Bảng điều khiển trạm. Ghi nhớ trạng thái để khi đóng phiếu
 * thì cán bộ được trả về đúng bảng điều khiển đang khám, không bị đẩy ra trang
 * chủ giữa lúc cuộc gọi vẫn đang diễn ra.
 *
 * Bảng điều khiển đang ở dạng khung nổi (thu nhỏ/ẩn) thì nó không bị phiếu khám
 * che, nên cũng không cần khôi phục - cứ để nguyên trạng thái người dùng chọn.
 */
let stationPanelWasOpen = false;

function stationPanelFloating() {
  const panel = document.getElementById('modal-station-panel');
  return !!(panel && window.TeleWin && window.TeleWin.isFloating(panel));
}

function openReportModal() {
  const panel = document.getElementById('modal-station-panel');
  stationPanelWasOpen = !!panel && !panel.classList.contains('hidden') && !stationPanelFloating();

  if (typeof window.openModal === 'function') {
    window.openModal('report-modal');
    return;
  }
  const overlay = document.getElementById('modal-overlay');
  const rptModal = document.getElementById('report-modal');
  if (overlay) overlay.classList.remove('hidden');
  if (rptModal) {
    if (window.TeleWin) window.TeleWin.hideModals('report-modal');
    rptModal.classList.remove('hidden');
  }
}

function closeReportModal() {
  const rptModal = document.getElementById('report-modal');
  if (rptModal) rptModal.classList.add('hidden');

  const panel = document.getElementById('modal-station-panel');
  if (stationPanelWasOpen && panel) {
    panel.classList.remove('hidden');
    stationPanelWasOpen = false;
    return;
  }

  if (window.TeleWin) {
    window.TeleWin.sync();
    return;
  }
  const overlay = document.getElementById('modal-overlay');
  if (overlay) overlay.classList.add('hidden');
  document.body.style.overflow = 'auto';
}

// 8. Station Login Modal Handlers
//    Rào chắn đăng nhập của Module Bảng điều khiển trạm: thông tin đăng nhập được
//    máy chủ /api/station-auth xác thực trước, chỉ khi máy chủ trả về hợp lệ thì
//    phiên làm việc mới được ghi nhận và thân module mới được mở.
const STATION_AUTH_URL = '/api/station-auth';

function openLoginModal() {
  const overlay = document.getElementById('modal-overlay');
  if (overlay) overlay.classList.remove('hidden');

  const modal = document.getElementById('login-modal');
  if (modal) modal.classList.remove('hidden');

  const pwd = document.getElementById('input-station-password');
  if (pwd) pwd.value = '';
}

function closeLoginModal() {
  document.getElementById('login-modal').classList.add('hidden');
}

/** Hiển thị trạng thái xác thực ngay trong popup đăng nhập. */
function setStationLoginStatus(message, tone) {
  const el = document.getElementById('station-login-status');
  if (!el) return;

  const tones = {
    info: 'text-[11px] font-bold text-slate-400',
    pending: 'text-[11px] font-bold text-blue-400',
    error: 'text-[11px] font-bold text-rose-400',
    success: 'text-[11px] font-bold text-emerald-400'
  };
  el.className = tones[tone] || tones.info;
  el.textContent = message;
}

/**
 * Đăng nhập Bảng điều khiển.
 *
 * KHÔNG có bước chọn điểm trạm: điểm trạm đi kèm tài khoản do CMS Quản trị gán,
 * máy chủ trả về trong result.station và giao diện chỉ việc nhận lấy. Cán bộ
 * không có cách nào trực một điểm trạm khác ngoài điểm được chỉ định.
 */
async function submitLogin() {
  const selectedCmsUsername = (document.getElementById('input-cms-account')?.value || '').trim();
  const typedName = document.getElementById('input-operator-name').value.trim();
  const password = document.getElementById('input-station-password')?.value || '';
  const submitBtn = document.getElementById('station-login-submit');

  if (!selectedCmsUsername) return setStationLoginStatus(IS_DOCTOR_MODULE
    ? 'Vui lòng nhập tên đăng nhập Bác sĩ tuyến trên đã được CMS Quản trị cấp quyền.'
    : 'Vui lòng nhập tên đăng nhập cán bộ đã được CMS Quản trị cấp quyền.', 'error');
  if (!password) return setStationLoginStatus('Vui lòng nhập mật khẩu truy cập.', 'error');

  if (submitBtn) submitBtn.disabled = true;
  setStationLoginStatus('Đang xác thực tài khoản với hệ thống CMS...', 'pending');

  let result = null;
  try {
    const res = await fetch(STATION_AUTH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: selectedCmsUsername, password, scope: LOGIN_SCOPE })
    });
    result = await res.json().catch(() => null);

    if (!res.ok || !result || result.success !== true) {
      // Lỗi phía máy chủ (500) có thể kèm chi tiết kỹ thuật - không hiển thị ra giao diện.
      const reason = res.status >= 500
        ? 'Hệ thống xác thực đang gián đoạn, vui lòng liên hệ Quản trị CMS.'
        : ((result && result.error) || 'Tài khoản hoặc mật khẩu không hợp lệ.');
      setStationLoginStatus('⛔ Từ chối truy cập: ' + reason, 'error');
      return;
    }
  } catch (err) {
    setStationLoginStatus('Không kết nối được máy chủ xác thực. Vui lòng thử lại.', 'error');
    return;
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }

  const authUser = result.user || { username: selectedCmsUsername, name: typedName };
  loggedInCmsUser = authUser;

  const previousPeerId = peerId;
  const previousRoomId = roomId;

  /* Điểm trạm lấy theo thứ tự: khối station máy chủ trả về, rồi cột station_code
     của hồ sơ tài khoản. Cán bộ KHÔNG được tự chọn nơi trực - đây là điểm trạm
     CMS Quản trị đã gắn cho tài khoản, và cũng là phòng gọi duy nhất tài khoản
     được vào. Bác sĩ tuyến trên thì không thuộc trạm nào: họ hỗ trợ mọi nơi nên
     lấy theo ô chọn ở cửa sổ đăng nhập của module tuyến trên. */
  const pickedCode = IS_DOCTOR_MODULE
    ? String(document.getElementById('input-station-code')?.value || '').trim()
    : '';
  const assignedCode = String((result.station && result.station.code) || authUser.stationCode || pickedCode || '').trim();
  const stationChanged = Boolean(assignedCode) && assignedCode !== stationCode;

  if (assignedCode) stationCode = assignedCode;
  operatorName = authUser.name || typedName || authUser.username;
  // Vai trò cố định theo module: điểm trạm là Cán bộ Y tế, module riêng của
  // tuyến trên luôn vào phòng khám với vai trò Bác sĩ.
  role = IS_DOCTOR_MODULE ? 'superior_doctor' : 'station_operator';
  if (stationChanged) roomId = defaultRoomForStation(stationCode);

  renderStationIdentity();

  // Ghi nhận phiên làm việc để rào chắn của module cho phép mở thân Bảng điều khiển.
  // Phiếu JWT (result.token) là thứ mọi lệnh gọi API của module gắn kèm; máy chủ đọc
  // lại quyền từ cơ sở dữ liệu theo từng yêu cầu nên thu hồi quyền có hiệu lực ngay.
  if (typeof window.setStationSession === 'function') {
    window.setStationSession({
      token: result.token || '',
      expiresAt: result.expiresAt || 0,
      scopes: Array.isArray(result.scopes) ? result.scopes : [],
      username: authUser.username,
      name: operatorName,
      role: authUser.role || '',
      stationCode: (result.station && result.station.code) || authUser.stationCode || stationCode,
      stationName: (result.station && result.station.name) || '',
      loginAt: Date.now()
    });
  }

  if (result.mustChangePassword) {
    // Mật khẩu tạm do Quản trị cấp - nhắc cán bộ đổi lại mật khẩu riêng.
    setStationLoginStatus('✅ Đăng nhập thành công. Lưu ý: tài khoản đang dùng mật khẩu tạm, hãy đề nghị Quản trị đổi mật khẩu riêng.', 'success');
  }

  setStationLoginStatus(IS_DOCTOR_MODULE
    ? '✅ Xác thực thành công. Đang mở Module Bác sĩ tuyến trên...'
    : '✅ Xác thực thành công. Đang mở Bảng điều khiển...', 'success');

  const pwdInput = document.getElementById('input-station-password');
  if (pwdInput) pwdInput.value = '';

  closeLoginModal();
  if (typeof window.openStationPanel === 'function') window.openStationPanel();

  // Rời phòng cũ nếu có
  if (previousPeerId && previousRoomId) {
    fetch(SIGNAL_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'leave', roomId: previousRoomId, peerId: previousPeerId })
    }).catch(() => {});
  }

  // Đăng nhập chỉ mở bảng điều khiển. Vào phòng khám và bật camera/micro là một
  // thao tác riêng, do cán bộ trực chủ động bấm khi thật sự bắt đầu khám.
  if (callActive && stationChanged) {
    joinRoom();
  } else {
    updateCallControlsUI();
    updateConnectionBadge(false, 'Chưa kết nối - bấm "Bắt đầu cuộc gọi"');
    appendChatMessage('Hệ thống', IS_DOCTOR_MODULE
      ? 'Đã mở Module Bác sĩ tuyến trên. Tiếp nhận cuộc gọi trong hàng đợi hoặc bấm "Bắt đầu cuộc gọi" để vào phòng khám.'
      : 'Đã mở Bảng điều khiển. Bấm "Bắt đầu cuộc gọi" khi cần hội chẩn với tuyến trên.');
  }
}

// 9. Chat Helpers
function handleChatKeyPress(event) {
  if (event.key === 'Enter') {
    sendChatMessage();
  }
}

function sendChatMessage() {
  const input = document.getElementById('chat-input');
  const text = input.value.trim();

  /* Tệp/ảnh đính kèm đang chờ gửi. Trang nào có khung đính kèm thì đặt
     window.stationPendingAttachment = { name, data }; ở đây chỉ đọc, nên trang
     không dùng đính kèm giữ nguyên hành vi cũ. */
  const attachment = (typeof window !== 'undefined' && window.stationPendingAttachment) || null;
  if (!text && !attachment) return;

  const time = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });

  if (attachment && attachment.data) {
    const isImage = /^data:image\//i.test(String(attachment.data));
    const safeName = String(attachment.name || 'tệp đính kèm')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const html = isImage
      ? `<img src="${attachment.data}" alt="${safeName}" class="mt-1 max-h-40 rounded-lg border border-slate-700">`
      : `<a href="${attachment.data}" download="${safeName}" class="text-blue-300 underline">${safeName}</a>`;
    appendChatMessage(operatorName, html, time);
    sendSignal('chat', { sender: operatorName, text: html });
    if (typeof window.clearStationChatFile === 'function') window.clearStationChatFile();
  }

  if (!text) {
    input.value = '';
    return;
  }

  appendChatMessage(operatorName, text, time);

  sendSignal('chat', { sender: operatorName, text });

  input.value = '';
}

function appendChatMessage(sender, text, time = '') {
  if (stationLog) {
    stationChatLog.push({ sender: String(sender || ''), text: String(text || ''), time: time || new Date().toLocaleTimeString('vi-VN') });
    stationLogSoon();
  }
  const chatBox = document.getElementById('chat-box');
  if (!chatBox) return;
  const msgEl = document.createElement('div');
  msgEl.className = 'text-slate-200 leading-normal bg-slate-900/80 p-1 rounded border border-slate-800';
  msgEl.innerHTML = `<span class="font-semibold text-blue-400">${sender}</span> <span class="text-[9px] text-slate-500">${time}</span>: <span>${text}</span>`;
  chatBox.appendChild(msgEl);
  chatBox.scrollTop = chatBox.scrollHeight;
}

// 10. Audio & Alert Helpers

/**
 * Biểu ngữ cảnh báo khẩn cấp cho chỉ số sinh tồn nguy hiểm.
 * level = 'CRITICAL' (đỏ, nháy) hoặc 'WARNING' (hổ phách).
 */
function showAlertBanner(msg, level = 'CRITICAL') {
  const banner = document.getElementById('alert-banner');
  const msgEl = document.getElementById('alert-banner-msg');
  if (msgEl) msgEl.textContent = msg;
  if (!banner) return;

  const isCritical = level !== 'WARNING';
  banner.className = isCritical
    ? 'bg-rose-950/90 border-b border-rose-700 px-6 py-2.5 text-xs text-rose-200 flex items-center justify-between font-bold animate-pulse'
    : 'bg-amber-950/90 border-b border-amber-700 px-6 py-2.5 text-xs text-amber-200 flex items-center justify-between font-bold';
  banner.classList.remove('hidden');

  if (isCritical) playBeepTone(1200, 320);
}

function closeAlertBanner() {
  const banner = document.getElementById('alert-banner');
  if (banner) banner.classList.add('hidden');
}

function startCallTimer() {
  // Đồng hồ chỉ chạy trong cuộc gọi, và không bao giờ có hai bộ đếm cùng chạy.
  stopCallTimer();
  callTimerSeconds = 0;
  callTimerInterval = setInterval(() => {
    callTimerSeconds++;
    const mins = String(Math.floor(callTimerSeconds / 60)).padStart(2, '0');
    const secs = String(callTimerSeconds % 60).padStart(2, '0');
    const timerEl = document.getElementById('call-timer');
    if (timerEl) timerEl.textContent = `${mins}:${secs}`;
  }, 1000);
}

function stopCallTimer() {
  if (callTimerInterval) {
    clearInterval(callTimerInterval);
    callTimerInterval = null;
  }
  callTimerSeconds = 0;
  const timerEl = document.getElementById('call-timer');
  if (timerEl) timerEl.textContent = '00:00';
}

function playBeepTone(freq = 800, duration = 100) {
  try {
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.1, audioCtx.currentTime);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + duration / 1000);
  } catch (e) {
    // Ignore audio context autoplay restrictions if present
  }
}

// Global Window Bindings for HTML Event Handlers
window.loadCmsData = loadCmsData;
window.populateCmsAccountsDropdown = populateCmsAccountsDropdown;
window.onCmsAccountSelect = onCmsAccountSelect;
window.startQueuePolling = startQueuePolling;
window.stopQueuePolling = stopQueuePolling;
/* Bản xuất ra window nuốt lỗi mạng: nơi gọi từ HTML không có chỗ bắt ngoại lệ.
 *
 * PHẢI giữ tham chiếu gốc trước khi gán đè lên window. app.js là script cổ điển,
 * nên khai báo "async function f()" ở cấp cao nhất chính là thuộc tính window.f;
 * gán "window.f = (x) => f(x)" sẽ khiến f bên trong trỏ ngược vào chính hàm bao
 * và mọi lệnh gọi - kể cả vòng quét hàng đợi bên trong app.js - đổ vỡ vì đệ quy
 * vô hạn. Đặt tên khác cho bản gốc là cắt đứt vòng lặp đó. */
const refreshIncomingCallsQueueImpl = refreshIncomingCallsQueue;
window.refreshIncomingCallsQueue = (wait) => refreshIncomingCallsQueueImpl(wait).catch(err => {
  console.warn('Lỗi quét hàng đợi cuộc gọi:', err && err.message);
});
const acceptPatientCallImpl = acceptPatientCall;
window.acceptPatientCall = (roomIdArg, patientName, symptoms, patientIdCardValue) =>
  acceptPatientCallImpl(roomIdArg, patientName, symptoms, patientIdCardValue)
    .catch(err => console.warn('Lỗi tiếp nhận cuộc gọi:', err && err.message));
window.acceptNextPatientCall = acceptNextPatientCall;
window.toggleStationRingSound = toggleStationRingSound;
const inviteSuperiorDoctorImpl = inviteSuperiorDoctor;
window.inviteSuperiorDoctor = () => inviteSuperiorDoctorImpl()
  .catch(err => console.warn('Lỗi mời hội chẩn tuyến trên:', err && err.message));
window.onStationIdCardInput = onStationIdCardInput;
window.copyStationIdCard = copyStationIdCard;
window.syncStationIdCard = syncStationIdCard;
/** Số thẻ BHYT/CCCD của bệnh nhân đang khám (dùng chung với các module khác). */
window.getStationPatientIdCard = function() { return patientIdCard; };
window.joinRoom = joinRoom;
/* Cửa gửi bản tin signaling cho lớp vỏ của trang (doctor.js dùng để đẩy kết luận
   hội chẩn và người ký số sang đầu bên kia). Trả về Promise, tự bỏ qua khi chưa
   vào phòng khám. */
window.sendStationSignal = sendSignal;
window.startTeleconsultation = startTeleconsultation;
window.endTeleconsultation = endTeleconsultation;
/** Bảng điều khiển hỏi trạng thái cuộc gọi trước khi cho đóng hẳn module. */
window.isStationCallActive = function() { return callActive; };
/**
 * Đổi điểm trạm đang ưu tiên trong hàng đợi - CHỈ dành cho module Bác sĩ tuyến trên.
 *
 * Cán bộ điểm trạm không còn hàm này: mỗi tài khoản do CMS Quản trị cấp được gắn
 * với đúng MỘT điểm trạm và chỉ trực đúng phòng gọi của nơi đó, nên Bảng điều
 * khiển trạm không có ô chuyển trạm nữa. Tuyến trên thì ngược lại - họ nhận cuộc
 * gọi leo thang từ mọi điểm trạm, nên vẫn cần chọn nơi đang muốn hỗ trợ trước.
 * Máy chủ vẫn tự quyết định lần cuối: /api/signal chỉ miễn ràng buộc điểm trạm
 * cho phiếu phiên mang phạm vi "doctor" hoặc "admin".
 */
window.switchStation = function(code) {
  if (!IS_DOCTOR_MODULE) return;
  if (!code || code === stationCode) return;

  const previousPeerId = peerId;
  const previousRoomId = roomId;

  stationCode = code;
  roomId = defaultRoomForStation(code);
  renderStationIdentity();

  if (previousPeerId && previousRoomId) {
    fetch(SIGNAL_URL, {
      method: 'POST',
      headers: signalHeaders(),
      body: JSON.stringify({ action: 'leave', roomId: previousRoomId, peerId: previousPeerId })
    }).catch(() => {});
  }

  appendChatMessage('Hệ thống', `Đã chuyển sang ${stationName(code)} [${code}].`);

  // Chỉ vào phòng của điểm trạm mới khi đang thực sự có cuộc gọi. Đổi điểm trạm
  // lúc chưa gọi chỉ là chọn nơi trực, không phải lệnh mở cuộc gọi.
  if (callActive) joinRoom();
};
/**
 * Khôi phục danh tính sau khi lớp vỏ của trang xác minh lại một phiên đã lưu.
 *
 * Chỉ dựng lại tên người trực và điểm trạm của phiên cũ, không rời/vào phòng
 * khám nào. Điểm trạm vẫn phải là một mã có trong danh mục - phiên lưu trong
 * trình duyệt không phải nguồn tin cậy, và máy chủ vẫn đối chiếu lại ở mọi lệnh
 * gọi /api/signal.
 */
window.restoreStationIdentity = function(identity) {
  if (!identity) return;
  if (identity.name) operatorName = identity.name;
  if (identity.stationCode && STATIONS.some(s => s.code === identity.stationCode)) {
    stationCode = identity.stationCode;
    roomId = defaultRoomForStation(stationCode);
  }
  renderStationIdentity();
};
window.stationList = STATIONS;
window.toggleCameraDevice = toggleCameraDevice;
window.toggleMic = toggleMic;
window.toggleVideo = toggleVideo;
window.toggleAudioSettings = toggleAudioSettings;
window.setCallNoiseProfile = setCallNoiseProfile;
window.setCallAntiHowl = setCallAntiHowl;
window.setCallDuck = setCallDuck;
window.setCallSpeakerVolume = setCallSpeakerVolume;
window.setCallMicDevice = setCallMicDevice;
window.setCallSpeakerDevice = setCallSpeakerDevice;
window.refreshAudioDeviceOptions = refreshAudioDeviceOptions;
window.toggleSpeechToText = toggleSpeechToText;
window.sendVitalsToDoctor = sendVitalsToDoctor;
window.requestAIConsultation = requestAIConsultation;
/* AI Điều phối khám đa bên - bốn giai đoạn được markup gọi thẳng bằng onclick. */
window.runCoordinatorIntake = () => runCoordinator('intake');
window.runCoordinatorHandoff = () => runCoordinator('handoff');
window.runCoordinatorWrapup = () => runCoordinator('wrapup');
window.explainTermForPatient = explainTermForPatient;
window.handleCoordinatorTermKey = function(event) {
  if (event && event.key === 'Enter') {
    event.preventDefault();
    explainTermForPatient();
  }
};
window.applyCoordinatorDraft = applyCoordinatorDraft;
window.resetCoordinator = resetCoordinator;
window.finishAndExportReport = finishAndExportReport;
window.stationSendPrescriptionToPatient = stationSendPrescriptionToPatient;
window.stationFinishAndArchive = stationFinishAndArchive;
window.closeReportModal = closeReportModal;
window.openLoginModal = openLoginModal;
window.closeLoginModal = closeLoginModal;
window.submitLogin = submitLogin;
window.sendChatMessage = sendChatMessage;
window.handleChatKeyPress = handleChatKeyPress;
window.closeAlertBanner = closeAlertBanner;
