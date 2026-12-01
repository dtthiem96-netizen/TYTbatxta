import { pgTable, text, bigint, serial, integer, real, index, uniqueIndex } from "drizzle-orm/pg-core";

export const news = pgTable("news", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description"),
  date: text("date").notNull(),
  ts: bigint("ts", { mode: "number" }).notNull(),
  icon: text("icon"),
  color: text("color"),
  image: text("image"),
  attachments: text("attachments"),
});

export const vaccines = pgTable("vaccines", {
  id: text("id").primaryKey(),
  date: text("date").notNull(),
  time: text("time").notNull(),
  target: text("target").notNull(),
  ts: bigint("ts", { mode: "number" }).notNull(),
});

export const documents = pgTable("documents", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  type: text("type").notNull(),
  url: text("url").notNull(),
  date: text("date").notNull(),
  ts: bigint("ts", { mode: "number" }).notNull(),
});

export const services = pgTable("services", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  person: text("person").notNull(),
  zalo: text("zalo").notNull(),
  ts: bigint("ts", { mode: "number" }).notNull(),
});

export const contacts = pgTable("contacts", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  role: text("role").notNull(),
  phone: text("phone").notNull(),
  ts: bigint("ts", { mode: "number" }).notNull(),
});

export const users = pgTable(
  "users",
  {
    id: text("id").primaryKey(),
    username: text("username").notNull().unique(),
    name: text("name").notNull(),
    role: text("role").notNull(),
    canReceiveVideo: text("can_receive_video").default("true"),
    // Quyền đăng nhập Module Bảng điều khiển trạm, do CMS Quản trị cấp/thu hồi.
    stationAccess: text("station_access").default("false"),
    // Quyền đăng nhập Module Bác sĩ tuyến trên (/bacsi) - cấp riêng, không đi
    // kèm quyền điểm trạm: bác sĩ tuyến trên hội chẩn từ xa nhưng không thao
    // tác trên bảng điều khiển của trạm.
    doctorAccess: text("doctor_access").default("false"),
    /* Quyền đăng nhập Phân hệ Chấm công - Chấm trực (/chamcong). Cũng là quyền
       cấp riêng: một cán bộ có thể chỉ chấm công mà không hề tham gia khám từ
       xa, và ngược lại. Vai trò TRONG phân hệ (cán bộ / phụ trách bộ phận /
       quản trị) nằm ở att_employees.attendance_role, không nằm ở đây. */
    attendanceAccess: text("attendance_access").default("false"),
    /* Mật khẩu KHÔNG bao giờ lưu dạng rõ: chỉ giữ chuỗi băm bcrypt ($2b$...).
       Tài khoản tạo trước tính năng này còn để trống, xem netlify/lib/auth.ts
       để biết luồng đặt mật khẩu lần đầu. */
    passwordHash: text("password_hash"),
    email: text("email"),
    phone: text("phone"),
    // Điểm trạm trực thuộc (mã trạm, ví dụ TYT-YTY-03).
    stationCode: text("station_code"),
    // ACTIVE | DISABLED - tài khoản bị khoá không đăng nhập được ở bất kỳ cổng nào.
    status: text("status").default("ACTIVE"),
    // Bật sau khi Quản trị đặt lại mật khẩu, nhắc cán bộ đổi lại mật khẩu riêng.
    mustChangePassword: text("must_change_password").default("false"),
    createdAt: bigint("created_at", { mode: "number" }),
    updatedAt: bigint("updated_at", { mode: "number" }),
    lastLoginAt: bigint("last_login_at", { mode: "number" }),
  },
  (table) => [index("users_station_code_idx").on(table.stationCode)]
);

export const siteConfigs = pgTable("site_configs", {
  id: text("id").primaryKey(),
  value: text("value").notNull(),
});

export const videos = pgTable("videos", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description"),
  url: text("url").notNull(),
  date: text("date").notNull(),
  ts: bigint("ts", { mode: "number" }).notNull(),
  isCollapsed: text("is_collapsed").default("false"),
});

// Phòng khám từ xa: trạng thái phòng, sinh hiệu mới nhất và ghi chép lâm sàng
export const telehealthRooms = pgTable("telehealth_rooms", {
  id: text("id").primaryKey(),
  patientName: text("patient_name"),
  // Số căn cước công dân/thẻ BHYT do chính người dân nhập ở màn hình đăng ký,
  // theo cuộc gọi sang Bảng điều khiển điểm trạm và Module Bác sĩ tuyến trên.
  patientId: text("patient_id"),
  symptoms: text("symptoms"),
  vitals: text("vitals"),
  notes: text("notes"),
  status: text("status").default("WAITING"),
  /* ĐIỀU HƯỚNG THEO ĐIỂM TRẠM
     Mã điểm trạm người dân chọn được lưu thành TRƯỜNG DỮ LIỆU thay vì chỉ nằm
     trong chuỗi roomId. Quy ước "room-<slug trạm>-<thời điểm>" vẫn giữ nguyên để
     tương thích ngược và làm đường đọc dự phòng, nhưng máy chủ định tuyến theo
     cột này - đổi tên trạm hay thêm trạm mới không còn phải đụng vào cách đặt tên. */
  stationCode: text("station_code"),
  // WAITING | RINGING | ACCEPTED | ESCALATED | MISSED | CANCELLED | ENDED
  routingState: text("routing_state").default("WAITING"),
  // Trạm ĐANG đổ chuông: bằng stationCode lúc đầu, đổi sang trạm dự phòng khi leo thang.
  ringingStation: text("ringing_station"),
  ringingSince: bigint("ringing_since", { mode: "number" }),
  // Vòng leo thang hiện tại: 0 = ưu tiên 1, 1 = ưu tiên 2..., -1 = đã sang trạm dự phòng.
  escalationRound: integer("escalation_round").default(0),
  // Ai đã giành quyền tiếp nhận. Cột này là chốt chống nhận trùng.
  acceptedBy: text("accepted_by"),
  acceptedName: text("accepted_name"),
  acceptedAt: bigint("accepted_at", { mode: "number" }),
  /* MỜI HỘI CHẨN TUYẾN TRÊN
     Điểm trạm đã tiếp nhận cuộc gọi rồi vẫn cần kéo bác sĩ tuyến trên vào CÙNG
     phòng. Lời mời phải nằm trong hồ sơ phòng chứ không phải trong hộp thư
     signaling: bác sĩ mở Module ở chân trang sau đó vài phút vẫn phải thấy lời
     mời còn treo, mà bản tin signaling thì đã bị dọn theo hạn. Ba cột này được
     xoá trắng ngay khi có bác sĩ tuyến trên thực sự vào phòng. */
  consultRequestedAt: bigint("consult_requested_at", { mode: "number" }),
  consultRequestedBy: text("consult_requested_by"),
  consultNote: text("consult_note"),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
});

/* HỒ SƠ ĐIỂM TRẠM
   Nguồn sự thật duy nhất cho danh mục điểm trạm: ô chọn của người dân, phòng gọi
   khám từ xa của cán bộ trực và bộ định tuyến của máy chủ đều đọc từ đây. Quản
   trị viên cấu hình toàn bộ tại mô-đun "Bảng điều khiển điểm trạm" ở chân trang CMS.
   Mỗi điểm trạm có đúng MỘT phòng gọi cố định "room-<slug mã trạm>" - không cấp
   phát, không chia phòng, nên hồ sơ trạm không lưu liên kết phòng họp bên ngoài. */
export const stationRooms = pgTable(
  "station_rooms",
  {
    stationCode: text("station_code").primaryKey(),
    stationName: text("station_name").notNull(),
    note: text("note"),
    fallbackStationCode: text("fallback_station_code"),
    ringTimeoutSec: integer("ring_timeout_sec").default(45),
    // JSON khung giờ trực, ví dụ {"always":true} hoặc {"mon_fri":["07:30","17:00"]}
    dutyHours: text("duty_hours"),
    // Ngoài giờ trực: HIDE (ẩn khỏi danh sách người dân) | SHOW (hiện kèm cảnh báo)
    offHoursMode: text("off_hours_mode").default("SHOW"),
    // ACTIVE | PAUSED | DISABLED
    status: text("status").default("ACTIVE"),
    displayOrder: integer("display_order").default(0),
    updatedBy: text("updated_by"),
    updatedAt: bigint("updated_at", { mode: "number" }),
  },
  (table) => [index("station_rooms_status_idx").on(table.status)]
);

/* Tài khoản nhận cuộc gọi được gán vào điểm trạm, kèm mức ưu tiên đổ chuông.
   MỖI TÀI KHOẢN CHỈ ĐƯỢC GẮN VÀO MỘT ĐIỂM TRẠM: khoá duy nhất đặt trên user_id
   (không phải trên cặp trạm+tài khoản) nên cán bộ không thể trực - và cũng không
   thể vào - phòng gọi của bất kỳ điểm trạm nào khác ngoài trạm CMS chỉ định. */
export const stationReceivers = pgTable(
  "station_receivers",
  {
    id: text("id").primaryKey(),
    stationCode: text("station_code").notNull(),
    userId: text("user_id").notNull(),
    // 1 = trực chính, 2 = trực phụ... quyết định thứ tự leo thang.
    priority: integer("priority").default(1),
    // Danh sách kênh bật cho tài khoản: POPUP,SOUND,PUSH,ZALO
    notifyChannels: text("notify_channels").default("POPUP,SOUND,PUSH"),
    isActive: text("is_active").default("true"),
    createdAt: bigint("created_at", { mode: "number" }),
    updatedAt: bigint("updated_at", { mode: "number" }),
  },
  (table) => [
    index("station_receivers_station_idx").on(table.stationCode),
    uniqueIndex("station_receivers_user_uidx").on(table.userId),
  ]
);

/* Thiết bị đã đăng ký nhận thông báo đẩy (Web Push) của cán bộ trực. */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    stationCode: text("station_code"),
    endpoint: text("endpoint").notNull(),
    keysJson: text("keys_json"),
    userAgent: text("user_agent"),
    createdAt: bigint("created_at", { mode: "number" }),
    lastUsedAt: bigint("last_used_at", { mode: "number" }),
  },
  (table) => [index("push_subscriptions_user_idx").on(table.userId)]
);

/* Nhật ký thay đổi cấu hình điểm trạm - tab "Nhật ký thay đổi" của mô-đun CMS.
   Giá trị mật khẩu phòng luôn được che trước khi ghi, chỉ lưu VIỆC ĐÃ ĐỔI. */
export const stationRoomAudits = pgTable(
  "station_room_audits",
  {
    id: serial("id").primaryKey(),
    stationCode: text("station_code").notNull(),
    actorName: text("actor_name"),
    actorUsername: text("actor_username"),
    action: text("action").notNull(),
    field: text("field"),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    ts: bigint("ts", { mode: "number" }).notNull(),
  },
  (table) => [index("station_room_audits_station_ts_idx").on(table.stationCode, table.ts)]
);

// Danh sách thành viên đang có mặt trong phòng (presence) dùng cho signaling WebRTC
export const telehealthPeers = pgTable(
  "telehealth_peers",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull(),
    role: text("role").notNull(),
    name: text("name").notNull(),
    /* Cán bộ đang trực báo kèm điểm trạm và tài khoản của mình khi mở kênh tiếp
       nhận. Nhờ hai cột này, màn hình người dân đếm được số người trực CỦA TỪNG
       TRẠM, và bộ định tuyến biết ai đang online để đổ chuông theo mức ưu tiên. */
    stationCode: text("station_code"),
    userId: text("user_id"),
    lastSeen: bigint("last_seen", { mode: "number" }).notNull(),
  },
  (table) => [index("telehealth_peers_room_idx").on(table.roomId)]
);

// Hộp thư signaling (offer / answer / ICE candidate / chat / sinh hiệu)
export const telehealthSignals = pgTable(
  "telehealth_signals",
  {
    seq: serial("seq").primaryKey(),
    roomId: text("room_id").notNull(),
    fromPeer: text("from_peer").notNull(),
    toPeer: text("to_peer"),
    type: text("type").notNull(),
    payload: text("payload"),
    ts: bigint("ts", { mode: "number" }).notNull(),
  },
  (table) => [index("telehealth_signals_room_seq_idx").on(table.roomId, table.seq)]
);

// Người ký đơn thuốc & chữ ký số lưu sẵn (ký đơn từ xa)
export const prescriptionSigners = pgTable("prescription_signers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  title: text("title").notNull().default("Bác sỹ"),
  license: text("license"),
  workplace: text("workplace"),
  signature: text("signature"),
  isDefault: text("is_default").default("false"),
  ts: bigint("ts", { mode: "number" }).notNull(),
});

export const appointments = pgTable("appointments", {
  id: text("id").primaryKey(),
  patientName: text("patient_name").notNull(),
  phone: text("phone").notNull(),
  dob: text("dob"),
  gender: text("gender"),
  idCard: text("id_card"),
  service: text("service"),
  appointmentDate: text("appointment_date").notNull(),
  symptoms: text("symptoms"),
  isTelehealth: text("is_telehealth").default("false"),
  status: text("status").default("PENDING"),
  roomId: text("room_id"),
  assignedDoctor: text("assigned_doctor"),
  ts: bigint("ts", { mode: "number" }).notNull(),
});

// Lịch sử sinh hiệu điểm trạm nhập trong buổi khám (tra cứu lại sau khi kết thúc cuộc gọi)
export const stationVitals = pgTable(
  "station_vitals",
  {
    id: serial("id").primaryKey(),
    roomId: text("room_id").notNull(),
    stationCode: text("station_code"),
    operatorName: text("operator_name"),
    patientName: text("patient_name"),
    patientAge: integer("patient_age"),
    patientGender: text("patient_gender"),
    bpSys: integer("bp_sys"),
    bpDia: integer("bp_dia"),
    heartRate: integer("heart_rate"),
    spo2: real("spo2"),
    temperature: real("temperature"),
    weight: real("weight"),
    symptoms: text("symptoms"),
    status: text("status").default("NORMAL"),
    ts: bigint("ts", { mode: "number" }).notNull(),
  },
  (table) => [index("station_vitals_room_ts_idx").on(table.roomId, table.ts)]
);

/* Lịch sử cuộc gọi khám từ xa hiển thị trong CMS Quản trị, ngay dưới
   "Danh sách Đăng ký Khám bệnh & Khám Từ xa".

   Mỗi bản ghi là một lượt cán bộ tiếp nhận cuộc gọi: mở lúc bấm "Tiếp nhận"
   và chốt lại khi kết thúc cuộc gọi. Bản ghi giữ đủ 5 nhóm thông tin nghiệp vụ
   yêu cầu: thời gian/ngày gọi, điểm tiếp nhận, cán bộ nhận cuộc gọi, đơn thuốc
   đã kê trong lượt khám và toàn bộ nội dung trò chuyện. */
export const callLogs = pgTable(
  "call_logs",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull(),
    appointmentId: text("appointment_id"),
    patientName: text("patient_name"),
    patientId: text("patient_id"),
    // Điểm tiếp nhận cuộc gọi (đọc ngược từ mã phòng khám).
    stationCode: text("station_code"),
    stationName: text("station_name"),
    // Cán bộ nhận cuộc gọi.
    operatorName: text("operator_name"),
    operatorUsername: text("operator_username"),
    operatorRole: text("operator_role"),
    // Ngày + giờ tiếp nhận, lưu sẵn dạng hiển thị tiếng Việt để in báo cáo.
    callDate: text("call_date"),
    callTime: text("call_time"),
    startedAt: bigint("started_at", { mode: "number" }),
    endedAt: bigint("ended_at", { mode: "number" }),
    durationSec: integer("duration_sec").default(0),
    // Lịch sử đơn thuốc của lượt khám.
    diagnosis: text("diagnosis"),
    treatmentPlan: text("treatment_plan"),
    prescription: text("prescription"),
    doctorAdvice: text("doctor_advice"),
    signerName: text("signer_name"),
    // Diễn biến lâm sàng do cán bộ điểm trạm ghi: chỉ lưu vào lịch sử cuộc gọi
    // để trích xuất kiểm tra, KHÔNG in lên đơn thuốc.
    clinicalNotes: text("clinical_notes"),
    vitalsJson: text("vitals_json"),
    // Toàn bộ nội dung trò chuyện, JSON: [{ sender, text, at }]
    chatTranscript: text("chat_transcript"),
    chatCount: integer("chat_count").default(0),
    // IN_CALL | COMPLETED
    status: text("status").default("IN_CALL"),
    ts: bigint("ts", { mode: "number" }).notNull(),
  },
  (table) => [
    index("call_logs_ts_idx").on(table.ts),
    index("call_logs_room_idx").on(table.roomId),
  ]
);

// Phiếu khám từ xa xuất ra khi kết thúc buổi khám
export const examinationReports = pgTable(
  "examination_reports",
  {
    reportCode: text("report_code").primaryKey(),
    roomId: text("room_id").notNull(),
    stationCode: text("station_code"),
    operatorName: text("operator_name"),
    patientName: text("patient_name"),
    patientAge: integer("patient_age"),
    patientGender: text("patient_gender"),
    vitalsJson: text("vitals_json"),
    clinicalNotes: text("clinical_notes"),
    diagnosis: text("diagnosis"),
    icd10: text("icd10"),
    treatmentPlan: text("treatment_plan"),
    prescription: text("prescription"),
    doctorNotes: text("doctor_notes"),
    status: text("status").default("COMPLETED"),
    ts: bigint("ts", { mode: "number" }).notNull(),
  },
  (table) => [index("examination_reports_room_idx").on(table.roomId)]
);

/* ===========================================================================
   HỆ THỐNG CHẤM CÔNG - CHẤM TRỰC ĐIỆN TỬ NỘI BỘ (Mô-đun /chamcong)

   Mười ba bảng dưới đây là toàn bộ kho dữ liệu của phân hệ chấm công. Tất cả
   đều mang tiền tố "att_" để không bao giờ lẫn với các bảng của cổng thông tin
   và của phòng khám từ xa.

   HAI NGUYÊN TẮC CHI PHỐI CẢ SƠ ĐỒ NÀY:

   1. KHÔNG CỐ ĐỊNH QUY ĐỊNH TRONG MÃ NGUỒN. Giờ hành chính, ca trực, ký hiệu
      bảng công, ngày nghỉ lễ, loại nghỉ phép - không giá trị nào nằm trong mã.
      Chúng là DỮ LIỆU: att_settings, att_shifts, att_holidays. Quản trị đổi
      trong giao diện là có hiệu lực ngay, không cần triển khai lại.

   2. CÔNG HÀNH CHÍNH VÀ CÔNG TRỰC LÀ HAI SỔ RIÊNG. att_punches ghi giờ hành
      chính, att_duty_assignments + att_duty_logs ghi ca trực. Không có đường
      nào để một ca trực tự biến thành một ngày công hành chính: muốn quy đổi
      thì Quản trị phải bật tường minh trên từng ca trực (countsAsAdminDay +
      adminDayValue), và ngay cả khi ấy hai con số vẫn được báo cáo tách nhau.
   =========================================================================== */

/* Khoa/bộ phận. Người phụ trách được trỏ tới một cán bộ (att_employees.id) chứ
   không phải một tài khoản: phụ trách bộ phận là một chức trách trong sơ đồ tổ
   chức, còn tài khoản chỉ là phương tiện đăng nhập. */
export const attDepartments = pgTable(
  "att_departments",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    headEmployeeId: text("head_employee_id"),
    note: text("note"),
    displayOrder: integer("display_order").default(0),
    // ACTIVE | ARCHIVED - bộ phận đã giải thể vẫn phải giữ lại để tra cứu
    // bảng công của những tháng trước đó.
    status: text("status").default("ACTIVE"),
    createdAt: bigint("created_at", { mode: "number" }),
    updatedAt: bigint("updated_at", { mode: "number" }),
  },
  (table) => [uniqueIndex("att_departments_code_uidx").on(table.code)]
);

/* Hồ sơ cán bộ - đối tượng được chấm công.

   TÁCH KHỎI BẢNG users LÀ CỐ Ý. Một cán bộ vẫn phải có mặt trong bảng công dù
   chưa được cấp tài khoản đăng nhập (người mới về trạm, người không dùng điện
   thoại thông minh - Quản trị chấm hộ và hệ thống ghi rõ nguồn là ADMIN). Ngược
   lại, một tài khoản CMS thuần quản trị không phải là một cán bộ được chấm công.
   Cột user_id là mối nối tuỳ chọn giữa hai thế giới đó.

   Khoá duy nhất trên user_id chặn việc hai hồ sơ cán bộ dùng chung một tài
   khoản. PostgreSQL coi các giá trị NULL là khác nhau trong khoá duy nhất, nên
   số hồ sơ chưa gắn tài khoản không bị giới hạn. */
export const attEmployees = pgTable(
  "att_employees",
  {
    id: text("id").primaryKey(),
    // Mã cán bộ do trạm tự quy định, in trên bảng công.
    code: text("code").notNull(),
    fullName: text("full_name").notNull(),
    position: text("position"),
    departmentId: text("department_id").references(() => attDepartments.id),
    userId: text("user_id"),
    /* PHẠM VI CÔNG TÁC HIỆN HÀNH - điểm trạm và nơi làm việc lấy từ danh mục
       (station_rooms, att_workplaces), không nhập tên tự do. Đây là giá trị
       đang có hiệu lực hôm nay; lịch sử theo ngày hiệu lực nằm ở
       att_employee_postings và là nguồn duy nhất bộ phân lịch dùng. */
    stationCode: text("station_code").references(() => stationRooms.stationCode),
    workplaceId: text("workplace_id").references(() => attWorkplaces.id),
    // ACTIVE (đang công tác) | ON_LEAVE (nghỉ phép) | SUSPENDED (tạm nghỉ) |
    // NO_DUTY (không tham gia trực). Độc lập với status (còn/ngừng theo dõi công).
    dutyStatus: text("duty_status").default("ACTIVE"),
    // Mảng JSON mã ca trực (att_shifts.id) được phép đảm nhiệm. Rỗng = mọi ca.
    allowedShiftIds: text("allowed_shift_ids").default("[]"),
    // Quy tắc phân trực riêng (JSON): maxPerMonth, maxWeekendHolidayPerMonth,
    // excludedWeekdays. Chỉ được chặt hơn quy tắc chung, không nới thời gian nghỉ.
    dutyRule: text("duty_rule"),
    // STAFF | MANAGER | ADMIN - quyền trong phân hệ chấm công, độc lập với
    // vai trò ở cổng thông tin.
    attendanceRole: text("attendance_role").default("STAFF"),
    phone: text("phone"),
    email: text("email"),
    startDate: text("start_date"),
    // ACTIVE | INACTIVE - thôi việc/chuyển công tác thì ngừng xuất hiện trong
    // bảng công của các tháng sau, nhưng tháng cũ vẫn nguyên.
    status: text("status").default("ACTIVE"),
    note: text("note"),
    displayOrder: integer("display_order").default(0),
    createdAt: bigint("created_at", { mode: "number" }),
    updatedAt: bigint("updated_at", { mode: "number" }),
  },
  (table) => [
    uniqueIndex("att_employees_code_uidx").on(table.code),
    uniqueIndex("att_employees_user_uidx").on(table.userId),
    index("att_employees_department_idx").on(table.departmentId),
    index("att_employees_station_idx").on(table.stationCode),
  ]
);

/* Cấu hình dạng khoá - giá trị JSON: thời gian làm việc, ký hiệu bảng công,
   danh mục loại nghỉ phép, quy tắc quy đổi. Xem netlify/lib/attendance.ts để
   biết khoá nào mang nội dung gì và giá trị mặc định ra sao. */
export const attSettings = pgTable("att_settings", {
  id: text("id").primaryKey(),
  value: text("value").notNull(),
  updatedBy: text("updated_by"),
  updatedAt: bigint("updated_at", { mode: "number" }),
});

/* Danh mục ca trực. Trạm đặt bao nhiêu ca cũng được, với giờ bắt đầu/kết thúc
   bất kỳ - ca qua đêm chỉ là ca có end_time nhỏ hơn start_time. */
export const attShifts = pgTable(
  "att_shifts",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    startTime: text("start_time").notNull(),
    endTime: text("end_time").notNull(),
    // Ca kết thúc sang ngày hôm sau (16:30 -> 07:30). Được suy ra từ giờ nhưng
    // vẫn lưu lại để báo cáo không phải đoán.
    crossesMidnight: text("crosses_midnight").default("false"),
    // Số giờ trực được tính cho một ca. Lưu riêng thay vì luôn lấy hiệu hai mốc
    // giờ, vì trạm có thể quy định một ca 24 giờ chỉ tính 16 giờ trực.
    hours: real("hours"),
    // ANY | WEEKDAY | WEEKEND | HOLIDAY - ca này được dùng cho loại ngày nào.
    dayScope: text("day_scope").default("ANY"),
    // Hệ số quy đổi khi tính phụ cấp, chỉ để báo cáo.
    coefficient: real("coefficient").default(1),
    /* QUY ĐỔI SANG CÔNG HÀNH CHÍNH - mặc định TẮT.
       Chừng nào Quản trị chưa bật cờ này trên chính ca đó thì một ca trực không
       bao giờ được cộng vào ngày công hành chính (mục VIII của yêu cầu nghiệp
       vụ). Khi bật, admin_day_value quyết định cộng bao nhiêu ngày công. */
    countsAsAdminDay: text("counts_as_admin_day").default("false"),
    adminDayValue: real("admin_day_value").default(0),
    color: text("color"),
    note: text("note"),
    displayOrder: integer("display_order").default(0),
    status: text("status").default("ACTIVE"),
    createdAt: bigint("created_at", { mode: "number" }),
    updatedAt: bigint("updated_at", { mode: "number" }),
  },
  (table) => [uniqueIndex("att_shifts_code_uidx").on(table.code)]
);

/* Danh mục ngày nghỉ lễ. Khoảng ngày (start_date..end_date) chứ không phải một
   ngày, để nghỉ Tết nhiều ngày chỉ cần một bản ghi. */
export const attHolidays = pgTable(
  "att_holidays",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    startDate: text("start_date").notNull(),
    endDate: text("end_date").notNull(),
    // HOLIDAY (lễ) | TET (tết) | OTHER (ngày nghỉ khác do cấp trên cho)
    dayType: text("day_type").default("HOLIDAY"),
    note: text("note"),
    createdBy: text("created_by"),
    createdAt: bigint("created_at", { mode: "number" }),
    updatedAt: bigint("updated_at", { mode: "number" }),
  },
  (table) => [index("att_holidays_range_idx").on(table.startDate, table.endDate)]
);

/* SỔ CHẤM CÔNG HÀNH CHÍNH - mỗi lần bấm CHẤM VÀO / CHẤM RA là một bản ghi.

   Bản ghi chỉ THÊM, không sửa: một lượt chấm sai được xử lý bằng yêu cầu điều
   chỉnh (att_requests), và khi được duyệt thì hệ thống ghi thêm một lượt chấm
   mới với source = REQUEST kèm con trỏ về yêu cầu gốc. Nhờ vậy dữ liệu gốc do
   cán bộ tạo ra không bao giờ bị ghi đè mất. */
export const attPunches = pgTable(
  "att_punches",
  {
    id: serial("id").primaryKey(),
    employeeId: text("employee_id").notNull(),
    // Ngày làm việc dạng YYYY-MM-DD theo giờ Việt Nam, KHÔNG phải theo giờ máy
    // chủ: máy chủ Netlify chạy theo UTC nên một lượt chấm lúc 07:30 sáng ở Lào
    // Cai sẽ bị xếp sang ngày hôm trước nếu lấy ngày từ dấu thời gian UTC.
    workDate: text("work_date").notNull(),
    // IN | OUT
    punchType: text("punch_type").notNull(),
    punchAt: bigint("punch_at", { mode: "number" }).notNull(),
    // MORNING | AFTERNOON | OUTSIDE - buổi làm việc mà lượt chấm này thuộc về.
    session: text("session"),
    // ON_TIME | LATE | EARLY_LEAVE | OUTSIDE - kết luận của hệ thống tại thời
    // điểm chấm, lưu lại để bảng công tháng cũ không đổi khi Quản trị sửa giờ
    // hành chính về sau.
    status: text("status"),
    // Số phút lệch so với mốc giờ quy định: dương là muộn/về sớm.
    minutesDelta: integer("minutes_delta").default(0),
    device: text("device"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    // SELF (cán bộ tự chấm) | ADMIN (Quản trị chấm hộ) | REQUEST (sinh ra từ
    // yêu cầu điều chỉnh đã được duyệt)
    source: text("source").default("SELF"),
    requestId: text("request_id"),
    note: text("note"),
    createdBy: text("created_by"),
    createdAt: bigint("created_at", { mode: "number" }),
    // --- Chống gian lận (bản di trú add_attendance_antifraud) ---------------
    // ACTIVE | SUPERSEDED (đã có bản điều chỉnh thay thế) | VOIDED (bị huỷ hiệu
    // lực qua điều chỉnh đã duyệt). Bản ghi KHÔNG BAO GIỜ bị xoá hay sửa giá trị
    // gốc: trigger att_punches_guard ở cơ sở dữ liệu chặn mọi UPDATE vào các
    // cột gốc và mọi DELETE, kể cả khi gọi từ mã của Quản trị.
    state: text("state").default("ACTIVE"),
    supersededBy: integer("superseded_by"),
    adjustmentId: text("adjustment_id"),
    // Lượt xác thực (att_attempts) sinh ra lượt chấm này: GPS, thiết bị, selfie, QR.
    attemptId: integer("attempt_id"),
    // GREEN | YELLOW | RED - kết luận kỹ thuật lúc chấm, không phải kết luận gian lận.
    riskLevel: text("risk_level"),
    // Khoá chống chấm trùng: "<cán bộ>|<ngày>|<buổi>|<IN/OUT>" cho lượt tự chấm.
    // Chỉ mục duy nhất trên cột này là chốt chặn cuối cùng khi hai yêu cầu tới
    // cùng lúc (bấm đúp, gửi lại khi mạng chập chờn). Bản ghi cũ để trống.
    dedupeKey: text("dedupe_key"),
  },
  (table) => [
    index("att_punches_employee_date_idx").on(table.employeeId, table.workDate),
    index("att_punches_date_idx").on(table.workDate),
    uniqueIndex("att_punches_dedupe_uidx").on(table.dedupeKey),
  ]
);

/* LỊCH TRỰC - ai trực ca nào, ngày nào. Một bản ghi là một suất trực.

   day_type được chốt lại ngay lúc phân lịch thay vì luôn tính lại từ danh mục
   ngày lễ. Lý do: danh mục ngày lễ có thể được bổ sung muộn (cấp trên cho nghỉ
   bù), mà bảng tổng hợp của tháng đã chốt thì không được tự đổi số liệu. Khi
   Quản trị muốn áp lại, có hành động "tính lại loại ngày" tường minh. */
export const attDutyAssignments = pgTable(
  "att_duty_assignments",
  {
    id: text("id").primaryKey(),
    dutyDate: text("duty_date").notNull(),
    shiftId: text("shift_id").notNull(),
    employeeId: text("employee_id").notNull(),
    // WEEKDAY | WEEKEND | HOLIDAY
    dayType: text("day_type").default("WEEKDAY"),
    // PLANNED | CANCELLED
    status: text("status").default("PLANNED"),
    // Suất trực này có được từ một lần đổi ca đã duyệt.
    swappedFromEmployeeId: text("swapped_from_employee_id"),
    /* Phạm vi được chốt lúc phân: điểm trạm, khoa/phòng, nơi làm việc và quy
       tắc đã sinh ra suất này. Chốt lại để cán bộ chuyển công tác về sau không
       làm đổi lịch sử phân công đã thực hiện. Suất cũ (trước khi có phân trực
       theo điểm trạm) để trống. */
    stationCode: text("station_code").references(() => stationRooms.stationCode),
    departmentId: text("department_id").references(() => attDepartments.id),
    workplaceId: text("workplace_id").references(() => attWorkplaces.id),
    ruleId: text("rule_id").references(() => attDutyRules.id, { onDelete: "set null" }),
    note: text("note"),
    createdBy: text("created_by"),
    createdAt: bigint("created_at", { mode: "number" }),
    updatedAt: bigint("updated_at", { mode: "number" }),
  },
  (table) => [
    uniqueIndex("att_duty_unique_idx").on(table.dutyDate, table.shiftId, table.employeeId),
    index("att_duty_date_idx").on(table.dutyDate),
    index("att_duty_employee_idx").on(table.employeeId),
    index("att_duty_station_date_idx").on(table.stationCode, table.dutyDate),
  ]
);

/* BẢN SAO LƯU LỊCH TRỰC - chụp lại toàn bộ suất trực của một tháng ngay trước
   khi bị xoá hàng loạt (trong cùng giao dịch với lệnh xoá), để có thể khôi phục
   đúng lịch cũ nếu xoá nhầm. Chỉ thêm mới, không sửa. */
export const attRosterSnapshots = pgTable(
  "att_roster_snapshots",
  {
    id: text("id").primaryKey(),
    // Dạng YYYY-MM.
    period: text("period").notNull(),
    // CLEAR_MONTH
    reason: text("reason").notNull(),
    rowCount: integer("row_count").notNull(),
    // Mảng JSON các dòng att_duty_assignments đã bị xoá, nguyên trạng.
    rows: text("rows").notNull(),
    // Thời điểm đã khôi phục từ bản này (trống = chưa khôi phục).
    restoredAt: bigint("restored_at", { mode: "number" }),
    restoredBy: text("restored_by"),
    createdBy: text("created_by"),
    createdByName: text("created_by_name"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [index("att_roster_snapshots_period_idx").on(table.period, table.createdAt)]
);

/* SỔ CHẤM TRỰC - cán bộ bấm nhận ca và kết ca trên suất trực đã được phân.
   Tách khỏi att_punches để không có phép cộng nào trộn lẫn hai loại công. */
export const attDutyLogs = pgTable(
  "att_duty_logs",
  {
    id: serial("id").primaryKey(),
    assignmentId: text("assignment_id").notNull(),
    employeeId: text("employee_id").notNull(),
    dutyDate: text("duty_date").notNull(),
    shiftId: text("shift_id").notNull(),
    checkInAt: bigint("check_in_at", { mode: "number" }),
    checkOutAt: bigint("check_out_at", { mode: "number" }),
    // Số giờ trực được ghi nhận. Lấy theo định mức của ca, không lấy hiệu giờ
    // thực bấm: cán bộ kết ca muộn 10 phút không làm tăng giờ trực của trạm.
    hours: real("hours"),
    device: text("device"),
    ip: text("ip"),
    // OPEN (đã nhận ca, chưa kết) | DONE | ADMIN (Quản trị ghi nhận thay)
    status: text("status").default("OPEN"),
    source: text("source").default("SELF"),
    note: text("note"),
    createdBy: text("created_by"),
    createdAt: bigint("created_at", { mode: "number" }),
    updatedAt: bigint("updated_at", { mode: "number" }),
    // --- Chống gian lận ------------------------------------------------------
    // ACTIVE | SUPERSEDED | VOIDED - như att_punches. Trigger att_duty_logs_guard
    // chỉ cho ghi giờ kết ca MỘT LẦN (từ trống sang có giá trị) và không cho sửa
    // giờ nhận ca, người trực, suất trực hay xoá bản ghi.
    state: text("state").default("ACTIVE"),
    supersededBy: integer("superseded_by"),
    adjustmentId: text("adjustment_id"),
    checkInAttemptId: integer("check_in_attempt_id"),
    checkOutAttemptId: integer("check_out_attempt_id"),
    riskLevel: text("risk_level"),
    // APPROVED | PENDING | REJECTED. Ca TỰ NHẬN không có lịch trực là PENDING và
    // chưa được tính công cho tới khi Người duyệt phê duyệt.
    approvalStatus: text("approval_status").default("APPROVED"),
    approvedBy: text("approved_by"),
    approvedByName: text("approved_by_name"),
    approvedAt: bigint("approved_at", { mode: "number" }),
    // Khoá chống nhận ca trùng: mã suất trực, cho lượt tự nhận ca.
    dedupeKey: text("dedupe_key"),
  },
  (table) => [
    index("att_duty_logs_employee_date_idx").on(table.employeeId, table.dutyDate),
    index("att_duty_logs_assignment_idx").on(table.assignmentId),
    uniqueIndex("att_duty_logs_dedupe_uidx").on(table.dedupeKey),
  ]
);

/* Đơn nghỉ phép. Loại nghỉ là MÃ tự do khớp với danh mục trong att_settings
   (khoá "leave_types"), nhờ đó trạm thêm loại nghỉ mới mà không phải di trú
   cơ sở dữ liệu. */
export const attLeaves = pgTable(
  "att_leaves",
  {
    id: text("id").primaryKey(),
    employeeId: text("employee_id").notNull(),
    leaveType: text("leave_type").notNull(),
    fromDate: text("from_date").notNull(),
    toDate: text("to_date").notNull(),
    // Số ngày nghỉ quy đổi (0.5 cho nửa ngày).
    days: real("days"),
    // FULL | MORNING | AFTERNOON
    session: text("session").default("FULL"),
    reason: text("reason"),
    attachment: text("attachment"),
    // PENDING | APPROVED | REJECTED | CANCELLED
    status: text("status").default("PENDING"),
    decidedBy: text("decided_by"),
    decidedByName: text("decided_by_name"),
    decidedAt: bigint("decided_at", { mode: "number" }),
    decisionNote: text("decision_note"),
    createdBy: text("created_by"),
    createdAt: bigint("created_at", { mode: "number" }),
    updatedAt: bigint("updated_at", { mode: "number" }),
  },
  (table) => [
    index("att_leaves_employee_idx").on(table.employeeId),
    index("att_leaves_range_idx").on(table.fromDate, table.toDate),
    index("att_leaves_status_idx").on(table.status),
  ]
);

/* Yêu cầu của cán bộ cần người phụ trách duyệt: điều chỉnh chấm công và đổi ca
   trực. Nội dung cụ thể nằm trong payload JSON vì hai loại yêu cầu có hình
   dạng khác nhau, nhưng luồng duyệt thì giống nhau hoàn toàn. */
export const attRequests = pgTable(
  "att_requests",
  {
    id: text("id").primaryKey(),
    // ADJUST_PUNCH | SWAP_DUTY
    kind: text("kind").notNull(),
    employeeId: text("employee_id").notNull(),
    targetDate: text("target_date"),
    payload: text("payload"),
    reason: text("reason"),
    // PENDING | APPROVED | REJECTED | CANCELLED
    status: text("status").default("PENDING"),
    decidedBy: text("decided_by"),
    decidedByName: text("decided_by_name"),
    decidedAt: bigint("decided_at", { mode: "number" }),
    decisionNote: text("decision_note"),
    createdAt: bigint("created_at", { mode: "number" }),
    updatedAt: bigint("updated_at", { mode: "number" }),
  },
  (table) => [
    index("att_requests_status_idx").on(table.status),
    index("att_requests_employee_idx").on(table.employeeId),
  ]
);

/* Kỳ bảng công tháng. Khoá kỳ (status = LOCKED) là chốt cuối cùng: mọi đường
   ghi dữ liệu của tháng đó đều bị máy chủ từ chối, kể cả đường của Quản trị. */
export const attPeriods = pgTable("att_periods", {
  // Dạng YYYY-MM.
  id: text("id").primaryKey(),
  // OPEN | LOCKED
  status: text("status").default("OPEN"),
  lockedBy: text("locked_by"),
  lockedByName: text("locked_by_name"),
  lockedAt: bigint("locked_at", { mode: "number" }),
  note: text("note"),
  updatedAt: bigint("updated_at", { mode: "number" }),
});

/* Thông báo trong phân hệ: yêu cầu được duyệt/từ chối, lịch trực mới, nhắc
   chưa chấm công. Gắn theo cán bộ chứ không theo tài khoản, để người được cấp
   tài khoản muộn vẫn đọc được thông báo cũ của mình. */
export const attNotifications = pgTable(
  "att_notifications",
  {
    id: serial("id").primaryKey(),
    employeeId: text("employee_id").notNull(),
    title: text("title").notNull(),
    body: text("body"),
    kind: text("kind").default("INFO"),
    refId: text("ref_id"),
    readAt: bigint("read_at", { mode: "number" }),
    ts: bigint("ts", { mode: "number" }).notNull(),
  },
  (table) => [index("att_notifications_employee_ts_idx").on(table.employeeId, table.ts)]
);

/* LỊCH SỬ THAO TÁC. Mọi đường ghi của phân hệ đều đi qua đây - không có ngoại
   lệ cho Quản trị. Đây là điều kiện để bảng công có giá trị đối chiếu: một con
   số bị sửa mà không ai biết ai sửa thì cả bảng mất tin cậy. */
export const attAudits = pgTable(
  "att_audits",
  {
    id: serial("id").primaryKey(),
    entity: text("entity").notNull(),
    entityId: text("entity_id"),
    action: text("action").notNull(),
    field: text("field"),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    actorId: text("actor_id"),
    actorName: text("actor_name"),
    actorUsername: text("actor_username"),
    ip: text("ip"),
    // Thời gian SERVER. Trigger att_audits_chain ghi đè bằng đồng hồ của cơ sở
    // dữ liệu, nên mã ứng dụng có truyền gì vào cũng không đổi được.
    ts: bigint("ts", { mode: "number" }).notNull(),
    // --- Nhật ký bất biến ----------------------------------------------------
    userAgent: text("user_agent"),
    deviceId: text("device_id"),
    reason: text("reason"),
    approverId: text("approver_id"),
    approverName: text("approver_name"),
    // Chuỗi băm liên hoàn: hash = sha256(prev_hash | nội dung dòng). Sửa hay xoá
    // một dòng ở giữa (nếu có ai vượt được trigger) sẽ làm đứt chuỗi từ đó trở đi.
    seq: bigint("seq", { mode: "number" }),
    prevHash: text("prev_hash"),
    hash: text("hash"),
  },
  (table) => [
    index("att_audits_entity_ts_idx").on(table.entity, table.ts),
    index("att_audits_ts_idx").on(table.ts),
    index("att_audits_seq_idx").on(table.seq),
  ]
);

/* VAI TRÒ TUỲ CHỈNH của phân hệ chấm công. Ba vai trò hệ thống (STAFF, MANAGER,
   ADMIN) được định nghĩa trong mã và không lưu ở đây; bảng này chứa những vai
   trò Quản trị tự tạo thêm (ví dụ "Thư ký bảng công", "Điều dưỡng trưởng"),
   mỗi vai trò là một tập quyền chức năng cộng với phạm vi dữ liệu.
   att_employees.attendance_role trỏ tới cột code của bảng này. */
export const attRoles = pgTable(
  "att_roles",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    // SELF (chỉ chính mình) | DEPARTMENT (bộ phận của mình) | ALL (toàn đơn vị)
    scope: text("scope").default("SELF"),
    // Mảng JSON các mã quyền, ví dụ ["approvals.decide","roster.manage"].
    permissions: text("permissions").default("[]"),
    displayOrder: integer("display_order").default(0),
    status: text("status").default("ACTIVE"),
    createdBy: text("created_by"),
    createdAt: bigint("created_at", { mode: "number" }),
    updatedAt: bigint("updated_at", { mode: "number" }),
  },
  (table) => [uniqueIndex("att_roles_code_uidx").on(table.code)]
);

/* =============================================================================
   CHỐNG GIAN LẬN CHẤM CÔNG - CHẤM TRỰC

   Nguyên tắc chung của nhóm bảng dưới đây:
     - Mọi lượt chấm (kể cả lượt bị từ chối) để lại một dòng bằng chứng trong
       att_attempts: giờ server, IP, thiết bị, GPS, khoảng cách, selfie, QR,
       danh sách tín hiệu và mức GREEN / YELLOW / RED.
     - GREEN = hợp lệ, YELLOW = cần người kiểm tra, RED = từ chối kỹ thuật. Hệ
       thống KHÔNG kết luận gian lận; người xử lý cảnh báo mới kết luận.
     - att_attempts, att_adjustments, att_audits là sổ bất biến: trigger ở cơ sở
       dữ liệu chặn UPDATE / DELETE / TRUNCATE.
   ========================================================================== */

/* Thiết bị đã đăng ký của từng tài khoản. Khoá của thiết bị là cặp khoá ECDSA
   P-256 sinh trong trình duyệt ở dạng KHÔNG XUẤT ĐƯỢC (non-extractable): sao
   chép localStorage hay dùng DevTools cũng không mang được khoá riêng sang máy
   khác. Máy chủ chỉ giữ khoá công khai và dấu vân tay (device_hash). */
export const attDevices = pgTable(
  "att_devices",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    employeeId: text("employee_id"),
    // sha256 của khoá công khai - định danh thiết bị, không phải dữ liệu cá nhân.
    deviceHash: text("device_hash").notNull(),
    publicKey: text("public_key").notNull(),
    label: text("label"),
    platform: text("platform"),
    userAgent: text("user_agent"),
    // PENDING | APPROVED | REJECTED | REVOKED
    status: text("status").default("PENDING"),
    requestReason: text("request_reason"),
    registrationAttemptId: integer("registration_attempt_id"),
    firstIp: text("first_ip"),
    lastIp: text("last_ip"),
    createdAt: bigint("created_at", { mode: "number" }),
    lastSeenAt: bigint("last_seen_at", { mode: "number" }),
    decidedBy: text("decided_by"),
    decidedByName: text("decided_by_name"),
    decidedAt: bigint("decided_at", { mode: "number" }),
    decisionNote: text("decision_note"),
  },
  (table) => [
    uniqueIndex("att_devices_user_hash_uidx").on(table.userId, table.deviceHash),
    index("att_devices_hash_idx").on(table.deviceHash),
    index("att_devices_status_idx").on(table.status),
  ]
);

/* Phiên đăng nhập. Mỗi phiếu JWT mang một jti trỏ về đây, nhờ vậy phiên thu
   hồi được ngay (đăng xuất, đăng nhập nơi khác, nghi bị đánh cắp phiếu) thay vì
   phải chờ hết hạn 8 giờ. */
export const authSessions = pgTable(
  "auth_sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    ip: text("ip"),
    userAgent: text("user_agent"),
    deviceHash: text("device_hash"),
    lastIp: text("last_ip"),
    ipChanges: integer("ip_changes").default(0),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    lastSeenAt: bigint("last_seen_at", { mode: "number" }),
    expiresAt: bigint("expires_at", { mode: "number" }).notNull(),
    revokedAt: bigint("revoked_at", { mode: "number" }),
    revokedReason: text("revoked_reason"),
  },
  (table) => [index("auth_sessions_user_idx").on(table.userId, table.createdAt)]
);

/* Bộ đếm giới hạn tần suất (rate limit) theo cửa sổ cố định. */
export const authRateLimits = pgTable("auth_rate_limits", {
  key: text("key").primaryKey(),
  windowStart: bigint("window_start", { mode: "number" }).notNull(),
  count: integer("count").notNull().default(0),
});

/* Thử thách dùng MỘT LẦN do máy chủ phát trước mỗi lượt chấm: chống phát lại
   yêu cầu (replay), buộc lượt chấm phải diễn ra trực tiếp trong vài chục giây,
   và mang theo động tác liveness mà người chấm phải làm trước camera. */
export const attNonces = pgTable(
  "att_nonces",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    employeeId: text("employee_id"),
    purpose: text("purpose").notNull(),
    challenge: text("challenge"),
    issuedAt: bigint("issued_at", { mode: "number" }).notNull(),
    expiresAt: bigint("expires_at", { mode: "number" }).notNull(),
    usedAt: bigint("used_at", { mode: "number" }),
    ip: text("ip"),
  },
  (table) => [index("att_nonces_expires_idx").on(table.expiresAt)]
);

/* Mã QR động hiển thị tại Trạm. Chỉ lưu dấu băm của mã, không lưu mã rõ. */
export const attQrTokens = pgTable(
  "att_qr_tokens",
  {
    id: text("id").primaryKey(),
    codeHash: text("code_hash").notNull(),
    issuedBy: text("issued_by"),
    issuedAt: bigint("issued_at", { mode: "number" }).notNull(),
    expiresAt: bigint("expires_at", { mode: "number" }).notNull(),
    usedAt: bigint("used_at", { mode: "number" }),
    usedByEmployeeId: text("used_by_employee_id"),
  },
  (table) => [
    uniqueIndex("att_qr_tokens_code_uidx").on(table.codeHash),
    index("att_qr_tokens_expires_idx").on(table.expiresAt),
  ]
);

/* SỔ BẰNG CHỨNG - mọi lượt chấm công / chấm trực / đăng ký thiết bị, được chấp
   nhận hay bị từ chối. Bất biến. */
export const attAttempts = pgTable(
  "att_attempts",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    employeeId: text("employee_id"),
    // PUNCH_IN | PUNCH_OUT | DUTY_IN | DUTY_OUT | DEVICE_REGISTER
    kind: text("kind").notNull(),
    // Giờ SERVER - nguồn duy nhất quyết định giờ chấm.
    serverTs: bigint("server_ts", { mode: "number" }).notNull(),
    workDate: text("work_date"),
    // ACCEPTED | REJECTED
    result: text("result").notNull(),
    riskLevel: text("risk_level").notNull(),
    // Mảng JSON [{code, level, message}] - lý do của mức rủi ro.
    reasons: text("reasons"),
    rejectMessage: text("reject_message"),
    deviceId: text("device_id"),
    deviceHash: text("device_hash"),
    deviceSignatureOk: text("device_signature_ok"),
    sessionId: text("session_id"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    // Vị trí chỉ được lấy MỘT LẦN tại thời điểm chấm, không theo dõi liên tục.
    lat: real("lat"),
    lng: real("lng"),
    accuracyM: real("accuracy_m"),
    distanceM: real("distance_m"),
    geofenceOk: text("geofence_ok"),
    locationAgeMs: integer("location_age_ms"),
    ipGeo: text("ip_geo"),
    clientTs: bigint("client_ts", { mode: "number" }),
    clockSkewMs: integer("clock_skew_ms"),
    // Khoá ảnh selfie trong Netlify Blobs (kho riêng tư) + dấu băm để phát hiện
    // dùng lại ảnh cũ.
    selfieKey: text("selfie_key"),
    selfieSha256: text("selfie_sha256"),
    selfieDhash: text("selfie_dhash"),
    livenessResult: text("liveness_result"),
    faceScore: real("face_score"),
    aiVerdict: text("ai_verdict"),
    qrTokenId: text("qr_token_id"),
    nonceId: text("nonce_id"),
    refType: text("ref_type"),
    refId: text("ref_id"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("att_attempts_employee_ts_idx").on(table.employeeId, table.serverTs),
    index("att_attempts_ts_idx").on(table.serverTs),
    index("att_attempts_device_idx").on(table.deviceHash),
    index("att_attempts_sha_idx").on(table.selfieSha256),
  ]
);

/* BẢN GHI ĐIỀU CHỈNH - đầy đủ luồng: người đề nghị → lý do → người phê duyệt
   → thời gian phê duyệt → dữ liệu trước → dữ liệu sau. Bản gốc được giữ
   nguyên và chỉ chuyển trạng thái SUPERSEDED/VOIDED. Bất biến. */
export const attAdjustments = pgTable(
  "att_adjustments",
  {
    id: text("id").primaryKey(),
    // PUNCH | DUTY_LOG
    targetType: text("target_type").notNull(),
    // CREATE (bổ sung) | REPLACE (thay thế) | VOID (huỷ hiệu lực)
    operation: text("operation").notNull(),
    originalId: integer("original_id"),
    newRecordId: integer("new_record_id"),
    employeeId: text("employee_id").notNull(),
    workDate: text("work_date"),
    requestId: text("request_id"),
    beforeData: text("before_data"),
    afterData: text("after_data"),
    reason: text("reason").notNull(),
    requestedBy: text("requested_by"),
    requestedByName: text("requested_by_name"),
    requestedAt: bigint("requested_at", { mode: "number" }),
    approvedBy: text("approved_by"),
    approvedByName: text("approved_by_name"),
    approvedAt: bigint("approved_at", { mode: "number" }),
    selfApproved: text("self_approved").default("false"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("att_adjustments_employee_idx").on(table.employeeId, table.workDate),
    index("att_adjustments_created_idx").on(table.createdAt),
  ]
);

/* CẢNH BÁO AN TOÀN CHẤM CÔNG. Mỗi cảnh báo có: mức độ, người liên quan, thời
   gian, nguyên nhân, dữ liệu chứng minh, trạng thái xử lý, người xử lý, kết quả. */
export const attAlerts = pgTable(
  "att_alerts",
  {
    id: serial("id").primaryKey(),
    // YELLOW | RED
    level: text("level").notNull(),
    category: text("category").notNull(),
    employeeId: text("employee_id"),
    userId: text("user_id"),
    deviceHash: text("device_hash"),
    attemptId: integer("attempt_id"),
    title: text("title").notNull(),
    cause: text("cause"),
    evidence: text("evidence"),
    day: text("day").notNull(),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    // OPEN | REVIEWING | RESOLVED | DISMISSED
    status: text("status").default("OPEN"),
    handledBy: text("handled_by"),
    handledByName: text("handled_by_name"),
    handledAt: bigint("handled_at", { mode: "number" }),
    // VALID (hợp lệ, không vi phạm) | VIOLATION (xác nhận vi phạm) | TECHNICAL (lỗi kỹ thuật) | OTHER
    resolution: text("resolution"),
    resolutionNote: text("resolution_note"),
    // Chống sinh cảnh báo lặp cho cùng một hiện tượng trong cùng ngày.
    dedupeKey: text("dedupe_key"),
  },
  (table) => [
    index("att_alerts_day_idx").on(table.day),
    index("att_alerts_status_idx").on(table.status),
    index("att_alerts_employee_idx").on(table.employeeId),
    uniqueIndex("att_alerts_dedupe_uidx").on(table.dedupeKey),
  ]
);

/* Mẫu đối chiếu khuôn mặt của cán bộ: vector đặc trưng tính ở MÁY CHỦ từ ảnh
   selfie tham chiếu (được duyệt cùng thiết bị), cùng khoá ảnh tham chiếu trong
   Blobs. Chỉ Quản trị xem được ảnh; vector không bao giờ trả ra giao diện. */
export const attFaceTemplates = pgTable("att_face_templates", {
  employeeId: text("employee_id").primaryKey(),
  vector: text("vector").notNull(),
  dhash: text("dhash"),
  referenceKey: text("reference_key"),
  sourceAttemptId: integer("source_attempt_id"),
  enrolledBy: text("enrolled_by"),
  enrolledByName: text("enrolled_by_name"),
  enrolledAt: bigint("enrolled_at", { mode: "number" }),
  status: text("status").default("ACTIVE"),
});

/* ===========================================================================
   PHÂN TRỰC THEO ĐIỂM TRẠM, KHOA/PHÒNG VÀ NƠI LÀM VIỆC

   Tái sử dụng hai danh mục đã có: điểm trạm (station_rooms, do CMS quản lý) và
   khoa/phòng (att_departments). Chỉ bổ sung danh mục còn thiếu là nơi làm
   việc. Mọi liên kết đi theo mã định danh có khoá ngoại, không theo tên.
   =========================================================================== */

/* Nơi làm việc cụ thể (phòng khám, buồng tiêm, quầy thuốc...). Luôn thuộc đúng
   một điểm trạm; khoa/phòng là tuỳ chọn. */
export const attWorkplaces = pgTable(
  "att_workplaces",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    stationCode: text("station_code").notNull().references(() => stationRooms.stationCode),
    departmentId: text("department_id").references(() => attDepartments.id),
    note: text("note"),
    displayOrder: integer("display_order").default(0),
    // ACTIVE | INACTIVE
    status: text("status").default("ACTIVE"),
    createdAt: bigint("created_at", { mode: "number" }),
    updatedAt: bigint("updated_at", { mode: "number" }),
  },
  (table) => [
    uniqueIndex("att_workplaces_code_uidx").on(table.code),
    index("att_workplaces_station_idx").on(table.stationCode),
  ]
);

/* Nhóm trực - tập cán bộ cùng luân phiên một loại ca, thuộc một điểm trạm. */
export const attDutyGroups = pgTable(
  "att_duty_groups",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    stationCode: text("station_code").notNull().references(() => stationRooms.stationCode),
    note: text("note"),
    status: text("status").default("ACTIVE"),
    createdAt: bigint("created_at", { mode: "number" }),
    updatedAt: bigint("updated_at", { mode: "number" }),
  },
  (table) => [uniqueIndex("att_duty_groups_code_uidx").on(table.code)]
);

/* Thành viên nhóm trực - danh sách do Quản trị phê duyệt. Một cán bộ thuộc
   nhiều nhóm chỉ được tính khi cấu hình phạm vi cho phép (allowMultiGroup). */
export const attDutyGroupMembers = pgTable(
  "att_duty_group_members",
  {
    id: text("id").primaryKey(),
    groupId: text("group_id").notNull().references(() => attDutyGroups.id, { onDelete: "cascade" }),
    employeeId: text("employee_id").notNull().references(() => attEmployees.id, { onDelete: "cascade" }),
    // APPROVED | REVOKED
    status: text("status").default("APPROVED"),
    approvedBy: text("approved_by"),
    approvedByName: text("approved_by_name"),
    approvedAt: bigint("approved_at", { mode: "number" }),
    createdAt: bigint("created_at", { mode: "number" }),
  },
  (table) => [
    uniqueIndex("att_duty_group_members_uidx").on(table.groupId, table.employeeId),
    index("att_duty_group_members_employee_idx").on(table.employeeId),
  ]
);

/* Lịch sử công tác theo ngày hiệu lực: từ effective_from cán bộ thuộc điểm
   trạm / khoa phòng / nơi làm việc nào. Hiệu lực tới ngày trước bản ghi kế
   tiếp. Chỉ thêm mới (hoặc thay bản ghi cùng ngày hiệu lực), không sửa quá khứ. */
export const attEmployeePostings = pgTable(
  "att_employee_postings",
  {
    id: text("id").primaryKey(),
    employeeId: text("employee_id").notNull().references(() => attEmployees.id, { onDelete: "cascade" }),
    stationCode: text("station_code").references(() => stationRooms.stationCode),
    departmentId: text("department_id").references(() => attDepartments.id),
    workplaceId: text("workplace_id").references(() => attWorkplaces.id),
    effectiveFrom: text("effective_from").notNull(),
    reason: text("reason"),
    createdBy: text("created_by"),
    createdByName: text("created_by_name"),
    createdAt: bigint("created_at", { mode: "number" }),
  },
  (table) => [uniqueIndex("att_employee_postings_uidx").on(table.employeeId, table.effectiveFrom)]
);

/* Quyết định điều động / trực chéo sang điểm trạm khác. Chỉ có hiệu lực khi đã
   được Quản trị hệ thống xác nhận (APPROVED) và trong khoảng ngày ghi nhận. */
export const attSecondments = pgTable(
  "att_secondments",
  {
    id: text("id").primaryKey(),
    employeeId: text("employee_id").notNull().references(() => attEmployees.id, { onDelete: "cascade" }),
    stationCode: text("station_code").notNull().references(() => stationRooms.stationCode),
    workplaceId: text("workplace_id").references(() => attWorkplaces.id),
    validFrom: text("valid_from").notNull(),
    validTo: text("valid_to").notNull(),
    decisionRef: text("decision_ref"),
    reason: text("reason"),
    // PENDING | APPROVED | REVOKED
    status: text("status").default("PENDING"),
    requestedBy: text("requested_by"),
    requestedByName: text("requested_by_name"),
    approvedBy: text("approved_by"),
    approvedByName: text("approved_by_name"),
    approvedAt: bigint("approved_at", { mode: "number" }),
    createdAt: bigint("created_at", { mode: "number" }),
    updatedAt: bigint("updated_at", { mode: "number" }),
  },
  (table) => [index("att_secondments_employee_idx").on(table.employeeId, table.validFrom)]
);

/* Quy tắc phân trực theo phạm vi: tại điểm trạm X (và khoa/phòng, nơi làm
   việc, nhóm trực nếu có), ca Y cần bao nhiêu người cho từng ngày trong tuần
   và ngày lễ, trong khoảng ngày áp dụng. Nhiều quy tắc cùng phạm vi + ca +
   ngày thì quy tắc có độ ưu tiên cao hơn thắng; bằng nhau là xung đột. */
export const attDutyRules = pgTable(
  "att_duty_rules",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    stationCode: text("station_code").notNull().references(() => stationRooms.stationCode),
    departmentId: text("department_id").references(() => attDepartments.id),
    workplaceId: text("workplace_id").references(() => attWorkplaces.id),
    dutyGroupId: text("duty_group_id").references(() => attDutyGroups.id),
    shiftId: text("shift_id").notNull().references(() => attShifts.id),
    // Mảng JSON 7 số (CN..T7): số người cần cho từng thứ trong tuần.
    weekdayHeadcount: text("weekday_headcount").notNull(),
    // Số người ngày lễ/Tết. NULL = theo thứ trong tuần của ngày đó.
    holidayHeadcount: integer("holiday_headcount"),
    effectiveFrom: text("effective_from").notNull(),
    effectiveTo: text("effective_to"),
    // Mảng JSON att_employees.id. Rỗng = mọi cán bộ khớp phạm vi.
    eligibleEmployeeIds: text("eligible_employee_ids").default("[]"),
    // Cho phép cán bộ trạm khác có tên trong danh sách đủ điều kiện trực tại đây.
    allowCrossStation: text("allow_cross_station").default("false"),
    // Giới hạn riêng của điểm (NULL = theo quy tắc chung).
    maxPerMonth: integer("max_per_month"),
    maxWeekendHolidayPerMonth: integer("max_weekend_holiday_per_month"),
    priority: integer("priority").default(0),
    // ACTIVE | LOCKED
    status: text("status").default("ACTIVE"),
    note: text("note"),
    createdBy: text("created_by"),
    createdAt: bigint("created_at", { mode: "number" }),
    updatedAt: bigint("updated_at", { mode: "number" }),
  },
  (table) => [index("att_duty_rules_station_idx").on(table.stationCode, table.shiftId)]
);

/* Lượt xem THẬT của nội dung công khai: mỗi lần người dân mở cửa sổ đọc một
   bản tin, trình duyệt gửi /api/views và dòng tương ứng tăng 1. Khoá dạng
   "<loại>:<id>" (ví dụ "news:N3") để sau này đếm thêm loại khác không cần
   đổi bảng. Không lưu IP hay thông tin người đọc. */
export const contentViews = pgTable("content_views", {
  key: text("key").primaryKey(),
  count: bigint("count", { mode: "number" }).notNull().default(0),
  updatedAt: bigint("updated_at", { mode: "number" }),
});
