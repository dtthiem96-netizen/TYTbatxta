/* ===========================================================================
   PHÂN HỆ CHẤM CÔNG - CHẤM TRỰC ĐIỆN TỬ NỘI BỘ
   Trạm Y tế Bát Xát - giao diện người dùng (chamcong.html)

   Tệp này CHỈ lo phần nhìn và phần gọi API. Mọi quy tắc nghiệp vụ đều do máy
   chủ quyết định và quyết định lại từ đầu ở mỗi lượt gọi:

     /api/attendance           cán bộ tự chấm công, chấm trực, gửi đơn
     /api/attendance/admin     danh mục, lịch trực, duyệt, khoá kỳ
     /api/attendance/reports   bảng công tháng, bảng trực tháng, tổng hợp

   Vì vậy giao diện ẩn/hiện chức năng theo vai trò là để cho gọn mắt, KHÔNG
   phải là lớp bảo vệ: người dùng có sửa HTML hay gọi thẳng API cũng không vượt
   được phạm vi của mình, cũng không ghi được vào kỳ đã khoá.

   Hai điểm đáng lưu ý khi đọc tiếp:
     - Không có thuộc tính onclick nào trong chamcong.html. Nút tĩnh gắn bằng
       addEventListener, danh sách sinh động dùng một bộ nghe uỷ nhiệm đọc
       data-cc-act. Nhờ vậy nội dung do máy chủ trả về không bao giờ trở thành
       mã chạy được, và đổi tên hàm cũng không làm nút chết lặng.
     - Mọi chuỗi từ máy chủ đi qua esc() trước khi ghép vào HTML.
   =========================================================================== */
(function () {
  'use strict';

  // -------------------------------------------------------------------------
  //  Trạng thái của trang
  // -------------------------------------------------------------------------

  /* Phiếu phiên giữ trong localStorage, không phải sessionStorage như Module
     Bác sĩ tuyến trên: phân hệ này được cài về màn hình chính điện thoại riêng
     của từng cán bộ và mở lại nhiều lần trong ngày, bắt đăng nhập lại mỗi lần
     mở là không dùng được. Rủi ro được chặn hai đầu: phiếu chỉ sống 8 giờ do
     máy chủ cấp, và nút Đăng xuất xoá ngay lập tức. */
  var SESSION_KEY = 'tyt-chamcong-session';

  var S = {
    session: null,
    me: null,
    role: 'STAFF',
    permissions: [],     // mã quyền của vai trò đang đăng nhập; ['*'] = Quản trị hệ thống
    roles: [],           // danh mục vai trò (hệ thống + tuỳ chỉnh) để hiện nhãn
    settings: null,
    shifts: [],
    holidays: [],
    today: null,
    departments: [],
    employees: [],
    counters: { unreadNotifications: 0, pendingRequests: 0 },
    view: 'home',
    adminTab: 'employees',
    secTab: 'dashboard',
    clockOffset: 0,      // lệch giữa đồng hồ máy chủ và đồng hồ thiết bị
    report: null,        // dữ liệu báo cáo đang xem, dùng cho Excel và bản in
    rosterData: null,
    detail: null,        // ngữ cảnh hộp thoại chi tiết đang mở
    installEvent: null
  };

  /* Trạng thái của lớp xác minh hiện diện (khoá thiết bị, camera, thiết bị hiện tại). */
  var SEC = {
    keyPromise: null, keyPair: null, publicJwk: null, deviceHash: '',
    device: null, deviceError: '', requirements: null,
    stream: null, scanTimer: null, pendingReject: null, busy: false, retry: null,
    pendingQr: null
  };

  var WEEKDAY_NAMES = ['Chủ nhật', 'Thứ hai', 'Thứ ba', 'Thứ tư', 'Thứ năm', 'Thứ sáu', 'Thứ bảy'];
  var WEEKDAY_SHORT = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
  var MONTH_NAMES = ['Tháng 1', 'Tháng 2', 'Tháng 3', 'Tháng 4', 'Tháng 5', 'Tháng 6',
    'Tháng 7', 'Tháng 8', 'Tháng 9', 'Tháng 10', 'Tháng 11', 'Tháng 12'];

  var DAY_TYPE_LABEL = { WEEKDAY: 'Ngày thường', WEEKEND: 'Cuối tuần', HOLIDAY: 'Ngày lễ' };
  var DAY_TYPE_CLASS = { WEEKDAY: 'cc-day-weekday', WEEKEND: 'cc-day-weekend', HOLIDAY: 'cc-day-holiday' };
  var LEAVE_GROUP_LABEL = { ANNUAL: 'Nghỉ phép năm', OTHER: 'Nghỉ khác', WORK: 'Không tính là nghỉ (công tác, đi học...)' };
  var STATUS_LABEL = {
    PENDING: 'Đang chờ duyệt', APPROVED: 'Đã duyệt', REJECTED: 'Đã từ chối', CANCELLED: 'Đã thu hồi'
  };
  var STATUS_CLASS = {
    PENDING: 'bg-amber-100 text-amber-800', APPROVED: 'bg-emerald-100 text-emerald-800',
    REJECTED: 'bg-red-100 text-red-800', CANCELLED: 'bg-slate-100 text-slate-600'
  };
  var KIND_LABEL = { ADJUST_PUNCH: 'Điều chỉnh chấm công', SWAP_DUTY: 'Đổi ca trực', ADMIN_ADJUST: 'Điều chỉnh do Quản trị lập (chờ người thứ hai duyệt)' };
  var ROLE_LABEL = { STAFF: 'Cán bộ / nhân viên', LEADER: 'Phụ trách khoa/phòng', DEPUTY_DIRECTOR: 'Phó giám đốc', MANAGER: 'Phụ trách khoa / bộ phận', ADMIN: 'Quản trị hệ thống' };
  var SCOPE_LABEL = { SELF: 'Chỉ bản thân', DEPARTMENT: 'Bộ phận của mình', ALL: 'Toàn đơn vị' };

  /** Vai trò đang đăng nhập có quyền chức năng này không (máy chủ vẫn kiểm tra lại). */
  function can(permission) {
    return S.role === 'ADMIN' || (S.permissions || []).indexOf('*') !== -1 ||
      (S.permissions || []).indexOf(permission) !== -1;
  }

  /** Nạp nhãn vai trò (kể cả vai trò tuỳ chỉnh) từ dữ liệu khởi động. */
  function applyRoles(roles) {
    S.roles = roles || [];
    S.roles.forEach(function (r) { ROLE_LABEL[r.code] = r.name; });
  }

  // -------------------------------------------------------------------------
  //  Tiện ích chung
  // -------------------------------------------------------------------------

  function el(id) { return document.getElementById(id); }
  function qs(selector, root) { return (root || document).querySelector(selector); }
  function qsa(selector, root) { return Array.prototype.slice.call((root || document).querySelectorAll(selector)); }

  /** Chặn HTML lọt vào trang qua dữ liệu: dùng cho MỌI chuỗi đưa vào innerHTML. */
  function esc(value) {
    if (value === null || value === undefined) return '';
    return String(value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function num(value, fallback) {
    var n = Number(value);
    return isFinite(n) ? n : (fallback || 0);
  }

  /** Số hiển thị trên bảng công: bỏ phần thập phân vô nghĩa (8.00 -> 8). */
  function fmtNum(value) {
    var n = Math.round(num(value, 0) * 100) / 100;
    if (!n) return '0';
    return String(n).replace('.', ',');
  }

  function fmtDateVN(iso) {
    if (!iso || String(iso).length < 10) return '';
    var p = String(iso).slice(0, 10).split('-');
    return p[2] + '/' + p[1] + '/' + p[0];
  }

  function fmtTimestamp(ms) {
    if (!ms) return '';
    var d = new Date(Number(ms));
    try {
      return d.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false });
    } catch (err) {
      return d.toISOString();
    }
  }

  /** Ngày theo giờ Việt Nam, lấy từ đồng hồ máy chủ để không lệch múi giờ thiết bị. */
  function vnNow() {
    return new Date(Date.now() + S.clockOffset);
  }

  function vnParts() {
    var fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    });
    var out = {};
    fmt.formatToParts(vnNow()).forEach(function (part) { out[part.type] = part.value; });
    return out;
  }

  function currentPeriod() {
    var p = vnParts();
    return p.year + '-' + p.month;
  }

  function todayIso() {
    var p = vnParts();
    return p.year + '-' + p.month + '-' + p.day;
  }

  function periodLabel(period) {
    if (!period || period.length < 7) return '';
    return 'Tháng ' + Number(period.slice(5, 7)) + ' năm ' + period.slice(0, 4);
  }

  function daysInPeriod(period) {
    var y = Number(period.slice(0, 4));
    var m = Number(period.slice(5, 7));
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
  }

  function periodOfDate(iso) { return String(iso || '').slice(0, 7); }

  function shiftPeriod(period, delta) {
    var y = Number(period.slice(0, 4));
    var m = Number(period.slice(5, 7)) + delta;
    while (m < 1) { m += 12; y -= 1; }
    while (m > 12) { m -= 12; y += 1; }
    return y + '-' + String(m).padStart(2, '0');
  }

  function badge(text, classes) {
    return '<span class="inline-block px-2 py-0.5 rounded-full text-xs font-semibold ' + classes + '">' + esc(text) + '</span>';
  }

  function statusBadge(status) {
    var key = String(status || 'PENDING').toUpperCase();
    return badge(STATUS_LABEL[key] || key, STATUS_CLASS[key] || 'bg-slate-100 text-slate-600');
  }

  function emptyBox(text) {
    return '<p class="text-sm text-slate-400 italic py-3 text-center">' + esc(text) + '</p>';
  }

  function spinner(text) {
    return '<p class="text-sm text-slate-500 py-6 text-center"><i class="fas fa-circle-notch fa-spin mr-2"></i>' +
      esc(text || 'Đang tải dữ liệu...') + '</p>';
  }

  // -------------------------------------------------------------------------
  //  Thông báo ngắn
  // -------------------------------------------------------------------------

  function toast(message, kind, durationMs) {
    var host = el('ccToast');
    if (!host) return;
    var palette = {
      success: 'bg-emerald-600', error: 'bg-red-600', warn: 'bg-amber-600', info: 'bg-slate-800'
    };
    var icon = { success: 'fa-circle-check', error: 'fa-circle-exclamation', warn: 'fa-triangle-exclamation', info: 'fa-circle-info' };
    var box = document.createElement('div');
    box.className = 'text-white px-4 py-3 rounded-xl shadow-2xl text-sm flex items-start gap-2 ' +
      (palette[kind] || palette.info);
    box.innerHTML = '<i class="fas ' + (icon[kind] || icon.info) + ' mt-0.5"></i><span class="flex-1">' + esc(message) + '</span>';
    host.appendChild(box);
    setTimeout(function () {
      box.style.transition = 'opacity .3s';
      box.style.opacity = '0';
      setTimeout(function () { if (box.parentNode) box.parentNode.removeChild(box); }, 300);
    }, durationMs || (kind === 'error' ? 6000 : 3500));
  }

  // -------------------------------------------------------------------------
  //  Hộp thoại
  // -------------------------------------------------------------------------

  var modalSubmit = null;

  function openModal(title, bodyHtml, onSubmit) {
    el('ccModalTitle').textContent = title;
    el('ccModalBody').innerHTML = bodyHtml;
    var panel = el('ccModalPanel');
    if (panel) { panel.classList.add('max-w-2xl'); panel.classList.remove('max-w-6xl'); }
    modalSubmit = onSubmit || null;
    el('ccModal').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    var first = qs('input:not([type=hidden]), select, textarea', el('ccModalBody'));
    if (first && window.innerWidth >= 768) first.focus();
  }

  function closeModal() {
    stopCamera(true);
    el('ccModal').classList.add('hidden');
    el('ccModalBody').innerHTML = '';
    modalSubmit = null;
    document.body.style.overflow = '';
  }

  /** Đọc giá trị các trường trong hộp thoại theo thuộc tính name. */
  function modalValues() {
    var out = {};
    qsa('[name]', el('ccModalBody')).forEach(function (field) {
      var name = field.getAttribute('name');
      if (field.type === 'checkbox') out[name] = field.checked;
      else if (field.type === 'radio') { if (field.checked) out[name] = field.value; }
      else out[name] = field.value;
    });
    return out;
  }

  /** Khối biểu mẫu dùng lại: nhãn + trường. */
  function field(label, inputHtml, hint) {
    return '<div class="mb-3">' +
      '<label class="block text-xs font-semibold text-slate-600 mb-1">' + esc(label) + '</label>' +
      inputHtml +
      (hint ? '<p class="text-[11px] text-slate-500 mt-1">' + esc(hint) + '</p>' : '') +
      '</div>';
  }

  var INPUT_CLASS = 'w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-medical-500 focus:border-medical-500 outline-none';

  function input(name, value, type, attrs) {
    return '<input name="' + esc(name) + '" type="' + (type || 'text') + '" value="' + esc(value == null ? '' : value) +
      '" class="' + INPUT_CLASS + '" ' + (attrs || '') + '>';
  }

  function textarea(name, value, rows) {
    return '<textarea name="' + esc(name) + '" rows="' + (rows || 3) + '" class="' + INPUT_CLASS + '">' +
      esc(value == null ? '' : value) + '</textarea>';
  }

  function select(name, options, value, attrs) {
    var html = '<select name="' + esc(name) + '" class="' + INPUT_CLASS + '" ' + (attrs || '') + '>';
    options.forEach(function (opt) {
      var v = opt.value == null ? '' : String(opt.value);
      html += '<option value="' + esc(v) + '"' + (String(value == null ? '' : value) === v ? ' selected' : '') + '>' +
        esc(opt.label) + '</option>';
    });
    return html + '</select>';
  }

  function checkbox(name, label, checked) {
    return '<label class="flex items-center gap-2 mb-2 text-sm text-slate-700">' +
      '<input name="' + esc(name) + '" type="checkbox" class="w-4 h-4 rounded border-slate-300 text-medical-600"' +
      (checked ? ' checked' : '') + '><span>' + esc(label) + '</span></label>';
  }

  function submitRow(label, extraHtml) {
    return '<div class="flex flex-wrap gap-2 pt-2 border-t border-slate-200 mt-4">' +
      '<button type="button" data-cc-act="modal-submit" class="px-4 py-2 bg-medical-600 hover:bg-medical-700 text-white rounded-lg text-sm font-semibold">' +
      '<i class="fas fa-floppy-disk mr-1"></i>' + esc(label || 'Lưu lại') + '</button>' +
      '<button type="button" data-cc-act="modal-cancel" class="px-4 py-2 bg-slate-100 hover:bg-slate-200 rounded-lg text-sm">Đóng</button>' +
      (extraHtml || '') + '</div>';
  }

  function confirmBox(message, onYes, yesLabel) {
    openModal('Xác nhận', '<p class="text-sm text-slate-700 mb-2">' + esc(message) + '</p>' +
      '<div class="flex gap-2 pt-3 border-t border-slate-200 mt-3">' +
      '<button type="button" data-cc-act="modal-submit" class="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-semibold">' +
      esc(yesLabel || 'Đồng ý') + '</button>' +
      '<button type="button" data-cc-act="modal-cancel" class="px-4 py-2 bg-slate-100 hover:bg-slate-200 rounded-lg text-sm">Huỷ</button></div>',
      onYes);
  }

  // -------------------------------------------------------------------------
  //  Gọi API
  // -------------------------------------------------------------------------

  function readSession() {
    try {
      var raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.token) return null;
      if (parsed.expiresAt && Date.now() >= Number(parsed.expiresAt)) return null;
      return parsed;
    } catch (err) {
      return null;
    }
  }

  function writeSession(value) {
    try {
      if (value) localStorage.setItem(SESSION_KEY, JSON.stringify(value));
      else localStorage.removeItem(SESSION_KEY);
    } catch (err) {
      /* Trình duyệt chặn lưu trữ: phiên chỉ còn sống trong bộ nhớ của trang. */
    }
  }

  /**
   * Một cửa duy nhất để nói chuyện với máy chủ.
   * base: 'staff' | 'admin' | 'reports' | 'security'
   */
  function api(base, options) {
    var opts = options || {};
    var url = base === 'admin' ? '/api/attendance/admin'
      : base === 'reports' ? '/api/attendance/reports'
      : base === 'security' ? '/api/attendance/security' : '/api/attendance';
    var query = opts.query || null;
    if (query) {
      var parts = [];
      Object.keys(query).forEach(function (key) {
        if (query[key] === undefined || query[key] === null || query[key] === '') return;
        parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(query[key]));
      });
      if (parts.length) url += '?' + parts.join('&');
    }
    var init = {
      method: opts.body ? 'POST' : (opts.method || 'GET'),
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store'
    };
    if (S.session && S.session.token) init.headers.Authorization = 'Bearer ' + S.session.token;
    /* Dấu vân tay khoá thiết bị chỉ để máy chủ ghi nhật ký; quyết định luôn dựa
       vào chữ ký trong từng lượt chấm, không dựa vào tiêu đề này. */
    if (SEC.deviceHash) init.headers['X-Device-Id'] = SEC.deviceHash;
    if (opts.body) init.body = JSON.stringify(opts.body);

    return fetch(url, init).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.status === 401) {
          forceLogin('Phiên đăng nhập đã hết hiệu lực. Vui lòng đăng nhập lại.');
          throw new Error('UNAUTHORIZED');
        }
        if (!res.ok || data.success === false) {
          var message = data.error || data.message || 'Không thực hiện được yêu cầu.';
          var err = new Error(message);
          err.data = data;
          err.status = res.status;
          throw err;
        }
        return data;
      });
    });
  }

  /** Báo lỗi một lần, gọn: dùng cho mọi .catch() của giao diện. */
  function fail(err) {
    if (!err || err.message === 'UNAUTHORIZED') return;
    toast(err.message || 'Có lỗi xảy ra.', 'error');
  }

  // -------------------------------------------------------------------------
  //  Đăng nhập / đăng xuất
  // -------------------------------------------------------------------------

  function forceLogin(message) {
    closeKiosk();
    S.session = null;
    writeSession(null);
    el('ccApp').classList.add('hidden');
    el('ccLogin').classList.remove('hidden');
    if (message) {
      var box = el('ccLoginError');
      box.textContent = message;
      box.classList.remove('hidden');
    }
  }

  function doLogin(event) {
    if (event) event.preventDefault();
    var username = el('ccLoginUsername').value.trim();
    var password = el('ccLoginPassword').value;
    var errorBox = el('ccLoginError');
    var button = el('ccLoginSubmit');
    errorBox.classList.add('hidden');
    if (!username || !password) {
      errorBox.textContent = 'Vui lòng nhập đủ tên đăng nhập và mật khẩu.';
      errorBox.classList.remove('hidden');
      return;
    }
    button.disabled = true;
    button.innerHTML = '<i class="fas fa-circle-notch fa-spin mr-2"></i>Đang kiểm tra...';

    fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: username, password: password })
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok || !data.success) throw new Error(data.message || 'Đăng nhập không thành công.');
        return data;
      });
    }).then(function (data) {
      /* Phạm vi "attendance" do máy chủ cấp theo cột attendanceAccess. Không có
         phạm vi đó thì dừng ngay tại đây cho người dùng hiểu lý do, thay vì để
         họ vào trong rồi gặp lỗi 403 ở từng chức năng. */
      var scopes = Array.isArray(data.scopes) ? data.scopes : [];
      if (scopes.indexOf('attendance') === -1) {
        throw new Error('Tài khoản này chưa được cấp quyền vào phân hệ Chấm công - Chấm trực. Vui lòng liên hệ Quản trị hệ thống của Trạm.');
      }
      S.session = {
        token: data.token,
        expiresAt: data.expiresAt || (Date.now() + 8 * 3600 * 1000),
        username: (data.user && data.user.username) || username,
        name: (data.user && data.user.name) || username
      };
      writeSession(S.session);
      el('ccLoginPassword').value = '';
      return boot();
    }).catch(function (err) {
      errorBox.textContent = err.message || 'Đăng nhập không thành công.';
      errorBox.classList.remove('hidden');
    }).then(function () {
      button.disabled = false;
      button.innerHTML = '<i class="fas fa-right-to-bracket mr-2"></i>ĐĂNG NHẬP';
    });
  }

  function doLogout() {
    confirmBox('Đăng xuất khỏi phân hệ Chấm công trên thiết bị này?', function () {
      closeModal();
      /* Thu hồi phiên ở máy chủ trước: phiếu cũ bị lộ cũng không dùng lại được. */
      var finish = function () {
        forceLogin('');
        el('ccLoginError').classList.add('hidden');
        toast('Đã đăng xuất.', 'info');
      };
      api('staff', { body: { action: 'logout' } }).then(finish, finish);
    }, 'Đăng xuất');
  }

  /** Đổi mật khẩu: dùng lại cổng /api/station-auth của CMS, không mở thêm tuyến. */
  function openChangePassword(forced) {
    var html = (forced
      ? '<p class="text-sm bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2 mb-3">' +
        'Tài khoản đang dùng mật khẩu tạm do Quản trị cấp. Vui lòng đổi mật khẩu trước khi sử dụng.</p>'
      : '') +
      field('Mật khẩu hiện tại', input('currentPassword', '', 'password', 'autocomplete="current-password"')) +
      field('Mật khẩu mới', input('newPassword', '', 'password', 'autocomplete="new-password"'),
        'Tối thiểu 8 ký tự, nên có cả chữ và số.') +
      field('Nhập lại mật khẩu mới', input('confirmPassword', '', 'password', 'autocomplete="new-password"')) +
      submitRow('Đổi mật khẩu');

    openModal('Đổi mật khẩu', html, function () {
      var v = modalValues();
      if (!v.currentPassword || !v.newPassword) return toast('Vui lòng nhập đủ mật khẩu.', 'warn');
      if (v.newPassword !== v.confirmPassword) return toast('Hai lần nhập mật khẩu mới không giống nhau.', 'warn');
      fetch('/api/station-auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'change_password',
          username: S.session ? S.session.username : '',
          currentPassword: v.currentPassword,
          newPassword: v.newPassword
        })
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok || data.success === false) throw new Error(data.message || data.error || 'Không đổi được mật khẩu.');
          return data;
        });
      }).then(function () {
        closeModal();
        toast('Đã đổi mật khẩu. Lần đăng nhập sau dùng mật khẩu mới.', 'success');
        if (S.me) S.me.mustChangePassword = false;
      }).catch(fail);
    });
  }

  // -------------------------------------------------------------------------
  //  Điều hướng
  // -------------------------------------------------------------------------

  var VIEWS = [
    { key: 'home', label: 'Chấm công', short: 'Chấm công', icon: 'fa-fingerprint', panel: 'ccViewHome', title: 'Chấm công hôm nay', roles: 'all' },
    { key: 'duty', label: 'Lịch trực tháng', short: 'Lịch trực', icon: 'fa-calendar-days', panel: 'ccViewDuty', title: 'Lịch trực tháng', roles: 'all' },
    { key: 'sheet', label: 'Bảng công của tôi', short: 'Bảng công', icon: 'fa-table-list', panel: 'ccViewSheet', title: 'Bảng công của tôi', roles: 'all' },
    { key: 'requests', label: 'Yêu cầu & nghỉ phép', short: 'Yêu cầu', icon: 'fa-file-signature', panel: 'ccViewRequests', title: 'Yêu cầu và đơn nghỉ phép', roles: 'all' },
    { key: 'manage', label: 'Điều hành bộ phận', short: 'Điều hành', icon: 'fa-users-gear', panel: 'ccViewManage', title: 'Điều hành bộ phận', roles: 'admin' },
    { key: 'reports', label: 'Báo cáo tháng', short: 'Báo cáo', icon: 'fa-file-excel', panel: 'ccViewReports', title: 'Báo cáo tháng', roles: 'admin' },
    { key: 'security', label: 'An toàn chấm công', short: 'An toàn', icon: 'fa-shield-halved', panel: 'ccViewSecurity', title: 'An toàn chấm công', roles: 'admin' },
    { key: 'admin', label: 'Quản trị hệ thống', short: 'Quản trị', icon: 'fa-sliders', panel: 'ccViewAdmin', title: 'Quản trị hệ thống', roles: 'admin' },
    { key: 'notifications', label: 'Thông báo', short: 'Thông báo', icon: 'fa-bell', panel: 'ccViewNotifications', title: 'Thông báo', roles: 'all' }
  ];

  function isAdmin() { return S.role === 'ADMIN'; }

  function allowedViews() {
    return VIEWS.filter(function (v) {
      if (v.roles === 'all') return true;
      if (v.roles === 'admin') return isAdmin();
      return isAdmin();
    });
  }

  function renderNav() {
    var views = allowedViews();
    var side = el('ccSideNav');
    side.innerHTML = views.map(function (v) {
      return '<button type="button" data-cc-view="' + v.key + '" class="cc-nav-side w-full text-left px-3 py-2.5 rounded-lg text-sm font-medium transition flex items-center gap-2 ' +
        (S.view === v.key ? 'bg-white text-medical-800 shadow' : 'text-medical-100 hover:bg-medical-800') + '">' +
        '<i class="fas ' + v.icon + ' w-5"></i><span class="flex-1">' + esc(v.label) + '</span>' +
        (v.key === 'notifications' && S.counters.unreadNotifications
          ? '<span class="px-1.5 rounded-full bg-red-500 text-white text-[10px] font-bold">' + S.counters.unreadNotifications + '</span>' : '') +
        '</button>';
    }).join('');

    /* Thanh dưới của điện thoại chỉ chứa 5 mục hay dùng nhất, mục còn lại vào
       nút "Thêm" - nhồi 8 mục vào một hàng thì không bấm nổi bằng ngón tay. */
    var primary = views.filter(function (v) { return v.key !== 'notifications'; }).slice(0, 4);
    var bottom = el('ccBottomNav');
    bottom.style.gridTemplateColumns = 'repeat(' + (primary.length + 1) + ', minmax(0, 1fr))';
    bottom.innerHTML = primary.map(function (v) {
      return '<button type="button" data-cc-view="' + v.key + '" class="py-2 flex flex-col items-center gap-1 text-[11px] font-medium ' +
        (S.view === v.key ? 'text-medical-700' : 'text-slate-500') + '">' +
        '<i class="fas ' + v.icon + ' text-lg"></i><span>' + esc(v.short) + '</span></button>';
    }).join('') +
      '<button type="button" data-cc-act="more-menu" class="py-2 flex flex-col items-center gap-1 text-[11px] font-medium text-slate-500">' +
      '<i class="fas fa-ellipsis text-lg"></i><span>Thêm</span></button>';
  }

  function openMoreMenu() {
    var views = allowedViews();
    var html = '<div class="space-y-2">' + views.map(function (v) {
      return '<button type="button" data-cc-act="go-view" data-view="' + v.key + '" class="w-full text-left px-4 py-3 rounded-xl border border-slate-200 hover:bg-slate-50 text-sm font-medium flex items-center gap-3">' +
        '<i class="fas ' + v.icon + ' text-medical-600 w-5"></i>' + esc(v.label) + '</button>';
    }).join('') +
      (can('kiosk.qr') ? '<button type="button" data-cc-act="kiosk-open" class="w-full text-left px-4 py-3 rounded-xl border border-slate-200 hover:bg-slate-50 text-sm font-medium flex items-center gap-3">' +
        '<i class="fas fa-qrcode text-medical-600 w-5"></i>Màn hình QR tại Trạm</button>' : '') +
      '<button type="button" data-cc-act="go-change-password" class="w-full text-left px-4 py-3 rounded-xl border border-slate-200 hover:bg-slate-50 text-sm font-medium flex items-center gap-3">' +
      '<i class="fas fa-key text-medical-600 w-5"></i>Đổi mật khẩu</button>' +
      '<button type="button" data-cc-act="go-logout" class="w-full text-left px-4 py-3 rounded-xl border border-red-200 text-red-700 hover:bg-red-50 text-sm font-medium flex items-center gap-3">' +
      '<i class="fas fa-power-off w-5"></i>Đăng xuất</button></div>';
    openModal('Chức năng', html, null);
  }

  var VIEW_LOADERS = {
    home: function () { renderHome(); },
    duty: function () { loadDutySchedule(); },
    sheet: function () { loadMyTimesheet(); },
    requests: function () { loadMyRequests(); },
    manage: function () { loadOverview(); loadApprovals(); },
    reports: function () { loadReports(); },
    admin: function () { renderAdmin(); },
    security: function () { renderSecurity(); },
    notifications: function () { loadNotifications(); }
  };

  function go(viewKey) {
    var view = VIEWS.filter(function (v) { return v.key === viewKey; })[0];
    if (!view) return;
    if (allowedViews().indexOf(view) === -1) return;
    S.view = viewKey;
    VIEWS.forEach(function (v) {
      var panel = el(v.panel);
      if (panel) panel.classList.toggle('hidden', v.key !== viewKey);
    });
    el('ccViewTitle').textContent = view.title;
    el('ccViewSubtitle').textContent = subtitleFor(view.key);
    renderNav();
    window.scrollTo(0, 0);
    if (VIEW_LOADERS[viewKey]) VIEW_LOADERS[viewKey]();
  }

  function currentRoleName() {
    return (S.me && S.me.roleName) || ROLE_LABEL[(S.me && S.me.roleCode) || S.role] || S.role;
  }

  function subtitleFor(viewKey) {
    var emp = S.me && S.me.employee;
    if (viewKey === 'home') {
      return emp ? (emp.fullName + (emp.departmentName ? ' - ' + emp.departmentName : '')) : (S.me ? S.me.name : '');
    }
    if (viewKey === 'manage') return 'Vai trò: ' + currentRoleName();
    if (viewKey === 'admin') return 'Cấu hình và danh mục của phân hệ';
    if (viewKey === 'reports') return 'Bảng chấm công, bảng chấm trực và tổng hợp';
    if (viewKey === 'security') return 'Bằng chứng, cảnh báo và kết luận của người xử lý';
    return periodLabel(currentPeriod());
  }

  // -------------------------------------------------------------------------
  //  Khởi động
  // -------------------------------------------------------------------------

  function boot() {
    return api('staff', { query: { view: 'bootstrap' } }).then(function (data) {
      S.me = data.me;
      S.role = data.me.role;
      S.permissions = data.me.permissions || [];
      applyRoles(data.roles);
      S.settings = data.settings;
      S.shifts = data.shifts || [];
      S.holidays = data.holidays || [];
      S.today = data.today;
      S.counters = data.counters || S.counters;
      S.clockOffset = Number(data.serverTime || Date.now()) - Date.now();

      el('ccLogin').classList.add('hidden');
      el('ccApp').classList.remove('hidden');
      el('ccInstallBar').classList.add('hidden');

      var orgName = (S.settings && S.settings.org && S.settings.org.name) || 'TRẠM Y TẾ BÁT XÁT';
      el('ccSidebarOrg').textContent = orgName;
      el('ccLoginOrg').textContent = orgName;
      el('ccSidebarName').textContent = (S.me.employee && S.me.employee.fullName) || S.me.name;
      el('ccSidebarRole').textContent = currentRoleName() +
        (S.me.employee && S.me.employee.code ? ' - ' + S.me.employee.code : '');

      renderNav();
      renderNotifyBadge();
      renderLockedBanner();
      go(S.view || 'home');
      startClock();
      loadDeviceStatus();
      syncOffline();

      if (!S.me.employee) {
        /* Có quyền vào phân hệ nhưng chưa được gắn hồ sơ cán bộ: chấm công cần
           hồ sơ mới ghi được, nên nói rõ ngay thay vì để nút báo lỗi. */
        toast('Tài khoản chưa được gắn hồ sơ cán bộ nên chưa chấm công được. Quản trị cần gán hồ sơ trong mục Quản trị.', 'warn');
      }
      if (S.me.mustChangePassword) openChangePassword(true);

      /* Người vừa mở lại ứng dụng thường quan tâm số liệu hôm nay: làm mới nhẹ
         khi trang trở lại tiền cảnh, không dựng vòng lặp hỏi liên tục. */
      return data;
    }).catch(function (err) {
      if (err && err.status === 403) {
        forceLogin(err.message);
        return;
      }
      fail(err);
    });
  }

  function renderNotifyBadge() {
    var badgeEl = el('ccNotifyBadge');
    var count = num(S.counters.unreadNotifications, 0);
    badgeEl.textContent = count > 99 ? '99+' : String(count);
    badgeEl.classList.toggle('hidden', count === 0);
  }

  function renderLockedBanner() {
    var locked = S.today && S.today.locked;
    var banner = el('ccLockedBanner');
    banner.classList.toggle('hidden', !locked);
    if (locked) {
      el('ccLockedText').textContent = 'Bảng công ' + periodLabel(S.today.period) +
        ' đã được khoá. Mọi thao tác chấm công, chấm trực và điều chỉnh trong kỳ này đều bị từ chối.';
    }
  }

  var clockTimer = null;

  function startClock() {
    if (clockTimer) clearInterval(clockTimer);
    tickClock();
    clockTimer = setInterval(tickClock, 1000);
  }

  function tickClock() {
    var p = vnParts();
    var clockEl = el('ccClock');
    if (clockEl) clockEl.textContent = p.hour + ':' + p.minute + ':' + p.second;
    var dateEl = el('ccTodayDate');
    if (dateEl) dateEl.textContent = 'Ngày ' + p.day + ' tháng ' + Number(p.month) + ' năm ' + p.year;
    var weekdayEl = el('ccTodayWeekday');
    if (weekdayEl && S.today) weekdayEl.textContent = WEEKDAY_NAMES[num(S.today.weekday, 0)];
  }

  function refreshAll() {
    var btn = el('ccRefreshBtn');
    btn.classList.add('fa-spin');
    api('staff', { query: { view: 'bootstrap' } }).then(function (data) {
      S.me = data.me;
      S.role = data.me.role;
      S.permissions = data.me.permissions || [];
      applyRoles(data.roles);
      S.settings = data.settings;
      S.shifts = data.shifts || [];
      S.holidays = data.holidays || [];
      S.today = data.today;
      S.counters = data.counters || S.counters;
      S.clockOffset = Number(data.serverTime || Date.now()) - Date.now();
      renderNotifyBadge();
      renderLockedBanner();
      renderNav();
      if (VIEW_LOADERS[S.view]) VIEW_LOADERS[S.view]();
      toast('Đã tải lại số liệu.', 'success');
    }).catch(fail).then(function () {
      btn.classList.remove('fa-spin');
    });
  }

  /**
   * Làm mới riêng số liệu của hôm nay, không có thông báo và không đụng tới
   * khung đang xem. Dùng khi người dùng mở lại phân hệ sau lúc khoá màn hình.
   */
  function refreshToday() {
    api('staff', { query: { view: 'today' } }).then(function (data) {
      S.today = data.today || data;
      renderLockedBanner();
      if (S.view === 'home') renderHome();
    }).catch(function () { /* mất mạng tạm thời thì giữ nguyên số liệu đang có */ });
  }

  // =========================================================================
  //  MÀN HÌNH CHẤM CÔNG (mục IV)
  // =========================================================================

  function renderHome() {
    var t = S.today;
    var badges = el('ccTodayBadges');
    if (!t) {
      badges.innerHTML = '';
      el('ccTodayPunches').innerHTML = emptyBox('Chưa có hồ sơ cán bộ nên chưa có dữ liệu chấm công.');
      el('ccTodayDuties').innerHTML = emptyBox('Không có ca trực.');
      renderWorkHoursInfo();
      setPunchButtons(true, true, 'Chưa gắn hồ sơ', 'Chưa gắn hồ sơ');
      return;
    }

    var dayClass = {
      WEEKDAY: 'bg-medical-100 text-medical-800',
      WEEKEND: 'bg-amber-100 text-amber-800',
      HOLIDAY: 'bg-red-100 text-red-800'
    };
    var html = badge(DAY_TYPE_LABEL[t.dayType] || t.dayType, dayClass[t.dayType] || 'bg-slate-100 text-slate-700');
    if (t.holidayName) html += ' ' + badge(t.holidayName, 'bg-red-100 text-red-800');
    if (!t.isWorkDay) html += ' ' + badge('Không phải ngày làm việc hành chính', 'bg-slate-100 text-slate-600');
    if (t.locked) html += ' ' + badge('Kỳ đã khoá', 'bg-slate-800 text-white');
    if (t.openSession) html += ' ' + badge('Đang trong giờ làm', 'bg-emerald-100 text-emerald-800');
    badges.innerHTML = html;

    // Lượt chấm công hôm nay
    var list = t.punches || [];
    el('ccTodayPunches').innerHTML = list.length ? list.map(function (p) {
      var typeLabel = p.punchType === 'IN' ? 'Chấm vào' : 'Chấm ra';
      var statusText = {
        ON_TIME: 'Đúng giờ', LATE: 'Đi muộn ' + Math.abs(p.minutesDelta) + ' phút',
        EARLY_LEAVE: 'Về sớm ' + Math.abs(p.minutesDelta) + ' phút', OUTSIDE: 'Ngoài giờ'
      }[p.status] || p.status;
      var statusClass = {
        ON_TIME: 'bg-emerald-100 text-emerald-800', LATE: 'bg-amber-100 text-amber-800',
        EARLY_LEAVE: 'bg-amber-100 text-amber-800', OUTSIDE: 'bg-slate-100 text-slate-600'
      }[p.status] || 'bg-slate-100 text-slate-600';
      return '<div class="flex items-center gap-3 p-3 rounded-xl bg-slate-50">' +
        '<i class="fas ' + (p.punchType === 'IN' ? 'fa-right-to-bracket text-emerald-600' : 'fa-right-from-bracket text-red-600') + '"></i>' +
        '<div class="flex-1 min-w-0">' +
        '<p class="text-sm font-semibold text-slate-800">' + esc(typeLabel) + ' ' + esc(p.time) +
        ' <span class="font-normal text-slate-500">(' + esc(p.session === 'MORNING' ? 'buổi sáng' : 'buổi chiều') + ')</span></p>' +
        (p.source !== 'SELF' ? '<p class="text-[11px] text-slate-500">Nguồn: ' +
          esc(p.source === 'REQUEST' ? 'do duyệt yêu cầu điều chỉnh' : 'do Quản trị nhập') + '</p>' : '') +
        (p.note ? '<p class="text-[11px] text-slate-500">' + esc(p.note) + '</p>' : '') +
        (p.riskLevel && p.riskLevel !== 'GREEN' ? '<p class="mt-1">' + riskBadge(p.riskLevel) + '</p>' : '') +
        '</div>' + badge(statusText, statusClass) + '</div>';
    }).join('') : emptyBox('Hôm nay chưa có lượt chấm công nào.');

    // Ca trực hôm nay
    var duties = t.duties || [];
    var selfDuty = t.selfDuty || {};
    el('ccTodayDuties').innerHTML = (duties.length ? duties.map(dutyCardHtml).join('') :
      (selfDuty.enabled ? '' : emptyBox('Hôm nay bạn không có ca trực theo lịch.'))) +
      (selfDuty.enabled && !t.locked && S.me && S.me.employee ? selfDutyHtml(selfDuty.options || []) : '');

    renderWorkHoursInfo();

    // Hai nút lớn
    var disableIn = t.locked || !!t.openSession;
    var disableOut = t.locked || !t.openSession;
    var hintIn = t.locked ? 'Kỳ đã khoá' : (t.openSession ? 'Đã chấm vào, chờ chấm ra' : 'Bấm khi bắt đầu làm việc');
    var hintOut = t.locked ? 'Kỳ đã khoá' : (t.openSession ? 'Bấm khi kết thúc buổi làm' : 'Chưa có lượt chấm vào');
    if (!S.me || !S.me.employee) { disableIn = true; disableOut = true; hintIn = hintOut = 'Chưa gắn hồ sơ cán bộ'; }
    setPunchButtons(disableIn, disableOut, hintIn, hintOut);
  }

  function setPunchButtons(disableIn, disableOut, hintIn, hintOut) {
    el('ccPunchInBtn').disabled = !!disableIn;
    el('ccPunchOutBtn').disabled = !!disableOut;
    el('ccPunchInHint').textContent = hintIn || '';
    el('ccPunchOutHint').textContent = hintOut || '';
  }

  function dutyCardHtml(d) {
    var stateText, stateClass, actions = '';
    if (d.checkOutAt) {
      stateText = 'Đã kết ca ' + hhmm(d.checkOutAt);
      stateClass = 'bg-slate-100 text-slate-700';
    } else if (d.checkInAt) {
      stateText = 'Đang trực, nhận ca ' + hhmm(d.checkInAt);
      stateClass = 'bg-emerald-100 text-emerald-800';
      if (d.actionable) {
        actions = '<button type="button" data-cc-act="duty-out" data-id="' + esc(d.assignmentId) + '" ' +
          'class="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-bold w-full md:w-auto">' +
          '<i class="fas fa-flag-checkered mr-1"></i>KẾT CA TRỰC</button>';
      }
    } else {
      stateText = 'Chưa nhận ca';
      stateClass = 'bg-amber-100 text-amber-800';
      if (d.actionable) {
        actions = '<button type="button" data-cc-act="duty-in" data-id="' + esc(d.assignmentId) + '" ' +
          'class="px-4 py-2 bg-medical-600 hover:bg-medical-700 text-white rounded-lg text-sm font-bold w-full md:w-auto">' +
          '<i class="fas fa-user-check mr-1"></i>NHẬN CA TRỰC</button>';
      }
    }
    return '<div class="border border-slate-200 rounded-xl p-3" style="border-left:4px solid ' + esc(d.color) + '">' +
      '<div class="flex flex-wrap items-center gap-2 mb-1">' +
      '<span class="font-bold text-slate-800 text-sm">' + esc(d.shiftName) + '</span>' +
      '<span class="text-xs text-slate-500">' + esc(d.startTime) + ' - ' + esc(d.endTime) +
      (d.crossesMidnight ? ' (hôm sau)' : '') + '</span>' +
      badge(DAY_TYPE_LABEL[d.dayType] || d.dayType, 'bg-slate-100 text-slate-700') +
      '</div>' +
      '<p class="text-xs text-slate-500 mb-2">Ngày trực ' + esc(fmtDateVN(d.dutyDate)) +
      ' - định mức ' + esc(fmtNum(d.hours)) + ' giờ</p>' +
      '<div class="flex flex-wrap items-center gap-2">' + badge(stateText, stateClass) +
      (d.approvalStatus === 'PENDING' ? badge('Tự nhận ca - chờ xác nhận, chưa tính giờ', 'bg-amber-100 text-amber-800') : '') +
      (d.approvalStatus === 'REJECTED' ? badge('Không được xác nhận', 'bg-red-100 text-red-800') : '') +
      (d.riskLevel && d.riskLevel !== 'GREEN' ? riskBadge(d.riskLevel) : '') + '</div>' +
      (actions ? '<div class="mt-3">' + actions + '</div>' : '') +
      '</div>';
  }

  /* Chấm trực tự động: người trực tự chọn ca và bấm nhận, máy chủ tự sinh
     suất trực. Ca phù hợp giờ hiện tại được chọn sẵn. */
  function selfDutyHtml(options) {
    if (!options.length) return '';
    var open = options.filter(function (o) { return o.open; });
    var suggested = open.filter(function (o) { return o.suggested; })[0] || open[0];
    var radios = options.map(function (o) {
      return '<label class="flex items-center gap-3 p-2 rounded-lg border border-slate-200 ' +
        (o.open ? 'cursor-pointer hover:bg-slate-50' : 'opacity-50 cursor-not-allowed') +
        '" style="border-left:4px solid ' + esc(o.color) + '">' +
        '<input type="radio" name="ccSelfDutyShift" value="' + esc(o.shiftId) + '"' +
        (o.open ? '' : ' disabled') + (suggested && suggested.shiftId === o.shiftId ? ' checked' : '') + '>' +
        '<span class="flex-1 min-w-0"><span class="block text-sm font-semibold text-slate-800">' + esc(o.shiftName) +
        (o.suggested ? ' <span class="text-[10px] font-bold text-emerald-700 bg-emerald-100 rounded px-1">GỢI Ý</span>' : '') +
        '</span><span class="block text-xs text-slate-500">' + esc(o.startTime) + ' - ' + esc(o.endTime) +
        (o.crossesMidnight ? ' (hôm sau)' : '') + ' · ' + esc(fmtNum(o.hours)) + ' giờ' +
        (o.open ? '' : ' · mở nhận ca từ ' + esc(o.opensAt)) + '</span></span></label>';
    }).join('');
    return '<div class="border border-dashed border-medical-300 rounded-xl p-3 bg-medical-50/40">' +
      '<p class="text-sm font-bold text-slate-700 mb-1"><i class="fas fa-bolt text-medical-600 mr-1"></i>Tự chấm trực</p>' +
      '<p class="text-xs text-slate-500 mb-2">Chọn ca bạn đang trực rồi bấm nhận ca. Không cần chờ phân lịch.</p>' +
      '<div class="space-y-2">' + radios + '</div>' +
      '<button type="button" data-cc-act="duty-self"' + (open.length ? '' : ' disabled') +
      ' class="mt-3 px-4 py-2 bg-medical-600 hover:bg-medical-700 disabled:opacity-50 text-white rounded-lg text-sm font-bold w-full md:w-auto">' +
      '<i class="fas fa-user-check mr-1"></i>NHẬN CA TRỰC</button>' +
      (open.length ? '' : '<p class="text-xs text-slate-500 mt-2">Hiện chưa đến khung giờ nhận ca nào.</p>') +
      '</div>';
  }

  function hhmm(ms) {
    if (!ms) return '';
    try {
      return new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', hour12: false
      }).format(new Date(Number(ms)));
    } catch (err) {
      return '';
    }
  }

  function renderWorkHoursInfo() {
    var wh = S.settings && S.settings.workHours;
    var box = el('ccWorkHoursInfo');
    if (!wh) { box.innerHTML = ''; return; }
    var days = (wh.workDays || []).slice().sort(function (a, b) { return a - b; })
      .map(function (d) { return WEEKDAY_NAMES[d]; }).join(', ');
    var rows = [];
    if (wh.morning && wh.morning.enabled !== false) rows.push('Buổi sáng: <strong>' + esc(wh.morning.start) + ' - ' + esc(wh.morning.end) + '</strong>');
    if (wh.afternoon && wh.afternoon.enabled !== false) rows.push('Buổi chiều: <strong>' + esc(wh.afternoon.start) + ' - ' + esc(wh.afternoon.end) + '</strong>');
    rows.push('Ngày làm việc: <strong>' + esc(days || 'chưa đặt') + '</strong>');
    rows.push('Cho phép muộn ' + num(wh.lateGraceMin, 0) + ' phút, về sớm ' + num(wh.earlyGraceMin, 0) + ' phút.');
    box.innerHTML = rows.map(function (r) { return '<p>' + r + '</p>'; }).join('') +
      '<p class="text-[11px] text-slate-400 mt-2">Giờ hành chính do Quản trị đặt trong Quản trị → Thời gian làm việc, không cố định trong mã nguồn.</p>';
  }

  // =========================================================================
  //  XÁC MINH HIỆN DIỆN - lớp chống gian lận phía trình duyệt
  //
  //  Trình duyệt chỉ THU THẬP bằng chứng; mọi kết luận do máy chủ đưa ra:
  //    1. Xin thử thách một lần (nonce + động tác ngẫu nhiên) từ máy chủ.
  //    2. Quét / nhập mã QR động tại Trạm (nếu cấu hình yêu cầu).
  //    3. Chụp 2 khung hình trực tiếp từ camera: nhìn thẳng, rồi làm động tác.
  //    4. Lấy vị trí ĐÚNG lúc chấm (không theo dõi nền, không lưu ở máy).
  //    5. Ký "nonce|thao tác|đối tượng|vĩ độ|kinh độ|sha256 ảnh" bằng khoá riêng
  //       của thiết bị (ECDSA P-256, không xuất được, nằm trong IndexedDB).
  //  Giờ chấm luôn là giờ máy chủ; giờ máy khách chỉ gửi kèm để phát hiện lệch.
  // =========================================================================

  var KIND_TITLE = {
    PUNCH_IN: 'Chấm vào', PUNCH_OUT: 'Chấm ra', DUTY_IN: 'Nhận ca trực', DUTY_OUT: 'Kết ca trực'
  };
  var RISK_CLASS = {
    GREEN: 'bg-emerald-100 text-emerald-800', YELLOW: 'bg-amber-100 text-amber-800', RED: 'bg-red-100 text-red-800'
  };
  var RISK_LABEL = { GREEN: 'XANH - hợp lệ', YELLOW: 'VÀNG - cần xem lại', RED: 'ĐỎ - bị chặn' };
  var DEVICE_STATUS_LABEL = {
    APPROVED: 'Đã duyệt', PENDING: 'Chờ duyệt', REJECTED: 'Bị từ chối', REVOKED: 'Đã thu hồi'
  };
  var OFFLINE_KEY = 'tyt-chamcong-offline';

  function riskBadge(level) {
    var key = String(level || '').toUpperCase();
    if (!key) return '';
    return badge(RISK_LABEL[key] || key, RISK_CLASS[key] || 'bg-slate-100 text-slate-600');
  }

  // --- Tiện ích mã hoá ------------------------------------------------------

  function bytesToB64u(buffer) {
    var arr = new Uint8Array(buffer);
    var bin = '';
    for (var i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function sha256Hex(bytes) {
    return crypto.subtle.digest('SHA-256', bytes).then(function (hash) {
      var arr = new Uint8Array(hash);
      var s = '';
      for (var i = 0; i < arr.length; i++) s += ('0' + arr[i].toString(16)).slice(-2);
      return s;
    });
  }

  function dataUrlBytes(dataUrl) {
    var b64 = String(dataUrl || '').split(',')[1] || '';
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  // --- Khoá thiết bị --------------------------------------------------------

  function deviceStore(mode, work) {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) {
        reject(new Error('Trình duyệt không hỗ trợ lưu khoá thiết bị. Hãy dùng Chrome, Edge hoặc Safari bản mới.'));
        return;
      }
      var open = indexedDB.open('tyt-chamcong-device', 1);
      open.onupgradeneeded = function () { open.result.createObjectStore('keys'); };
      open.onerror = function () { reject(new Error('Không mở được kho khoá thiết bị của trình duyệt.')); };
      open.onsuccess = function () {
        var db = open.result;
        var tx = db.transaction('keys', mode);
        var req = work(tx.objectStore('keys'));
        tx.oncomplete = function () { db.close(); resolve(req ? req.result : undefined); };
        tx.onerror = function () { db.close(); reject(tx.error || new Error('Lỗi kho khoá thiết bị.')); };
      };
    });
  }

  /**
   * Một khoá cho mỗi trình duyệt (không theo tài khoản): nhờ vậy máy chủ nhận ra
   * "một thiết bị dùng cho nhiều tài khoản". Khoá riêng sinh với extractable =
   * false nên không đọc ra được để chép sang máy khác.
   */
  function ensureDeviceKey() {
    if (SEC.keyPromise) return SEC.keyPromise;
    if (!window.crypto || !crypto.subtle) {
      return Promise.reject(new Error('Cần mở phân hệ qua kết nối an toàn (HTTPS) để dùng khoá thiết bị.'));
    }
    SEC.keyPromise = deviceStore('readonly', function (store) { return store.get('device'); }).then(function (stored) {
      if (stored && stored.privateKey && stored.publicKey) return stored;
      return crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])
        .then(function (pair) {
          var record = { privateKey: pair.privateKey, publicKey: pair.publicKey, createdAt: Date.now() };
          return deviceStore('readwrite', function (store) { return store.put(record, 'device'); })
            .then(function () { return record; });
        });
    }).then(function (record) {
      return crypto.subtle.exportKey('jwk', record.publicKey).then(function (jwk) {
        SEC.keyPair = record;
        SEC.publicJwk = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
        return sha256Hex(new TextEncoder().encode(jwk.x + '|' + jwk.y));
      }).then(function (hash) {
        SEC.deviceHash = hash;
        return record;
      });
    });
    SEC.keyPromise.catch(function () { SEC.keyPromise = null; });
    return SEC.keyPromise;
  }

  /** Bỏ khoá cũ (bị từ chối / thu hồi) để đăng ký lại - vẫn phải chờ Quản trị duyệt. */
  function resetDeviceKey() {
    SEC.keyPromise = null;
    SEC.keyPair = null;
    SEC.deviceHash = '';
    SEC.device = null;
    return deviceStore('readwrite', function (store) { return store.delete('device'); });
  }

  function signText(text) {
    return ensureDeviceKey().then(function (record) {
      return crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, record.privateKey, new TextEncoder().encode(text));
    }).then(bytesToB64u);
  }

  function devicePlatform() {
    return (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || 'web';
  }

  function clientFlags() {
    return {
      webdriver: navigator.webdriver === true,
      touch: Number(navigator.maxTouchPoints || 0),
      tz: (Intl.DateTimeFormat().resolvedOptions() || {}).timeZone || ''
    };
  }

  // --- Vị trí ---------------------------------------------------------------

  /** Lấy vị trí một lần, độ chính xác cao, không dùng vị trí cũ trong bộ nhớ đệm. */
  function getLocation() {
    return new Promise(function (resolve, reject) {
      if (!navigator.geolocation) {
        reject(new Error('Thiết bị không hỗ trợ định vị.'));
        return;
      }
      navigator.geolocation.getCurrentPosition(function (pos) {
        var c = pos.coords;
        resolve({
          lat: c.latitude, lng: c.longitude, accuracy: c.accuracy, positionTs: pos.timestamp,
          altitude: c.altitude == null ? null : c.altitude, speed: c.speed == null ? null : c.speed
        });
      }, function (err) {
        reject(new Error(err && err.code === 1
          ? 'Bạn chưa cho phép truy cập vị trí. Hãy bật quyền Vị trí cho trang này rồi chấm lại.'
          : err && err.code === 3 ? 'Lấy vị trí quá lâu. Hãy ra chỗ thoáng, bật GPS rồi thử lại.'
            : 'Không lấy được vị trí. Hãy bật GPS rồi thử lại.'));
      }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
    });
  }

  // --- Camera ---------------------------------------------------------------

  function stopCamera(cancelled) {
    if (SEC.stream) {
      SEC.stream.getTracks().forEach(function (t) { t.stop(); });
      SEC.stream = null;
    }
    if (SEC.scanTimer) { clearInterval(SEC.scanTimer); SEC.scanTimer = null; }
    if (cancelled && SEC.pendingReject) {
      var reject = SEC.pendingReject;
      SEC.pendingReject = null;
      reject(new Error('CANCELLED'));
    }
  }

  function openCamera(video, facing) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return Promise.reject(new Error('Trình duyệt không cho phép dùng camera. Hãy mở bằng Chrome/Safari qua HTTPS.'));
    }
    return navigator.mediaDevices.getUserMedia({
      video: { facingMode: facing || 'user', width: { ideal: 640 }, height: { ideal: 640 } }, audio: false
    }).then(function (stream) {
      SEC.stream = stream;
      video.srcObject = stream;
      return video.play().catch(function () { /* một số máy tự phát */ });
    }).catch(function (err) {
      if (err && err.message === 'CANCELLED') throw err;
      throw new Error(err && err.name === 'NotAllowedError'
        ? 'Bạn chưa cho phép dùng camera. Hãy bật quyền Camera cho trang này.'
        : 'Không mở được camera của thiết bị.');
    });
  }

  /** Vẽ khung hình hiện tại ra JPEG ~480px - ảnh vẽ lại qua canvas nên không mang EXIF. */
  function grabFrame(video) {
    var w = video.videoWidth || 480;
    var h = video.videoHeight || 480;
    var scale = Math.min(1, 480 / Math.max(w, h));
    var canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.8);
  }

  /**
   * Chụp selfie trực tiếp: khung 1 nhìn thẳng, khung 2 làm động tác ngẫu nhiên
   * do máy chủ chọn. Không có lựa chọn tải ảnh từ thư viện.
   */
  function captureSelfie(opts) {
    return new Promise(function (resolve, reject) {
      var challenge = opts.challenge || null;
      openModal(opts.title || 'Chụp ảnh xác minh',
        '<div class="space-y-3">' +
        '<div class="relative mx-auto rounded-2xl overflow-hidden bg-black" style="max-width:360px;aspect-ratio:1/1">' +
        '<video id="ccCamVideo" playsinline muted autoplay class="w-full h-full object-cover" style="transform:scaleX(-1)"></video>' +
        '<div class="absolute inset-6 border-4 border-white/70 rounded-full pointer-events-none"></div></div>' +
        '<p id="ccCamStep" class="text-center text-sm font-bold text-medical-800">Nhìn thẳng vào camera, giữ khuôn mặt trong khung tròn.</p>' +
        '<p class="text-center text-[11px] text-slate-500">Ảnh chỉ dùng để xác minh lượt chấm, lưu riêng tư và tự xoá theo thời hạn quy định.</p>' +
        '<div class="flex gap-2 justify-center">' +
        '<button type="button" id="ccCamShot" disabled class="px-5 py-2.5 bg-medical-600 hover:bg-medical-700 disabled:opacity-50 text-white rounded-xl text-sm font-bold">' +
        '<i class="fas fa-camera mr-1"></i>Chụp</button>' +
        (opts.optional ? '<button type="button" id="ccCamSkip" class="px-4 py-2.5 bg-slate-100 rounded-xl text-sm">Bỏ qua ảnh</button>' : '') +
        '<button type="button" data-cc-act="modal-cancel" class="px-4 py-2.5 bg-slate-100 rounded-xl text-sm">Huỷ</button>' +
        '</div></div>', null);
      SEC.pendingReject = reject;
      var video = el('ccCamVideo');
      var shot = el('ccCamShot');
      var frames = [];
      openCamera(video, 'user').then(function () {
        shot.disabled = false;
      }).catch(function (err) {
        SEC.pendingReject = null;
        closeModal();
        reject(err);
      });
      if (el('ccCamSkip')) {
        el('ccCamSkip').addEventListener('click', function () {
          SEC.pendingReject = null;
          closeModal();
          resolve(null);
        });
      }
      shot.addEventListener('click', function () {
        frames.push(grabFrame(video));
        if (frames.length === 1 && challenge) {
          shot.disabled = true;
          el('ccCamStep').innerHTML = '<span class="text-amber-700">Bây giờ hãy: ' + esc(challenge.label) + '</span>';
          // Chờ một nhịp để người dùng kịp làm động tác, tránh chụp trùng khung.
          setTimeout(function () { shot.disabled = false; }, 900);
          return;
        }
        SEC.pendingReject = null;
        closeModal();
        var neutralBytes = dataUrlBytes(frames[0]);
        resolve({ neutral: frames[0], action: frames[1] || null, neutralBytes: neutralBytes });
      });
    });
  }

  // --- Mã QR động -----------------------------------------------------------
  //
  //  Màn hình tại Trạm vẽ QR là đường dẫn https://<trang>/chamcong#qr=<MÃ>, nên
  //  quét bằng camera điện thoại (hoặc Zalo) sẽ mở thẳng trang Chấm công và điền
  //  sẵn mã. Trước đây QR chỉ chứa chữ "TYTBX-CC:<MÃ>" nên camera điện thoại báo
  //  "không có dữ liệu". Dạng chữ cũ vẫn được nhận. Mã nằm sau dấu # nên không
  //  đi vào nhật ký máy chủ khi mở trang.

  var QR_LINK_KEY = 'tyt-chamcong-qr';
  var QR_LINK_MAX_AGE_MS = 10 * 60 * 1000;

  /** Lấy mã tại Trạm từ nội dung QR quét được; trả '' nếu không phải QR chấm công. */
  function scannedQrCode(raw) {
    var s = String(raw || '').trim();
    var m = /[#?&]qr=([A-Za-z0-9]{8,32})(?:[&#]|$)/.exec(s) || /^TYTBX-CC:([A-Za-z0-9]{8,32})$/i.exec(s) ||
      /^([A-Za-z0-9]{8,32})$/.exec(s);
    return m ? m[1].toUpperCase() : '';
  }

  /** Mã gõ tay: bỏ khoảng trắng (mã trên màn hình hiển thị giãn chữ), viết hoa. */
  function typedQrCode(raw) {
    var s = String(raw || '').trim();
    return scannedQrCode(s) || s.replace(/\s+/g, '').toUpperCase().slice(0, 64);
  }

  /** Trang được mở từ QR tại Trạm: giữ mã để điền sẵn, rồi xoá mã khỏi thanh địa chỉ. */
  function takeQrFromLink() {
    var m = /[#&]qr=([A-Za-z0-9]{8,32})/.exec(window.location.hash || '') ||
      /[?&]qr=([A-Za-z0-9]{8,32})/.exec(window.location.search || '');
    if (!m) return false;
    SEC.pendingQr = { code: m[1].toUpperCase(), at: Date.now() };
    try { window.sessionStorage.setItem(QR_LINK_KEY, JSON.stringify(SEC.pendingQr)); } catch (err) { /* chế độ riêng tư */ }
    try { window.history.replaceState(null, '', window.location.pathname); } catch (err) { /* trình duyệt cũ */ }
    return true;
  }

  function pendingQrCode() {
    var p = SEC.pendingQr;
    if (!p) {
      try { p = JSON.parse(window.sessionStorage.getItem(QR_LINK_KEY) || 'null'); } catch (err) { p = null; }
    }
    if (!p || !p.code || Date.now() - Number(p.at || 0) > QR_LINK_MAX_AGE_MS) {
      clearPendingQr();
      return '';
    }
    SEC.pendingQr = p;
    return p.code;
  }

  function clearPendingQr() {
    SEC.pendingQr = null;
    try { window.sessionStorage.removeItem(QR_LINK_KEY); } catch (err) { /* chế độ riêng tư */ }
  }

  function announceQrFromLink() {
    toast(S.session
      ? 'Đã nhận mã tại Trạm. Bấm Chấm vào hoặc Chấm ra ngay, mã chỉ dùng được trong ít phút.'
      : 'Đã nhận mã tại Trạm. Đăng nhập rồi chấm công ngay, mã chỉ dùng được trong ít phút.', 'success', 8000);
  }

  /* Bộ đọc QR dự phòng cho máy không có BarcodeDetector (Safari trên iPhone/iPad,
     Firefox, Chrome máy tính): jsQR tải từ CDN khi cần. */
  var JSQR_LIB = null;

  function loadJsQr() {
    if (typeof window.jsQR === 'function') return Promise.resolve(window.jsQR);
    if (JSQR_LIB) return JSQR_LIB;
    JSQR_LIB = new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.min.js';
      script.crossOrigin = 'anonymous';
      script.onload = function () {
        if (typeof window.jsQR === 'function') resolve(window.jsQR);
        else { JSQR_LIB = null; reject(new Error('Không tải được bộ đọc QR. Hãy nhập mã chữ bên dưới mã QR.')); }
      };
      script.onerror = function () { JSQR_LIB = null; reject(new Error('Không tải được bộ đọc QR. Hãy nhập mã chữ bên dưới mã QR.')); };
      document.head.appendChild(script);
    });
    return JSQR_LIB;
  }

  /** Trả hàm đọc một khung hình video -> nội dung QR ('' nếu chưa thấy). */
  function qrReader() {
    if ('BarcodeDetector' in window) {
      try {
        var detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        return Promise.resolve(function (video) {
          return detector.detect(video).then(function (codes) {
            return codes && codes.length && codes[0].rawValue ? String(codes[0].rawValue) : '';
          });
        });
      } catch (err) { /* máy khai báo nhưng không hỗ trợ QR: dùng jsQR */ }
    }
    return loadJsQr().then(function (jsQR) {
      var canvas = document.createElement('canvas');
      var ctx2d = canvas.getContext('2d', { willReadFrequently: true });
      return function (video) {
        var w = video.videoWidth;
        var h = video.videoHeight;
        if (!w || !h) return Promise.resolve('');
        var scale = Math.min(1, 480 / Math.max(w, h));
        canvas.width = Math.round(w * scale);
        canvas.height = Math.round(h * scale);
        ctx2d.drawImage(video, 0, 0, canvas.width, canvas.height);
        var img = ctx2d.getImageData(0, 0, canvas.width, canvas.height);
        var hit = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
        return Promise.resolve(hit && hit.data ? String(hit.data) : '');
      };
    });
  }

  function askQr(mode) {
    return new Promise(function (resolve, reject) {
      var canScan = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
      var preset = pendingQrCode();
      openModal('Mã QR tại Trạm',
        '<p class="text-sm text-slate-600 mb-3">Quét mã QR đang hiển thị trên màn hình tại Trạm, hoặc nhập mã chữ bên dưới mã QR. ' +
        'Mã đổi liên tục và chỉ dùng được một lần.</p>' +
        (preset ? '<p class="text-sm text-emerald-800 bg-emerald-50 rounded-lg px-3 py-2 mb-3"><i class="fas fa-check-circle mr-1"></i>' +
          'Đã điền sẵn mã bạn vừa quét bằng camera điện thoại. Bấm Tiếp tục.</p>' : '') +
        '<div id="ccQrScanBox" class="hidden mb-3 rounded-xl overflow-hidden bg-black mx-auto" style="max-width:320px;aspect-ratio:1/1">' +
        '<video id="ccQrVideo" playsinline muted autoplay class="w-full h-full object-cover"></video></div>' +
        field('Mã tại Trạm', input('qr', preset, 'text', 'autocomplete="off" autocapitalize="characters" maxlength="64"')) +
        '<div class="flex flex-wrap gap-2 pt-2 border-t border-slate-200 mt-3">' +
        '<button type="button" id="ccQrOk" class="px-4 py-2 bg-medical-600 text-white rounded-lg text-sm font-semibold">Tiếp tục</button>' +
        (canScan ? '<button type="button" id="ccQrScan" class="px-4 py-2 bg-slate-800 text-white rounded-lg text-sm"><i class="fas fa-qrcode mr-1"></i>Quét bằng camera</button>' : '') +
        (mode === 'OPTIONAL' ? '<button type="button" id="ccQrSkip" class="px-4 py-2 bg-slate-100 rounded-lg text-sm">Bỏ qua</button>' : '') +
        '<button type="button" data-cc-act="modal-cancel" class="px-4 py-2 bg-slate-100 rounded-lg text-sm">Huỷ</button></div>', null);
      SEC.pendingReject = reject;
      var done = function (value) {
        SEC.pendingReject = null;
        closeModal();
        resolve(value);
      };
      el('ccQrOk').addEventListener('click', function () {
        var v = typedQrCode(modalValues().qr);
        if (!v && mode === 'REQUIRED') { toast('Trạm yêu cầu nhập hoặc quét mã QR.', 'warn'); return; }
        done(v);
      });
      if (el('ccQrSkip')) el('ccQrSkip').addEventListener('click', function () { done(''); });
      if (el('ccQrScan')) {
        el('ccQrScan').addEventListener('click', function () {
          var box = el('ccQrScanBox');
          var video = el('ccQrVideo');
          var scanBtn = el('ccQrScan');
          if (SEC.stream) return;
          scanBtn.disabled = true;
          qrReader().then(function (read) {
            box.classList.remove('hidden');
            return openCamera(video, 'environment').then(function () {
              var reading = false;
              var warned = false;
              if (SEC.scanTimer) clearInterval(SEC.scanTimer);
              SEC.scanTimer = setInterval(function () {
                if (reading) return;
                reading = true;
                read(video).then(function (raw) {
                  reading = false;
                  if (!raw) return;
                  var code = scannedQrCode(raw);
                  if (code) {
                    stopCamera(false);
                    done(code);
                  } else if (!warned) {
                    warned = true;
                    toast('Đây không phải mã QR chấm công của Trạm.', 'warn');
                  }
                }).catch(function () { reading = false; /* khung hình chưa sẵn sàng */ });
              }, 350);
            });
          }).catch(function (err) {
            scanBtn.disabled = false;
            box.classList.add('hidden');
            fail(err);
          });
        });
      }
    });
  }

  // --- Luồng chấm có xác minh -------------------------------------------------

  function progressModal(title, text) {
    openModal(title, spinner(text), null);
  }

  /**
   * kind: PUNCH_IN | PUNCH_OUT | DUTY_IN | DUTY_OUT
   * signType: đối tượng ký - IN/OUT, mã suất trực, hoặc "shift:<mã ca>"
   * body: phần thân riêng của thao tác (action, type/assignmentId/shiftId)
   */
  function secureSubmit(kind, signType, body) {
    if (SEC.busy) return Promise.reject(new Error('Đang xử lý lượt chấm trước, vui lòng chờ.'));
    SEC.busy = true;
    var ctx = {};
    var title = KIND_TITLE[kind] || 'Chấm công';
    return ensureDeviceKey().then(function () {
      return api('staff', { body: { action: 'challenge', purpose: 'PRESENCE', deviceHash: SEC.deviceHash } });
    }).then(function (ch) {
      ctx.ch = ch;
      ctx.req = ch.requirements || {};
      SEC.requirements = ctx.req;
      SEC.device = ch.device || null;
      renderDeviceBox();
      var status = SEC.device ? SEC.device.status : '';
      if (ctx.req.requireDevice && status !== 'APPROVED') {
        var e = new Error(!status ? 'Thiết bị này chưa được đăng ký chấm công cho tài khoản của bạn.'
          : status === 'PENDING' ? 'Thiết bị đang chờ Quản trị viên duyệt, chưa chấm được.'
            : 'Thiết bị đã bị từ chối / thu hồi quyền chấm công.');
        e.code = 'DEVICE';
        throw e;
      }
      return ctx.req.qrMode && ctx.req.qrMode !== 'OFF' ? askQr(ctx.req.qrMode) : '';
    }).then(function (qr) {
      ctx.qr = qr;
      if (ctx.req.selfieMode === 'OFF') return null;
      return captureSelfie({ title: title + ' - chụp ảnh xác minh', challenge: ctx.ch.challenge, optional: ctx.req.selfieMode === 'OPTIONAL' });
    }).then(function (shot) {
      ctx.shot = shot;
      progressModal(title, 'Đang lấy vị trí hiện tại...');
      return getLocation().catch(function (err) {
        // Không có vị trí: máy chủ tự chấm mức rủi ro; chỉ dừng hẳn khi Trạm bật vùng chấm công.
        if (ctx.req.geofence && ctx.req.geofence.enabled) throw err;
        return null;
      });
    }).then(function (loc) {
      ctx.loc = loc;
      return ctx.shot ? sha256Hex(ctx.shot.neutralBytes) : '';
    }).then(function (selfieSha) {
      var loc = ctx.loc;
      var payload = [ctx.ch.nonce, kind, signType || '', loc ? loc.lat : '', loc ? loc.lng : '', selfieSha || ''].join('|');
      return signText(payload);
    }).then(function (signature) {
      progressModal(title, 'Đang gửi lượt chấm để máy chủ xác minh...');
      var full = {
        nonce: ctx.ch.nonce,
        location: ctx.loc,
        selfie: ctx.shot ? ctx.shot.neutral : null,
        selfieAction: ctx.shot ? ctx.shot.action : null,
        deviceHash: SEC.deviceHash,
        signature: signature,
        qr: ctx.qr || null,
        clientTs: Date.now(),
        clientFlags: clientFlags(),
        device: devicePlatform()
      };
      Object.keys(body).forEach(function (k) { full[k] = body[k]; });
      ctx.sent = true;
      return api('staff', { body: full });
    }).then(function (data) {
      SEC.busy = false;
      if (ctx.qr) clearPendingQr();
      closeModal();
      return data;
    }, function (err) {
      SEC.busy = false;
      // Máy chủ đã xét lượt chấm thì mã điền sẵn không dùng lại được nữa.
      if (ctx.sent && ctx.qr) clearPendingQr();
      if (err && err.message !== 'CANCELLED') closeModal();
      throw err;
    });
  }

  function reasonsHtml(reasons) {
    return (reasons || []).length ? '<ul class="space-y-1 text-sm">' + reasons.map(function (r) {
      return '<li class="flex gap-2"><span class="mt-0.5">' + riskBadge(r.level) + '</span><span class="text-slate-700">' +
        esc(r.message) + '</span></li>';
    }).join('') + '</ul>' : '';
  }

  /** Hiển thị kết quả lượt chấm: XANH chỉ thông báo, VÀNG / ĐỎ nêu rõ lý do. */
  function showPresenceResult(data) {
    var level = String(data.riskLevel || 'GREEN').toUpperCase();
    if (level === 'GREEN') { toast(data.message, 'success'); return; }
    openModal('Kết quả lượt chấm',
      '<div class="mb-3 flex items-center gap-2">' + riskBadge(level) +
      '<span class="text-xs text-slate-500">Mã lượt chấm #' + esc(data.attemptId) + '</span></div>' +
      '<p class="text-sm text-slate-700 mb-3">' + esc(data.message) + '</p>' +
      '<p class="text-xs font-semibold text-slate-600 mb-1">Điểm cần người phụ trách xem lại:</p>' + reasonsHtml(data.reasons) +
      '<p class="text-[11px] text-slate-500 mt-3">Mức VÀNG không phải kết luận vi phạm; người phụ trách sẽ đối chiếu bằng chứng.</p>' +
      '<div class="pt-3 border-t border-slate-200 mt-3"><button type="button" data-cc-act="modal-cancel" class="px-4 py-2 bg-slate-100 rounded-lg text-sm">Đóng</button></div>', null);
  }

  /** Xử lý lỗi chung của một lượt chấm có xác minh. */
  function presenceFailed(err, retry) {
    if (!err || err.message === 'UNAUTHORIZED' || err.message === 'CANCELLED') return;
    if (err.code === 'DEVICE') {
      openModal('Thiết bị chưa được duyệt',
        '<p class="text-sm text-slate-700 mb-3">' + esc(err.message) + '</p>' +
        '<p class="text-xs text-slate-500 mb-3">Mỗi cán bộ chấm công trên thiết bị đã được Quản trị viên duyệt. ' +
        'Nếu bạn đã đăng ký, hãy chờ duyệt; nếu chưa, bấm Đăng ký thiết bị.</p>' +
        '<div class="flex flex-wrap gap-2 pt-3 border-t border-slate-200">' +
        (SEC.device && SEC.device.status === 'PENDING' ? '' :
          '<button type="button" data-cc-act="device-register" class="px-4 py-2 bg-medical-600 text-white rounded-lg text-sm font-semibold">Đăng ký thiết bị</button>') +
        '<button type="button" data-cc-act="adjust-open" class="px-4 py-2 bg-amber-600 text-white rounded-lg text-sm">Gửi đề nghị điều chỉnh</button>' +
        '<button type="button" data-cc-act="modal-cancel" class="px-4 py-2 bg-slate-100 rounded-lg text-sm">Đóng</button></div>', null);
      return;
    }
    var data = err.data || {};
    if (data.reasons && data.reasons.length) {
      openModal('Lượt chấm chưa được ghi nhận',
        '<div class="mb-3 flex items-center gap-2">' + riskBadge(data.riskLevel || 'RED') +
        (data.attemptId ? '<span class="text-xs text-slate-500">Mã lượt thử #' + esc(data.attemptId) + '</span>' : '') + '</div>' +
        reasonsHtml(data.reasons) +
        '<p class="text-xs text-slate-500 mt-3">Lượt thử vẫn được lưu làm bằng chứng. Nếu bạn thực sự có mặt, hãy gửi đề nghị điều chỉnh kèm mã lượt thử.</p>' +
        '<div class="flex flex-wrap gap-2 pt-3 border-t border-slate-200 mt-3">' +
        (retry ? '<button type="button" data-cc-act="presence-retry" class="px-4 py-2 bg-medical-600 text-white rounded-lg text-sm font-semibold">Thử lại</button>' : '') +
        (data.canRequestAdjust ? '<button type="button" data-cc-act="adjust-open" data-attempt="' + esc(data.attemptId || '') +
          '" class="px-4 py-2 bg-amber-600 text-white rounded-lg text-sm">Gửi đề nghị điều chỉnh</button>' : '') +
        '<button type="button" data-cc-act="modal-cancel" class="px-4 py-2 bg-slate-100 rounded-lg text-sm">Đóng</button></div>', null);
      SEC.retry = retry || null;
      return;
    }
    fail(err);
  }

  // --- Hàng đợi ngoại tuyến --------------------------------------------------

  function offlineQueue() {
    try { return JSON.parse(localStorage.getItem(OFFLINE_KEY) || '[]') || []; } catch (err) { return []; }
  }

  function saveOfflineQueue(list) {
    try { localStorage.setItem(OFFLINE_KEY, JSON.stringify(list.slice(-10))); } catch (err) { /* hết chỗ */ }
  }

  /**
   * Mất mạng: chỉ ghi lại "ý định chấm" kèm giờ máy. Khi có mạng, máy chủ biến
   * chúng thành đề nghị điều chỉnh chờ duyệt - không bao giờ thành lượt chấm thẳng.
   */
  function queueOffline(type) {
    var list = offlineQueue();
    list.push({ type: type, clientTs: Date.now() });
    saveOfflineQueue(list);
    toast('Mất kết nối: đã lưu tạm ý định chấm ' + (type === 'IN' ? 'vào' : 'ra') +
      '. Khi có mạng, hệ thống gửi thành đề nghị điều chỉnh chờ duyệt.', 'warn', 7000);
  }

  function syncOffline() {
    var list = offlineQueue();
    if (!list.length || !S.session || navigator.onLine === false) return;
    api('staff', { body: { action: 'offline_sync', items: list } }).then(function (data) {
      saveOfflineQueue([]);
      toast(data.message, 'info', 6000);
    }).catch(function (err) {
      // Dữ liệu không hợp lệ (quá cũ, kỳ đã khoá) thì bỏ, lỗi mạng thì giữ lại.
      if (err && err.status && err.status < 500) saveOfflineQueue([]);
    });
  }

  function isNetworkError(err) {
    return err && !err.status && err.message !== 'UNAUTHORIZED' && err.message !== 'CANCELLED' && err.code !== 'DEVICE' &&
      (err instanceof TypeError || navigator.onLine === false);
  }

  // --- Các thao tác chấm -----------------------------------------------------

  function doPunch(type) {
    var button = el(type === 'IN' ? 'ccPunchInBtn' : 'ccPunchOutBtn');
    if (navigator.onLine === false) { queueOffline(type); return; }
    button.disabled = true;
    secureSubmit(type === 'IN' ? 'PUNCH_IN' : 'PUNCH_OUT', type, { action: 'punch', type: type }).then(function (data) {
      S.today = data.today;
      renderHome();
      renderLockedBanner();
      showPresenceResult(data);
    }).catch(function (err) {
      button.disabled = false;
      if (isNetworkError(err)) { queueOffline(type); return; }
      presenceFailed(err, function () { doPunch(type); });
    });
  }

  function doDutyCheck(assignmentId, direction) {
    var kind = direction === 'in' ? 'DUTY_IN' : 'DUTY_OUT';
    secureSubmit(kind, assignmentId, {
      action: direction === 'in' ? 'duty_check_in' : 'duty_check_out', assignmentId: assignmentId
    }).then(function (data) {
      S.today = data.today;
      renderHome();
      showPresenceResult(data);
    }).catch(function (err) {
      presenceFailed(err, function () { doDutyCheck(assignmentId, direction); });
    });
  }

  function doSelfDutyCheck(button) {
    var picked = document.querySelector('input[name="ccSelfDutyShift"]:checked');
    if (!picked) { toast('Chọn ca trực trước khi nhận ca.', 'warn'); return; }
    var shiftId = picked.value;
    button.disabled = true;
    secureSubmit('DUTY_IN', 'shift:' + shiftId, { action: 'duty_self_check_in', shiftId: shiftId }).then(function (data) {
      S.today = data.today;
      renderHome();
      showPresenceResult(data);
    }).catch(function (err) {
      button.disabled = false;
      presenceFailed(err, function () { doSelfDutyCheck(button); });
    });
  }

  // --- Đăng ký thiết bị -------------------------------------------------------

  function loadDeviceStatus() {
    if (!S.me || !S.me.employee) { renderDeviceBox(); return; }
    ensureDeviceKey().then(function () {
      return api('staff', { query: { view: 'device', deviceHash: SEC.deviceHash } });
    }).then(function (data) {
      SEC.device = data.current || null;
      SEC.requirements = data.requirements || SEC.requirements;
      renderDeviceBox();
    }).catch(function (err) {
      SEC.deviceError = err && err.message;
      renderDeviceBox();
    });
  }

  function renderDeviceBox() {
    var box = el('ccDeviceBox');
    if (!box) return;
    if (!S.me || !S.me.employee) { box.innerHTML = ''; return; }
    var d = SEC.device;
    var req = SEC.requirements || {};
    var status = d ? d.status : '';
    var tone = status === 'APPROVED' ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
      : status === 'PENDING' ? 'border-amber-200 bg-amber-50 text-amber-800'
        : 'border-red-200 bg-red-50 text-red-800';
    var text = SEC.deviceError && !d ? SEC.deviceError
      : !d ? 'Thiết bị này chưa được đăng ký chấm công.'
        : status === 'APPROVED' ? 'Thiết bị đã được duyệt: ' + (d.label || 'thiết bị chấm công')
          : status === 'PENDING' ? 'Thiết bị đang chờ Quản trị viên duyệt.'
            : 'Thiết bị ' + (DEVICE_STATUS_LABEL[status] || status).toLowerCase() + (d.decisionNote ? ': ' + d.decisionNote : '') + '.';
    var action = !d ? '<button type="button" data-cc-act="device-register" class="px-3 py-1.5 bg-medical-600 text-white rounded-lg text-xs font-bold">Đăng ký thiết bị</button>'
      : (status === 'REJECTED' || status === 'REVOKED')
        ? '<button type="button" data-cc-act="device-rekey" class="px-3 py-1.5 bg-red-600 text-white rounded-lg text-xs font-bold">Đăng ký lại</button>' : '';
    var extras = [];
    if (req.selfieMode && req.selfieMode !== 'OFF') extras.push('selfie trực tiếp');
    if (req.geofence && req.geofence.enabled) extras.push('vị trí trong bán kính ' + num(req.geofence.radiusM, 0) + ' m');
    if (req.qrMode === 'REQUIRED') extras.push('mã QR tại Trạm');
    box.innerHTML = '<div class="rounded-2xl border px-4 py-3 text-sm flex flex-wrap items-center gap-2 ' + tone + '">' +
      '<i class="fas ' + (status === 'APPROVED' ? 'fa-shield-halved' : 'fa-mobile-screen') + '"></i>' +
      '<span class="flex-1 min-w-0">' + esc(text) +
      (extras.length ? '<span class="block text-[11px] opacity-80">Mỗi lượt chấm cần: ' + esc(extras.join(', ')) + '.</span>' : '') +
      '</span>' + action + '</div>';
  }

  function openDeviceRegister() {
    var html =
      '<p class="text-sm text-slate-600 mb-3">Trình duyệt sẽ tạo một khoá bảo mật riêng cho thiết bị này (khoá không rời khỏi máy) ' +
      'và chụp một ảnh selfie làm ảnh mẫu. Thiết bị chỉ dùng chấm công được sau khi Quản trị viên duyệt.</p>' +
      field('Tên thiết bị', input('label', 'Điện thoại của ' + ((S.me && S.me.employee && S.me.employee.fullName) || 'tôi'), 'text', 'maxlength="80"')) +
      field('Lý do (đổi máy, thêm máy...)', textarea('reason', '', 2)) +
      submitRow('Tiếp tục - chụp ảnh');
    openModal('Đăng ký thiết bị chấm công', html, function () {
      var v = modalValues();
      var ctx = {};
      ensureDeviceKey().then(function () {
        return api('staff', { body: { action: 'challenge', purpose: 'DEVICE', deviceHash: SEC.deviceHash } });
      }).then(function (ch) {
        ctx.ch = ch;
        return captureSelfie({ title: 'Ảnh mẫu khuôn mặt', challenge: null, optional: (ch.requirements || {}).selfieMode === 'OFF' });
      }).then(function (shot) {
        ctx.shot = shot;
        return shot ? sha256Hex(shot.neutralBytes) : '';
      }).then(function (sha) {
        return signText([ctx.ch.nonce, 'DEVICE_REGISTER', SEC.deviceHash, '', '', sha || ''].join('|'));
      }).then(function (signature) {
        progressModal('Đăng ký thiết bị', 'Đang gửi đăng ký...');
        return api('staff', {
          body: {
            action: 'device_register', publicKey: SEC.publicJwk, nonce: ctx.ch.nonce, signature: signature,
            selfie: ctx.shot ? ctx.shot.neutral : null, label: v.label, platform: devicePlatform(), reason: v.reason
          }
        });
      }).then(function (data) {
        closeModal();
        SEC.device = data.device || SEC.device;
        toast(data.message, 'success', 6000);
        loadDeviceStatus();
      }).catch(function (err) {
        if (err && err.message === 'CANCELLED') return;
        closeModal();
        presenceFailed(err, null);
      });
    });
  }

  function rekeyDevice() {
    confirmBox('Tạo khoá thiết bị mới và gửi đăng ký lại? Quản trị viên sẽ phải duyệt lại, lịch sử cũ vẫn được giữ.', function () {
      closeModal();
      resetDeviceKey().then(function () { openDeviceRegister(); }).catch(fail);
    }, 'Đăng ký lại');
  }

  // =========================================================================
  //  LỊCH TRỰC THÁNG (mục VI - phần xem)
  // =========================================================================

  function loadDutySchedule() {
    var periodInput = el('ccDutyPeriod');
    if (!periodInput.value) periodInput.value = currentPeriod();
    var period = periodInput.value;
    var onlyMine = el('ccDutyScope').value === 'me';
    var host = el('ccDutyCalendar');
    host.innerHTML = spinner('Đang tải lịch trực...');

    api('staff', { query: { view: 'duty_schedule', period: period } }).then(function (data) {
      var myId = S.me && S.me.employee ? S.me.employee.id : '';
      var days = data.days || [];
      var total = 0;
      var mine = 0;
      days.forEach(function (day) {
        total += day.entries.length;
        mine += day.entries.filter(function (e) { return e.employeeId === myId; }).length;
      });

      var header = '<div class="bg-white rounded-2xl shadow-sm p-4 flex flex-wrap gap-4 text-sm">' +
        '<p><span class="text-slate-500">Kỳ:</span> <strong>' + esc(periodLabel(period)) + '</strong></p>' +
        '<p><span class="text-slate-500">Tổng suất trực:</span> <strong>' + total + '</strong></p>' +
        '<p><span class="text-slate-500">Ca trực của tôi:</span> <strong class="text-medical-700">' + mine + '</strong></p>' +
        '</div>';

      var rows = days.map(function (day) {
        var entries = onlyMine ? day.entries.filter(function (e) { return e.employeeId === myId; }) : day.entries;
        if (onlyMine && !entries.length) return '';
        var isToday = S.today && day.date === S.today.today;
        return '<div class="rounded-xl border border-slate-200 p-3 ' + (DAY_TYPE_CLASS[day.dayType] || '') +
          (isToday ? ' cc-day-today' : '') + '">' +
          '<div class="flex flex-wrap items-center gap-2 mb-2">' +
          '<span class="font-bold text-slate-800 text-sm">Ngày ' + esc(fmtDateVN(day.date)) + '</span>' +
          '<span class="text-xs text-slate-600">' + esc(WEEKDAY_NAMES[num(day.weekday, 0)]) + '</span>' +
          (day.dayType !== 'WEEKDAY' ? badge(day.holidayName || DAY_TYPE_LABEL[day.dayType], 'bg-white/70 text-slate-700') : '') +
          (isToday ? badge('Hôm nay', 'bg-medical-600 text-white') : '') +
          '</div>' +
          (entries.length ? '<div class="flex flex-wrap gap-2">' + entries.map(function (e) {
            var isMe = e.employeeId === myId;
            return '<span class="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs bg-white border ' +
              (isMe ? 'border-medical-500 font-bold text-medical-800' : 'border-slate-200 text-slate-700') + '">' +
              '<span class="w-2 h-2 rounded-full" style="background:' + esc(e.color) + '"></span>' +
              esc(e.shiftName) + ' ' + esc(e.startTime) + '-' + esc(e.endTime) + ': ' + esc(e.employeeName) +
              (e.swapped ? ' <i class="fas fa-right-left text-indigo-500" title="Ca đã đổi"></i>' : '') +
              '</span>';
          }).join('') + '</div>' : '<p class="text-xs text-slate-500 italic">Chưa phân người trực.</p>') +
          '</div>';
      }).join('');

      host.innerHTML = header + '<div class="space-y-2">' + (rows || emptyBox('Không có ca trực nào trong kỳ này.')) + '</div>';
    }).catch(function (err) {
      host.innerHTML = emptyBox(err.message || 'Không tải được lịch trực.');
      fail(err);
    });
  }

  // =========================================================================
  //  BẢNG CÔNG CÁ NHÂN (mục VII, nhìn từ phía cán bộ)
  // =========================================================================

  function loadMyTimesheet() {
    var periodInput = el('ccSheetPeriod');
    if (!periodInput.value) periodInput.value = currentPeriod();
    var period = periodInput.value;
    el('ccSheetDays').innerHTML = spinner();
    el('ccSheetTotals').innerHTML = '';

    api('staff', { query: { view: 'my_timesheet', period: period } }).then(function (data) {
      var sheet = data.timesheet;
      var row = (sheet.rows || [])[0];
      if (!row) {
        el('ccSheetDays').innerHTML = emptyBox('Không có dữ liệu bảng công trong kỳ này.');
        return;
      }
      var t = row.totals;

      /* Công hành chính và công trực đứng ở hai thẻ riêng. Đây là quy tắc bắt
         buộc của mục VIII: một ca trực không tự trở thành ngày công hành chính. */
      var cards = [
        { label: 'Ngày công hành chính', value: fmtNum(t.adminDays), sub: fmtNum(t.adminHours) + ' giờ', tone: 'text-medical-700' },
        { label: 'Số ca trực', value: fmtNum(t.dutyShifts), sub: fmtNum(t.dutyHours) + ' giờ trực', tone: 'text-indigo-700' },
        { label: 'Ngày nghỉ phép', value: fmtNum(t.annualLeaveDays + t.otherLeaveDays), sub: 'Phép ' + fmtNum(t.annualLeaveDays) + ' / khác ' + fmtNum(t.otherLeaveDays), tone: 'text-amber-700' },
        { label: 'Đi muộn / về sớm', value: t.lateCount + ' / ' + t.earlyLeaveCount, sub: 'Thiếu lượt chấm: ' + t.missingCount + ' ngày', tone: 'text-slate-700' },
        { label: 'Ca trực ngày thường', value: fmtNum(t.dutyWeekday), sub: '', tone: 'text-slate-700' },
        { label: 'Ca trực cuối tuần', value: fmtNum(t.dutyWeekend), sub: '', tone: 'text-amber-700' },
        { label: 'Ca trực ngày lễ', value: fmtNum(t.dutyHoliday), sub: '', tone: 'text-red-700' },
        { label: 'Đã bấm nhận ca', value: fmtNum(t.dutyCheckedIn) + '/' + fmtNum(t.dutyShifts), sub: '', tone: 'text-emerald-700' }
      ];
      if (t.convertedAdminDays) {
        var convParts = [];
        if (t.dutyConvertedDays) convParts.push('trực ' + fmtNum(t.dutyConvertedDays));
        if (t.symbolWorkDays) convParts.push('ký hiệu ' + fmtNum(t.symbolWorkDays));
        cards.push({
          label: 'Ngày công quy đổi', value: fmtNum(t.convertedAdminDays),
          sub: (convParts.length ? convParts.join(' + ') + ' - ' : '') + 'theo quy định của Quản trị', tone: 'text-purple-700'
        });
      }
      el('ccSheetTotals').innerHTML = cards.map(function (c) {
        return '<div class="bg-white rounded-xl shadow-sm p-3">' +
          '<p class="text-[11px] text-slate-500 leading-tight">' + esc(c.label) + '</p>' +
          '<p class="text-xl font-black ' + c.tone + '">' + esc(c.value) + '</p>' +
          (c.sub ? '<p class="text-[11px] text-slate-500">' + esc(c.sub) + '</p>' : '') +
          '</div>';
      }).join('');

      el('ccSheetDays').innerHTML =
        '<div class="flex flex-wrap gap-3 text-[11px] text-slate-500 mb-2">' +
        '<span>Ký hiệu: <strong>' + esc(sheet.settings.symbols.present) + '</strong> có mặt, <strong>' +
        esc(sheet.settings.symbols.duty) + '</strong> trực, <strong>' + esc(sheet.settings.symbols.leave) + '</strong> nghỉ phép' +
        (sheet.settings.leaveTypes || []).map(function (lt) {
          return ', <strong>' + esc(lt.symbol) + '</strong> ' + esc(String(lt.name || '').toLowerCase());
        }).join('') + '</span>' +
        (sheet.locked ? '<span class="text-amber-700 font-semibold">Kỳ đã khoá</span>' : '') +
        '</div>' +
        row.days.map(function (d) {
          return '<div class="flex items-center gap-3 px-3 py-2 rounded-lg ' + (DAY_TYPE_CLASS[d.dayType] || '') +
            ' border border-slate-200">' +
            '<span class="w-16 text-xs font-bold text-slate-700">' + esc(WEEKDAY_SHORT[num(d.weekday, 0)]) + ' ' + d.day + '</span>' +
            '<span class="w-14 text-center text-sm font-black text-medical-800">' + esc(d.symbol || '-') + '</span>' +
            '<span class="flex-1 text-xs text-slate-600">' +
            (d.firstIn ? 'Vào ' + esc(d.firstIn) : '') + (d.lastOut ? ' - Ra ' + esc(d.lastOut) : '') +
            (d.dutyNames && d.dutyNames.length ? ' <span class="text-indigo-700">| Trực: ' + esc(d.dutyNames.join(', ')) +
              (d.dutyCheckedIn ? '' : ' (chưa bấm nhận ca)') + '</span>' : '') +
            (d.leaveType ? ' <span class="text-amber-700">| Nghỉ: ' + esc(d.leaveType) + '</span>' : '') +
            (d.note ? ' <span class="text-slate-500">| ' + esc(d.note) + '</span>' : '') +
            '</span>' +
            '<span class="text-[11px] text-slate-500 text-right w-24">' +
            (d.adminHours ? fmtNum(d.adminHours) + ' giờ HC' : '') +
            (d.dutyHours ? '<br>' + fmtNum(d.dutyHours) + ' giờ trực' : '') +
            '</span></div>';
        }).join('');
    }).catch(function (err) {
      el('ccSheetDays').innerHTML = emptyBox(err.message || 'Không tải được bảng công.');
      fail(err);
    });
  }

  // =========================================================================
  //  YÊU CẦU VÀ ĐƠN NGHỈ PHÉP (mục XIV)
  // =========================================================================

  function loadMyRequests() {
    el('ccMyRequests').innerHTML = spinner();
    el('ccMyLeaves').innerHTML = '';
    api('staff', { query: { view: 'requests' } }).then(function (data) {
      var requests = data.requests || [];
      el('ccMyRequests').innerHTML = requests.length ? requests.map(function (r) {
        var detail = '';
        if (r.kind === 'ADJUST_PUNCH') {
          var punches = (r.payload && r.payload.punches) || [];
          detail = 'Ngày ' + fmtDateVN(r.targetDate) + ': ' + punches.map(function (p) {
            return (p.type === 'IN' ? 'vào ' : 'ra ') + p.time;
          }).join(', ');
        } else {
          detail = 'Ca ' + (r.shiftName || '') + ' ngày ' + fmtDateVN(r.targetDate) + ' → ' + (r.toEmployeeName || '');
        }
        return '<div class="border border-slate-200 rounded-xl p-3">' +
          '<div class="flex flex-wrap items-center gap-2 mb-1">' +
          '<span class="font-semibold text-sm text-slate-800">' + esc(KIND_LABEL[r.kind] || r.kind) + '</span>' +
          statusBadge(r.status) +
          '<span class="text-[11px] text-slate-400 ml-auto">' + esc(fmtTimestamp(r.createdAt)) + '</span></div>' +
          '<p class="text-xs text-slate-600">' + esc(detail) + '</p>' +
          '<p class="text-xs text-slate-500 mt-1">Lý do: ' + esc(r.reason) + '</p>' +
          (r.decidedByName ? '<p class="text-xs text-slate-500 mt-1">Người xử lý: ' + esc(r.decidedByName) +
            (r.decisionNote ? ' - ' + esc(r.decisionNote) : '') + '</p>' : '') +
          (r.status === 'PENDING' ? '<button type="button" data-cc-act="cancel-request" data-id="' + esc(r.id) +
            '" class="mt-2 text-xs text-red-600 hover:underline"><i class="fas fa-rotate-left mr-1"></i>Thu hồi yêu cầu</button>' : '') +
          '</div>';
      }).join('') : emptyBox('Bạn chưa gửi yêu cầu nào.');

      var leaves = data.leaves || [];
      el('ccMyLeaves').innerHTML = leaves.length ? leaves.map(function (l) {
        var typeName = leaveTypeName(l.leaveType);
        return '<div class="border border-slate-200 rounded-xl p-3">' +
          '<div class="flex flex-wrap items-center gap-2 mb-1">' +
          '<span class="font-semibold text-sm text-slate-800">' + esc(typeName) + '</span>' +
          statusBadge(l.status) +
          '<span class="text-[11px] text-slate-400 ml-auto">' + esc(fmtTimestamp(l.createdAt)) + '</span></div>' +
          '<p class="text-xs text-slate-600">Từ ' + esc(fmtDateVN(l.fromDate)) + ' đến ' + esc(fmtDateVN(l.toDate)) +
          ' - ' + esc(fmtNum(l.days)) + ' ngày' +
          (l.session !== 'FULL' ? ' (' + esc(l.session === 'MORNING' ? 'buổi sáng' : 'buổi chiều') + ')' : '') + '</p>' +
          '<p class="text-xs text-slate-500 mt-1">Lý do: ' + esc(l.reason) + '</p>' +
          (l.decidedByName ? '<p class="text-xs text-slate-500 mt-1">Người xử lý: ' + esc(l.decidedByName) +
            (l.decisionNote ? ' - ' + esc(l.decisionNote) : '') + '</p>' : '') +
          (l.status === 'PENDING' ? '<button type="button" data-cc-act="cancel-leave" data-id="' + esc(l.id) +
            '" class="mt-2 text-xs text-red-600 hover:underline"><i class="fas fa-rotate-left mr-1"></i>Thu hồi đơn</button>' : '') +
          '</div>';
      }).join('') : emptyBox('Bạn chưa gửi đơn nghỉ phép nào.');
    }).catch(function (err) {
      el('ccMyRequests').innerHTML = emptyBox(err.message || 'Không tải được danh sách yêu cầu.');
      fail(err);
    });
  }

  function cancelRequest(id) {
    confirmBox('Thu hồi yêu cầu này? Yêu cầu đã được duyệt thì không thu hồi được nữa.', function () {
      api('staff', { body: { action: 'cancel_request', id: id } }).then(function (data) {
        closeModal();
        toast(data.message, 'success');
        loadMyRequests();
      }).catch(fail);
    }, 'Thu hồi');
  }

  function cancelLeave(id) {
    confirmBox('Thu hồi đơn nghỉ này?', function () {
      api('staff', { body: { action: 'cancel_leave', id: id } }).then(function (data) {
        closeModal();
        toast(data.message, 'success');
        loadMyRequests();
      }).catch(fail);
    }, 'Thu hồi');
  }

  function leaveTypeName(code) {
    var types = (S.settings && S.settings.leaveTypes) || [];
    for (var i = 0; i < types.length; i += 1) {
      if (String(types[i].code).toUpperCase() === String(code).toUpperCase()) return types[i].name;
    }
    return code;
  }

  function openAdjustForm(attemptId) {
    var today = S.today ? S.today.today : '';
    var html =
      '<p class="text-xs text-slate-500 mb-3">Dùng khi quên chấm công, chấm ngoài giờ hoặc thiết bị lỗi. Yêu cầu chỉ có hiệu lực sau khi Phụ trách bộ phận hoặc Quản trị duyệt; lượt chấm được ghi mới và giữ dấu vết của yêu cầu này.</p>' +
      field('Ngày cần điều chỉnh', input('targetDate', today, 'date', 'max="' + esc(today) + '"')) +
      '<div class="grid grid-cols-2 gap-3">' +
      field('Giờ vào buổi sáng', input('inMorning', '', 'time')) +
      field('Giờ ra buổi sáng', input('outMorning', '', 'time')) +
      field('Giờ vào buổi chiều', input('inAfternoon', '', 'time')) +
      field('Giờ ra buổi chiều', input('outAfternoon', '', 'time')) +
      '</div>' +
      field('Lý do', textarea('reason', attemptId ? 'Lượt chấm #' + attemptId + ' không được ghi nhận. ' : '', 3), 'Tối thiểu 5 ký tự.') +
      submitRow('Gửi yêu cầu');

    openModal('Xin điều chỉnh chấm công', html, function () {
      var v = modalValues();
      var punches = [];
      if (v.inMorning) punches.push({ type: 'IN', time: v.inMorning });
      if (v.outMorning) punches.push({ type: 'OUT', time: v.outMorning });
      if (v.inAfternoon) punches.push({ type: 'IN', time: v.inAfternoon });
      if (v.outAfternoon) punches.push({ type: 'OUT', time: v.outAfternoon });
      if (!punches.length) return toast('Vui lòng nhập ít nhất một mốc giờ.', 'warn');
      api('staff', { body: { action: 'request_adjust', targetDate: v.targetDate, punches: punches, reason: v.reason } })
        .then(function (data) {
          closeModal();
          toast(data.message, 'success');
          if (S.view === 'requests') loadMyRequests();
        }).catch(fail);
    });
  }

  function openSwapForm() {
    var period = currentPeriod();
    openModal('Xin đổi ca trực', spinner('Đang tải ca trực của bạn...'), null);
    Promise.all([
      api('staff', { query: { view: 'duty_schedule', period: period } }),
      api('staff', { query: { view: 'duty_schedule', period: shiftPeriod(period, 1) } })
    ]).then(function (results) {
      var myId = S.me && S.me.employee ? S.me.employee.id : '';
      var today = S.today ? S.today.today : '';
      var mine = [];
      var peers = {};
      results.forEach(function (data) {
        (data.days || []).forEach(function (day) {
          (day.entries || []).forEach(function (e) {
            if (e.employeeId === myId) {
              if (day.date >= today) {
                mine.push({
                  value: e.assignmentId,
                  label: fmtDateVN(day.date) + ' - ' + e.shiftName + ' (' + e.startTime + '-' + e.endTime + ')'
                });
              }
            } else {
              peers[e.employeeId] = e.employeeName;
            }
          });
        });
      });
      if (!mine.length) {
        el('ccModalBody').innerHTML = emptyBox('Bạn không có ca trực nào từ hôm nay trở đi để đổi.') +
          submitRow('Đóng').replace('data-cc-act="modal-submit"', 'data-cc-act="modal-cancel"');
        return;
      }
      /* Danh sách người nhận ca lấy từ cán bộ đang có mặt trên lịch trực - đó
         là những người quen việc trực, và giao diện không cần quyền đọc toàn bộ
         danh sách nhân sự. */
      var peerOptions = [{ value: '', label: '-- Chọn người nhận ca --' }].concat(
        Object.keys(peers).map(function (id) { return { value: id, label: peers[id] }; })
          .sort(function (a, b) { return a.label.localeCompare(b.label, 'vi'); })
      );

      el('ccModalBody').innerHTML =
        '<p class="text-xs text-slate-500 mb-3">Sau khi được duyệt, suất trực sẽ chuyển sang người nhận ca và lịch trực tháng cập nhật ngay.</p>' +
        field('Ca trực của bạn', select('assignmentId', mine, mine[0].value)) +
        field('Người nhận ca', select('toEmployeeId', peerOptions, '')) +
        field('Lý do đổi ca', textarea('reason', '', 3), 'Tối thiểu 5 ký tự.') +
        submitRow('Gửi yêu cầu');

      modalSubmit = function () {
        var v = modalValues();
        if (!v.toEmployeeId) return toast('Vui lòng chọn người nhận ca.', 'warn');
        api('staff', {
          body: {
            action: 'request_swap', assignmentId: v.assignmentId,
            toEmployeeId: v.toEmployeeId, reason: v.reason
          }
        }).then(function (data) {
          closeModal();
          toast(data.message, 'success');
          if (S.view === 'requests') loadMyRequests();
        }).catch(fail);
      };
    }).catch(function (err) {
      el('ccModalBody').innerHTML = emptyBox(err.message || 'Không tải được ca trực.');
    });
  }

  function openLeaveForm() {
    var types = (S.settings && S.settings.leaveTypes) || [];
    if (!types.length) {
      return toast('Trạm chưa khai báo loại nghỉ phép nào. Quản trị cần thêm trong mục Quản trị → Loại nghỉ phép.', 'warn');
    }
    var today = S.today ? S.today.today : '';
    var html =
      field('Loại nghỉ', select('leaveType', types.map(function (t) {
        return { value: t.code, label: t.symbol + ' - ' + t.name };
      }), types[0].code)) +
      '<div class="grid grid-cols-2 gap-3">' +
      field('Từ ngày', input('fromDate', today, 'date')) +
      field('Đến ngày', input('toDate', today, 'date')) +
      '</div>' +
      field('Thời lượng', select('session', [
        { value: 'FULL', label: 'Cả ngày' },
        { value: 'MORNING', label: 'Nửa ngày - buổi sáng' },
        { value: 'AFTERNOON', label: 'Nửa ngày - buổi chiều' }
      ], 'FULL'), 'Nghỉ nửa ngày chỉ áp dụng cho một ngày duy nhất.') +
      field('Lý do', textarea('reason', '', 3), 'Tối thiểu 5 ký tự.') +
      submitRow('Gửi đơn');

    openModal('Gửi đơn nghỉ phép', html, function () {
      var v = modalValues();
      api('staff', {
        body: {
          action: 'submit_leave', leaveType: v.leaveType, fromDate: v.fromDate,
          toDate: v.toDate, session: v.session, reason: v.reason
        }
      }).then(function (data) {
        closeModal();
        toast(data.message, 'success');
        if (S.view === 'requests') loadMyRequests();
      }).catch(fail);
    });
  }

  // =========================================================================
  //  THÔNG BÁO
  // =========================================================================

  var NT_PAGE_SIZE = 10;
  var NT = { rows: [], page: 1 };

  function loadNotifications() {
    el('ccNotifyList').innerHTML = spinner();
    el('ccNotifyPager').innerHTML = '';
    api('staff', { query: { view: 'notifications' } }).then(function (data) {
      NT.rows = data.notifications || [];
      NT.page = 1;
      renderNotifications();
    }).catch(function (err) {
      el('ccNotifyList').innerHTML = emptyBox(err.message || 'Không tải được thông báo.');
      fail(err);
    });
  }

  function renderNotifications() {
    var rows = NT.rows;
    var pages = Math.max(1, Math.ceil(rows.length / NT_PAGE_SIZE));
    if (NT.page > pages) NT.page = pages;
    if (NT.page < 1) NT.page = 1;
    var from = (NT.page - 1) * NT_PAGE_SIZE;
    var tone = { INFO: 'fa-circle-info text-medical-600', APPROVAL: 'fa-clipboard-check text-amber-600', ALERT: 'fa-triangle-exclamation text-red-600' };
    el('ccNotifyList').innerHTML = rows.length ? rows.slice(from, from + NT_PAGE_SIZE).map(function (n) {
      return '<div class="bg-white rounded-xl shadow-sm px-4 py-2.5 flex gap-3 ' + (n.read ? 'opacity-70' : '') + '">' +
        '<i class="fas ' + (tone[n.kind] || tone.INFO) + ' mt-1"></i>' +
        '<div class="flex-1 min-w-0">' +
        '<div class="flex flex-wrap items-baseline gap-x-2">' +
        '<p class="font-semibold text-sm text-slate-800">' + esc(n.title) + '</p>' +
        '<p class="text-[11px] text-slate-400 ml-auto">' + esc(fmtTimestamp(n.ts)) + '</p></div>' +
        '<p class="text-xs text-slate-600 mt-0.5">' + esc(n.body) + '</p></div>' +
        (n.read ? '' : '<span class="w-2 h-2 rounded-full bg-red-500 mt-2 shrink-0"></span>') +
        '</div>';
    }).join('') : emptyBox('Chưa có thông báo nào.');
    el('ccNotifyPager').innerHTML = pagerHtml('notify-page', NT.page, pages, rows.length);
  }

  function markNotificationsRead() {
    api('staff', { body: { action: 'read_notifications' } }).then(function () {
      S.counters.unreadNotifications = 0;
      renderNotifyBadge();
      renderNav();
      loadNotifications();
      toast('Đã đánh dấu đã đọc.', 'success');
    }).catch(fail);
  }

  // =========================================================================
  //  ĐIỀU HÀNH BỘ PHẬN (nhóm người dùng thứ hai)
  // =========================================================================

  function loadOverview() {
    if (!can('manage.view')) {
      el('ccManageSummary').innerHTML = '';
      el('ccManageTable').innerHTML = emptyBox('Vai trò của bạn không có quyền xem bảng điều hành.');
      return;
    }
    el('ccManageTable').innerHTML = spinner();
    api('admin', { query: { view: 'overview' } }).then(function (data) {
      var s = data.summary;
      var cards = [
        { label: 'Tổng cán bộ', value: s.total, tone: 'text-slate-800' },
        { label: 'Đã chấm hôm nay', value: s.punched, tone: 'text-emerald-700' },
        { label: 'Chưa chấm', value: s.notPunched, tone: 'text-red-700' },
        { label: 'Đi muộn', value: s.late, tone: 'text-amber-700' },
        { label: 'Đang nghỉ phép', value: s.onLeave, tone: 'text-amber-700' },
        { label: 'Có ca trực', value: s.onDuty, tone: 'text-indigo-700' },
        { label: 'Đã bấm nhận ca', value: s.dutyCheckedIn, tone: 'text-indigo-700' },
        { label: 'Việc chờ duyệt', value: s.pendingRequests + s.pendingLeaves, tone: 'text-medical-700' }
      ];
      el('ccManageSummary').innerHTML =
        '<div class="col-span-4 lg:col-span-8 bg-white rounded-xl shadow-sm px-3 py-2 flex flex-wrap items-center gap-2">' +
        '<span class="font-bold text-slate-800">Hôm nay ' + esc(fmtDateVN(data.today)) + '</span>' +
        badge(WEEKDAY_NAMES[num(data.weekday, 0)], 'bg-slate-100 text-slate-700') +
        badge(DAY_TYPE_LABEL[data.dayType] || data.dayType, data.dayType === 'WEEKDAY' ? 'bg-medical-100 text-medical-800' : 'bg-amber-100 text-amber-800') +
        (data.holidayName ? badge(data.holidayName, 'bg-red-100 text-red-800') : '') +
        (data.expectAdminWork ? '' : badge('Không tính công hành chính', 'bg-slate-100 text-slate-600')) +
        (data.locked ? badge('Kỳ đã khoá', 'bg-slate-800 text-white') : '') +
        '</div>' +
        cards.map(function (c) {
          return '<div class="bg-white rounded-xl shadow-sm px-2.5 py-2 min-w-0">' +
            '<p class="text-[10px] text-slate-500 leading-tight truncate" title="' + esc(c.label) + '">' + esc(c.label) + '</p>' +
            '<p class="text-xl font-black leading-tight ' + c.tone + '">' + esc(String(c.value)) + '</p></div>';
        }).join('');

      var rows = data.rows || [];
      S.overviewRows = rows;
      var notPunched = data.notPunched || [];
      var bulkToolbar = isAdmin()
        ? '<div class="mb-2 flex flex-wrap items-center gap-1.5">' +
          '<button type="button" data-cc-act="punch-bulk-add" class="px-3 py-1.5 bg-medical-600 hover:bg-medical-700 text-white rounded-lg text-xs font-semibold">' +
          '<i class="fas fa-layer-group mr-1"></i>Bổ sung lượt chấm hàng loạt</button>' +
          '<button type="button" data-cc-act="manage-select-all" class="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs">Chọn tất cả</button>' +
          '<button type="button" data-cc-act="manage-select-unpunched" class="px-2.5 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 rounded-lg text-xs">Chọn người chưa chấm</button>' +
          '<button type="button" data-cc-act="manage-select-none" class="px-2.5 py-1.5 bg-slate-50 hover:bg-slate-100 text-slate-500 rounded-lg text-xs">Bỏ chọn</button>' +
          '</div>'
        : '';
      var notPunchedHtml = notPunched.length
        ? '<div class="mb-2 px-3 py-2 rounded-xl bg-red-50 border border-red-200">' +
          '<p class="text-xs font-bold text-red-800 mb-0.5"><i class="fas fa-user-clock mr-1"></i>Chưa chấm công hôm nay (' + notPunched.length + ' người)</p>' +
          '<p class="text-xs text-red-700">' + notPunched.map(function (r) {
            return esc(r.fullName) + (r.onDuty ? ' (có ca trực)' : '');
          }).join(', ') + '</p></div>'
        : (data.expectAdminWork
          ? '<div class="mb-2 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">' +
            '<i class="fas fa-circle-check mr-1"></i>Toàn bộ cán bộ trong tầm quản lý đã chấm công.</div>'
          : '');

      el('ccManageTable').innerHTML = bulkToolbar + notPunchedHtml + (rows.length
        ? '<div class="overflow-auto max-h-[72vh] rounded-lg border border-slate-100">' +
          '<table class="w-full text-xs min-w-[600px]"><thead class="sticky top-0 z-10"><tr class="bg-slate-50 text-slate-600 text-[11px] uppercase">' +
          (isAdmin() ? '<th class="px-2 py-1.5 text-center w-8"><span class="sr-only">Chọn</span></th>' : '') +
          '<th class="px-2 py-1.5 text-left">Mã</th><th class="px-2 py-1.5 text-left">Họ và tên / bộ phận</th>' +
          '<th class="px-2 py-1.5">Vào</th><th class="px-2 py-1.5">Ra</th>' +
          '<th class="px-2 py-1.5 text-left">Tình trạng</th><th class="px-2 py-1.5"></th></tr></thead><tbody>' +
          rows.map(function (r) {
            var tags = [];
            if (!r.punched) tags.push(badge('Chưa chấm', 'bg-red-100 text-red-800'));
            if (r.late) tags.push(badge('Đi muộn', 'bg-amber-100 text-amber-800'));
            if (r.earlyLeave) tags.push(badge('Về sớm', 'bg-amber-100 text-amber-800'));
            if (r.onLeave) tags.push(badge('Nghỉ phép', 'bg-slate-100 text-slate-700'));
            if (r.onDuty) tags.push(badge(r.dutyCheckedIn ? 'Đang trực' : 'Có ca trực', 'bg-indigo-100 text-indigo-800'));
            if (!tags.length) tags.push(badge('Bình thường', 'bg-emerald-100 text-emerald-800'));
            return '<tr class="border-t border-slate-100 hover:bg-slate-50">' +
              (isAdmin() ? '<td class="px-2 py-1 text-center"><input type="checkbox" data-cc-bulk-emp="' + esc(r.employeeId) + '" data-punched="' + (r.punched ? '1' : '0') + '"></td>' : '') +
              '<td class="px-2 py-1 text-[11px] text-slate-500">' + esc(r.code) + '</td>' +
              '<td class="px-2 py-1"><span class="font-medium text-slate-800">' + esc(r.fullName) + '</span>' +
              '<span data-cc-pending-emp="' + esc(r.employeeId) + '"></span>' +
              '<span class="block text-[11px] text-slate-400 leading-tight">' + esc([r.position, r.departmentName].filter(Boolean).join(' · ')) + '</span></td>' +
              '<td class="px-2 py-1 text-center tabular-nums">' + esc(r.firstIn || '—') + '</td>' +
              '<td class="px-2 py-1 text-center tabular-nums">' + esc(r.lastOut || '—') + '</td>' +
              '<td class="px-2 py-1"><div class="flex flex-wrap gap-1">' + tags.join(' ') + '</div></td>' +
              '<td class="px-2 py-1 text-center whitespace-nowrap">' +
              '<button type="button" data-cc-act="employee-detail" data-id="' + esc(r.employeeId) +
              '" title="Xem chi tiết công &amp; trực" class="text-xs text-medical-600 hover:underline font-medium">' +
              '<i class="fas fa-magnifying-glass mr-1"></i>Chi tiết</button></td></tr>';
          }).join('') + '</tbody></table></div>'
        : emptyBox('Không có cán bộ nào trong tầm quản lý.'));
      paintPendingBadges();
    }).catch(function (err) {
      el('ccManageTable').innerHTML = emptyBox(err.message || 'Không tải được số liệu điều hành.');
      fail(err);
    });
  }

  // ---- Chờ duyệt: lọc theo cán bộ / loại việc, duyệt hàng loạt, phân trang ----
  var AP_PAGE_SIZE = 10;
  var AP_KIND_FILTER = {
    ADJUST_PUNCH: 'Điều chỉnh chấm công',
    SWAP_DUTY: 'Đổi ca trực',
    ADMIN_ADJUST: 'Quản trị lập (chờ người thứ hai)',
    LEAVE: 'Đơn nghỉ phép'
  };
  var AP = { items: [], status: 'PENDING', page: 1, sel: {}, loaded: false };

  function loadApprovals() {
    if (!can('approvals.decide')) {
      el('ccApprovalList').innerHTML = emptyBox('Vai trò của bạn không có quyền duyệt yêu cầu.');
      el('ccApprovalBulk').innerHTML = '';
      el('ccApprovalPager').innerHTML = '';
      return;
    }
    var status = el('ccApprovalStatus').value;
    el('ccApprovalList').innerHTML = spinner();
    el('ccApprovalPager').innerHTML = '';
    api('admin', { query: { view: 'approvals', status: status } }).then(function (data) {
      var items = [];
      (data.requests || []).forEach(function (r) {
        var detail;
        if (r.kind === 'ADJUST_PUNCH') {
          var punches = (r.payload && r.payload.punches) || [];
          detail = 'Ngày ' + fmtDateVN(r.targetDate) + ': ' + punches.map(function (p) {
            return (p.type === 'IN' ? 'vào ' : 'ra ') + p.time;
          }).join(', ');
        } else if (r.kind === 'ADMIN_ADJUST') {
          detail = adminAdjustDetail(r);
        } else {
          detail = 'Ca ' + (r.shiftName || '') + ' ngày ' + fmtDateVN(r.targetDate) + ' chuyển cho ' + (r.toEmployeeName || '');
        }
        items.push({
          key: 'decide-request|' + r.id, act: 'decide-request', id: r.id,
          employeeId: r.employeeId, employeeName: r.employeeName, employeeCode: r.employeeCode,
          kindKey: r.kind, kind: AP_KIND_FILTER[r.kind] || KIND_LABEL[r.kind] || r.kind,
          detail: detail, reason: r.reason, status: r.status, createdAt: r.createdAt,
          decidedByName: r.decidedByName, decisionNote: r.decisionNote
        });
      });
      (data.leaves || []).forEach(function (l) {
        items.push({
          key: 'decide-leave|' + l.id, act: 'decide-leave', id: l.id,
          employeeId: l.employeeId, employeeName: l.employeeName, employeeCode: l.employeeCode,
          kindKey: 'LEAVE', kind: 'Nghỉ: ' + (l.leaveTypeName || l.leaveType),
          detail: 'Từ ' + fmtDateVN(l.fromDate) + ' đến ' + fmtDateVN(l.toDate) + ' - ' + fmtNum(l.days) + ' ngày' +
            (l.session !== 'FULL' ? ' (' + (l.session === 'MORNING' ? 'buổi sáng' : 'buổi chiều') + ')' : ''),
          reason: l.reason, status: l.status, createdAt: l.createdAt,
          decidedByName: l.decidedByName, decisionNote: l.decisionNote
        });
      });
      items.sort(function (x, y) { return num(y.createdAt, 0) - num(x.createdAt, 0); });
      AP.items = items;
      AP.status = status;
      AP.sel = {};
      AP.loaded = true;
      fillApprovalFilters();
      renderApprovals();
      paintPendingBadges();
    }).catch(function (err) {
      el('ccApprovalList').innerHTML = emptyBox(err.message || 'Không tải được danh sách chờ duyệt.');
      fail(err);
    });
  }

  /** Dựng lại 2 ô lọc từ chính dữ liệu đang có, kèm số việc của từng cán bộ / loại. */
  function fillApprovalFilters() {
    var empSel = el('ccApprovalEmp');
    var kindSel = el('ccApprovalKind');
    var keepEmp = empSel.value;
    var keepKind = kindSel.value;
    var byEmp = {};
    var byKind = {};
    AP.items.forEach(function (it) {
      if (!byEmp[it.employeeId]) byEmp[it.employeeId] = { name: it.employeeName, code: it.employeeCode, n: 0 };
      byEmp[it.employeeId].n += 1;
      byKind[it.kindKey] = (byKind[it.kindKey] || 0) + 1;
    });
    var emps = Object.keys(byEmp).sort(function (x, y) {
      return String(byEmp[x].name).localeCompare(String(byEmp[y].name), 'vi');
    });
    empSel.innerHTML = '<option value="">Tất cả cán bộ (' + AP.items.length + ')</option>' +
      emps.map(function (id) {
        return '<option value="' + esc(id) + '">' + esc(byEmp[id].name) + ' (' + byEmp[id].n + ')</option>';
      }).join('');
    empSel.value = byEmp[keepEmp] ? keepEmp : '';
    kindSel.innerHTML = '<option value="">Mọi loại việc</option>' +
      Object.keys(AP_KIND_FILTER).filter(function (k) { return byKind[k]; }).map(function (k) {
        return '<option value="' + k + '">' + esc(AP_KIND_FILTER[k]) + ' (' + byKind[k] + ')</option>';
      }).join('');
    kindSel.value = byKind[keepKind] ? keepKind : '';
  }

  function filteredApprovals() {
    var emp = el('ccApprovalEmp').value;
    var kind = el('ccApprovalKind').value;
    return AP.items.filter(function (it) {
      return (!emp || it.employeeId === emp) && (!kind || it.kindKey === kind);
    });
  }

  function apSelectedCount() {
    return Object.keys(AP.sel).filter(function (k) { return AP.sel[k]; }).length;
  }

  function renderApprovals() {
    var list = filteredApprovals();
    var pages = Math.max(1, Math.ceil(list.length / AP_PAGE_SIZE));
    if (AP.page > pages) AP.page = pages;
    if (AP.page < 1) AP.page = 1;
    var from = (AP.page - 1) * AP_PAGE_SIZE;
    var pageItems = list.slice(from, from + AP_PAGE_SIZE);
    var pendingCount = AP.items.filter(function (it) { return it.status === 'PENDING'; }).length;
    el('ccApprovalCount').textContent = AP.status === 'PENDING' ? '(' + pendingCount + ')' : '(' + AP.items.length + ')';
    el('ccApprovalList').innerHTML = pageItems.length
      ? '<div class="border border-slate-200 rounded-lg overflow-hidden">' + pageItems.map(approvalRow).join('') + '</div>'
      : emptyBox('Không có việc nào phù hợp bộ lọc.');
    el('ccApprovalPager').innerHTML = pagerHtml('approval-page', AP.page, pages, list.length);
    renderApprovalBulk(list, pageItems);
  }

  function renderApprovalBulk(list, pageItems) {
    var pendingOnPage = pageItems.filter(function (it) { return it.status === 'PENDING'; });
    var pendingAll = list.filter(function (it) { return it.status === 'PENDING'; });
    if (!pendingAll.length) { el('ccApprovalBulk').innerHTML = ''; return; }
    var n = apSelectedCount();
    var pageAll = pendingOnPage.length && pendingOnPage.every(function (it) { return AP.sel[it.key]; });
    el('ccApprovalBulk').innerHTML =
      '<div class="flex flex-wrap items-center gap-1.5 mb-2 px-2 py-1.5 bg-slate-50 rounded-lg">' +
      '<label class="flex items-center gap-1 text-xs text-slate-700 cursor-pointer">' +
      '<input type="checkbox" data-cc-ap-page="1"' + (pageAll ? ' checked' : '') + '>Chọn trang này</label>' +
      (pendingAll.length > pendingOnPage.length
        ? '<button type="button" data-cc-act="approval-select-all" class="text-xs text-medical-700 hover:underline">Chọn hết ' + pendingAll.length + ' mục đang lọc</button>'
        : '') +
      (n ? '<button type="button" data-cc-act="approval-select-none" class="text-xs text-slate-500 hover:underline">Bỏ chọn</button>' : '') +
      '<span class="ml-auto flex gap-1.5">' +
      '<button type="button" data-cc-act="approval-bulk" data-decision="APPROVE"' + (n ? '' : ' disabled') +
      ' class="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed text-white rounded-md text-xs font-bold">' +
      '<i class="fas fa-check-double mr-1"></i>Duyệt ' + n + '</button>' +
      '<button type="button" data-cc-act="approval-bulk" data-decision="REJECT"' + (n ? '' : ' disabled') +
      ' class="px-2.5 py-1 bg-red-600 hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed text-white rounded-md text-xs font-bold">' +
      '<i class="fas fa-xmark mr-1"></i>Từ chối ' + n + '</button></span></div>';
  }

  /** Một dòng gọn: chọn - người, loại, nội dung - nút duyệt/từ chối nhanh. */
  function approvalRow(it) {
    var pending = it.status === 'PENDING';
    var reason = String(it.reason || '').replace(/[.\s]+$/, '');
    return '<div class="flex items-start gap-2 px-2 py-1.5 border-t border-slate-100 first:border-t-0 hover:bg-slate-50' +
      (AP.sel[it.key] ? ' bg-medical-50' : '') + '">' +
      (pending ? '<input type="checkbox" class="mt-1" data-cc-ap-sel="' + esc(it.key) + '"' + (AP.sel[it.key] ? ' checked' : '') + '>' : '') +
      '<div class="flex-1 min-w-0">' +
      '<div class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">' +
      '<span class="font-semibold text-xs text-slate-800">' + esc(it.employeeName) + '</span>' +
      '<span class="text-[10px] text-slate-400">' + esc(it.employeeCode) + '</span>' +
      '<span class="px-1.5 rounded bg-slate-100 text-[10px] text-slate-600">' + esc(it.kind) + '</span>' +
      (pending ? '' : statusBadge(it.status)) +
      '<span class="text-[10px] text-slate-400 ml-auto whitespace-nowrap">' + esc(fmtTimestamp(it.createdAt)) + '</span></div>' +
      '<p class="text-[11px] text-slate-600 leading-snug">' + esc(it.detail) +
      (reason ? '<span class="text-slate-400"> · Lý do: ' + esc(reason) + '</span>' : '') + '</p>' +
      (it.decidedByName ? '<p class="text-[10px] text-slate-500">Người xử lý: ' + esc(it.decidedByName) +
        (it.decisionNote ? ' - ' + esc(it.decisionNote) : '') + '</p>' : '') +
      '</div>' +
      (pending
        ? '<div class="flex gap-1 shrink-0">' +
          '<button type="button" title="Duyệt" aria-label="Duyệt" data-cc-act="' + it.act + '" data-id="' + esc(it.id) + '" data-decision="APPROVE" ' +
          'class="w-7 h-7 bg-emerald-600 hover:bg-emerald-700 text-white rounded-md text-xs"><i class="fas fa-check"></i></button>' +
          '<button type="button" title="Từ chối" aria-label="Từ chối" data-cc-act="' + it.act + '" data-id="' + esc(it.id) + '" data-decision="REJECT" ' +
          'class="w-7 h-7 bg-red-600 hover:bg-red-700 text-white rounded-md text-xs"><i class="fas fa-xmark"></i></button></div>'
        : '') +
      '</div>';
  }

  /** Thanh phân trang 1, 2, 3 ... dùng chung cho Chờ duyệt và Thông báo. */
  function pagerHtml(act, page, pages, total) {
    if (pages <= 1) return '';
    var nums = [];
    for (var i = 1; i <= pages; i++) {
      if (i === 1 || i === pages || Math.abs(i - page) <= 1) nums.push(i);
      else if (nums[nums.length - 1] !== '…') nums.push('…');
    }
    var btn = function (label, target, active, disabled) {
      return '<button type="button" data-cc-act="' + act + '" data-page="' + target + '"' + (disabled ? ' disabled' : '') +
        ' class="min-w-[28px] h-7 px-2 rounded-md text-xs font-semibold ' +
        (active ? 'bg-medical-600 text-white' : 'bg-slate-100 hover:bg-slate-200 text-slate-700') +
        (disabled ? ' opacity-40 cursor-not-allowed' : '') + '">' + label + '</button>';
    };
    return '<div class="flex flex-wrap items-center justify-center gap-1 mt-2">' +
      btn('&laquo;', page - 1, false, page <= 1) +
      nums.map(function (n) {
        return n === '…' ? '<span class="px-1 text-xs text-slate-400">…</span>' : btn(String(n), n, n === page, false);
      }).join('') +
      btn('&raquo;', page + 1, false, page >= pages) +
      '<span class="ml-2 text-[11px] text-slate-400">' + total + ' mục</span></div>';
  }

  /** Gắn số việc chờ duyệt cạnh tên cán bộ trong bảng hôm nay; bấm để lọc ngay. */
  function paintPendingBadges() {
    var counts = {};
    if (AP.loaded) AP.items.forEach(function (it) {
      if (it.status === 'PENDING') counts[it.employeeId] = (counts[it.employeeId] || 0) + 1;
    });
    qsa('[data-cc-pending-emp]').forEach(function (node) {
      var id = node.getAttribute('data-cc-pending-emp');
      node.innerHTML = counts[id]
        ? ' <button type="button" data-cc-act="approval-filter-emp" data-id="' + esc(id) + '" title="Xem việc chờ duyệt của cán bộ này" ' +
          'class="ml-1 px-1.5 rounded-full bg-amber-100 hover:bg-amber-200 text-amber-800 text-[10px] font-bold">' +
          counts[id] + ' chờ duyệt</button>'
        : '';
    });
  }

  /** Duyệt / từ chối hàng loạt: gửi lần lượt từng việc, mỗi việc máy chủ vẫn kiểm tra và ghi lịch sử riêng. */
  function decideBulk(decision) {
    var chosen = AP.items.filter(function (it) { return AP.sel[it.key] && it.status === 'PENDING'; });
    if (!chosen.length) { toast('Chưa chọn việc nào.', 'warn'); return; }
    var isReject = decision === 'REJECT';
    var label = (isReject ? 'Từ chối ' : 'Duyệt ') + chosen.length + ' việc';
    var people = {};
    chosen.forEach(function (it) { people[it.employeeName] = (people[it.employeeName] || 0) + 1; });
    openModal(label,
      '<p class="text-sm text-slate-600 mb-2">' +
      (isReject ? 'Ghi chú dưới đây được gửi kèm cho từng việc bị từ chối.'
        : 'Mỗi việc được duyệt riêng, cập nhật bảng công ngay và ghi vào lịch sử. Bản gốc luôn được giữ nguyên.') + '</p>' +
      '<p class="text-xs text-slate-500 mb-3">' + Object.keys(people).map(function (n) {
        return esc(n) + ' (' + people[n] + ')';
      }).join(', ') + '</p>' +
      field('Ghi chú xử lý', textarea('note', '', 2), isReject ? 'Nên ghi lý do từ chối.' : 'Không bắt buộc.') +
      '<div id="ccBulkProgress" class="text-xs text-slate-600"></div>' +
      submitRow(label),
      function () {
        var note = modalValues().note;
        var ok = 0;
        var errors = [];
        var submitBtn = qsa('[data-cc-act="modal-submit"]', el('ccModalBody'))[0];
        if (submitBtn) submitBtn.disabled = true;
        var step = function (i) {
          if (i >= chosen.length) {
            closeModal();
            toast((isReject ? 'Đã từ chối ' : 'Đã duyệt ') + ok + '/' + chosen.length + ' việc.' +
              (errors.length ? ' Không xử lý được ' + errors.length + ' việc: ' + errors.slice(0, 3).join('; ') : ''),
              errors.length ? 'warn' : 'success', errors.length ? 9000 : 0);
            loadApprovals();
            if (S.view === 'manage') loadOverview();
            return;
          }
          var it = chosen[i];
          var prog = el('ccBulkProgress');
          if (prog) prog.textContent = 'Đang xử lý ' + (i + 1) + '/' + chosen.length + '...';
          api('admin', {
            body: {
              action: it.act === 'decide-leave' ? 'decide_leave' : 'decide_request',
              id: it.id, decision: decision, note: note
            }
          }).then(function () { ok += 1; }, function (err) {
            errors.push(it.employeeName + ': ' + ((err && err.message) || 'lỗi'));
          }).then(function () { step(i + 1); });
        };
        step(0);
      });
  }

  /** Mô tả một điều chỉnh do Quản trị lập, đang chờ người thứ hai duyệt. */
  function adminAdjustDetail(r) {
    var p = r.payload || {};
    var op = { CREATE: 'Bổ sung', REPLACE: 'Thay thế', VOID: 'Huỷ hiệu lực' }[p.operation] || p.operation;
    var what = p.target === 'DUTY_LOG'
      ? 'nhật ký trực' + (p.checkInTime ? ' nhận ca ' + p.checkInTime : '') + (p.checkOutTime ? ', kết ca ' + p.checkOutTime : '')
      : 'lượt chấm ' + (p.punchType === 'OUT' ? 'ra' : 'vào') + (p.time ? ' ' + p.time : '');
    return op + ' ' + what + ' ngày ' + fmtDateVN(p.workDate || r.targetDate) +
      (p.requestedByName ? ' - người lập: ' + p.requestedByName : '');
  }

  function decide(act, id, decision) {
    var isReject = decision === 'REJECT';
    var label = isReject ? 'Từ chối' : 'Duyệt';
    openModal(label + (act === 'decide-leave' ? ' đơn nghỉ phép' : ' yêu cầu'),
      '<p class="text-sm text-slate-600 mb-3">' +
      (isReject ? 'Nêu rõ lý do từ chối để cán bộ biết cần bổ sung gì.'
        : 'Sau khi duyệt, dữ liệu bảng công được cập nhật ngay và thao tác này được ghi vào lịch sử.') + '</p>' +
      field('Ghi chú xử lý', textarea('note', '', 2), isReject ? 'Nên ghi lý do từ chối.' : 'Không bắt buộc.') +
      submitRow(label),
      function () {
        var v = modalValues();
        api('admin', {
          body: {
            action: act === 'decide-leave' ? 'decide_leave' : 'decide_request',
            id: id, decision: decision, note: v.note
          }
        }).then(function (data) {
          closeModal();
          toast(data.message, 'success');
          loadApprovals();
          if (S.view === 'manage') loadOverview();
        }).catch(fail);
      });
  }

  /** Chi tiết từng lượt chấm của một cán bộ trong kỳ - dùng khi đối chiếu. */
  function openEmployeeDetail(employeeId, period) {
    var wanted = period || currentPeriod();
    // Ghi lại ngữ cảnh để các nút bên trong hộp thoại biết phải tải lại kỳ nào.
    S.detail = { employeeId: employeeId, period: wanted };
    openModal('Chi tiết chấm công', spinner(), null);
    api('reports', { query: { view: 'detail', period: wanted, employeeId: employeeId } }).then(function (data) {
      S.detailData = data;
      var html = '<div class="flex flex-wrap items-center gap-2 mb-3">' +
        '<p class="font-bold text-slate-800">' + esc(data.employee.fullName) + '</p>' +
        '<span class="text-xs text-slate-500">' + esc(data.employee.code) + ' - ' + esc(data.employee.position) + '</span>' +
        '<span class="ml-auto flex items-center gap-1">' +
        '<button type="button" data-cc-act="detail-period" data-id="' + esc(employeeId) + '" data-period="' + esc(shiftPeriod(wanted, -1)) +
        '" class="px-2 py-1 bg-slate-100 rounded text-xs">&laquo;</button>' +
        '<span class="text-xs font-semibold">' + esc(data.periodLabel) + '</span>' +
        '<button type="button" data-cc-act="detail-period" data-id="' + esc(employeeId) + '" data-period="' + esc(shiftPeriod(wanted, 1)) +
        '" class="px-2 py-1 bg-slate-100 rounded text-xs">&raquo;</button></span></div>';

      html += '<h4 class="font-bold text-sm text-slate-700 mb-2">Lượt chấm công hành chính</h4>';
      html += (data.punches || []).length
        ? '<div class="overflow-x-auto mb-4"><table class="w-full text-xs min-w-[520px]">' +
          '<thead><tr class="bg-slate-50 text-slate-500"><th class="px-2 py-1 text-left">Ngày</th><th class="px-2 py-1">Loại</th>' +
          '<th class="px-2 py-1">Giờ</th><th class="px-2 py-1">Buổi</th><th class="px-2 py-1">Tình trạng</th>' +
          '<th class="px-2 py-1">Nguồn</th><th class="px-2 py-1"></th></tr></thead><tbody>' +
          data.punches.map(function (p) {
            return '<tr class="border-t border-slate-100">' +
              '<td class="px-2 py-1">' + esc(fmtDateVN(p.workDate)) + '</td>' +
              '<td class="px-2 py-1 text-center">' + (p.punchType === 'IN' ? 'Vào' : 'Ra') + '</td>' +
              '<td class="px-2 py-1 text-center tabular-nums font-semibold">' + esc(p.time) + '</td>' +
              '<td class="px-2 py-1 text-center">' + (p.session === 'MORNING' ? 'Sáng' : p.session === 'AFTERNOON' ? 'Chiều' : '—') + '</td>' +
              '<td class="px-2 py-1 text-center">' + esc({ ON_TIME: 'Đúng giờ', LATE: 'Muộn', EARLY_LEAVE: 'Về sớm', OUTSIDE: 'Ngoài giờ' }[p.status] || p.status) + '</td>' +
              '<td class="px-2 py-1 text-center">' + esc({ SELF: 'Tự bấm', ADMIN: 'Quản trị', REQUEST: 'Duyệt đơn' }[p.source] || p.source) + '</td>' +
              '<td class="px-2 py-1 text-center">' +
              (can('timedata.edit') ? '<button type="button" data-cc-act="punch-delete" data-id="' + esc(p.id) +
                '" class="text-red-600 hover:underline">Huỷ hiệu lực</button>' : '') + '</td></tr>';
          }).join('') + '</tbody></table></div>'
        : emptyBox('Không có lượt chấm công nào trong kỳ.');

      html += '<h4 class="font-bold text-sm text-slate-700 mb-2">Ca trực</h4>';
      html += (data.duties || []).length
        ? '<div class="overflow-x-auto mb-4"><table class="w-full text-xs min-w-[560px]">' +
          '<thead><tr class="bg-slate-50 text-slate-500"><th class="px-2 py-1 text-left">Ngày</th><th class="px-2 py-1 text-left">Ca</th>' +
          '<th class="px-2 py-1">Loại ngày</th><th class="px-2 py-1">Nhận ca</th><th class="px-2 py-1">Kết ca</th>' +
          '<th class="px-2 py-1">Giờ</th><th class="px-2 py-1">Trạng thái</th>' + (isAdmin() ? '<th class="px-2 py-1">Thao tác</th>' : '') + '</tr></thead><tbody>' +
          data.duties.map(function (d) {
            return '<tr class="border-t border-slate-100">' +
              '<td class="px-2 py-1">' + esc(fmtDateVN(d.dutyDate)) + '</td>' +
              '<td class="px-2 py-1">' + esc(d.shiftName) + '</td>' +
              '<td class="px-2 py-1 text-center">' + esc(DAY_TYPE_LABEL[d.dayType] || d.dayType) + '</td>' +
              '<td class="px-2 py-1 text-center tabular-nums">' + esc(d.checkIn || '—') + '</td>' +
              '<td class="px-2 py-1 text-center tabular-nums">' + esc(d.checkOut || '—') + '</td>' +
              '<td class="px-2 py-1 text-center">' + esc(fmtNum(d.hours)) + '</td>' +
              '<td class="px-2 py-1 text-center">' + esc(d.status === 'CANCELLED' ? 'Đã huỷ' : d.checkIn ? 'Đã nhận ca' : 'Chưa nhận ca') + '</td>' +
              (isAdmin() ? '<td class="px-2 py-1 text-center whitespace-nowrap">' +
                '<button type="button" data-cc-act="duty-log-edit" data-id="' + esc(d.assignmentId) + '" class="text-medical-600 hover:underline mr-2">Điều chỉnh</button>' +
                (d.checkIn ? '<button type="button" data-cc-act="duty-log-void" data-id="' + esc(d.assignmentId) + '" class="text-red-600 hover:underline">Huỷ</button>' : '') +
                '</td>' : '') +
              '</tr>';
          }).join('') + '</tbody></table></div>'
        : emptyBox('Không có ca trực nào trong kỳ.');

      html += '<h4 class="font-bold text-sm text-slate-700 mb-2">Nghỉ phép</h4>';
      html += (data.leaves || []).length
        ? '<div class="space-y-1.5 mb-2">' + data.leaves.map(function (l) {
          return '<div class="flex flex-wrap items-center gap-2 text-xs text-slate-700 bg-slate-50 rounded-lg px-2.5 py-1.5">' +
            '<span class="font-medium">' + esc(leaveTypeName(l.leaveType)) + '</span>: ' +
            '<span>' + esc(fmtDateVN(l.fromDate)) + ' - ' + esc(fmtDateVN(l.toDate)) + ' (' + esc(fmtNum(l.days)) + ' ngày)</span> ' +
            statusBadge(l.status) +
            (isAdmin() ? '<span class="ml-auto flex gap-2">' +
              '<button type="button" data-cc-act="leave-edit" data-id="' + esc(l.id) + '" class="text-medical-600 hover:underline font-medium">Sửa</button>' +
              '<button type="button" data-cc-act="leave-delete" data-id="' + esc(l.id) + '" class="text-red-600 hover:underline font-medium">Xoá</button>' +
              '</span>' : '') +
            '</div>';
        }).join('') + '</div>'
        : emptyBox('Không có đơn nghỉ nào trong kỳ.');

      if (isAdmin()) {
        html += '<div class="flex flex-wrap gap-2 pt-3 border-t border-slate-200 mt-3">' +
          '<button type="button" data-cc-act="punch-add" data-id="' + esc(employeeId) + '" data-period="' + esc(wanted) +
          '" class="px-3 py-1.5 bg-medical-600 text-white rounded-lg text-xs font-semibold"><i class="fas fa-plus mr-1"></i>Bổ sung lượt chấm</button>' +
          '<button type="button" data-cc-act="punch-bulk-add" data-id="' + esc(employeeId) + '" data-period="' + esc(wanted) +
          '" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg text-xs font-semibold"><i class="fas fa-layer-group mr-1"></i>Chấm hàng loạt</button>' +
          '<button type="button" data-cc-act="leave-add" data-id="' + esc(employeeId) +
          '" class="px-3 py-1.5 bg-amber-600 text-white rounded-lg text-xs font-semibold"><i class="fas fa-calendar-plus mr-1"></i>Ghi nhận nghỉ phép</button>' +
          '<button type="button" data-cc-act="modal-cancel" class="px-3 py-1.5 bg-slate-100 rounded-lg text-xs ml-auto">Đóng</button></div>';
      }
      el('ccModalBody').innerHTML = html;
    }).catch(function (err) {
      el('ccModalBody').innerHTML = emptyBox(err.message || 'Không xem được chi tiết.');
    });
  }

  /** Bổ sung / sửa một lượt chấm công (chỉ Quản trị Admin). */
  function openPunchForm(employeeId, period, defaultDateOverride) {
    var defaultDate = defaultDateOverride || ((period || currentPeriod()) + '-01');
    if (!defaultDateOverride && S.today && periodOfDate(S.today.today) === (period || currentPeriod())) defaultDate = S.today.today;
    var empOptions = (S.employees && S.employees.length ? S.employees : (S.overviewRows || []).map(function (r) {
      return { id: r.employeeId, fullName: r.fullName, code: r.code };
    }));
    var empField = employeeId ? '' : field('Cán bộ', select('employeeId', empOptions.map(function (e) {
      return { value: e.id, label: e.fullName + (e.code ? ' (' + e.code + ')' : '') };
    }), empOptions.length ? empOptions[0].id : ''));
    var html =
      '<p class="text-xs text-slate-500 mb-3">Lượt chấm do Quản trị Admin nhập được ghi nguồn riêng (ADMIN) và lưu vào lịch sử thao tác.</p>' +
      empField +
      field('Ngày làm việc', input('workDate', defaultDate, 'date')) +
      '<div class="grid grid-cols-2 gap-3">' +
      field('Loại', select('punchType', [{ value: 'IN', label: 'Chấm vào' }, { value: 'OUT', label: 'Chấm ra' }], 'IN')) +
      field('Giờ (HH:MM)', input('time', '07:30', 'time')) +
      '</div>' +
      field('Ghi chú', input('note', '', 'text')) +
      field('Lý do điều chỉnh (bắt buộc)', textarea('reason', '', 2),
        'Lượt chấm gốc không bao giờ bị sửa; nếu bật nguyên tắc bốn mắt, thay đổi chờ người khác duyệt.') +
      submitRow('Lưu lượt chấm');
    openModal('Bổ sung lượt chấm công', html, function () {
      var v = modalValues();
      var targetEmpId = employeeId || v.employeeId;
      if (!targetEmpId) return toast('Vui lòng chọn cán bộ.', 'warn');
      if (String(v.reason || '').trim().length < 5) return toast('Nhập lý do điều chỉnh (tối thiểu 5 ký tự).', 'warn');
      api('admin', {
        body: {
          action: 'punch_save', employeeId: targetEmpId, workDate: v.workDate,
          punchType: v.punchType, time: v.time, note: v.note, reason: v.reason
        }
      }).then(function (data) {
        toast(data.message, 'success');
        if (S.view === 'reports') runReport();
        if (S.view === 'manage') loadOverview();
        if (employeeId) openEmployeeDetail(employeeId, period || periodOfDate(v.workDate));
        else closeModal();
      }).catch(fail);
    });
  }

  /** Bổ sung lượt chấm công hàng loạt cho nhiều cán bộ và nhiều ngày cùng lúc (Admin). */
  function openBulkPunchForm(preselectedIds, period) {
    var today = S.today ? S.today.today : todayIso();
    var p = period || currentPeriod();
    var defaultFrom = (periodOfDate(today) === p) ? today : (p + '-01');
    var defaultTo = (periodOfDate(today) === p) ? today : (p + '-' + String(daysInPeriod(p)).padStart(2, '0'));
    if (defaultTo > today) defaultTo = today;
    if (defaultFrom > today) defaultFrom = today;

    var renderBulkModal = function (empList) {
      var chosen = new Set(preselectedIds || []);
      if (!chosen.size) {
        qsa('input[data-cc-bulk-emp]:checked').forEach(function (cb) {
          chosen.add(cb.getAttribute('data-cc-bulk-emp'));
        });
      }
      var listHtml = '<div class="max-h-44 overflow-y-auto border border-slate-200 rounded-xl p-2 space-y-1 bg-slate-50">' +
        empList.map(function (e) {
          var eid = e.id || e.employeeId;
          var checked = chosen.has(eid) ? ' checked' : '';
          return '<label class="flex items-center gap-2 text-xs text-slate-700 px-1 py-0.5 hover:bg-white rounded cursor-pointer">' +
            '<input type="checkbox" data-cc-bulk-modal-emp="' + esc(eid) + '"' + checked + '>' +
            '<span class="font-medium">' + esc(e.fullName) + '</span>' +
            '<span class="text-slate-400">(' + esc(e.code || '') + ')</span></label>';
        }).join('') + '</div>';

      var html =
        '<p class="text-xs text-slate-500 mb-3">Thao tác bổ sung nhiều lượt chấm công cùng lúc cho các cán bộ đã chọn trong khoảng ngày.</p>' +
        '<div class="mb-3">' +
        '<div class="flex items-center justify-between mb-1">' +
        '<label class="text-xs font-semibold text-slate-700">Chọn cán bộ áp dụng</label>' +
        '<span class="flex gap-2 text-[11px]">' +
        '<button type="button" data-cc-act="bulk-modal-all" class="text-medical-600 hover:underline">Chọn tất cả</button>' +
        '<button type="button" data-cc-act="bulk-modal-none" class="text-slate-500 hover:underline">Bỏ chọn</button></span></div>' +
        listHtml + '</div>' +
        '<div class="grid grid-cols-2 gap-3">' +
        field('Từ ngày', input('fromDate', defaultFrom, 'date')) +
        field('Đến ngày', input('toDate', defaultTo, 'date')) + '</div>' +
        '<div class="flex flex-wrap gap-4 mb-3">' +
        checkbox('skipWeekends', 'Bỏ qua Thứ 7, Chủ nhật', true) +
        checkbox('skipHolidays', 'Bỏ qua ngày nghỉ lễ, Tết', true) + '</div>' +
        '<div class="p-3 bg-slate-50 rounded-xl border border-slate-200 mb-3">' +
        '<p class="text-xs font-semibold text-slate-700 mb-2">Các mốc giờ chấm bổ sung mỗi ngày (để trống nếu không chấm mốc đó)</p>' +
        '<div class="grid grid-cols-2 gap-2">' +
        field('Vào sáng (IN)', input('t1', '07:30', 'time')) +
        field('Ra sáng (OUT)', input('t2', '', 'time')) +
        field('Vào chiều (IN)', input('t3', '', 'time')) +
        field('Ra chiều (OUT)', input('t4', '17:00', 'time')) +
        '</div></div>' +
        field('Ghi chú', input('note', '', 'text')) +
        field('Lý do điều chỉnh hàng loạt (bắt buộc)', textarea('reason', '', 2), 'Tối thiểu 5 ký tự.') +
        submitRow('Thực hiện chấm hàng loạt');

      openModal('Bổ sung lượt chấm công hàng loạt', html, function () {
        var v = modalValues();
        var ids = qsa('input[data-cc-bulk-modal-emp]:checked', el('ccModalBody')).map(function (n) {
          return n.getAttribute('data-cc-bulk-modal-emp');
        });
        if (!ids.length) return toast('Vui lòng chọn ít nhất một cán bộ.', 'warn');
        if (String(v.reason || '').trim().length < 5) return toast('Nhập lý do điều chỉnh (tối thiểu 5 ký tự).', 'warn');
        var entries = [];
        if (v.t1) entries.push({ punchType: 'IN', time: v.t1 });
        if (v.t2) entries.push({ punchType: 'OUT', time: v.t2 });
        if (v.t3) entries.push({ punchType: 'IN', time: v.t3 });
        if (v.t4) entries.push({ punchType: 'OUT', time: v.t4 });
        if (!entries.length) return toast('Vui lòng nhập ít nhất một mốc giờ.', 'warn');

        api('admin', {
          body: {
            action: 'punch_bulk_save',
            employeeIds: ids,
            fromDate: v.fromDate,
            toDate: v.toDate,
            skipWeekends: !!v.skipWeekends,
            skipHolidays: !!v.skipHolidays,
            entries: entries,
            note: v.note,
            reason: v.reason
          }
        }).then(function (data) {
          closeModal();
          toast(data.message, 'success', 6000);
          if (S.view === 'manage') { loadOverview(); loadApprovals(); }
          if (S.view === 'reports') runReport();
        }).catch(fail);
      });
    };

    if (S.employees && S.employees.length) {
      renderBulkModal(S.employees.filter(function (e) { return e.status !== 'INACTIVE'; }));
    } else if (S.overviewRows && S.overviewRows.length) {
      renderBulkModal(S.overviewRows);
    } else {
      openModal('Bổ sung lượt chấm công hàng loạt', spinner('Đang tải danh sách cán bộ...'), null);
      api('admin', { query: { view: 'employees' } }).then(function (d) {
        S.employees = d.employees || [];
        renderBulkModal(S.employees.filter(function (e) { return e.status !== 'INACTIVE'; }));
      }).catch(fail);
    }
  }

  /** Điều chỉnh nhật ký trực (nhận ca / kết ca) từ màn hình chi tiết cán bộ (Admin). */
  function openDutyLogForm(assignmentId) {
    var duties = (S.detailData && S.detailData.duties) || [];
    var d = duties.filter(function (x) { return x.assignmentId === assignmentId; })[0] || {};
    var ctx = S.detail || {};
    var html =
      '<p class="text-xs text-slate-600 mb-3">Ca trực: <strong>' + esc(d.shiftName || assignmentId) + '</strong> ngày ' + esc(fmtDateVN(d.dutyDate || '')) + '</p>' +
      '<div class="grid grid-cols-2 gap-3">' +
      field('Giờ nhận ca (HH:MM)', input('checkInTime', d.checkIn || d.startTime || '16:30', 'time')) +
      field('Giờ kết ca (HH:MM)', input('checkOutTime', d.checkOut || d.endTime || '07:30', 'time')) + '</div>' +
      field('Ghi chú', input('note', d.note || '', 'text')) +
      field('Lý do điều chỉnh (bắt buộc)', textarea('reason', '', 2)) +
      submitRow('Lưu nhật ký trực');
    openModal('Điều chỉnh chấm trực', html, function () {
      var v = modalValues();
      if (String(v.reason || '').trim().length < 5) return toast('Nhập lý do điều chỉnh (tối thiểu 5 ký tự).', 'warn');
      api('admin', {
        body: {
          action: 'duty_log_save',
          assignmentId: assignmentId,
          checkInTime: v.checkInTime,
          checkOutTime: v.checkOutTime,
          note: v.note,
          reason: v.reason
        }
      }).then(function (data) {
        toast(data.message, 'success');
        if (S.view === 'reports') runReport();
        if (S.view === 'manage') loadOverview();
        if (ctx.employeeId) openEmployeeDetail(ctx.employeeId, ctx.period);
        else closeModal();
      }).catch(fail);
    });
  }

  function openLeaveAdminForm(employeeId, existingLeave, defaultDateOverride) {
    var types = (S.settings && S.settings.leaveTypes) || [];
    var today = defaultDateOverride || (S.today ? S.today.today : todayIso());
    var l = existingLeave || null;
    var targetEmpId = (l && l.employeeId) || employeeId || '';
    var empOptions = (S.employees && S.employees.length ? S.employees : (S.overviewRows || []).map(function (r) {
      return { id: r.employeeId, fullName: r.fullName, code: r.code };
    }));
    var empField = targetEmpId ? '' : field('Cán bộ', select('employeeId', empOptions.map(function (e) {
      return { value: e.id, label: e.fullName + (e.code ? ' (' + e.code + ')' : '') };
    }), empOptions.length ? empOptions[0].id : ''));
    var html =
      '<p class="text-xs text-slate-500 mb-3">Đơn do Quản trị Admin ghi nhận được duyệt luôn và có thể <strong>sửa hoặc xoá</strong> bất cứ lúc nào khi kỳ chưa khoá. ' +
      '<span class="text-medical-700 font-medium">Chế độ nghỉ thai sản tự động không đánh dấu vào Thứ 7, Chủ nhật.</span></p>' +
      empField +
      field('Loại nghỉ', select('leaveType', types.map(function (t) {
        return { value: t.code, label: t.symbol + ' - ' + t.name + (t.excludeWeekends || t.code === 'MATERNITY' ? ' (trừ T7, CN)' : '') };
      }), l ? l.leaveType : (types.length ? types[0].code : ''))) +
      '<div class="grid grid-cols-2 gap-3">' +
      field('Từ ngày', input('fromDate', l ? l.fromDate : today, 'date')) +
      field('Đến ngày', input('toDate', l ? l.toDate : today, 'date')) + '</div>' +
      field('Thời lượng', select('session', [
        { value: 'FULL', label: 'Cả ngày' },
        { value: 'MORNING', label: 'Nửa ngày - sáng' },
        { value: 'AFTERNOON', label: 'Nửa ngày - chiều' }
      ], l ? (l.session || 'FULL') : 'FULL')) +
      field('Lý do', textarea('reason', l ? (l.reason || '') : '', 2)) +
      submitRow(l ? 'Cập nhật nghỉ phép' : 'Ghi nhận',
        l ? '<button type="button" data-cc-act="leave-delete" data-id="' + esc(l.id) + '" class="px-3 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-semibold">Xoá đơn này</button>' : '');
    openModal(l ? 'Chỉnh sửa nghỉ phép' : 'Ghi nhận nghỉ phép', html, function () {
      var v = modalValues();
      var empId = targetEmpId || v.employeeId;
      if (!empId) return toast('Vui lòng chọn cán bộ.', 'warn');
      var body = {
        action: 'leave_save', employeeId: empId, leaveType: v.leaveType,
        fromDate: v.fromDate, toDate: v.toDate, session: v.session, reason: v.reason
      };
      if (l && l.id) body.id = l.id;
      api('admin', { body: body }).then(function (data) {
        toast(data.message, 'success');
        if (S.view === 'manage') loadOverview();
        if (S.view === 'reports') runReport();
        if (S.detail && S.detail.employeeId === empId) openEmployeeDetail(empId, S.detail.period);
        else closeModal();
      }).catch(fail);
    });
  }

  function deleteLeaveAdmin(leaveId) {
    var ctx = S.detail || {};
    confirmBox('Xoá đơn nghỉ phép này? Bảng công của tháng liên quan sẽ được tính lại ngay lập tức.', function () {
      api('admin', { body: { action: 'leave_delete', id: leaveId } }).then(function (data) {
        toast(data.message, 'success');
        if (S.view === 'manage') loadOverview();
        if (S.view === 'reports') runReport();
        if (ctx.employeeId) openEmployeeDetail(ctx.employeeId, ctx.period);
        else closeModal();
      }).catch(fail);
    }, 'Xoá đơn nghỉ');
  }

  // =========================================================================
  //  QUẢN TRỊ HỆ THỐNG (nhóm người dùng thứ ba)
  // =========================================================================

  // perm: quyền cần có để thấy tab. 'admin' = chỉ Quản trị hệ thống.
  var ADMIN_TABS = [
    { key: 'employees', label: 'Cán bộ', icon: 'fa-users', perm: 'employees.manage' },
    { key: 'departments', label: 'Bộ phận', icon: 'fa-sitemap', perm: 'employees.manage' },
    { key: 'roles', label: 'Vai trò phân hệ', icon: 'fa-user-shield', perm: 'admin' },
    { key: 'accounts', label: 'Tài khoản', icon: 'fa-id-badge', perm: 'accounts.manage' },
    { key: 'worktime', label: 'Thời gian làm việc', icon: 'fa-clock', perm: 'worktime.manage' },
    { key: 'shifts', label: 'Ca trực', icon: 'fa-user-nurse', perm: 'shifts.manage' },
    { key: 'holidays', label: 'Ngày nghỉ, lễ', icon: 'fa-calendar-xmark', perm: 'shifts.manage' },
    { key: 'symbols', label: 'Ký hiệu & loại nghỉ', icon: 'fa-hashtag', perm: 'worktime.manage' },
    { key: 'roster', label: 'Lịch trực tháng', icon: 'fa-calendar-plus', perm: 'roster.manage' },
    { key: 'periods', label: 'Khoá bảng công', icon: 'fa-lock', perm: 'periods.lock' },
    { key: 'audits', label: 'Lịch sử thao tác', icon: 'fa-clock-rotate-left', perm: 'audits.view' }
  ];

  function allowedAdminTabs() {
    if (!isAdmin()) return [];
    return ADMIN_TABS.slice();
  }

  function renderAdmin() {
    var tabs = allowedAdminTabs();
    if (!tabs.some(function (t) { return t.key === S.adminTab; }) && tabs.length) S.adminTab = tabs[0].key;
    el('ccAdminTabs').innerHTML = tabs.map(function (t) {
      return '<button type="button" data-cc-tab="' + t.key + '" class="px-3 py-2 rounded-xl text-xs md:text-sm font-semibold transition ' +
        (S.adminTab === t.key ? 'bg-medical-600 text-white shadow' : 'text-slate-600 hover:bg-slate-100') + '">' +
        '<i class="fas ' + t.icon + ' mr-1"></i>' + esc(t.label) + '</button>';
    }).join('');
    var body = el('ccAdminBody');
    body.innerHTML = spinner();
    var loader = ADMIN_LOADERS[S.adminTab];
    if (loader) loader(body);
  }

  function adminCard(title, actionsHtml, bodyHtml) {
    return '<div class="bg-white rounded-2xl shadow-sm p-4">' +
      '<div class="flex flex-wrap items-center gap-2 mb-3">' +
      '<h2 class="font-bold text-slate-700 text-sm flex-1">' + esc(title) + '</h2>' +
      (actionsHtml || '') + '</div>' + bodyHtml + '</div>';
  }

  function tableWrap(headers, rowsHtml, minWidth) {
    if (!rowsHtml) return emptyBox('Chưa có dữ liệu.');
    return '<div class="overflow-x-auto"><table class="w-full text-sm" style="min-width:' + (minWidth || 640) + 'px">' +
      '<thead><tr class="bg-slate-50 text-slate-500 text-xs uppercase">' +
      headers.map(function (h) { return '<th class="px-2 py-2 ' + (h.align || 'text-left') + '">' + esc(h.label) + '</th>'; }).join('') +
      '</tr></thead><tbody>' + rowsHtml + '</tbody></table></div>';
  }

  function rowActions(editAct, deleteAct, id, extraHtml) {
    return '<td class="px-2 py-2 text-right whitespace-nowrap">' + (extraHtml || '') +
      '<button type="button" data-cc-act="' + editAct + '" data-id="' + esc(id) +
      '" class="px-2 py-1 text-medical-600 hover:underline text-xs">Sửa</button>' +
      (deleteAct ? '<button type="button" data-cc-act="' + deleteAct + '" data-id="' + esc(id) +
        '" class="px-2 py-1 text-red-600 hover:underline text-xs">Xoá</button>' : '') + '</td>';
  }

  // --- Cán bộ ---------------------------------------------------------------

  var DUTY_STATUS_LABEL = { ACTIVE: 'Đang công tác', ON_LEAVE: 'Nghỉ phép', SUSPENDED: 'Tạm nghỉ', NO_DUTY: 'Không tham gia trực' };
  var DUTY_STATUS_CLASS = { ACTIVE: 'bg-emerald-50 text-emerald-700', ON_LEAVE: 'bg-amber-100 text-amber-800', SUSPENDED: 'bg-orange-100 text-orange-800', NO_DUTY: 'bg-slate-200 text-slate-600' };

  /** Danh mục phân trực (điểm trạm, nơi làm việc, nhóm trực...). Lỗi quyền thì trả về rỗng. */
  function loadScopeCatalog(period) {
    return api('admin', { query: { view: 'roster_scope', period: period || currentPeriod() } }).then(function (data) {
      S.scope = data;
      return data;
    }, function () {
      S.scope = S.scope || null;
      return S.scope || {};
    });
  }

  function stationLabel(code) {
    var st = ((S.scope && S.scope.stations) || []).filter(function (x) { return x.stationCode === code; })[0];
    if (st) return st.stationName;
    var f = ((S.rosterData && S.rosterData.filters && S.rosterData.filters.stations) || []).filter(function (x) { return x.code === code; })[0];
    return f ? f.name : (code || '');
  }

  function workplaceLabel(id) {
    var w = ((S.scope && S.scope.workplaces) || []).filter(function (x) { return x.id === id; })[0];
    return w ? w.name : '';
  }

  function loadAdminEmployees(host) {
    Promise.all([
      api('admin', { query: { view: 'employees' } }),
      api('admin', { query: { view: 'departments' } }),
      loadScopeCatalog()
    ]).then(function (res) {
      S.employees = res[0].employees || [];
      S.departments = res[1].departments || [];
      var rows = S.employees.map(function (e) {
        return '<tr class="border-t border-slate-100' + (e.status === 'INACTIVE' ? ' opacity-60' : '') + '">' +
          '<td class="px-2 py-2 text-xs text-slate-500">' + esc(e.code) + '</td>' +
          '<td class="px-2 py-2 font-medium text-slate-800">' + esc(e.fullName) +
          (e.status === 'INACTIVE' ? ' ' + badge('Ngừng', 'bg-slate-200 text-slate-600') : '') + '</td>' +
          '<td class="px-2 py-2 text-xs">' + esc(e.position) + '</td>' +
          '<td class="px-2 py-2 text-xs">' + esc(e.departmentName) + '</td>' +
          '<td class="px-2 py-2 text-xs">' + (e.stationCode ? esc(stationLabel(e.stationCode)) : '<span class="text-amber-700 italic">chưa gắn</span>') +
          (e.workplaceId ? '<div class="text-[11px] text-slate-500">' + esc(workplaceLabel(e.workplaceId)) + '</div>' : '') + '</td>' +
          '<td class="px-2 py-2 text-xs">' + badge(DUTY_STATUS_LABEL[e.dutyStatus] || e.dutyStatus, DUTY_STATUS_CLASS[e.dutyStatus] || 'bg-slate-100') + '</td>' +
          '<td class="px-2 py-2 text-xs">' + esc(ROLE_LABEL[e.attendanceRole] || e.attendanceRole) + '</td>' +
          '<td class="px-2 py-2 text-xs">' + (e.hasAccount
            ? esc(e.username) + (e.accountAccess === 'true' ? '' : ' ' + badge('Chưa cấp quyền', 'bg-amber-100 text-amber-800'))
            : '<span class="text-slate-400 italic">chưa có</span>') + '</td>' +
          rowActions('emp-edit', 'emp-delete', e.id,
            e.hasAccount
              ? '<button type="button" data-cc-act="emp-unlink" data-id="' + esc(e.id) + '" class="px-2 py-1 text-slate-500 hover:underline text-xs">Bỏ gán</button>'
              : '<button type="button" data-cc-act="emp-account" data-id="' + esc(e.id) + '" class="px-2 py-1 text-indigo-600 hover:underline text-xs">Tạo tài khoản</button>') +
          '</tr>';
      }).join('');
      host.innerHTML = adminCard('Danh sách cán bộ (' + S.employees.length + ')',
        '<button type="button" data-cc-act="emp-new" class="px-3 py-2 bg-medical-600 hover:bg-medical-700 text-white rounded-lg text-xs font-semibold">' +
        '<i class="fas fa-plus mr-1"></i>Thêm cán bộ</button>',
        tableWrap([
          { label: 'Mã' }, { label: 'Họ và tên' }, { label: 'Chức vụ' }, { label: 'Khoa/phòng' },
          { label: 'Điểm trạm / nơi làm việc' }, { label: 'Tham gia trực' },
          { label: 'Vai trò' }, { label: 'Tài khoản' }, { label: '', align: 'text-right' }
        ], rows, 1080) +
        '<p class="text-[11px] text-slate-400 mt-3">Cán bộ đã có dữ liệu chấm công sẽ được chuyển sang trạng thái Ngừng thay vì xoá hẳn, để bảng công của các tháng trước không bị mất người.</p>');
    }).catch(function (err) {
      host.innerHTML = emptyBox(err.message || 'Không tải được danh sách cán bộ.');
      fail(err);
    });
  }

  function openEmployeeForm(id) {
    var e = S.employees.filter(function (x) { return x.id === id; })[0] || {};
    var deptOptions = [{ value: '', label: '-- Không thuộc bộ phận nào --' }].concat(
      S.departments.map(function (d) { return { value: d.id, label: d.name }; })
    );
    var html =
      '<div class="grid md:grid-cols-2 gap-3">' +
      field('Mã cán bộ', input('code', e.code || '', 'text', 'required'), 'Ví dụ: CB01. Không trùng nhau.') +
      field('Họ và tên', input('fullName', e.fullName || '', 'text', 'required')) +
      field('Chức vụ', input('position', e.position || '')) +
      field('Bộ phận', select('departmentId', deptOptions, e.departmentId || '')) +
      field('Vai trò trong phân hệ', select('attendanceRole', roleOptions(e.attendanceRole || 'STAFF'),
        e.attendanceRole || 'STAFF', S.role === 'ADMIN' ? '' : 'disabled'),
        S.role === 'ADMIN' ? 'Tạo thêm vai trò ở thẻ "Vai trò phân hệ".' : 'Chỉ Quản trị hệ thống được phân vai trò.') +
      field('Ngày bắt đầu làm việc', input('startDate', e.startDate || '', 'date'), 'Người vào làm sau kỳ báo cáo sẽ không xuất hiện trên bảng công kỳ đó.') +
      field('Số điện thoại', input('phone', e.phone || '')) +
      field('Thư điện tử', input('email', e.email || '', 'email')) +
      field('Thứ tự hiển thị', input('displayOrder', e.displayOrder || 0, 'number')) +
      field('Trạng thái hồ sơ', select('status', [
        { value: 'ACTIVE', label: 'Đang làm việc' }, { value: 'INACTIVE', label: 'Ngừng làm việc' }
      ], e.status || 'ACTIVE')) +
      '</div>' +
      employeeDutyFields(e) +
      field('Ghi chú', textarea('note', e.note || '', 2)) +
      submitRow(id ? 'Lưu thay đổi' : 'Thêm cán bộ');

    openModal(id ? 'Sửa hồ sơ cán bộ' : 'Thêm cán bộ', html, function () {
      var v = readEmployeeDutyFields(modalValues(), id);
      v.action = 'employee_save';
      if (id) v.id = id;
      api('admin', { body: v }).then(function (data) {
        closeModal();
        toast(data.message, 'success');
        renderAdmin();
      }).catch(fail);
    });
  }

  /** Ô chọn nơi làm việc, chỉ hiện nơi làm việc thuộc điểm trạm đang chọn. */
  function workplaceSelect(name, stationCode, value, emptyLabel) {
    var list = ((S.scope && S.scope.workplaces) || []).filter(function (w) { return w.status === 'ACTIVE' || w.id === value; });
    return '<select name="' + esc(name) + '" data-cc-wpfor="' + esc(stationCode || '') + '" class="' + INPUT_CLASS + '">' +
      '<option value="">' + esc(emptyLabel || '-- Không chọn --') + '</option>' +
      list.map(function (w) {
        return '<option value="' + esc(w.id) + '" data-station="' + esc(w.stationCode) + '"' +
          (w.id === value ? ' selected' : '') + (stationCode && w.stationCode !== stationCode ? ' hidden disabled' : '') + '>' +
          esc(w.name + ' (' + w.code + ')') + '</option>';
      }).join('') + '</select>';
  }

  function stationOptions(emptyLabel) {
    return [{ value: '', label: emptyLabel || '-- Chưa gắn điểm trạm --' }].concat(
      ((S.scope && S.scope.stations) || []).map(function (st) {
        return { value: st.stationCode, label: st.stationName + ' (' + st.stationCode + ')' + (st.status === 'DISABLED' ? ' - ngừng' : '') };
      })
    );
  }

  /** Khi đổi điểm trạm trong hộp thoại: lọc lại danh sách nơi làm việc theo trạm. */
  function syncWorkplaceOptions(stationSelect) {
    var body = el('ccModalBody');
    var target = qs('select[name="' + stationSelect.getAttribute('data-cc-stationfor') + '"]', body);
    if (!target) return;
    var code = stationSelect.value;
    qsa('option[data-station]', target).forEach(function (opt) {
      var hide = code && opt.getAttribute('data-station') !== code;
      opt.hidden = !!hide;
      opt.disabled = !!hide;
      if (hide && opt.selected) target.value = '';
    });
  }

  function checkList(attr, items, chosen, emptyText) {
    if (!items.length) return '<p class="text-xs text-slate-400 italic">' + esc(emptyText || 'Chưa có dữ liệu.') + '</p>';
    return '<div class="max-h-40 overflow-y-auto border border-slate-200 rounded-lg p-2 grid md:grid-cols-2 gap-x-3">' +
      items.map(function (it) {
        return '<label class="flex items-center gap-2 text-sm mb-1"><input type="checkbox" ' + attr + '="' + esc(it.value) +
          '" class="w-4 h-4"' + (chosen.indexOf(it.value) >= 0 ? ' checked' : '') + '><span>' + esc(it.label) + '</span></label>';
      }).join('') + '</div>';
  }

  function checkedValues(attr) {
    return qsa('[' + attr + ']', el('ccModalBody')).filter(function (n) { return n.checked; })
      .map(function (n) { return n.getAttribute(attr); });
  }

  /** Nhóm trường phân trực trong hồ sơ cán bộ: điểm trạm, nơi làm việc, trạng thái, ca, nhóm, quy tắc riêng. */
  function employeeDutyFields(e) {
    var sc = S.scope || {};
    var shifts = (sc.shifts || S.shifts || []).filter(function (x) { return x.status === 'ACTIVE'; });
    var groups = (sc.groups || []).filter(function (g) { return g.status === 'ACTIVE'; });
    var myGroups = groups.filter(function (g) { return (g.memberIds || []).indexOf(e.id) >= 0; }).map(function (g) { return g.id; });
    var rule = e.dutyRule || {};
    var excluded = (rule.excludedWeekdays || []).map(String);
    var allowed = e.allowedShiftIds || [];
    return '<div class="mt-2 mb-3 p-3 rounded-xl border border-medical-100 bg-medical-50/40">' +
      '<p class="text-xs font-bold text-medical-800 mb-2"><i class="fas fa-location-dot mr-1"></i>Phạm vi công tác & phân trực</p>' +
      (sc.stations ? '' : '<p class="text-xs text-amber-700 mb-2">Không tải được danh mục điểm trạm - các trường phạm vi giữ nguyên.</p>') +
      '<div class="grid md:grid-cols-2 gap-x-3">' +
      field('Điểm trạm làm việc', select('stationCode', stationOptions(), e.stationCode || '', 'data-cc-stationfor="workplaceId"'),
        'Lấy từ danh mục điểm trạm (CMS Quản trị → Điểm trạm).') +
      field('Nơi làm việc cụ thể', workplaceSelect('workplaceId', e.stationCode || '', e.workplaceId || '', '-- Chưa chọn nơi làm việc --'),
        'Danh mục ở Lịch trực tháng → Thiết lập quy tắc.') +
      field('Ngày hiệu lực của thay đổi công tác', input('effectiveFrom', todayIso(), 'date'),
        'Chỉ dùng khi đổi điểm trạm / khoa phòng / nơi làm việc. Lịch đã phân trước đó không bị sửa.') +
      field('Lý do / số quyết định', input('changeReason', '')) +
      field('Trạng thái làm việc', select('dutyStatus', Object.keys(DUTY_STATUS_LABEL).map(function (k) {
        return { value: k, label: DUTY_STATUS_LABEL[k] };
      }), e.dutyStatus || 'ACTIVE'), 'Chỉ "Đang công tác" mới được phân trực.') +
      '</div>' +
      '<p class="text-xs font-semibold text-slate-600 mb-1">Loại ca được phép đảm nhiệm <span class="font-normal text-slate-400">(không chọn = mọi ca)</span></p>' +
      checkList('data-cc-eshift', shifts.map(function (x) { return { value: x.id, label: x.name }; }), allowed, 'Chưa có ca trực.') +
      '<p class="text-xs font-semibold text-slate-600 mb-1 mt-3">Nhóm trực được tham gia</p>' +
      checkList('data-cc-egroup', groups.map(function (g) { return { value: g.id, label: g.name + ' - ' + g.stationName }; }), myGroups,
        'Chưa có nhóm trực nào (tạo ở Thiết lập quy tắc).') +
      '<p class="text-xs font-semibold text-slate-600 mb-1 mt-3">Quy tắc phân trực riêng <span class="font-normal text-slate-400">(0 = theo quy tắc chung)</span></p>' +
      '<div class="grid md:grid-cols-2 gap-x-3">' +
      field('Tối đa suất / tháng', input('prMaxPerMonth', num(rule.maxPerMonth, 0), 'number', 'min="0" max="31"')) +
      field('Tối đa suất cuối tuần, lễ / tháng', input('prMaxSpecial', num(rule.maxWeekendHolidayPerMonth, 0), 'number', 'min="0" max="31"')) +
      '</div>' +
      '<p class="text-[11px] text-slate-500 mb-1">Không phân trực vào các thứ:</p>' +
      '<div class="flex flex-wrap gap-3 mb-1">' + WEEKDAY_SHORT.map(function (d, i) {
        return '<label class="flex items-center gap-1 text-sm"><input type="checkbox" data-cc-ewd="' + i + '" class="w-4 h-4"' +
          (excluded.indexOf(String(i)) >= 0 ? ' checked' : '') + '>' + esc(d) + '</label>';
      }).join('') + '</div>' +
      '</div>';
  }

  function readEmployeeDutyFields(v, id) {
    var body = el('ccModalBody');
    var shiftBoxes = qsa('[data-cc-eshift]', body);
    var allowed = checkedValues('data-cc-eshift');
    v.allowedShiftIds = allowed.length === shiftBoxes.length ? [] : allowed;
    if (S.scope && S.scope.groups) v.dutyGroupIds = checkedValues('data-cc-egroup');
    v.dutyRule = {
      maxPerMonth: num(v.prMaxPerMonth, 0),
      maxWeekendHolidayPerMonth: num(v.prMaxSpecial, 0),
      excludedWeekdays: checkedValues('data-cc-ewd').map(Number)
    };
    delete v.prMaxPerMonth;
    delete v.prMaxSpecial;
    if (!S.scope || !S.scope.stations) {
      // Không có danh mục thì không gửi phạm vi, để máy chủ không hiểu nhầm là gỡ điểm trạm.
      var e = S.employees.filter(function (x) { return x.id === id; })[0] || {};
      v.stationCode = e.stationCode || '';
      v.workplaceId = e.workplaceId || '';
    }
    return v;
  }

  function openCreateAccountForm(employeeId) {
    var e = S.employees.filter(function (x) { return x.id === employeeId; })[0] || {};
    var suggestion = String(e.code || '').toLowerCase();
    var html =
      '<p class="text-sm text-slate-600 mb-3">Tạo tài khoản đăng nhập cho <strong>' + esc(e.fullName) + '</strong>. ' +
      'Tài khoản được cấp quyền vào phân hệ Chấm công và bắt buộc đổi mật khẩu ở lần đăng nhập đầu.</p>' +
      field('Tên đăng nhập', input('username', suggestion, 'text', 'required'), 'Ít nhất 4 ký tự, không dấu cách.') +
      field('Mật khẩu tạm', input('password', '', 'text'), 'Để trống thì hệ thống tự sinh mật khẩu tạm và hiện ra sau khi tạo.') +
      submitRow('Tạo tài khoản');
    openModal('Tạo tài khoản đăng nhập', html, function () {
      var v = modalValues();
      api('admin', {
        body: { action: 'account_create', employeeId: employeeId, username: v.username, password: v.password }
      }).then(function (data) {
        closeModal();
        showTemporaryPassword(data.message, data.temporaryPassword, v.username);
        renderAdmin();
      }).catch(fail);
    });
  }

  function showTemporaryPassword(message, password, username) {
    if (!password) { toast(message, 'success'); return; }
    openModal('Mật khẩu tạm', '<p class="text-sm text-slate-700 mb-3">' + esc(message) + '</p>' +
      '<div class="bg-slate-900 text-white rounded-xl p-4 text-center">' +
      (username ? '<p class="text-xs text-slate-300">Tên đăng nhập</p><p class="font-bold mb-2">' + esc(username) + '</p>' : '') +
      '<p class="text-xs text-slate-300">Mật khẩu tạm</p>' +
      '<p class="text-2xl font-black tracking-wider">' + esc(password) + '</p></div>' +
      '<p class="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-3">' +
      'Ghi lại và chuyển trực tiếp cho cán bộ. Mật khẩu này chỉ hiện một lần và phải đổi ở lần đăng nhập đầu tiên.</p>' +
      '<div class="pt-3 mt-3 border-t border-slate-200"><button type="button" data-cc-act="modal-cancel" ' +
      'class="px-4 py-2 bg-slate-100 hover:bg-slate-200 rounded-lg text-sm">Đã ghi lại, đóng</button></div>', null);
  }

  // --- Bộ phận --------------------------------------------------------------

  function loadAdminDepartments(host) {
    Promise.all([
      api('admin', { query: { view: 'departments' } }),
      api('admin', { query: { view: 'employees' } })
    ]).then(function (res) {
      S.departments = res[0].departments || [];
      S.employees = res[1].employees || [];
      var rows = S.departments.map(function (d) {
        return '<tr class="border-t border-slate-100">' +
          '<td class="px-2 py-2 text-xs text-slate-500">' + esc(d.code) + '</td>' +
          '<td class="px-2 py-2 font-medium text-slate-800">' + esc(d.name) + '</td>' +
          '<td class="px-2 py-2 text-xs">' + esc(d.headName || '—') + '</td>' +
          '<td class="px-2 py-2 text-center">' + d.employeeCount + '</td>' +
          '<td class="px-2 py-2 text-xs">' + esc(d.status === 'ACTIVE' ? 'Đang dùng' : 'Ngừng') + '</td>' +
          rowActions('dept-edit', 'dept-delete', d.id) + '</tr>';
      }).join('');
      host.innerHTML = adminCard('Danh mục bộ phận (' + S.departments.length + ')',
        '<button type="button" data-cc-act="dept-new" class="px-3 py-2 bg-medical-600 hover:bg-medical-700 text-white rounded-lg text-xs font-semibold">' +
        '<i class="fas fa-plus mr-1"></i>Thêm bộ phận</button>',
        tableWrap([
          { label: 'Mã' }, { label: 'Tên bộ phận' }, { label: 'Người phụ trách' },
          { label: 'Số cán bộ', align: 'text-center' }, { label: 'Trạng thái' }, { label: '', align: 'text-right' }
        ], rows));
    }).catch(function (err) {
      host.innerHTML = emptyBox(err.message || 'Không tải được danh mục bộ phận.');
      fail(err);
    });
  }

  function openDepartmentForm(id) {
    var d = S.departments.filter(function (x) { return x.id === id; })[0] || {};
    var headOptions = [{ value: '', label: '-- Chưa chỉ định --' }].concat(
      S.employees.map(function (e) { return { value: e.id, label: e.fullName + ' (' + e.code + ')' }; })
    );
    var html =
      field('Mã bộ phận', input('code', d.code || '', 'text', 'required'), 'Ví dụ: KCB, DUOC, YHCT.') +
      field('Tên bộ phận', input('name', d.name || '', 'text', 'required')) +
      field('Người phụ trách', select('headEmployeeId', headOptions, d.headEmployeeId || ''),
        'Người phụ trách thấy được số liệu chấm công của bộ phận và duyệt yêu cầu trong bộ phận đó.') +
      field('Thứ tự hiển thị', input('displayOrder', d.displayOrder || 0, 'number')) +
      field('Trạng thái', select('status', [
        { value: 'ACTIVE', label: 'Đang dùng' }, { value: 'INACTIVE', label: 'Ngừng dùng' }
      ], d.status || 'ACTIVE')) +
      field('Ghi chú', textarea('note', d.note || '', 2)) +
      submitRow(id ? 'Lưu thay đổi' : 'Thêm bộ phận');
    openModal(id ? 'Sửa bộ phận' : 'Thêm bộ phận', html, function () {
      var v = modalValues();
      v.action = 'department_save';
      if (id) v.id = id;
      api('admin', { body: v }).then(function (data) {
        closeModal();
        toast(data.message, 'success');
        renderAdmin();
      }).catch(fail);
    });
  }

  // --- Vai trò phân hệ -----------------------------------------------------

  /** Danh sách chọn vai trò: vai trò đang dùng, cộng vai trò hiện tại dù đã ngừng. */
  function roleOptions(current) {
    var list = (S.roles || []).filter(function (r) { return r.status === 'ACTIVE' || r.code === current; });
    if (!list.length) list = [{ code: 'STAFF', name: ROLE_LABEL.STAFF }, { code: 'MANAGER', name: ROLE_LABEL.MANAGER }, { code: 'ADMIN', name: ROLE_LABEL.ADMIN }];
    return list.map(function (r) {
      return { value: r.code, label: r.name + (r.system === false ? ' (tuỳ chỉnh)' : '') + (r.status === 'INACTIVE' ? ' - ngừng dùng' : '') };
    });
  }

  function loadAdminRoles(host) {
    api('admin', { query: { view: 'roles' } }).then(function (data) {
      S.roleCatalog = data.roles || [];
      S.permissionCatalog = data.permissions || [];
      applyRoles(S.roleCatalog.map(function (r) { return { code: r.code, name: r.name, system: r.system, status: r.status }; }));
      var labelOf = {};
      S.permissionCatalog.forEach(function (p) { labelOf[p.code] = p.label; });
      var rows = S.roleCatalog.map(function (r) {
        var perms = r.code === 'ADMIN'
          ? '<span class="text-xs text-slate-600">Toàn quyền, kể cả phân vai trò</span>'
          : r.permissions.length
            ? '<div class="flex flex-wrap gap-1">' + r.permissions.map(function (c) {
              return '<span title="' + esc(labelOf[c] || c) + '" class="px-1.5 py-0.5 rounded bg-medical-50 text-medical-800 text-[10px]">' + esc(c) + '</span>';
            }).join('') + '</div>'
            : '<span class="text-xs text-slate-400 italic">Chỉ chức năng cá nhân</span>';
        return '<tr class="border-t border-slate-100 align-top' + (r.status === 'INACTIVE' ? ' opacity-60' : '') + '">' +
          '<td class="px-2 py-2 text-xs text-slate-500 font-mono">' + esc(r.code) + '</td>' +
          '<td class="px-2 py-2"><span class="font-medium text-slate-800">' + esc(r.name) + '</span> ' +
          (r.system ? badge('Hệ thống', 'bg-slate-100 text-slate-600') : badge('Tuỳ chỉnh', 'bg-indigo-100 text-indigo-800')) +
          (r.status === 'INACTIVE' ? ' ' + badge('Ngừng dùng', 'bg-slate-200 text-slate-600') : '') +
          (r.description ? '<span class="block text-[11px] text-slate-500 mt-0.5">' + esc(r.description) + '</span>' : '') + '</td>' +
          '<td class="px-2 py-2 text-xs">' + esc(SCOPE_LABEL[r.scope] || r.scope) + '</td>' +
          '<td class="px-2 py-2">' + perms + '</td>' +
          '<td class="px-2 py-2 text-center">' + r.employeeCount + '</td>' +
          (r.system
            ? '<td class="px-2 py-2 text-right text-[11px] text-slate-400 whitespace-nowrap">Cố định</td>'
            : rowActions('role-edit', 'role-delete', r.id)) +
          '</tr>';
      }).join('');
      host.innerHTML = adminCard('Vai trò trong phân hệ (' + S.roleCatalog.length + ')',
        '<button type="button" data-cc-act="role-new" class="px-3 py-2 bg-medical-600 hover:bg-medical-700 text-white rounded-lg text-xs font-semibold">' +
        '<i class="fas fa-plus mr-1"></i>Thêm vai trò</button>',
        tableWrap([
          { label: 'Mã' }, { label: 'Tên vai trò' }, { label: 'Phạm vi dữ liệu' }, { label: 'Quyền chức năng' },
          { label: 'Số cán bộ', align: 'text-center' }, { label: '', align: 'text-right' }
        ], rows, 900) +
        '<p class="text-[11px] text-slate-400 mt-3">Ba vai trò hệ thống cố định. Vai trò tuỳ chỉnh là một tập quyền chức năng cộng với phạm vi dữ liệu; ' +
        'gán vai trò cho cán bộ ở thẻ "Cán bộ". Thay đổi quyền có hiệu lực ngay ở thao tác kế tiếp của người mang vai trò. ' +
        'Chỉ Quản trị hệ thống được tạo, sửa vai trò và phân vai trò.</p>');
    }).catch(function (err) {
      host.innerHTML = emptyBox(err.message || 'Không tải được danh mục vai trò.');
      fail(err);
    });
  }

  function openRoleForm(id) {
    var r = (S.roleCatalog || []).filter(function (x) { return x.id === id; })[0] || { scope: 'DEPARTMENT', permissions: [], status: 'ACTIVE' };
    var groups = {};
    var order = [];
    (S.permissionCatalog || []).forEach(function (p) {
      if (!groups[p.group]) { groups[p.group] = []; order.push(p.group); }
      groups[p.group].push(p);
    });
    var permHtml = order.map(function (g) {
      return '<div class="mb-2"><p class="text-[11px] font-bold uppercase text-slate-500 mb-1">' + esc(g) + '</p>' +
        groups[g].map(function (p) {
          return '<label class="flex items-start gap-2 mb-1 text-sm text-slate-700">' +
            '<input type="checkbox" data-cc-perm="' + esc(p.code) + '" class="w-4 h-4 mt-0.5 rounded border-slate-300 text-medical-600"' +
            (r.permissions.indexOf(p.code) !== -1 ? ' checked' : '') + '><span>' + esc(p.label) + '</span></label>';
        }).join('') + '</div>';
    }).join('');
    var html =
      '<div class="grid md:grid-cols-2 gap-3">' +
      field('Mã vai trò', id
        ? input('code', r.code, 'text', 'disabled')
        : input('code', '', 'text', 'required placeholder="VD: THU_KY"'), id ? 'Mã không đổi được sau khi tạo.' : 'Chữ in hoa không dấu, số, gạch dưới. Không trùng STAFF, MANAGER, ADMIN.') +
      field('Tên vai trò', input('name', r.name || '', 'text', 'required placeholder="VD: Thư ký bảng công"')) +
      field('Phạm vi dữ liệu', select('scope', [
        { value: 'SELF', label: SCOPE_LABEL.SELF },
        { value: 'DEPARTMENT', label: SCOPE_LABEL.DEPARTMENT },
        { value: 'ALL', label: SCOPE_LABEL.ALL }
      ], r.scope), 'Quyết định cán bộ nào người mang vai trò được xem trong điều hành và báo cáo.') +
      field('Trạng thái', select('status', [
        { value: 'ACTIVE', label: 'Đang dùng' }, { value: 'INACTIVE', label: 'Ngừng dùng' }
      ], r.status), 'Vai trò ngừng dùng: người mang nó chỉ còn quyền cán bộ thường.') +
      field('Thứ tự hiển thị', input('displayOrder', r.displayOrder || 0, 'number')) +
      '</div>' +
      field('Mô tả', textarea('description', r.description || '', 2)) +
      '<div class="mb-3"><p class="block text-xs font-semibold text-slate-600 mb-2">Quyền chức năng</p>' +
      '<div class="p-3 rounded-xl border border-slate-200 bg-slate-50 max-h-72 overflow-y-auto">' + permHtml + '</div></div>' +
      submitRow(id ? 'Lưu thay đổi' : 'Tạo vai trò');
    openModal(id ? 'Sửa vai trò' : 'Thêm vai trò', html, function () {
      var v = modalValues();
      v.permissions = qsa('[data-cc-perm]', el('ccModalBody'))
        .filter(function (box) { return box.checked; })
        .map(function (box) { return box.getAttribute('data-cc-perm'); });
      v.action = 'role_save';
      if (id) { v.id = id; delete v.code; }
      api('admin', { body: v }).then(function (data) {
        closeModal();
        toast(data.message, 'success');
        renderAdmin();
      }).catch(fail);
    });
  }

  // --- Tài khoản ------------------------------------------------------------

  function loadAdminAccounts(host) {
    Promise.all([
      api('admin', { query: { view: 'accounts' } }),
      api('admin', { query: { view: 'employees' } })
    ]).then(function (res) {
      var accounts = res[0].accounts || [];
      S.employees = res[1].employees || [];
      var rows = accounts.map(function (a) {
        return '<tr class="border-t border-slate-100">' +
          '<td class="px-2 py-2 font-medium text-slate-800">' + esc(a.username) +
          (a.mustChangePassword ? ' ' + badge('Phải đổi mật khẩu', 'bg-amber-100 text-amber-800') : '') + '</td>' +
          '<td class="px-2 py-2 text-xs">' + esc(a.name) + '</td>' +
          '<td class="px-2 py-2 text-xs">' + esc(a.role) + '</td>' +
          '<td class="px-2 py-2 text-center">' + (a.attendanceAccess
            ? badge('Có quyền', 'bg-emerald-100 text-emerald-800') : badge('Chưa cấp', 'bg-slate-100 text-slate-600')) + '</td>' +
          '<td class="px-2 py-2 text-xs">' + esc(a.linkedEmployeeName || '—') + '</td>' +
          '<td class="px-2 py-2 text-right whitespace-nowrap">' +
          '<button type="button" data-cc-act="acc-grant" data-id="' + esc(a.id) + '" data-granted="' + (a.attendanceAccess ? '0' : '1') +
          '" class="px-2 py-1 text-xs ' + (a.attendanceAccess ? 'text-amber-700' : 'text-emerald-700') + ' hover:underline">' +
          (a.attendanceAccess ? 'Thu quyền' : 'Cấp quyền') + '</button>' +
          (a.linkedEmployeeId ? '' : '<button type="button" data-cc-act="acc-link" data-id="' + esc(a.id) +
            '" class="px-2 py-1 text-xs text-medical-600 hover:underline">Gán hồ sơ</button>') +
          '<button type="button" data-cc-act="acc-reset" data-id="' + esc(a.id) +
          '" class="px-2 py-1 text-xs text-red-600 hover:underline">Đặt lại mật khẩu</button></td></tr>';
      }).join('');
      host.innerHTML = adminCard('Tài khoản hệ thống (' + accounts.length + ')', '',
        tableWrap([
          { label: 'Tên đăng nhập' }, { label: 'Họ tên' }, { label: 'Vai trò CMS' },
          { label: 'Quyền chấm công', align: 'text-center' }, { label: 'Hồ sơ cán bộ' }, { label: '', align: 'text-right' }
        ], rows, 820) +
        '<p class="text-[11px] text-slate-400 mt-3">Quyền vào phân hệ được đọc lại từ cơ sở dữ liệu ở mỗi lượt gọi, nên thu quyền là người dùng mất quyền ngay ở thao tác kế tiếp, không cần chờ hết phiên.</p>');
    }).catch(function (err) {
      host.innerHTML = emptyBox(err.message || 'Không tải được danh sách tài khoản.');
      fail(err);
    });
  }

  function openLinkAccountForm(userId) {
    var free = S.employees.filter(function (e) { return !e.hasAccount; });
    if (!free.length) return toast('Mọi hồ sơ cán bộ đều đã có tài khoản.', 'info');
    openModal('Gán tài khoản cho hồ sơ cán bộ',
      field('Chọn hồ sơ cán bộ', select('employeeId', free.map(function (e) {
        return { value: e.id, label: e.fullName + ' (' + e.code + ')' };
      }), free[0].id)) + submitRow('Gán hồ sơ'),
      function () {
        var v = modalValues();
        api('admin', { body: { action: 'account_link', userId: userId, employeeId: v.employeeId } })
          .then(function (data) {
            closeModal();
            toast(data.message, 'success');
            renderAdmin();
          }).catch(fail);
      });
  }

  // --- Thời gian làm việc (mục III) ----------------------------------------

  function loadAdminWorkTime(host) {
    api('admin', { query: { view: 'settings' } }).then(function (data) {
      S.settings = data.settings;
      var wh = data.settings.workHours;
      var dayBoxes = [1, 2, 3, 4, 5, 6, 0].map(function (d) {
        return '<label class="flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 text-sm">' +
          '<input type="checkbox" data-cc-day="' + d + '" class="w-4 h-4 rounded border-slate-300"' +
          ((wh.workDays || []).indexOf(d) !== -1 ? ' checked' : '') + '><span>' + esc(WEEKDAY_NAMES[d]) + '</span></label>';
      }).join('');

      host.innerHTML = adminCard('Thời gian làm việc hành chính', '',
        '<p class="text-xs text-slate-500 mb-4">Giờ hành chính KHÔNG cố định trong mã nguồn. Mọi con số dưới đây do đơn vị tự đặt và có hiệu lực ngay cho các lượt chấm công sau khi lưu.</p>' +
        '<div class="grid md:grid-cols-2 gap-x-6">' +
        '<div><h3 class="font-bold text-sm text-slate-700 mb-2">Buổi sáng</h3>' +
        checkbox('morningEnabled', 'Có làm buổi sáng', wh.morning.enabled !== false) +
        '<div class="grid grid-cols-2 gap-3">' +
        field('Giờ bắt đầu', input('morningStart', wh.morning.start, 'time')) +
        field('Giờ kết thúc', input('morningEnd', wh.morning.end, 'time')) + '</div></div>' +
        '<div><h3 class="font-bold text-sm text-slate-700 mb-2">Buổi chiều</h3>' +
        checkbox('afternoonEnabled', 'Có làm buổi chiều', wh.afternoon.enabled !== false) +
        '<div class="grid grid-cols-2 gap-3">' +
        field('Giờ bắt đầu', input('afternoonStart', wh.afternoon.start, 'time')) +
        field('Giờ kết thúc', input('afternoonEnd', wh.afternoon.end, 'time')) + '</div></div>' +
        '</div>' +
        '<h3 class="font-bold text-sm text-slate-700 mb-2 mt-2">Ngày làm việc trong tuần</h3>' +
        '<div class="grid grid-cols-2 md:grid-cols-4 gap-2 mb-4">' + dayBoxes + '</div>' +
        '<div class="grid md:grid-cols-4 gap-3">' +
        field('Cho phép đến muộn (phút)', input('lateGraceMin', wh.lateGraceMin, 'number', 'min="0"')) +
        field('Cho phép về sớm (phút)', input('earlyGraceMin', wh.earlyGraceMin, 'number', 'min="0"')) +
        field('Chấm vào sớm nhất trước (phút)', input('earliestPunchMin', wh.earliestPunchMin, 'number', 'min="0"')) +
        field('Chấm ra muộn nhất sau (phút)', input('latestPunchMin', wh.latestPunchMin, 'number', 'min="0"')) +
        '</div>' +
        field('Giá trị một nửa ngày công', input('halfDayValue', wh.halfDayValue, 'number', 'step="0.1" min="0" max="1"')) +
        '<div class="mt-2">' +
        checkbox('allowPunchOnNonWorkday', 'Cho phép chấm công vào ngày không phải ngày làm việc (T7, CN, lễ)', wh.allowPunchOnNonWorkday) +
        checkbox('requireDutyAssignment', 'Bắt buộc phân lịch trước (tắt = người trực tự chấm trực)', wh.requireDutyAssignment) +
        checkbox('allowAdjustRequest', 'Cho phép cán bộ gửi yêu cầu điều chỉnh chấm công', wh.allowAdjustRequest) +
        checkbox('allowSwapRequest', 'Cho phép cán bộ gửi yêu cầu đổi ca trực', wh.allowSwapRequest) +
        '</div>' +
        '<div class="flex flex-wrap gap-2 pt-3 border-t border-slate-200 mt-3">' +
        '<button type="button" data-cc-act="worktime-save" class="px-4 py-2 bg-medical-600 hover:bg-medical-700 text-white rounded-lg text-sm font-semibold">' +
        '<i class="fas fa-floppy-disk mr-1"></i>Lưu cấu hình</button>' +
        '<button type="button" data-cc-act="admin-refresh" class="px-4 py-2 bg-slate-100 hover:bg-slate-200 rounded-lg text-sm">Tải lại</button>' +
        '</div>');
    }).catch(function (err) {
      host.innerHTML = emptyBox(err.message || 'Không tải được cấu hình.');
      fail(err);
    });
  }

  function saveWorkTime() {
    var host = el('ccAdminBody');
    var read = function (name) {
      var node = qs('[name="' + name + '"]', host);
      if (!node) return '';
      return node.type === 'checkbox' ? node.checked : node.value;
    };
    var workDays = qsa('[data-cc-day]', host).filter(function (n) { return n.checked; })
      .map(function (n) { return Number(n.getAttribute('data-cc-day')); });

    var value = {
      workDays: workDays,
      morning: { start: read('morningStart'), end: read('morningEnd'), enabled: read('morningEnabled') },
      afternoon: { start: read('afternoonStart'), end: read('afternoonEnd'), enabled: read('afternoonEnabled') },
      lateGraceMin: num(read('lateGraceMin'), 0),
      earlyGraceMin: num(read('earlyGraceMin'), 0),
      earliestPunchMin: num(read('earliestPunchMin'), 90),
      latestPunchMin: num(read('latestPunchMin'), 180),
      halfDayValue: num(read('halfDayValue'), 0.5),
      allowPunchOnNonWorkday: read('allowPunchOnNonWorkday'),
      requireDutyAssignment: read('requireDutyAssignment'),
      allowAdjustRequest: read('allowAdjustRequest'),
      allowSwapRequest: read('allowSwapRequest')
    };
    api('admin', { body: { action: 'settings_save', key: 'work_hours', value: value } }).then(function (data) {
      S.settings = data.settings;
      toast(data.message, 'success');
      renderWorkHoursInfo();
    }).catch(fail);
  }

  // --- Ca trực (mục V) ------------------------------------------------------

  function loadAdminShifts(host) {
    api('admin', { query: { view: 'shifts' } }).then(function (data) {
      S.shifts = data.shifts || [];
      var rows = S.shifts.map(function (s) {
        return '<tr class="border-t border-slate-100' + (s.status === 'INACTIVE' ? ' opacity-60' : '') + '">' +
          '<td class="px-2 py-2 text-xs text-slate-500">' + esc(s.code) + '</td>' +
          '<td class="px-2 py-2 font-medium text-slate-800"><span class="inline-block w-2 h-2 rounded-full mr-2" style="background:' + esc(s.color) + '"></span>' +
          esc(s.name) + (s.status === 'INACTIVE' ? ' ' + badge('Ngừng', 'bg-slate-200 text-slate-600') : '') + '</td>' +
          '<td class="px-2 py-2 text-xs tabular-nums">' + esc(s.startTime) + ' - ' + esc(s.endTime) +
          (s.crossesMidnight ? ' <span class="text-indigo-600">(qua đêm)</span>' : '') + '</td>' +
          '<td class="px-2 py-2 text-center">' + esc(fmtNum(s.hours)) + '</td>' +
          '<td class="px-2 py-2 text-xs">' + esc({ ANY: 'Mọi ngày', WEEKDAY: 'Ngày thường', WEEKEND: 'Cuối tuần', HOLIDAY: 'Ngày lễ' }[s.dayScope] || s.dayScope) + '</td>' +
          '<td class="px-2 py-2 text-center">' + esc(fmtNum(s.coefficient)) + '</td>' +
          '<td class="px-2 py-2 text-center text-xs">' + (s.countsAsAdminDay
            ? badge('Quy đổi ' + fmtNum(s.adminDayValue) + ' ngày', 'bg-purple-100 text-purple-800')
            : '<span class="text-slate-400">không</span>') + '</td>' +
          rowActions('shift-edit', 'shift-delete', s.id) + '</tr>';
      }).join('');
      host.innerHTML = adminCard('Danh mục ca trực (' + S.shifts.length + ')',
        '<button type="button" data-cc-act="shift-new" class="px-3 py-2 bg-medical-600 hover:bg-medical-700 text-white rounded-lg text-xs font-semibold">' +
        '<i class="fas fa-plus mr-1"></i>Thêm ca trực</button>' +
        '<button type="button" data-cc-act="shift-seed" class="px-3 py-2 bg-slate-100 hover:bg-slate-200 rounded-lg text-xs font-semibold">Nạp ca mẫu</button>',
        tableWrap([
          { label: 'Mã' }, { label: 'Tên ca' }, { label: 'Giờ' }, { label: 'Định mức giờ', align: 'text-center' },
          { label: 'Áp dụng' }, { label: 'Hệ số', align: 'text-center' }, { label: 'Quy đổi công HC', align: 'text-center' },
          { label: '', align: 'text-right' }
        ], rows, 900) +
        '<p class="text-[11px] text-slate-400 mt-3">Mặc định một ca trực KHÔNG trở thành ngày công hành chính (mục VIII). Chỉ khi đơn vị có quy định riêng thì mới bật "Quy đổi thành ngày công", và phần quy đổi luôn được in thành cột riêng trên báo cáo.</p>');
    }).catch(function (err) {
      host.innerHTML = emptyBox(err.message || 'Không tải được danh mục ca trực.');
      fail(err);
    });
  }

  function openShiftForm(id) {
    var s = S.shifts.filter(function (x) { return x.id === id; })[0] || {};
    var html =
      '<div class="grid md:grid-cols-2 gap-3">' +
      field('Mã ca', input('code', s.code || '', 'text', 'required'), 'Ví dụ: TRUC_DEM, TRUC_NGAY.') +
      field('Tên ca trực', input('name', s.name || '', 'text', 'required'), 'Ví dụ: Trực đêm thường.') +
      field('Giờ bắt đầu', input('startTime', s.startTime || '16:30', 'time')) +
      field('Giờ kết thúc', input('endTime', s.endTime || '07:30', 'time'), 'Giờ kết thúc nhỏ hơn giờ bắt đầu nghĩa là ca qua đêm; hệ thống tự nhận biết.') +
      field('Định mức giờ trực', input('hours', s.hours == null ? '' : s.hours, 'number', 'step="0.5" min="0"'),
        'Để trống thì lấy đúng độ dài ca. Giờ trực trên báo cáo lấy theo định mức này, không lấy hiệu giờ bấm.') +
      field('Áp dụng cho loại ngày', select('dayScope', [
        { value: 'ANY', label: 'Mọi ngày' }, { value: 'WEEKDAY', label: 'Chỉ ngày thường' },
        { value: 'WEEKEND', label: 'Chỉ cuối tuần' }, { value: 'HOLIDAY', label: 'Chỉ ngày lễ' }
      ], s.dayScope || 'ANY')) +
      field('Hệ số ca', input('coefficient', s.coefficient == null ? 1 : s.coefficient, 'number', 'step="0.1" min="0"')) +
      field('Màu nhận biết', input('color', s.color || '#0284c7', 'color')) +
      field('Thứ tự hiển thị', input('displayOrder', s.displayOrder || 0, 'number')) +
      field('Trạng thái', select('status', [
        { value: 'ACTIVE', label: 'Đang dùng' }, { value: 'INACTIVE', label: 'Ngừng dùng' }
      ], s.status || 'ACTIVE')) +
      '</div>' +
      '<div class="p-3 rounded-xl bg-purple-50 border border-purple-200 mb-3">' +
      checkbox('countsAsAdminDay', 'Ca này được quy đổi thành ngày công hành chính', s.countsAsAdminDay) +
      field('Số ngày công quy đổi', input('adminDayValue', s.adminDayValue == null ? 0 : s.adminDayValue, 'number', 'step="0.25" min="0" max="2"'),
        'Chỉ có hiệu lực khi ô trên được chọn. Phần quy đổi luôn hiện thành cột riêng, không cộng lẫn vào ngày công hành chính.') +
      '</div>' +
      field('Ghi chú', textarea('note', s.note || '', 2)) +
      submitRow(id ? 'Lưu thay đổi' : 'Thêm ca trực');

    openModal(id ? 'Sửa ca trực' : 'Thêm ca trực', html, function () {
      var v = modalValues();
      v.action = 'shift_save';
      if (id) v.id = id;
      api('admin', { body: v }).then(function (data) {
        closeModal();
        toast(data.message, 'success');
        renderAdmin();
      }).catch(fail);
    });
  }

  // --- Ngày nghỉ, lễ (mục XIII) --------------------------------------------

  function loadAdminHolidays(host) {
    api('admin', { query: { view: 'holidays' } }).then(function (data) {
      S.holidays = data.holidays || [];
      var rows = S.holidays.map(function (h) {
        return '<tr class="border-t border-slate-100">' +
          '<td class="px-2 py-2 font-medium text-slate-800">' + esc(h.name) + '</td>' +
          '<td class="px-2 py-2 text-xs">' + esc(fmtDateVN(h.startDate)) + '</td>' +
          '<td class="px-2 py-2 text-xs">' + esc(fmtDateVN(h.endDate)) + '</td>' +
          '<td class="px-2 py-2 text-xs">' + esc(h.dayType === 'HOLIDAY' ? 'Nghỉ lễ' : h.dayType === 'WEEKEND' ? 'Như cuối tuần' : 'Ngày làm bù') + '</td>' +
          '<td class="px-2 py-2 text-xs text-slate-500">' + esc(h.note) + '</td>' +
          rowActions('holiday-edit', 'holiday-delete', h.id) + '</tr>';
      }).join('');
      var curYear = Number((S.today ? S.today.today : todayIso()).slice(0, 4)) || new Date().getFullYear();
      host.innerHTML = adminCard('Danh mục ngày nghỉ, ngày lễ (' + S.holidays.length + ')',
        '<div class="flex flex-wrap items-center gap-2">' +
        '<input id="ccHolidaySeedYear" type="number" min="2020" max="2050" value="' + curYear + '" class="w-20 px-2 py-1.5 border border-slate-300 rounded-lg text-xs">' +
        '<button type="button" data-cc-act="holiday-seed-vn" class="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold">' +
        '<i class="fas fa-wand-magic-sparkles mr-1"></i>Tự động thêm lễ, Tết VN</button>' +
        '<button type="button" data-cc-act="holiday-new" class="px-3 py-2 bg-medical-600 hover:bg-medical-700 text-white rounded-lg text-xs font-semibold">' +
        '<i class="fas fa-plus mr-1"></i>Thêm ngày nghỉ</button></div>',
        tableWrap([
          { label: 'Tên ngày nghỉ' }, { label: 'Từ ngày' }, { label: 'Đến ngày' },
          { label: 'Loại ngày' }, { label: 'Ghi chú' }, { label: '', align: 'text-right' }
        ], rows) +
        '<p class="text-[11px] text-slate-400 mt-3">Bảng công tự nhận diện ngày thường, thứ Bảy, Chủ nhật và ngày lễ theo danh mục này; ca trực rơi vào các ngày đó được đếm riêng ở cột "trực cuối tuần" và "trực ngày lễ".</p>');
    }).catch(function (err) {
      host.innerHTML = emptyBox(err.message || 'Không tải được danh mục ngày nghỉ.');
      fail(err);
    });
  }

  function openHolidayForm(id) {
    var h = S.holidays.filter(function (x) { return x.id === id; })[0] || {};
    var html =
      field('Tên ngày nghỉ', input('name', h.name || '', 'text', 'required'), 'Ví dụ: Tết Nguyên đán, Quốc khánh 2/9.') +
      '<div class="grid grid-cols-2 gap-3">' +
      field('Từ ngày', input('startDate', h.startDate || '', 'date')) +
      field('Đến ngày', input('endDate', h.endDate || '', 'date'), 'Để trống nếu chỉ một ngày.') + '</div>' +
      field('Loại ngày', select('dayType', [
        { value: 'HOLIDAY', label: 'Nghỉ lễ, Tết' },
        { value: 'WEEKEND', label: 'Tính như cuối tuần' },
        { value: 'WEEKDAY', label: 'Ngày làm bù (tính như ngày thường)' }
      ], h.dayType || 'HOLIDAY')) +
      field('Ghi chú', input('note', h.note || '')) +
      submitRow(id ? 'Lưu thay đổi' : 'Thêm ngày nghỉ');
    openModal(id ? 'Sửa ngày nghỉ' : 'Thêm ngày nghỉ', html, function () {
      var v = modalValues();
      v.action = 'holiday_save';
      if (id) v.id = id;
      api('admin', { body: v }).then(function (data) {
        closeModal();
        toast(data.message, 'success');
        renderAdmin();
      }).catch(fail);
    });
  }

  // --- Ký hiệu, loại nghỉ, thông tin đơn vị --------------------------------

  function loadAdminSymbols(host) {
    api('admin', { query: { view: 'settings' } }).then(function (data) {
      S.settings = data.settings;
      var sym = data.settings.symbols;
      var org = data.settings.org;
      var types = data.settings.leaveTypes || [];

      host.innerHTML =
        adminCard('Ký hiệu trên bảng chấm công', '',
          '<p class="text-xs text-slate-500 mb-3">Ký hiệu do đơn vị tự đặt. Ví dụ mặc định: X là có mặt, T là trực, P là nghỉ phép - đổi ở đây là bảng công và tệp xuất ra đổi theo.</p>' +
          '<div class="grid grid-cols-2 md:grid-cols-4 gap-3">' +
          field('Có mặt (công hành chính)', input('symPresent', sym.present)) +
          field('Nửa ngày', input('symHalfPresent', sym.halfPresent)) +
          field('Trực', input('symDuty', sym.duty)) +
          field('Nghỉ phép', input('symLeave', sym.leave)) +
          field('Nghỉ không lý do', input('symAbsent', sym.absent)) +
          field('Ngày lễ', input('symHoliday', sym.holiday)) +
          field('Cuối tuần', input('symWeekend', sym.weekend)) +
          field('Thiếu lượt chấm', input('symMissing', sym.missing)) +
          field('Dấu nối khi vừa làm vừa trực', input('symSeparator', sym.separator), 'Ví dụ X+T.') +
          '</div>' +
          '<div class="flex flex-wrap gap-2">' +
          '<button type="button" data-cc-act="symbols-save" class="px-4 py-2 bg-medical-600 hover:bg-medical-700 text-white rounded-lg text-sm font-semibold">' +
          '<i class="fas fa-floppy-disk mr-1"></i>Lưu ký hiệu</button>' +
          '<button type="button" data-cc-act="leavetype-new" class="px-4 py-2 bg-white border border-medical-600 text-medical-700 hover:bg-medical-50 rounded-lg text-sm font-semibold">' +
          '<i class="fas fa-plus mr-1"></i>Thêm ký hiệu mới</button></div>') +
        adminCard('Ký hiệu bổ sung & loại nghỉ (' + types.length + ')',
          '<button type="button" data-cc-act="leavetype-new" class="px-3 py-2 bg-medical-600 hover:bg-medical-700 text-white rounded-lg text-xs font-semibold">' +
          '<i class="fas fa-plus mr-1"></i>Thêm ký hiệu</button>',
          '<p class="text-xs text-slate-500 mb-3">Mỗi dòng là một ký hiệu đơn vị tự đặt (nghỉ ốm, thai sản, công tác, đi học, nghỉ bù...). ' +
          'Ký hiệu dùng được khi cán bộ gửi yêu cầu nghỉ, khi Quản trị ghi nhận nghỉ cho cán bộ, hiện trên bảng công, báo cáo và tệp Excel/PDF xuất ra.</p>' +
          tableWrap([
            { label: 'Mã' }, { label: 'Tên' }, { label: 'Ký hiệu', align: 'text-center' },
            { label: 'Quy đổi công', align: 'text-center' }, { label: 'Tính lương', align: 'text-center' },
            { label: 'Cột báo cáo' }, { label: '', align: 'text-right' }
          ], types.map(function (t, index) {
            var wv = Number(t.workValue) || 0;
            return '<tr class="border-t border-slate-100">' +
              '<td class="px-2 py-2 text-xs text-slate-500">' + esc(t.code) + '</td>' +
              '<td class="px-2 py-2 font-medium text-slate-800">' + esc(t.name) + '</td>' +
              '<td class="px-2 py-2 text-center font-bold">' + esc(t.symbol) + '</td>' +
              '<td class="px-2 py-2 text-center text-xs">' + (wv ? badge(fmtNum(wv) + ' công', 'bg-purple-100 text-purple-800') : '—') + '</td>' +
              '<td class="px-2 py-2 text-center text-xs">' + (t.paid ? 'Có' : 'Không') + '</td>' +
              '<td class="px-2 py-2 text-xs">' + esc(LEAVE_GROUP_LABEL[t.group] || LEAVE_GROUP_LABEL.OTHER) +
              ((t.excludeWeekends || t.code === 'MATERNITY') ? ' ' + badge('Trừ T7, CN', 'bg-sky-100 text-sky-800') : '') + '</td>' +
              rowActions('leavetype-edit', 'leavetype-delete', String(index)) + '</tr>';
          }).join('')) +
          '<p class="text-[11px] text-slate-400 mt-3">Cột "Nghỉ phép năm" cộng vào Số ngày nghỉ phép; "Nghỉ khác" cộng vào cột Nghỉ khác; "Không tính là nghỉ" (công tác, đi học...) không cộng vào cột nghỉ nào. ' +
          'Quy đổi công khác 0 thì mỗi ngày mang ký hiệu được cộng vào cột Ngày công quy đổi (không vượt quá 1 công/ngày kể cả khi có chấm công).</p>') +
        adminCard('Thông tin đơn vị in trên báo cáo', '',
          '<div class="grid md:grid-cols-2 gap-3">' +
          field('Tên đơn vị', input('orgName', org.name)) +
          field('Cơ quan chủ quản', input('orgParent', org.parentName)) +
          field('Địa chỉ', input('orgAddress', org.address)) +
          field('Chức danh người lập biểu', input('orgPreparedBy', org.preparedByTitle)) +
          field('Chức danh người kiểm tra', input('orgCheckedBy', org.checkedByTitle)) +
          field('Chức danh người phê duyệt', input('orgApprovedBy', org.approvedByTitle)) +
          '</div>' +
          '<button type="button" data-cc-act="org-save" class="px-4 py-2 bg-medical-600 hover:bg-medical-700 text-white rounded-lg text-sm font-semibold">' +
          '<i class="fas fa-floppy-disk mr-1"></i>Lưu thông tin đơn vị</button>');
    }).catch(function (err) {
      host.innerHTML = emptyBox(err.message || 'Không tải được cấu hình.');
      fail(err);
    });
  }

  function saveSymbols() {
    var host = el('ccAdminBody');
    var read = function (name) { var n = qs('[name="' + name + '"]', host); return n ? n.value.trim() : ''; };
    var value = {
      present: read('symPresent'), halfPresent: read('symHalfPresent'), duty: read('symDuty'),
      leave: read('symLeave'), absent: read('symAbsent'), holiday: read('symHoliday'),
      weekend: read('symWeekend'), missing: read('symMissing'), separator: read('symSeparator')
    };
    api('admin', { body: { action: 'settings_save', key: 'symbols', value: value } }).then(function (data) {
      S.settings = data.settings;
      toast(data.message, 'success');
    }).catch(fail);
  }

  function saveOrg() {
    var host = el('ccAdminBody');
    var read = function (name) { var n = qs('[name="' + name + '"]', host); return n ? n.value.trim() : ''; };
    var value = {
      name: read('orgName'), parentName: read('orgParent'), address: read('orgAddress'),
      preparedByTitle: read('orgPreparedBy'), checkedByTitle: read('orgCheckedBy'), approvedByTitle: read('orgApprovedBy')
    };
    api('admin', { body: { action: 'settings_save', key: 'org', value: value } }).then(function (data) {
      S.settings = data.settings;
      el('ccSidebarOrg').textContent = value.name;
      toast(data.message, 'success');
    }).catch(fail);
  }

  function openLeaveTypeForm(index) {
    var types = ((S.settings && S.settings.leaveTypes) || []).slice();
    var isNew = index === null || index === '' || index === undefined;
    var t = isNew ? {} : types[Number(index)] || {};
    var html =
      '<div class="grid grid-cols-2 gap-3">' +
      field('Ký hiệu trên bảng công', input('symbol', t.symbol || '', 'text', 'required maxlength="6"'), 'Ví dụ: Ô, TS, CT, H, NB.') +
      field('Mã', input('code', t.code || '', 'text', 'maxlength="30" placeholder="Tự tạo nếu để trống"'), 'Chữ không dấu, ví dụ: OM, CONG_TAC.') +
      '</div>' +
      field('Tên / ý nghĩa', input('name', t.name || '', 'text', 'required'), 'Hiện trong chú thích bảng công và danh sách chọn khi gửi yêu cầu nghỉ.') +
      '<div class="grid grid-cols-2 gap-3">' +
      field('Quy đổi công mỗi ngày', input('workValue', t.workValue == null ? 0 : t.workValue, 'number', 'step="0.25" min="0" max="1"'),
        '0 = không tính công; 1 = một ngày công (ví dụ đi công tác).') +
      field('Cột báo cáo', select('group', [
        { value: 'ANNUAL', label: LEAVE_GROUP_LABEL.ANNUAL }, { value: 'OTHER', label: LEAVE_GROUP_LABEL.OTHER },
        { value: 'WORK', label: LEAVE_GROUP_LABEL.WORK }
      ], t.group || 'OTHER')) +
      '</div>' +
      checkbox('paid', 'Có tính lương', t.paid !== false) +
      checkbox('excludeWeekends', 'Không chấm công / không đánh dấu vào Thứ 7, Chủ nhật (chế độ nghỉ thai sản)', !!(t.excludeWeekends || t.code === 'MATERNITY')) +
      submitRow('Lưu ký hiệu');
    openModal(isNew ? 'Thêm ký hiệu mới' : 'Sửa ký hiệu', html, function () {
      var v = modalValues();
      var code = String(v.code || '').trim().toUpperCase();
      if (!code && v.name) {
        code = String(v.name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'D')
          .toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30);
      }
      var entry = {
        code: code, name: String(v.name || '').trim(), symbol: String(v.symbol || '').trim(),
        group: v.group, paid: !!v.paid, excludeWeekends: !!v.excludeWeekends,
        workValue: Number(v.workValue) || 0
      };
      if (isNew) types.push(entry); else types[Number(index)] = entry;
      api('admin', { body: { action: 'settings_save', key: 'leave_types', value: types } }).then(function (data) {
        S.settings = data.settings;
        closeModal();
        toast(data.message, 'success');
        renderAdmin();
      }).catch(fail);
    });
  }

  function deleteLeaveType(index) {
    var types = ((S.settings && S.settings.leaveTypes) || []).slice();
    var removed = types.splice(Number(index), 1)[0];
    if (!removed) return;
    confirmBox('Xoá ký hiệu "' + removed.symbol + ' - ' + removed.name + '" khỏi danh mục? Các đơn nghỉ đã ghi nhận trước đó vẫn giữ nguyên.', function () {
      api('admin', { body: { action: 'settings_save', key: 'leave_types', value: types } }).then(function (data) {
        S.settings = data.settings;
        closeModal();
        toast(data.message, 'success');
        renderAdmin();
      }).catch(fail);
    }, 'Xoá');
  }

  // --- Lịch trực tháng (mục VI) --------------------------------------------

  function loadAdminRoster(host, period) {
    var wanted = period || (S.rosterData && S.rosterData.period) || currentPeriod();
    if (S.rosterPanel === 'rules') return loadRosterScopePanel(host, wanted);
    host.innerHTML = spinner('Đang tải lịch trực...');
    Promise.all([
      api('admin', { query: { view: 'roster', period: wanted } }),
      S.employees.length ? Promise.resolve({ employees: S.employees }) : api('admin', { query: { view: 'employees' } })
    ]).then(function (res) {
      S.rosterData = res[0];
      S.employees = res[1].employees || S.employees;
      renderRosterBody(host);
    }).catch(function (err) {
      host.innerHTML = emptyBox(err.message || 'Không tải được lịch trực.');
      fail(err);
    });
  }

  /** Bộ lọc lịch trực: tháng (ở thanh công cụ), điểm trạm, khoa/phòng, nơi làm việc, loại ca, cán bộ. */
  function rosterFilter() {
    if (!S.rosterFilter) S.rosterFilter = { station: '', department: '', workplace: '', shift: '', employee: '' };
    return S.rosterFilter;
  }

  function entryMatches(e) {
    var f = rosterFilter();
    return (!f.station || e.stationCode === f.station) &&
      (!f.department || e.departmentId === f.department) &&
      (!f.workplace || e.workplaceId === f.workplace) &&
      (!f.shift || e.shiftId === f.shift) &&
      (!f.employee || e.employeeId === f.employee);
  }

  function filterSelect(key, label, options) {
    var f = rosterFilter();
    return '<div><label class="block text-[11px] font-semibold text-slate-500 mb-1">' + esc(label) + '</label>' +
      '<select data-cc-rfilter="' + key + '" class="px-2 py-1.5 border border-slate-300 rounded-lg text-xs max-w-[12rem]">' +
      '<option value="">Tất cả</option>' + options.map(function (o) {
        return '<option value="' + esc(o.value) + '"' + (f[key] === o.value ? ' selected' : '') + '>' + esc(o.label) + '</option>';
      }).join('') + '</select></div>';
  }

  function renderRosterBody(host) {
    var data = S.rosterData;
    var wanted = data.period;
    var activeShifts = (data.shifts || []).filter(function (s) { return s.status === 'ACTIVE'; });
    var flt = data.filters || {};
    var f = rosterFilter();
    var filtering = f.station || f.department || f.workplace || f.shift || f.employee;

    var toolbar =
      '<div class="bg-white rounded-2xl shadow-sm p-4 flex flex-wrap items-end gap-3">' +
      '<div><label class="block text-xs font-semibold text-slate-600 mb-1" for="ccRosterPeriod">Tháng lập lịch</label>' +
      '<input type="month" id="ccRosterPeriod" value="' + esc(wanted) + '" class="px-3 py-2 border border-slate-300 rounded-lg text-sm"></div>' +
      '<button type="button" data-cc-act="roster-load" class="px-4 py-2 bg-medical-600 hover:bg-medical-700 text-white rounded-lg text-sm font-semibold">Xem lịch</button>' +
      '<button type="button" data-cc-act="roster-copy" class="px-3 py-2 bg-slate-100 hover:bg-slate-200 rounded-lg text-sm"><i class="fas fa-copy mr-1"></i>Sao chép tháng trước</button>' +
      '<button type="button" data-cc-act="roster-auto" class="px-3 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm"><i class="fas fa-wand-magic-sparkles mr-1"></i>Phân lịch tự động</button>' +
      '<button type="button" data-cc-act="roster-import" class="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-sm"><i class="fas fa-file-import mr-1"></i>Nhập từ Excel</button>' +
      (data.canManageRoster && !data.locked ? '<button type="button" id="ccRosterClearBtn" data-cc-act="roster-clear" class="px-3 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm disabled:opacity-60">🗑️ Xóa toàn bộ lịch trực tháng</button>' : '') +
      (data.locked ? badge('Kỳ đã khoá - không sửa được', 'bg-slate-800 text-white') : '') +
      '</div>' +
      '<div class="bg-white rounded-2xl shadow-sm p-3 flex flex-wrap items-end gap-3">' +
      '<span class="text-xs font-bold text-slate-600 self-center"><i class="fas fa-filter mr-1"></i>Lọc lịch</span>' +
      filterSelect('station', 'Điểm trạm', (flt.stations || []).map(function (x) { return { value: x.code, label: x.name }; })) +
      filterSelect('department', 'Khoa/phòng', (flt.departments || []).map(function (x) { return { value: x.id, label: x.name }; })) +
      filterSelect('workplace', 'Nơi làm việc', (flt.workplaces || []).filter(function (x) { return !f.station || x.stationCode === f.station; })
        .map(function (x) { return { value: x.id, label: x.name }; })) +
      filterSelect('shift', 'Loại ca', (data.shifts || []).map(function (x) { return { value: x.id, label: x.name }; })) +
      filterSelect('employee', 'Cán bộ', (data.workload || []).filter(function (w) { return !f.station || w.stationCode === f.station; })
        .map(function (x) { return { value: x.employeeId, label: x.fullName }; })) +
      (filtering ? '<button type="button" data-cc-act="roster-filter-clear" class="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 rounded-lg text-xs">Bỏ lọc</button>' : '') +
      '</div>';

    var counts = {};
    (data.days || []).forEach(function (day) {
      day.entries.forEach(function (e) { if (entryMatches(e)) counts[e.employeeId] = (counts[e.employeeId] || 0) + 1; });
    });
    var wl = (data.workload || []).filter(function (w) {
      return (!f.station || w.stationCode === f.station) && (!f.employee || w.employeeId === f.employee) &&
        (!f.department || w.departmentId === f.department) && (!f.workplace || w.workplaceId === f.workplace);
    });
    var workload = '<div class="bg-white rounded-2xl shadow-sm p-4">' +
      '<h3 class="font-bold text-sm text-slate-700 mb-2">Số suất trực trong tháng theo cán bộ' + (filtering ? ' (theo bộ lọc)' : '') + '</h3>' +
      '<div class="flex flex-wrap gap-2">' + (wl.map(function (w) {
        var n = filtering ? (counts[w.employeeId] || 0) : w.shifts;
        return '<span class="px-3 py-1.5 rounded-lg text-xs ' +
          (n === 0 ? 'bg-slate-100 text-slate-500' : 'bg-medical-50 text-medical-800 font-semibold') + '">' +
          esc(w.fullName) + ': ' + n + '</span>';
      }).join('') || '<span class="text-xs text-slate-400">Không có cán bộ khớp bộ lọc.</span>') + '</div></div>';

    var dayRows = (data.days || []).map(function (day) {
      var entries = day.entries.filter(entryMatches).map(function (e) {
        return '<span class="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs bg-white border border-slate-200">' +
          '<span class="w-2 h-2 rounded-full" style="background:' + esc(e.color) + '"></span>' +
          '<span class="font-semibold">' + esc(e.shiftName) + '</span>: ' + esc(e.employeeName) +
          (e.stationName ? ' <span class="text-[10px] px-1 rounded bg-slate-100 text-slate-600" title="' +
            esc(e.stationInferred ? 'Suất cũ - điểm trạm tra theo hồ sơ công tác' : 'Điểm trạm trực') + '">' +
            esc(e.stationName) + (e.workplaceName ? ' › ' + esc(e.workplaceName) : '') + (e.stationInferred ? '*' : '') + '</span>' : '') +
          (e.swappedFromName ? ' <i class="fas fa-right-left text-indigo-500" title="Đổi từ ' + esc(e.swappedFromName) + '"></i>' : '') +
          (e.checkInAt ? ' <i class="fas fa-circle-check text-emerald-500" title="Đã nhận ca"></i>' : '') +
          (data.locked ? '' : '<button type="button" data-cc-act="roster-remove" data-id="' + esc(e.assignmentId) +
            '" class="ml-1 text-red-500 hover:text-red-700" title="Bỏ suất trực này"><i class="fas fa-xmark"></i></button>') +
          '</span>';
      }).join('');
      return '<tr class="border-t border-slate-100 ' + (DAY_TYPE_CLASS[day.dayType] || '') + '">' +
        '<td class="px-2 py-2 text-center font-bold">' + day.day + '</td>' +
        '<td class="px-2 py-2 text-xs">' + esc(WEEKDAY_SHORT[num(day.weekday, 0)]) + '</td>' +
        '<td class="px-2 py-2 text-xs">' + esc(day.holidayName || DAY_TYPE_LABEL[day.dayType]) + '</td>' +
        '<td class="px-2 py-2"><div class="flex flex-wrap gap-1">' + (entries || '<span class="text-xs text-slate-400 italic">' + (filtering ? 'không có suất khớp bộ lọc' : 'chưa phân') + '</span>') + '</div></td>' +
        '<td class="px-2 py-2 text-right">' + (data.locked ? '' :
          '<button type="button" data-cc-act="roster-add" data-date="' + esc(day.date) +
          '" class="px-2 py-1 bg-medical-50 text-medical-700 rounded text-xs font-semibold whitespace-nowrap"><i class="fas fa-plus mr-1"></i>Phân người</button>') +
        '</td></tr>';
    }).join('');

    host.innerHTML = toolbar + rosterRulesCard(data) + workload +
      adminCard('Lịch trực ' + periodLabel(wanted),
        '<span class="text-xs text-slate-500">' + activeShifts.length + ' ca trực đang dùng</span>',
        tableWrap([
          { label: 'Ngày', align: 'text-center' }, { label: 'Thứ' }, { label: 'Loại ngày' },
          { label: 'Ca trực và người trực' }, { label: '', align: 'text-right' }
        ], dayRows, 760) +
        '<p class="text-[11px] text-slate-400 mt-2">* Suất phân trước khi có phân trực theo điểm trạm: điểm trạm hiển thị theo lịch sử công tác của cán bộ vào ngày đó.</p>');
  }

  var STRATEGY_LABEL = {
    ROUND_ROBIN: 'Quay vòng theo danh sách',
    BALANCED: 'Cân bằng - ưu tiên người ít suất trực nhất'
  };
  var SCOPE_MODE_LABEL = {
    STATION: 'Theo điểm trạm',
    DEPARTMENT: 'Theo điểm trạm + khoa/phòng',
    WORKPLACE: 'Theo điểm trạm + nơi làm việc',
    COMBINED: 'Kết hợp điểm trạm + khoa/phòng + nơi làm việc'
  };

  function rosterRules() {
    return (S.rosterData && S.rosterData.rules) || (S.settings && S.settings.rosterRules) || {};
  }

  /** Tóm tắt quy tắc chung đang lưu, kèm nút mở Thiết lập quy tắc / khôi phục mặc định. */
  function rosterRulesCard(data) {
    var r = data.rules || {};
    var item = function (label, value) {
      return '<div class="px-3 py-2 rounded-lg bg-slate-50 border border-slate-100">' +
        '<p class="text-[11px] text-slate-500">' + esc(label) + '</p>' +
        '<p class="text-sm font-semibold text-slate-800">' + esc(value) + '</p></div>';
    };
    var limit = function (n) { return num(n, 0) > 0 ? n + ' suất' : 'Không giới hạn'; };
    var actions =
      '<button type="button" data-cc-act="roster-rules" class="px-3 py-1.5 bg-medical-50 hover:bg-medical-100 text-medical-700 rounded-lg text-xs font-semibold"><i class="fas fa-sliders mr-1"></i>Thiết lập quy tắc</button>' +
      (data.canResetRules ? '<button type="button" data-cc-act="roster-rules-reset" class="ml-2 px-3 py-1.5 bg-red-50 hover:bg-red-100 text-red-700 rounded-lg text-xs font-semibold"><i class="fas fa-rotate-left mr-1"></i>Khôi phục mặc định</button>' : '');
    return adminCard('Quy tắc phân trực tự động', actions,
      '<div class="grid grid-cols-2 md:grid-cols-4 gap-2">' +
      item('Phạm vi phân trực', SCOPE_MODE_LABEL[r.scopeMode] || SCOPE_MODE_LABEL.STATION) +
      item('Cách phân trong từng điểm', STRATEGY_LABEL[r.strategy] || STRATEGY_LABEL.ROUND_ROBIN) +
      item('Nghỉ tối thiểu giữa hai suất', (num(r.minRestDays, 0) > 0 ? r.minRestDays + ' ngày' : 'Được trực liền') +
        (num(r.minRestHours, 0) > 0 ? ', ' + r.minRestHours + ' giờ' : '')) +
      item('Thuộc nhiều nhóm trực', r.allowMultiGroup ? 'Cho phép (theo danh sách duyệt)' : 'Không cho phép') +
      item('Tối đa mỗi người / tháng', limit(r.maxPerMonth)) +
      item('Tối đa cuối tuần, lễ / tháng', limit(r.maxWeekendHolidayPerMonth)) +
      item('Số người, ca, cán bộ', 'Theo quy tắc từng điểm trạm') +
      item('Trực chéo giữa các điểm', 'Chỉ khi có điều động đã duyệt') +
      '</div>');
  }

  function resetRosterRules() {
    confirmBox('Khôi phục quy tắc chung (phạm vi, cách phân, thời gian nghỉ, giới hạn) về mặc định của hệ thống? Quy tắc từng điểm trạm và lịch trực đã phân không thay đổi.',
      function () {
        api('admin', { body: { action: 'roster_rules_reset' } }).then(function (data) {
          closeModal();
          toast(data.message, 'success');
          loadAdminRoster(el('ccAdminBody'), rosterPeriod());
        }).catch(fail);
      }, 'Khôi phục');
  }

  function rosterPeriod() {
    var input2 = qs('#ccRosterPeriod');
    return (input2 && input2.value) || (S.rosterData && S.rosterData.period) || currentPeriod();
  }

  function openRosterAssignForm(date) {
    var shifts = ((S.rosterData && S.rosterData.shifts) || S.shifts).filter(function (s) { return s.status === 'ACTIVE'; });
    var staff = S.employees.filter(function (e) { return e.status === 'ACTIVE' && (e.dutyStatus || 'ACTIVE') === 'ACTIVE'; });
    if (!shifts.length) return toast('Chưa có ca trực nào đang dùng. Hãy khai báo ca trực trước.', 'warn');
    if (!staff.length) return toast('Chưa có cán bộ nào đang công tác để phân trực.', 'warn');
    var stations = ((S.rosterData && S.rosterData.filters && S.rosterData.filters.stations) || []);
    var f = rosterFilter();
    var html =
      '<p class="text-sm text-slate-600 mb-3">Phân người trực cho ngày <strong>' + esc(fmtDateVN(date)) + '</strong>. ' +
      'Cán bộ chỉ được phân tại điểm trạm của mình, hoặc điểm trạm khác khi có quyết định điều động đã xác nhận.</p>' +
      field('Ca trực', select('shiftId', shifts.map(function (s) {
        return { value: s.id, label: s.name + ' (' + s.startTime + ' - ' + s.endTime + ')' };
      }), f.shift || shifts[0].id)) +
      field('Cán bộ trực', select('employeeId', staff.map(function (e) {
        return { value: e.id, label: e.fullName + (e.stationCode ? ' - ' + stationLabel(e.stationCode) : ' - chưa gắn điểm trạm') };
      }), staff[0].id)) +
      field('Điểm trạm trực', select('stationCode', [{ value: '', label: '-- Điểm trạm của cán bộ vào ngày trực --' }].concat(
        stations.map(function (st) { return { value: st.code, label: st.name }; })), f.station || '')) +
      field('Ghi chú', input('note', '')) +
      submitRow('Phân trực');
    openModal('Phân người trực', html, function () {
      submitRosterAssign(date, modalValues(), false);
    });
  }

  function submitRosterAssign(date, v, confirmCross) {
    var period = rosterPeriod();
    api('admin', {
      body: {
        action: 'roster_assign', dutyDate: date, shiftId: v.shiftId, employeeId: v.employeeId,
        stationCode: v.stationCode, note: v.note, confirmCrossStation: !!confirmCross
      }
    }).then(function (data) {
      closeModal();
      toast(data.message, 'success');
      loadAdminRoster(el('ccAdminBody'), period);
    }).catch(function (err) {
      if (err && err.data && err.data.needsCrossConfirm && !confirmCross) {
        confirmBox(err.message + ' Bạn là Quản trị hệ thống: xác nhận điều động cán bộ trực ca này tại điểm trạm đã chọn? Thao tác được ghi vào nhật ký.', function () {
          submitRosterAssign(date, v, true);
        }, 'Xác nhận điều động');
        return;
      }
      fail(err);
    });
  }

  // --- Phân lịch tự động: chọn phạm vi → xem trước → xác nhận lưu ----------

  function openRosterAutoForm() {
    var period = rosterPeriod();
    var stations = ((S.rosterData && S.rosterData.filters && S.rosterData.filters.stations) || []);
    var f = rosterFilter();
    var r = rosterRules();
    var html =
      '<p class="text-xs text-slate-500 mb-3">Hệ thống phân theo từng điểm trạm, dựa trên quy tắc đã kích hoạt ở "Thiết lập quy tắc" và hồ sơ cán bộ (điểm trạm, khoa/phòng, nơi làm việc, nhóm trực, loại ca được phép, trạng thái). ' +
      'Suất đã có được giữ nguyên và tính vào nhu cầu. Không có gì được lưu cho tới khi bạn xem trước và xác nhận.</p>' +
      '<div class="grid grid-cols-2 gap-2 mb-3 text-xs">' +
      '<div class="px-3 py-2 rounded-lg bg-slate-50 border border-slate-100"><p class="text-slate-500">Tháng</p><p class="font-semibold text-slate-800">' + esc(periodLabel(period)) + '</p></div>' +
      '<div class="px-3 py-2 rounded-lg bg-slate-50 border border-slate-100"><p class="text-slate-500">Phạm vi</p><p class="font-semibold text-slate-800">' + esc(SCOPE_MODE_LABEL[r.scopeMode] || SCOPE_MODE_LABEL.STATION) + '</p></div>' +
      '</div>' +
      '<p class="text-xs font-semibold text-slate-600 mb-1">Điểm trạm cần phân <span class="font-normal text-slate-400">(không chọn = mọi điểm trạm có quy tắc)</span></p>' +
      checkList('data-cc-autostation', stations.map(function (st) { return { value: st.code, label: st.name }; }), f.station ? [f.station] : [],
        'Chưa có điểm trạm nào trong danh mục.') +
      submitRow('Xem trước phương án');
    openModal('Phân lịch trực tự động', html, function () {
      var codes = checkedValues('data-cc-autostation');
      runModalAction('Đang dựng phương án...', api('admin', {
        body: { action: 'roster_auto_preview', period: period, stationCodes: codes }
      })).then(function (data) {
        S.rosterPreview = { period: period, stationCodes: codes, data: data };
        showRosterPreview();
      }).catch(fail);
    });
  }

  function widenModal(wide) {
    var panel = el('ccModalPanel');
    if (!panel) return;
    panel.classList.toggle('max-w-2xl', !wide);
    panel.classList.toggle('max-w-6xl', !!wide);
  }

  function listBlock(title, cls, items) {
    if (!items.length) return '';
    return '<div class="mb-3 rounded-xl border ' + cls + ' p-3"><p class="text-xs font-bold mb-1">' + esc(title) + '</p>' +
      '<ul class="text-xs space-y-1 list-disc pl-5 max-h-48 overflow-y-auto">' + items.map(function (t) { return '<li>' + t + '</li>'; }).join('') + '</ul></div>';
  }

  /** Bản xem trước: tóm tắt, xung đột, vi phạm, thiếu nhân lực, các suất đề xuất theo điểm trạm. */
  function showRosterPreview() {
    var pv = S.rosterPreview;
    if (!pv) return;
    var d = pv.data;
    var sm = d.summary || {};
    var stat = function (label, value, cls) {
      return '<div class="px-3 py-2 rounded-lg border ' + cls + '"><p class="text-[11px]">' + esc(label) +
        '</p><p class="text-lg font-bold">' + esc(String(value)) + '</p></div>';
    };
    var blockingConflicts = (d.conflicts || []).filter(function (c) { return c.blocking; });
    var infoConflicts = (d.conflicts || []).filter(function (c) { return !c.blocking; });
    var blockingViol = (d.violations || []).filter(function (v) { return v.blocking; });
    var oldViol = (d.violations || []).filter(function (v) { return !v.blocking; });

    var shortageRows = (d.shortages || []).map(function (s) {
      return '<tr class="border-t border-slate-100 align-top">' +
        '<td class="px-2 py-1.5 text-xs whitespace-nowrap">' + esc(fmtDateVN(s.date)) + '</td>' +
        '<td class="px-2 py-1.5 text-xs">' + esc(s.stationName) + '</td>' +
        '<td class="px-2 py-1.5 text-xs">' + esc(s.shiftName) + '<div class="text-[10px] text-slate-400">' + esc(s.ruleName) + '</div></td>' +
        '<td class="px-2 py-1.5 text-xs text-center">' + s.needed + '</td>' +
        '<td class="px-2 py-1.5 text-xs text-center font-bold text-red-700">' + s.missing + '</td>' +
        '<td class="px-2 py-1.5 text-[11px] text-slate-600">' + ((s.reasons || []).map(function (r) {
          return esc(r.label) + ': ' + r.count;
        }).join('; ') || 'Không có cán bộ nào trong phạm vi') + '</td>' +
        '<td class="px-2 py-1.5 text-[11px] text-slate-600">' + ((s.suggestions || []).map(function (g) {
          return esc(g.employeeName) + ' (' + esc(g.stationName) + ')';
        }).join(', ') || '—') + '</td></tr>';
    }).join('');

    var byStation = {};
    (d.proposals || []).forEach(function (p) {
      (byStation[p.stationCode] = byStation[p.stationCode] || { name: p.stationName, rows: [] }).rows.push(p);
    });
    var proposalBlocks = Object.keys(byStation).map(function (code) {
      var g = byStation[code];
      return '<details class="mb-2 border border-slate-200 rounded-lg"><summary class="px-3 py-2 text-sm font-semibold cursor-pointer">' +
        esc(g.name) + ' - ' + g.rows.length + ' suất đề xuất</summary>' +
        '<div class="overflow-x-auto"><table class="w-full text-xs"><tbody>' + g.rows.map(function (p) {
          return '<tr class="border-t border-slate-100"><td class="px-2 py-1 whitespace-nowrap">' + esc(fmtDateVN(p.date)) + '</td>' +
            '<td class="px-2 py-1">' + esc(p.shiftName) + '</td><td class="px-2 py-1 font-medium">' + esc(p.employeeName) + '</td>' +
            '<td class="px-2 py-1 text-slate-500">' + esc([p.departmentName, p.workplaceName].filter(Boolean).join(' › ')) + '</td>' +
            '<td class="px-2 py-1">' + (p.cross ? badge(p.secondmentId ? 'Điều động' : 'Trực chéo', 'bg-indigo-100 text-indigo-800') : '') + '</td>' +
            '<td class="px-2 py-1 text-slate-400">' + esc(p.ruleName) + '</td></tr>';
        }).join('') + '</tbody></table></div></details>';
    }).join('');

    var html =
      '<div class="grid grid-cols-2 md:grid-cols-5 gap-2 mb-3">' +
      stat('Suất đề xuất', num(sm.proposed, 0), 'bg-medical-50 border-medical-100 text-medical-800') +
      stat('Cán bộ được phân', num(sm.employees, 0), 'bg-emerald-50 border-emerald-100 text-emerald-800') +
      stat('Suất còn thiếu người', num(sm.missing, 0), sm.missing ? 'bg-amber-50 border-amber-200 text-amber-800' : 'bg-slate-50 border-slate-100 text-slate-700') +
      stat('Xung đột quy tắc', num(sm.blockingConflicts, 0), sm.blockingConflicts ? 'bg-red-50 border-red-200 text-red-800' : 'bg-slate-50 border-slate-100 text-slate-700') +
      stat('Vi phạm bắt buộc', num(sm.blockingViolations, 0), sm.blockingViolations ? 'bg-red-50 border-red-200 text-red-800' : 'bg-slate-50 border-slate-100 text-slate-700') +
      '</div>' +
      '<p class="text-xs text-slate-500 mb-3">Phạm vi: <strong>' + esc(d.scopeModeLabel || '') + '</strong>; điểm trạm: ' +
      esc((d.stations || []).map(function (s) { return s.name; }).join(', ') || 'chưa có quy tắc') + '.</p>' +
      listBlock('Xung đột quy tắc cần xử lý trước khi lưu', 'border-red-200 bg-red-50 text-red-800',
        blockingConflicts.map(function (c) { return esc(c.message); })) +
      listBlock('Vi phạm điều kiện bắt buộc trong phương án', 'border-red-200 bg-red-50 text-red-800',
        blockingViol.map(function (v) { return esc(v.message); })) +
      listBlock('Cảnh báo', 'border-amber-200 bg-amber-50 text-amber-800',
        (d.warnings || []).map(esc).concat(infoConflicts.map(function (c) { return esc(c.message); }))) +
      listBlock('Trùng ca / thiếu giờ nghỉ trong lịch đã có (không do phương án này sinh ra - nên xem lại)', 'border-slate-200 bg-slate-50 text-slate-700',
        oldViol.map(function (v) { return esc(v.message); })) +
      (shortageRows
        ? '<div class="mb-3"><p class="text-xs font-bold text-amber-800 mb-1"><i class="fas fa-triangle-exclamation mr-1"></i>Báo cáo thiếu nhân lực (' + (d.shortages || []).length + ' ca)</p>' +
          '<div class="overflow-x-auto max-h-72 overflow-y-auto border border-amber-200 rounded-lg"><table class="w-full" style="min-width:820px"><thead><tr class="bg-amber-50 text-[11px] text-amber-900">' +
          '<th class="px-2 py-1 text-left">Ngày</th><th class="px-2 py-1 text-left">Điểm trạm</th><th class="px-2 py-1 text-left">Ca / quy tắc</th>' +
          '<th class="px-2 py-1">Cần</th><th class="px-2 py-1">Thiếu</th><th class="px-2 py-1 text-left">Nguyên nhân loại trừ</th>' +
          '<th class="px-2 py-1 text-left">Có thể bổ sung (cần điều động)</th></tr></thead><tbody>' + shortageRows + '</tbody></table></div>' +
          '<p class="text-[11px] text-slate-500 mt-1">Phương án bổ sung: giảm số người của quy tắc, bổ sung cán bộ vào điểm trạm/nhóm trực, mở rộng loại ca được phép, hoặc lập quyết định điều động (cần Quản trị hệ thống xác nhận). Hệ thống không tự lấy người từ điểm trạm khác.</p></div>'
        : '<p class="text-sm text-emerald-700 mb-3"><i class="fas fa-circle-check mr-1"></i>Mọi ca theo quy tắc đã bố trí đủ người.</p>') +
      (proposalBlocks ? '<p class="text-xs font-bold text-slate-600 mb-1">Các suất đề xuất</p>' + proposalBlocks : '') +
      (d.canSave && !d.locked && sm.missing ? checkbox('acceptShortage', 'Tôi đã xem báo cáo thiếu nhân lực và đồng ý lưu phần đã phân được', false) : '') +
      '<div class="flex flex-wrap gap-2 pt-3 mt-3 border-t border-slate-200">' +
      (d.canSave && !d.locked
        ? '<button type="button" data-cc-act="roster-preview-save" class="px-4 py-2 bg-medical-600 hover:bg-medical-700 text-white rounded-lg text-sm font-semibold"><i class="fas fa-floppy-disk mr-1"></i>Xác nhận & lưu ' + num(sm.proposed, 0) + ' suất</button>'
        : '<span class="text-xs text-red-700 self-center">' + (d.locked ? 'Kỳ đã khoá.' : sm.proposed ? 'Xử lý xung đột / vi phạm rồi xem trước lại để lưu.' : 'Không có suất mới để lưu.') + '</span>') +
      '<button type="button" data-cc-act="roster-preview-again" class="px-4 py-2 bg-slate-100 hover:bg-slate-200 rounded-lg text-sm"><i class="fas fa-rotate mr-1"></i>Xem trước lại</button>' +
      '<button type="button" data-cc-act="roster-open-rules" class="px-4 py-2 bg-slate-100 hover:bg-slate-200 rounded-lg text-sm"><i class="fas fa-sliders mr-1"></i>Điều chỉnh quy tắc</button>' +
      '<button type="button" data-cc-act="modal-cancel" class="px-4 py-2 bg-slate-100 hover:bg-slate-200 rounded-lg text-sm">Đóng</button></div>';
    openModal('Xem trước lịch phân công ' + periodLabel(pv.period), html, null);
    widenModal(true);
  }

  function saveRosterPreview() {
    var pv = S.rosterPreview;
    if (!pv) return;
    var ack = qs('[name="acceptShortage"]', el('ccModalBody'));
    if (num(pv.data.summary && pv.data.summary.missing, 0) > 0 && !(ack && ack.checked)) {
      return toast('Hãy xác nhận đã xem báo cáo thiếu nhân lực trước khi lưu.', 'warn');
    }
    var btn = qs('[data-cc-act="roster-preview-save"]', el('ccModalBody'));
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i>Đang lưu...'; }
    api('admin', {
      body: {
        action: 'roster_auto', period: pv.period, stationCodes: pv.stationCodes,
        fingerprint: pv.data.fingerprint, acceptShortage: !!(ack && ack.checked)
      }
    }).then(function (data) {
      S.rosterPreview = null;
      closeModal();
      toast(data.message, data.unfilled ? 'warn' : 'success', data.unfilled ? 6000 : null);
      loadAdminRoster(el('ccAdminBody'), pv.period);
    }).catch(function (err) {
      if (err && err.data && err.data.fingerprint) {
        // Dữ liệu đổi trong lúc xem: hiện phương án mới để Quản trị xem lại.
        pv.data = err.data;
        showRosterPreview();
      } else if (btn) {
        btn.disabled = false;
        btn.innerHTML = 'Xác nhận & lưu';
      }
      fail(err);
    });
  }

  function previewAgain() {
    var pv = S.rosterPreview;
    if (!pv) return;
    api('admin', { body: { action: 'roster_auto_preview', period: pv.period, stationCodes: pv.stationCodes } }).then(function (data) {
      pv.data = data;
      showRosterPreview();
    }).catch(fail);
  }

  /**
   * Khoá nút gửi của hộp thoại trong lúc chờ máy chủ, để không bấm hai lần.
   * Lỗi thì mở lại nút và giữ hộp thoại; thành công thì đóng hộp thoại.
   */
  function runModalAction(busyLabel, promise) {
    var btn = qs('[data-cc-act="modal-submit"]', el('ccModalBody'));
    var label = btn ? btn.innerHTML : '';
    var saved = modalSubmit;
    modalSubmit = null;
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i>' + esc(busyLabel);
    }
    return promise.then(function (data) {
      closeModal();
      return data;
    }, function (err) {
      modalSubmit = saved;
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = label;
      }
      throw err;
    });
  }

  // --- Thiết lập quy tắc: phạm vi, danh mục, quy tắc từng điểm, điều động ----

  function loadRosterScopePanel(host, period) {
    host.innerHTML = spinner('Đang tải thiết lập phân trực...');
    loadScopeCatalog(period).then(function (sc) {
      if (!sc || !sc.stations) throw new Error('Không tải được thiết lập phân trực.');
      renderRosterScopePanel(host, sc, period);
    }).catch(function (err) {
      host.innerHTML = emptyBox(err.message || 'Không tải được thiết lập phân trực.');
      fail(err);
    });
  }

  function smallBtn(act, id, label, cls) {
    return '<button type="button" data-cc-act="' + act + '" data-id="' + esc(id) + '" class="px-2 py-1 text-xs hover:underline ' + (cls || 'text-medical-600') + '">' + esc(label) + '</button>';
  }

  function renderRosterScopePanel(host, sc, period) {
    var g = sc.general || {};
    var stateBadge = function (status) {
      return status === 'ACTIVE' ? badge('Kích hoạt', 'bg-emerald-100 text-emerald-800')
        : status === 'LOCKED' ? badge('Đã khoá', 'bg-slate-700 text-white')
        : badge('Ngừng', 'bg-slate-200 text-slate-600');
    };
    var back =
      '<div class="bg-white rounded-2xl shadow-sm p-3 flex flex-wrap items-center gap-2">' +
      '<button type="button" data-cc-act="roster-panel-back" class="px-3 py-2 bg-slate-100 hover:bg-slate-200 rounded-lg text-sm"><i class="fas fa-arrow-left mr-1"></i>Về lịch trực ' + esc(periodLabel(period)) + '</button>' +
      '<h2 class="font-bold text-slate-700 text-sm flex-1">Thiết lập quy tắc phân trực theo điểm trạm</h2>' +
      '<span class="text-xs text-slate-500">Danh sách đủ điều kiện tính theo ngày ' + esc(fmtDateVN(sc.referenceDate)) + '</span></div>';

    var scope = adminCard('1. Phạm vi phân trực & quy tắc chung', '',
      '<div id="ccScopeForm">' +
      '<div class="grid md:grid-cols-2 gap-2 mb-2">' + (sc.scopeModes || []).map(function (m) {
        return '<label class="flex items-start gap-2 p-2 rounded-lg border ' + (g.scopeMode === m.code ? 'border-medical-400 bg-medical-50' : 'border-slate-200') + ' text-sm">' +
          '<input type="radio" name="scopeMode" value="' + esc(m.code) + '"' + (g.scopeMode === m.code ? ' checked' : '') + ' class="mt-1">' +
          '<span>' + esc(m.label) + '<span class="block text-[11px] text-slate-500">' + esc({
            STATION: 'Mỗi quy tắc gắn một điểm trạm; khoa/phòng, nơi làm việc là tuỳ chọn.',
            DEPARTMENT: 'Mỗi quy tắc bắt buộc có điểm trạm và khoa/phòng.',
            WORKPLACE: 'Mỗi quy tắc bắt buộc có điểm trạm và nơi làm việc.',
            COMBINED: 'Mỗi quy tắc bắt buộc có đủ điểm trạm, khoa/phòng và nơi làm việc.'
          }[m.code] || '') + '</span></span></label>';
      }).join('') + '</div>' +
      '<label class="flex items-center gap-2 mb-3 text-sm"><input type="checkbox" name="allowMultiGroup" class="w-4 h-4"' + (g.allowMultiGroup ? ' checked' : '') + '>' +
      '<span>5. Cho phép cán bộ thuộc nhiều nhóm trực theo danh sách được Quản trị phê duyệt</span></label>' +
      '<div class="grid grid-cols-2 md:grid-cols-5 gap-3">' +
      '<div><label class="block text-[11px] font-semibold text-slate-600 mb-1">Cách phân trong từng điểm</label>' + select('strategy', [
        { value: 'ROUND_ROBIN', label: 'Quay vòng' }, { value: 'BALANCED', label: 'Cân bằng số lượt' }
      ], g.strategy || 'ROUND_ROBIN') + '</div>' +
      '<div><label class="block text-[11px] font-semibold text-slate-600 mb-1">Nghỉ tối thiểu (ngày)</label>' + input('minRestDays', num(g.minRestDays, 1), 'number', 'min="0" max="7"') + '</div>' +
      '<div><label class="block text-[11px] font-semibold text-slate-600 mb-1">Nghỉ tối thiểu (giờ)</label>' + input('minRestHours', num(g.minRestHours, 0), 'number', 'min="0" max="48"') + '</div>' +
      '<div><label class="block text-[11px] font-semibold text-slate-600 mb-1">Tối đa suất / tháng</label>' + input('maxPerMonth', num(g.maxPerMonth, 0), 'number', 'min="0" max="31"') + '</div>' +
      '<div><label class="block text-[11px] font-semibold text-slate-600 mb-1">Tối đa cuối tuần, lễ / tháng</label>' + input('maxWeekendHolidayPerMonth', num(g.maxWeekendHolidayPerMonth, 0), 'number', 'min="0" max="31"') + '</div>' +
      '</div>' +
      '<p class="text-[11px] text-slate-500 mt-2">Thời gian nghỉ và chống trùng lịch là điều kiện bắt buộc - quy tắc riêng của điểm trạm không nới được. Giới hạn số suất của từng điểm (nếu đặt) được ưu tiên hơn giới hạn chung; 0 = không giới hạn. Cán bộ nghỉ phép đã duyệt luôn bị loại.</p>' +
      '<button type="button" data-cc-act="scope-save" class="mt-3 px-4 py-2 bg-medical-600 hover:bg-medical-700 text-white rounded-lg text-sm font-semibold"><i class="fas fa-floppy-disk mr-1"></i>Lưu phạm vi & quy tắc chung</button>' +
      '</div>');

    var stationRows = (sc.stations || []).map(function (s) {
      return '<tr class="border-t border-slate-100"><td class="px-2 py-1.5 text-xs text-slate-500">' + esc(s.stationCode) + '</td>' +
        '<td class="px-2 py-1.5 font-medium">' + esc(s.stationName) + '</td><td class="px-2 py-1.5 text-xs">' + esc(s.status) + '</td>' +
        '<td class="px-2 py-1.5 text-center">' + s.employeeCount + '</td><td class="px-2 py-1.5 text-center">' + s.ruleCount + '</td></tr>';
    }).join('');
    var deptRows = (sc.departments || []).map(function (d) {
      return '<tr class="border-t border-slate-100"><td class="px-2 py-1.5 text-xs text-slate-500">' + esc(d.code) + '</td>' +
        '<td class="px-2 py-1.5 font-medium">' + esc(d.name) + '</td><td class="px-2 py-1.5 text-xs">' + esc(d.status === 'ACTIVE' ? 'Đang dùng' : 'Ngừng') + '</td>' +
        '<td class="px-2 py-1.5 text-center">' + d.employeeCount + '</td></tr>';
    }).join('');
    var wpRows = (sc.workplaces || []).map(function (w) {
      return '<tr class="border-t border-slate-100' + (w.status === 'ACTIVE' ? '' : ' opacity-60') + '"><td class="px-2 py-1.5 text-xs text-slate-500">' + esc(w.code) + '</td>' +
        '<td class="px-2 py-1.5 font-medium">' + esc(w.name) + '</td><td class="px-2 py-1.5 text-xs">' + esc(w.stationName) + '</td>' +
        '<td class="px-2 py-1.5 text-xs">' + esc(w.departmentName || '—') + '</td><td class="px-2 py-1.5 text-center">' + w.employeeCount + '</td>' +
        '<td class="px-2 py-1.5 text-right whitespace-nowrap">' + smallBtn('wp-edit', w.id, 'Sửa') + smallBtn('wp-delete', w.id, 'Xoá', 'text-red-600') + '</td></tr>';
    }).join('');
    var catalogs = adminCard('2. Danh mục dùng chung', '',
      '<div class="grid lg:grid-cols-2 gap-4">' +
      '<div><p class="text-xs font-bold text-slate-600 mb-1">Danh sách điểm trạm <span class="font-normal text-slate-400">(quản lý tại CMS Quản trị → Điểm trạm)</span></p>' +
      tableWrap([{ label: 'Mã' }, { label: 'Điểm trạm' }, { label: 'Trạng thái' }, { label: 'Cán bộ', align: 'text-center' }, { label: 'Quy tắc', align: 'text-center' }], stationRows, 420) + '</div>' +
      '<div><p class="text-xs font-bold text-slate-600 mb-1">Danh sách khoa/phòng <span class="font-normal text-slate-400">(quản lý ở thẻ "Bộ phận")</span></p>' +
      tableWrap([{ label: 'Mã' }, { label: 'Khoa/phòng' }, { label: 'Trạng thái' }, { label: 'Cán bộ', align: 'text-center' }], deptRows, 380) + '</div>' +
      '</div>' +
      '<div class="mt-4"><div class="flex items-center mb-1"><p class="text-xs font-bold text-slate-600 flex-1">Danh sách nơi làm việc</p>' +
      '<button type="button" data-cc-act="wp-new" class="px-3 py-1.5 bg-medical-600 text-white rounded-lg text-xs font-semibold"><i class="fas fa-plus mr-1"></i>Thêm nơi làm việc</button></div>' +
      tableWrap([{ label: 'Mã' }, { label: 'Nơi làm việc' }, { label: 'Điểm trạm' }, { label: 'Khoa/phòng' }, { label: 'Cán bộ', align: 'text-center' }, { label: '', align: 'text-right' }], wpRows, 640) + '</div>');

    var grpRows = (sc.groups || []).map(function (gr) {
      return '<tr class="border-t border-slate-100' + (gr.status === 'ACTIVE' ? '' : ' opacity-60') + '"><td class="px-2 py-1.5 text-xs text-slate-500">' + esc(gr.code) + '</td>' +
        '<td class="px-2 py-1.5 font-medium">' + esc(gr.name) + '</td><td class="px-2 py-1.5 text-xs">' + esc(gr.stationName) + '</td>' +
        '<td class="px-2 py-1.5 text-center">' + gr.memberCount + '</td>' +
        '<td class="px-2 py-1.5 text-right whitespace-nowrap">' + smallBtn('grp-edit', gr.id, 'Sửa / thành viên') + smallBtn('grp-delete', gr.id, 'Xoá', 'text-red-600') + '</td></tr>';
    }).join('');
    var groups = adminCard('3. Nhóm trực',
      '<button type="button" data-cc-act="grp-new" class="px-3 py-1.5 bg-medical-600 text-white rounded-lg text-xs font-semibold"><i class="fas fa-plus mr-1"></i>Thêm nhóm trực</button>',
      tableWrap([{ label: 'Mã' }, { label: 'Nhóm trực' }, { label: 'Điểm trạm' }, { label: 'Thành viên đã duyệt', align: 'text-center' }, { label: '', align: 'text-right' }], grpRows, 600));

    var conflictsHtml = listBlock('Xung đột / vi phạm quy tắc', 'border-red-200 bg-red-50 text-red-800',
      (sc.conflicts || []).map(function (c) { return (c.blocking ? '<strong>Cần xử lý:</strong> ' : '') + esc(c.message); }));
    var ruleRows = (sc.rules || []).map(function (r) {
      var hc = (r.weekdayHeadcount || []).map(function (n, i) { return WEEKDAY_SHORT[i] + ':' + n; }).join(' ') +
        (r.holidayHeadcount !== null && r.holidayHeadcount !== undefined ? ' · Lễ:' + r.holidayHeadcount : '');
      return '<tr class="border-t border-slate-100 align-top' + (r.status === 'ACTIVE' ? '' : ' opacity-60') + '">' +
        '<td class="px-2 py-1.5"><div class="font-medium text-sm">' + esc(r.name) + '</div>' +
        (r.problems && r.problems.length ? '<div class="text-[11px] text-red-700">' + esc(r.problems.join(' ')) + '</div>' : '') + '</td>' +
        '<td class="px-2 py-1.5 text-xs">' + esc(r.stationName) + '<div class="text-[11px] text-slate-500">' +
        esc([r.departmentName, r.workplaceName, r.dutyGroupName ? 'Nhóm: ' + r.dutyGroupName : ''].filter(Boolean).join(' › ')) + '</div></td>' +
        '<td class="px-2 py-1.5 text-xs">' + esc(r.shiftName) + '</td>' +
        '<td class="px-2 py-1.5 text-[11px] font-mono">' + esc(hc) + '</td>' +
        '<td class="px-2 py-1.5 text-[11px]">' + esc(fmtDateVN(r.effectiveFrom)) + ' → ' + esc(r.effectiveTo ? fmtDateVN(r.effectiveTo) : 'không hạn') + '</td>' +
        '<td class="px-2 py-1.5 text-[11px]">' + (r.eligibleEmployeeIds.length ? r.eligibleEmployeeIds.length + ' người chỉ định' : 'Mọi cán bộ khớp phạm vi') +
        '<div class="text-slate-500">Đủ điều kiện hiện nay: ' + r.eligibleNow.length + '</div>' +
        (r.allowCrossStation ? '<div class="text-indigo-700">Cho trực chéo</div>' : '') + '</td>' +
        '<td class="px-2 py-1.5 text-center text-xs">' + r.priority + '</td>' +
        '<td class="px-2 py-1.5">' + stateBadge(r.status) + '</td>' +
        '<td class="px-2 py-1.5 text-right whitespace-nowrap">' + smallBtn('rule-edit', r.id, 'Sửa') +
        (r.status === 'ACTIVE' ? smallBtn('rule-lock', r.id, 'Khoá', 'text-slate-600') : smallBtn('rule-activate', r.id, 'Kích hoạt', 'text-emerald-700')) +
        smallBtn('rule-delete', r.id, 'Xoá', 'text-red-600') + '</td></tr>';
    }).join('');
    var rules = adminCard('4. Bảng cấu hình số người trực theo điểm trạm và loại ca',
      '<button type="button" data-cc-act="rule-new" class="px-3 py-1.5 bg-medical-600 text-white rounded-lg text-xs font-semibold"><i class="fas fa-plus mr-1"></i>Thêm quy tắc</button>',
      conflictsHtml +
      tableWrap([{ label: 'Quy tắc' }, { label: 'Điểm trạm / phạm vi' }, { label: 'Loại ca' }, { label: 'Số người theo thứ' },
        { label: 'Ngày áp dụng' }, { label: 'Cán bộ đủ điều kiện' }, { label: 'Ưu tiên', align: 'text-center' }, { label: 'Trạng thái' }, { label: '', align: 'text-right' }], ruleRows, 1100) +
      '<p class="text-[11px] text-slate-500 mt-2">Cùng điểm trạm, cùng phạm vi, cùng ca và trùng ngày: quy tắc ưu tiên cao hơn thắng; bằng nhau là xung đột phải xử lý trước khi lưu lịch. Quy tắc bị khoá không được dùng khi phân lịch.</p>');

    var elig = adminCard('5. Danh sách cán bộ đủ điều kiện trực tại từng điểm', '',
      (sc.eligibility || []).map(function (st) {
        return '<details class="mb-2 border border-slate-200 rounded-lg"' + (st.employees.length && st.employees.length < 15 ? ' open' : '') + '>' +
          '<summary class="px-3 py-2 text-sm font-semibold cursor-pointer">' + esc(st.stationName) + ' - ' + st.eligibleCount + '/' + st.employees.length + ' cán bộ đủ điều kiện</summary>' +
          (st.employees.length ? '<div class="overflow-x-auto"><table class="w-full text-xs" style="min-width:760px"><tbody>' + st.employees.map(function (e) {
            return '<tr class="border-t border-slate-100' + (e.eligible ? '' : ' text-slate-400') + '"><td class="px-2 py-1">' + esc(e.code) + '</td>' +
              '<td class="px-2 py-1 font-medium">' + esc(e.fullName) + (e.seconded ? ' ' + badge('Điều động', 'bg-indigo-100 text-indigo-800') : '') + '</td>' +
              '<td class="px-2 py-1">' + esc([e.departmentName, e.workplaceName].filter(Boolean).join(' › ') || '—') + '</td>' +
              '<td class="px-2 py-1">' + esc(e.groups.join(', ') || '—') + '</td>' +
              '<td class="px-2 py-1">' + esc(e.allowedShifts.length ? e.allowedShifts.join(', ') : 'Mọi ca') + '</td>' +
              '<td class="px-2 py-1">' + (e.eligible ? badge('Đủ điều kiện', 'bg-emerald-50 text-emerald-700') : esc(e.reason)) + '</td></tr>';
          }).join('') + '</tbody></table></div>' : '<p class="px-3 pb-2 text-xs text-slate-400">Chưa có cán bộ nào gắn với điểm trạm này.</p>') + '</details>';
      }).join('') || emptyBox('Chưa có điểm trạm.'));

    var secRows = (sc.secondments || []).map(function (s) {
      return '<tr class="border-t border-slate-100' + (s.status === 'REVOKED' ? ' opacity-60' : '') + '"><td class="px-2 py-1.5 font-medium">' + esc(s.employeeName) + '</td>' +
        '<td class="px-2 py-1.5 text-xs">' + esc(s.homeStationName || '—') + ' → <strong>' + esc(s.stationName) + '</strong>' + (s.workplaceName ? ' › ' + esc(s.workplaceName) : '') + '</td>' +
        '<td class="px-2 py-1.5 text-xs">' + esc(fmtDateVN(s.validFrom)) + ' → ' + esc(fmtDateVN(s.validTo)) + '</td>' +
        '<td class="px-2 py-1.5 text-xs">' + esc(s.decisionRef || '—') + '<div class="text-slate-500">' + esc(s.reason) + '</div></td>' +
        '<td class="px-2 py-1.5">' + badge({ PENDING: 'Chờ xác nhận', APPROVED: 'Đã xác nhận', REVOKED: 'Đã thu hồi' }[s.status] || s.status,
          STATUS_CLASS[s.status === 'REVOKED' ? 'CANCELLED' : s.status] || 'bg-slate-100') +
        (s.approvedByName ? '<div class="text-[11px] text-slate-500">' + esc(s.approvedByName) + '</div>' : '') + '</td>' +
        '<td class="px-2 py-1.5 text-right whitespace-nowrap">' + (sc.canApproveSecondment
          ? (s.status !== 'APPROVED' && s.status !== 'REVOKED' ? smallBtn('sec-approve', s.id, 'Xác nhận', 'text-emerald-700') : '') +
            (s.status !== 'REVOKED' ? smallBtn('sec-revoke', s.id, 'Thu hồi', 'text-red-600') : '')
          : '') + '</td></tr>';
    }).join('');
    var secs = adminCard('6. Điều động / trực chéo giữa các điểm trạm',
      '<button type="button" data-cc-act="sec-new" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg text-xs font-semibold"><i class="fas fa-plus mr-1"></i>Lập quyết định điều động</button>',
      tableWrap([{ label: 'Cán bộ' }, { label: 'Từ → điểm trạm nhận' }, { label: 'Thời gian' }, { label: 'Số quyết định / lý do' }, { label: 'Trạng thái' }, { label: '', align: 'text-right' }], secRows, 820) +
      '<p class="text-[11px] text-slate-500 mt-2">Cán bộ chỉ được phân trực ngoài điểm trạm chính khi quyết định điều động đã được Quản trị hệ thống xác nhận, trong đúng khoảng ngày ghi nhận.</p>');

    host.innerHTML = back + scope + catalogs + groups + rules + elig + secs;
  }

  function scopeData() { return S.scope || {}; }
  function reloadScopePanel() { loadRosterScopePanel(el('ccAdminBody'), rosterPeriod()); }

  function saveScopeSettings() {
    var box = el('ccScopeForm');
    if (!box) return;
    var val = function (name) { var n = qs('[name="' + name + '"]', box); return n ? n.value : ''; };
    var mode = qs('[name="scopeMode"]:checked', box);
    var g = scopeData().general || rosterRules();
    var rules = {};
    Object.keys(g).forEach(function (k) { rules[k] = g[k]; });
    rules.scopeMode = mode ? mode.value : 'STATION';
    rules.allowMultiGroup = qs('[name="allowMultiGroup"]', box).checked;
    rules.strategy = val('strategy');
    rules.minRestDays = num(val('minRestDays'), 0);
    rules.minRestHours = num(val('minRestHours'), 0);
    rules.maxPerMonth = num(val('maxPerMonth'), 0);
    rules.maxWeekendHolidayPerMonth = num(val('maxWeekendHolidayPerMonth'), 0);
    rules.skipOnLeave = true;
    rules.relaxWhenShort = false;
    api('admin', { body: { action: 'roster_rules_save', rules: rules } }).then(function (data) {
      toast(data.message, 'success');
      if (S.rosterData) S.rosterData.rules = data.rules;
      reloadScopePanel();
    }).catch(fail);
  }

  function departmentOptions(emptyLabel) {
    return [{ value: '', label: emptyLabel || '-- Không chọn --' }].concat((scopeData().departments || [])
      .filter(function (d) { return d.status === 'ACTIVE'; })
      .map(function (d) { return { value: d.id, label: d.name }; }));
  }

  function openWorkplaceForm(id) {
    var w = (scopeData().workplaces || []).filter(function (x) { return x.id === id; })[0] || {};
    var html =
      '<div class="grid md:grid-cols-2 gap-x-3">' +
      field('Mã nơi làm việc', input('code', w.code || '', 'text', 'required'), 'Ví dụ: PK1, TIEMCHUNG.') +
      field('Tên nơi làm việc', input('name', w.name || '', 'text', 'required')) +
      field('Thuộc điểm trạm', select('stationCode', stationOptions('-- Chọn điểm trạm --'), w.stationCode || '')) +
      field('Khoa/phòng (tuỳ chọn)', select('departmentId', departmentOptions(), w.departmentId || '')) +
      field('Thứ tự hiển thị', input('displayOrder', w.displayOrder || 0, 'number')) +
      field('Trạng thái', select('status', [{ value: 'ACTIVE', label: 'Đang dùng' }, { value: 'INACTIVE', label: 'Ngừng' }], w.status || 'ACTIVE')) +
      '</div>' + field('Ghi chú', input('note', w.note || '')) + submitRow(id ? 'Lưu thay đổi' : 'Thêm nơi làm việc');
    openModal(id ? 'Sửa nơi làm việc' : 'Thêm nơi làm việc', html, function () {
      var v = modalValues();
      v.action = 'workplace_save';
      if (id) v.id = id;
      runModalAction('Đang lưu...', api('admin', { body: v })).then(function (data) { toast(data.message, 'success'); reloadScopePanel(); }).catch(fail);
    });
  }

  function employeeChoices(filterStation) {
    return (scopeData().employees || []).filter(function (e) { return e.status === 'ACTIVE'; }).map(function (e) {
      return { value: e.id, label: e.fullName + ' (' + e.code + ')' + (e.stationCode ? ' - ' + stationLabel(e.stationCode) : ' - chưa gắn trạm'), station: e.stationCode };
    }).sort(function (a, b) {
      if (filterStation) {
        var da = a.station === filterStation ? 0 : 1;
        var db2 = b.station === filterStation ? 0 : 1;
        if (da !== db2) return da - db2;
      }
      return 0;
    });
  }

  function openGroupForm(id) {
    var gr = (scopeData().groups || []).filter(function (x) { return x.id === id; })[0] || {};
    var html =
      '<div class="grid md:grid-cols-2 gap-x-3">' +
      field('Mã nhóm trực', input('code', gr.code || '', 'text', 'required')) +
      field('Tên nhóm trực', input('name', gr.name || '', 'text', 'required')) +
      field('Thuộc điểm trạm', select('stationCode', stationOptions('-- Chọn điểm trạm --'), gr.stationCode || '')) +
      field('Trạng thái', select('status', [{ value: 'ACTIVE', label: 'Đang dùng' }, { value: 'INACTIVE', label: 'Ngừng' }], gr.status || 'ACTIVE')) +
      '</div>' + field('Ghi chú', input('note', gr.note || '')) +
      '<p class="text-xs font-semibold text-slate-600 mb-1">Thành viên được phê duyệt</p>' +
      checkList('data-cc-gmember', employeeChoices(gr.stationCode), gr.memberIds || [], 'Chưa có cán bộ.') +
      '<p class="text-[11px] text-slate-500 mt-1">' + (scopeData().general && scopeData().general.allowMultiGroup
        ? 'Cấu hình đang cho phép một cán bộ thuộc nhiều nhóm trực.'
        : 'Cấu hình chưa cho phép thuộc nhiều nhóm: cán bộ đã ở nhóm khác sẽ bị từ chối.') + '</p>' +
      submitRow(id ? 'Lưu nhóm trực' : 'Thêm nhóm trực');
    openModal(id ? 'Sửa nhóm trực' : 'Thêm nhóm trực', html, function () {
      var v = modalValues();
      v.action = 'duty_group_save';
      v.memberIds = checkedValues('data-cc-gmember');
      if (id) v.id = id;
      runModalAction('Đang lưu...', api('admin', { body: v })).then(function (data) { toast(data.message, 'success'); reloadScopePanel(); }).catch(fail);
    });
  }

  function openDutyRuleForm(id) {
    var sc = scopeData();
    var r = (sc.rules || []).filter(function (x) { return x.id === id; })[0] || {};
    var mode = (sc.general && sc.general.scopeMode) || 'STATION';
    var needDept = mode === 'DEPARTMENT' || mode === 'COMBINED';
    var needWp = mode === 'WORKPLACE' || mode === 'COMBINED';
    var shifts = (sc.shifts || []).filter(function (s) { return s.status === 'ACTIVE' || s.id === r.shiftId; });
    var hc = r.weekdayHeadcount || [1, 1, 1, 1, 1, 1, 1];
    var groups = [{ value: '', label: '-- Không giới hạn theo nhóm --' }].concat((sc.groups || [])
      .filter(function (g) { return g.status === 'ACTIVE' || g.id === r.dutyGroupId; })
      .map(function (g) { return { value: g.id, label: g.name + ' (' + g.stationName + ')' }; }));
    var html =
      '<p class="text-xs text-slate-500 mb-3">Phạm vi đang chọn: <strong>' + esc(SCOPE_MODE_LABEL[mode]) + '</strong>' +
      (needDept || needWp ? ' - bắt buộc có ' + [needDept ? 'khoa/phòng' : '', needWp ? 'nơi làm việc' : ''].filter(Boolean).join(' và ') : '') + '.</p>' +
      '<div class="grid md:grid-cols-2 gap-x-3">' +
      field('Tên quy tắc', input('name', r.name || '', 'text', 'required'), 'Ví dụ: Trực đêm - Trạm A.') +
      field('Loại ca trực', select('shiftId', shifts.map(function (s) { return { value: s.id, label: s.name + ' (' + s.startTime + ' - ' + s.endTime + ')' }; }), r.shiftId || (shifts[0] && shifts[0].id))) +
      field('Điểm trạm áp dụng', select('stationCode', stationOptions('-- Chọn điểm trạm --'), r.stationCode || rosterFilter().station || '', 'data-cc-stationfor="workplaceId"')) +
      field('Khoa/phòng áp dụng' + (needDept ? ' *' : ''), select('departmentId', departmentOptions(needDept ? '-- Chọn khoa/phòng --' : '-- Mọi khoa/phòng --'), r.departmentId || '')) +
      field('Nơi làm việc áp dụng' + (needWp ? ' *' : ''), workplaceSelect('workplaceId', r.stationCode || '', r.workplaceId || '', needWp ? '-- Chọn nơi làm việc --' : '-- Mọi nơi làm việc --')) +
      field('Nhóm trực', select('dutyGroupId', groups, r.dutyGroupId || '')) +
      field('Ngày bắt đầu áp dụng', input('effectiveFrom', r.effectiveFrom || (rosterPeriod() + '-01'), 'date', 'required')) +
      field('Ngày kết thúc (để trống = không hạn)', input('effectiveTo', r.effectiveTo || '', 'date')) +
      '</div>' +
      '<p class="text-xs font-semibold text-slate-600 mb-1">Số người cần bố trí theo ngày trong tuần</p>' +
      '<div class="grid grid-cols-4 md:grid-cols-8 gap-2 mb-3">' + WEEKDAY_SHORT.map(function (d, i) {
        return '<div><label class="block text-[11px] text-slate-500 text-center">' + esc(d) + '</label>' + input('hc' + i, num(hc[i], 0), 'number', 'min="0" max="20"') + '</div>';
      }).join('') +
      '<div><label class="block text-[11px] text-slate-500 text-center">Lễ/Tết</label>' + input('holidayHeadcount', r.holidayHeadcount === null || r.holidayHeadcount === undefined ? '' : r.holidayHeadcount, 'number', 'min="0" max="20" placeholder="theo thứ"') + '</div>' +
      '</div>' +
      '<p class="text-xs font-semibold text-slate-600 mb-1">Danh sách cán bộ đủ điều kiện <span class="font-normal text-slate-400">(không chọn = mọi cán bộ khớp phạm vi)</span></p>' +
      checkList('data-cc-relig', employeeChoices(r.stationCode), r.eligibleEmployeeIds || [], 'Chưa có cán bộ.') +
      '<label class="flex items-center gap-2 mt-2 mb-3 text-sm"><input type="checkbox" name="allowCrossStation" class="w-4 h-4"' + (r.allowCrossStation ? ' checked' : '') + '>' +
      '<span>Cho phép cán bộ điểm trạm khác <strong>có tên trong danh sách trên</strong> trực tại điểm này (trực chéo đã được phê duyệt)</span></label>' +
      '<div class="grid md:grid-cols-4 gap-x-3">' +
      field('Tối đa suất / tháng', input('maxPerMonth', r.maxPerMonth === null || r.maxPerMonth === undefined ? '' : r.maxPerMonth, 'number', 'min="0" max="31" placeholder="theo chung"')) +
      field('Tối đa cuối tuần, lễ', input('maxWeekendHolidayPerMonth', r.maxWeekendHolidayPerMonth === null || r.maxWeekendHolidayPerMonth === undefined ? '' : r.maxWeekendHolidayPerMonth, 'number', 'min="0" max="31" placeholder="theo chung"')) +
      field('Độ ưu tiên', input('priority', num(r.priority, 0), 'number', 'min="-100" max="100"')) +
      field('Trạng thái', select('status', [{ value: 'ACTIVE', label: 'Kích hoạt' }, { value: 'LOCKED', label: 'Khoá' }], r.status || 'ACTIVE')) +
      '</div>' + field('Ghi chú', input('note', r.note || '')) +
      submitRow(id ? 'Lưu quy tắc' : 'Thêm quy tắc');
    openModal(id ? 'Sửa quy tắc phân trực' : 'Thêm quy tắc phân trực', html, function () {
      var v = modalValues();
      var body = {
        action: 'duty_rule_save', name: v.name, shiftId: v.shiftId, stationCode: v.stationCode, departmentId: v.departmentId,
        workplaceId: v.workplaceId, dutyGroupId: v.dutyGroupId, effectiveFrom: v.effectiveFrom, effectiveTo: v.effectiveTo,
        weekdayHeadcount: [0, 1, 2, 3, 4, 5, 6].map(function (i) { return num(v['hc' + i], 0); }),
        holidayHeadcount: v.holidayHeadcount, eligibleEmployeeIds: checkedValues('data-cc-relig'),
        allowCrossStation: !!v.allowCrossStation, maxPerMonth: v.maxPerMonth, maxWeekendHolidayPerMonth: v.maxWeekendHolidayPerMonth,
        priority: num(v.priority, 0), status: v.status, note: v.note
      };
      if (!body.stationCode) return toast('Chọn điểm trạm áp dụng.', 'warn');
      if (id) body.id = id;
      runModalAction('Đang lưu...', api('admin', { body: body })).then(function (data) { toast(data.message, 'success'); reloadScopePanel(); }).catch(fail);
    });
  }

  function openSecondmentForm() {
    var html =
      '<p class="text-xs text-slate-500 mb-3">' + (scopeData().canApproveSecondment
        ? 'Bạn là Quản trị hệ thống: quyết định có hiệu lực ngay khi lưu.'
        : 'Đề nghị sẽ chờ Quản trị hệ thống xác nhận trước khi có hiệu lực.') + '</p>' +
      field('Cán bộ được điều động', select('employeeId', employeeChoices(''), '')) +
      '<div class="grid md:grid-cols-2 gap-x-3">' +
      field('Điểm trạm nhận', select('stationCode', stationOptions('-- Chọn điểm trạm --'), '', 'data-cc-stationfor="workplaceId"')) +
      field('Nơi làm việc (tuỳ chọn)', workplaceSelect('workplaceId', '', '', '-- Không chỉ định --')) +
      field('Từ ngày', input('validFrom', rosterPeriod() + '-01', 'date', 'required')) +
      field('Đến ngày', input('validTo', '', 'date', 'required')) +
      field('Số quyết định', input('decisionRef', '')) +
      field('Lý do', input('reason', '')) +
      '</div>' + submitRow(scopeData().canApproveSecondment ? 'Lưu & xác nhận' : 'Gửi đề nghị');
    openModal('Quyết định điều động trực', html, function () {
      var v = modalValues();
      v.action = 'secondment_save';
      runModalAction('Đang lưu...', api('admin', { body: v })).then(function (data) { toast(data.message, 'success'); reloadScopePanel(); }).catch(fail);
    });
  }

  function scopeAction(action, id, message, label, extra) {
    var send = function () {
      var body = { action: action, id: id };
      Object.keys(extra || {}).forEach(function (k) { body[k] = extra[k]; });
      api('admin', { body: body }).then(function (data) {
        closeModal();
        toast(data.message, 'success');
        reloadScopePanel();
      }).catch(fail);
    };
    if (message) confirmBox(message, send, label);
    else send();
  }

  // --- Xoá toàn bộ lịch trực tháng -----------------------------------------

  /** "2026-09" → "09/2026", đúng chuỗi máy chủ yêu cầu gõ lại để xác nhận. */
  function monthYearLabel(period) {
    return String(period).slice(5, 7) + '/' + String(period).slice(0, 4);
  }

  function openRosterClear() {
    // Chỉ xoá đúng tháng đang hiển thị: tháng vừa chọn mà chưa bấm "Xem lịch" thì dừng.
    var period = S.rosterData && S.rosterData.period;
    if (!period) return toast('Hãy xem lịch trực của tháng cần xoá trước.', 'warn');
    if (rosterPeriod() !== period) {
      return toast('Tháng đang chọn khác tháng đang hiển thị. Hãy bấm "Xem lịch" trước khi xoá.', 'warn');
    }
    var btn = el('ccRosterClearBtn');
    if (btn) btn.disabled = true;
    api('admin', { query: { view: 'roster_clear_preview', period: period } }).then(function (p) {
      showRosterClearPreview(period, p);
    }).catch(fail).then(function () {
      if (btn) btn.disabled = false;
    });
  }

  function showRosterClearPreview(period, p) {
    var label = monthYearLabel(period);
    var snapshots = (p.snapshots || []).map(function (sn) {
      return '<li class="flex items-center justify-between gap-2 py-1 border-t border-slate-100">' +
        '<span class="text-xs text-slate-600">' + esc(fmtTimestamp(sn.createdAt)) + ' - ' + esc(sn.createdByName || '') +
        ' - ' + sn.rowCount + ' suất</span>' +
        (sn.restoredAt
          ? '<span class="text-[11px] text-slate-400">đã khôi phục</span>'
          : '<button type="button" data-cc-act="roster-restore" data-id="' + esc(sn.id) + '" data-period="' + esc(period) +
            '" class="px-2 py-1 bg-slate-100 hover:bg-slate-200 rounded text-xs"><i class="fas fa-rotate-left mr-1"></i>Khôi phục</button>') +
        '</li>';
    }).join('');
    var backups = snapshots
      ? '<div class="mt-3"><p class="text-xs font-semibold text-slate-600 mb-1">Bản sao lưu lịch đã xoá của tháng này</p><ul>' + snapshots + '</ul></div>'
      : '';

    if (p.locked) {
      return openModal('Xóa lịch trực tháng ' + label,
        '<p class="text-sm text-slate-700">Bảng công tháng ' + esc(label) + ' đã khoá nên không xoá được lịch trực.</p>' + backups +
        '<div class="pt-3 mt-3 border-t border-slate-200"><button type="button" data-cc-act="modal-cancel" class="px-4 py-2 bg-slate-100 rounded-lg text-sm">Đóng</button></div>', null);
    }
    if (!p.records) {
      return openModal('Xóa lịch trực tháng ' + label,
        '<p class="text-sm text-slate-700">Tháng ' + esc(label) + ' không có suất trực nào có thể xoá' +
        (p.kept ? ' (' + p.kept + ' suất đã phát sinh chấm trực được giữ nguyên)' : '') + '.</p>' + backups +
        '<div class="pt-3 mt-3 border-t border-slate-200"><button type="button" data-cc-act="modal-cancel" class="px-4 py-2 bg-slate-100 rounded-lg text-sm">Đóng</button></div>', null);
    }

    var html =
      '<p class="text-sm text-slate-700 mb-3">Xoá toàn bộ lịch trực đã phân của <strong>tháng ' + esc(label) + '</strong>. Lịch các tháng khác không bị ảnh hưởng.</p>' +
      '<div class="grid grid-cols-2 gap-2 mb-3">' +
      '<div class="px-3 py-2 rounded-lg bg-red-50 border border-red-100"><p class="text-[11px] text-red-700">Số ngày trực bị xoá</p><p class="text-lg font-bold text-red-800">' + p.days + '</p></div>' +
      '<div class="px-3 py-2 rounded-lg bg-red-50 border border-red-100"><p class="text-[11px] text-red-700">Số lượt trực bị xoá</p><p class="text-lg font-bold text-red-800">' + p.duties + '</p></div>' +
      '</div>' +
      '<ul class="text-xs text-slate-600 space-y-1 list-disc pl-5 mb-2">' +
      '<li>Ảnh hưởng ' + p.employees + ' cán bộ; mỗi người sẽ nhận thông báo lịch được lập lại.</li>' +
      (p.cancelledRecords ? '<li>Dọn kèm ' + p.cancelledRecords + ' bản ghi suất trực đã huỷ trước đó.</li>' : '') +
      (p.kept ? '<li class="text-amber-700"><strong>Giữ nguyên ' + p.kept + ' suất trực</strong> đã phát sinh chấm trực hoặc đang chờ duyệt điều chỉnh công - các suất này phải xử lý theo quy trình điều chỉnh riêng.</li>' : '') +
      (p.pendingSwapRequests ? '<li>Huỷ ' + p.pendingSwapRequests + ' đề nghị đổi ca đang chờ duyệt của các suất bị xoá.</li>' : '') +
      '<li>Không xoá cán bộ, bộ phận, tài khoản, vai trò, ca trực, quy tắc phân lịch, ngày nghỉ lễ và dữ liệu chấm công.</li>' +
      '<li>Hệ thống tự lưu bản sao lưu trước khi xoá để có thể khôi phục.</li>' +
      '</ul>' + backups +
      '<div class="flex gap-2 pt-3 border-t border-slate-200 mt-3">' +
      '<button type="button" data-cc-act="modal-submit" class="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-semibold">Tiếp tục</button>' +
      '<button type="button" data-cc-act="modal-cancel" class="px-4 py-2 bg-slate-100 hover:bg-slate-200 rounded-lg text-sm">Huỷ</button></div>';
    openModal('Xóa toàn bộ lịch trực tháng ' + label, html, function () { confirmRosterClear(period, p); });
  }

  /** Xác nhận lần cuối: gõ lại đúng tháng/năm mới được xoá. */
  function confirmRosterClear(period, p) {
    var label = monthYearLabel(period);
    var html =
      '<p class="text-sm text-slate-700 mb-2">Thao tác này xoá <strong>' + p.duties + ' lượt trực</strong> trong <strong>' + p.days +
      ' ngày</strong> của tháng ' + esc(label) + '.</p>' +
      field('Gõ "' + label + '" để xác nhận', input('confirm', '', 'text', 'autocomplete="off" placeholder="' + esc(label) + '"')) +
      '<div class="flex gap-2 pt-3 border-t border-slate-200 mt-3">' +
      '<button type="button" data-cc-act="modal-submit" class="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-semibold disabled:opacity-60">Xóa lịch trực tháng ' + esc(label) + '</button>' +
      '<button type="button" data-cc-act="modal-cancel" class="px-4 py-2 bg-slate-100 hover:bg-slate-200 rounded-lg text-sm">Huỷ</button></div>';
    openModal('Xác nhận lần cuối', html, function () {
      var typed = String(modalValues().confirm || '').trim();
      if (typed !== label) return toast('Hãy gõ đúng "' + label + '" để xác nhận.', 'warn');
      runModalAction('Đang xoá...', api('admin', {
        body: { action: 'roster_clear_month', period: period, confirm: typed, expectedDuties: p.duties, expectedKept: p.kept }
      })).then(function (data) {
        toast(data.message, 'success', 6000);
        loadAdminRoster(el('ccAdminBody'), period);
      }).catch(fail);
    });
  }

  function restoreRosterSnapshot(period, snapshotId) {
    confirmBox('Khôi phục lịch trực tháng ' + monthYearLabel(period) + ' từ bản sao lưu này? Chỉ thực hiện được khi tháng chưa có lịch trực mới.',
      function () {
        runModalAction('Đang khôi phục...', api('admin', {
          body: { action: 'roster_restore_snapshot', period: period, snapshotId: snapshotId }
        })).then(function (data) {
          toast(data.message, 'success');
          loadAdminRoster(el('ccAdminBody'), period);
        }).catch(fail);
      }, 'Khôi phục');
  }

  function openRosterImportForm() {
    var period = rosterPeriod();
    var html =
      '<p class="text-xs text-slate-500 mb-2">Mở tệp Excel lịch trực, chọn vùng dữ liệu rồi sao chép và dán vào ô dưới. Mỗi dòng ba cột, phân cách bằng dấu Tab (dán từ Excel là đã đúng) hoặc dấu chấm phẩy:</p>' +
      '<pre class="bg-slate-900 text-slate-100 text-[11px] rounded-lg p-3 mb-3 overflow-x-auto">Ngày	Ca trực	Người trực\n5	Trực đêm thường	Nguyễn Văn A\n2026-09-06	TRUC_NGAY	CB02</pre>' +
      '<p class="text-xs text-slate-500 mb-3">Cột ngày nhận cả số ngày trong tháng lẫn dạng đầy đủ. Ca trực và người trực nhận cả mã lẫn tên. Dòng tiêu đề được bỏ qua.</p>' +
      field('Dữ liệu dán từ Excel', textarea('raw', '', 10)) +
      submitRow('Nhập ' + periodLabel(period));
    openModal('Nhập lịch trực từ Excel', html, function () {
      var v = modalValues();
      var rows = [];
      String(v.raw || '').split(/\r?\n/).forEach(function (line) {
        var trimmed = line.trim();
        if (!trimmed) return;
        var cols = trimmed.split(/\t|;/).map(function (c) { return c.trim(); });
        if (cols.length < 3) return;
        // Bỏ dòng tiêu đề: ô đầu không phải ngày.
        if (!/^\d{1,2}$/.test(cols[0]) && !/^\d{4}-\d{2}-\d{2}$/.test(cols[0])) return;
        rows.push({ date: cols[0], shift: cols[1], employee: cols[2], note: cols[3] || '' });
      });
      if (!rows.length) return toast('Không đọc được dòng dữ liệu nào. Kiểm tra lại định dạng.', 'warn');
      api('admin', { body: { action: 'roster_import', period: period, rows: rows } }).then(function (data) {
        closeModal();
        toast(data.message, data.errors && data.errors.length ? 'warn' : 'success');
        if (data.errors && data.errors.length) {
          openModal('Các dòng bị bỏ qua', '<ul class="text-xs text-slate-700 space-y-1 list-disc pl-5">' +
            data.errors.map(function (e) { return '<li>' + esc(e) + '</li>'; }).join('') + '</ul>' +
            '<div class="pt-3 mt-3 border-t border-slate-200"><button type="button" data-cc-act="modal-cancel" class="px-4 py-2 bg-slate-100 rounded-lg text-sm">Đóng</button></div>', null);
        }
        loadAdminRoster(el('ccAdminBody'), period);
      }).catch(fail);
    });
  }

  // --- Khoá bảng công ------------------------------------------------------

  function loadAdminPeriods(host) {
    api('admin', { query: { view: 'periods' } }).then(function (data) {
      var rows = (data.periods || []).map(function (p) {
        return '<tr class="border-t border-slate-100">' +
          '<td class="px-2 py-2 font-medium text-slate-800">' + esc(periodLabel(p.id)) + '</td>' +
          '<td class="px-2 py-2">' + (p.status === 'LOCKED'
            ? badge('Đã khoá', 'bg-slate-800 text-white') : badge('Đang mở', 'bg-emerald-100 text-emerald-800')) + '</td>' +
          '<td class="px-2 py-2 text-xs">' + esc(p.lockedByName || '—') + '</td>' +
          '<td class="px-2 py-2 text-xs">' + esc(fmtTimestamp(p.lockedAt)) + '</td>' +
          '<td class="px-2 py-2 text-xs text-slate-500">' + esc(p.note) + '</td>' +
          '<td class="px-2 py-2 text-right"><button type="button" data-cc-act="' +
          (p.status === 'LOCKED' ? 'period-unlock' : 'period-lock') + '" data-id="' + esc(p.id) +
          '" class="px-2 py-1 text-xs ' + (p.status === 'LOCKED' ? 'text-emerald-700' : 'text-red-700') + ' hover:underline">' +
          (p.status === 'LOCKED' ? 'Mở lại kỳ' : 'Khoá kỳ') + '</button></td></tr>';
      }).join('');
      host.innerHTML = adminCard('Khoá bảng công theo kỳ',
        '<button type="button" data-cc-act="period-lock-new" class="px-3 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-xs font-semibold">' +
        '<i class="fas fa-lock mr-1"></i>Khoá một kỳ khác</button>',
        '<p class="text-xs text-slate-500 mb-3">Khoá kỳ là bước chốt số liệu cuối tháng: sau khi khoá, mọi lượt chấm công, chấm trực, điều chỉnh và ghi nhận nghỉ phép trong kỳ đó đều bị từ chối, kể cả thao tác của Quản trị. Mở lại kỳ vẫn được nhưng việc đó có ghi vào lịch sử thao tác.</p>' +
        tableWrap([
          { label: 'Kỳ' }, { label: 'Trạng thái' }, { label: 'Người khoá' },
          { label: 'Thời điểm' }, { label: 'Ghi chú' }, { label: '', align: 'text-right' }
        ], rows));
    }).catch(function (err) {
      host.innerHTML = emptyBox(err.message || 'Không tải được trạng thái các kỳ.');
      fail(err);
    });
  }

  function openPeriodLock(period, lock) {
    var wanted = period || currentPeriod();
    openModal(lock ? 'Khoá bảng công' : 'Mở lại bảng công',
      (period ? '<p class="text-sm text-slate-700 mb-3">Kỳ <strong>' + esc(periodLabel(wanted)) + '</strong>.</p>'
        : field('Kỳ cần khoá', input('period', wanted, 'month'))) +
      field('Ghi chú', textarea('note', lock ? 'Chốt số liệu cuối tháng.' : 'Mở lại để bổ sung số liệu.', 2)) +
      submitRow(lock ? 'Khoá kỳ' : 'Mở lại kỳ'),
      function () {
        var v = modalValues();
        api('admin', {
          body: {
            action: lock ? 'period_lock' : 'period_unlock',
            period: period || v.period, note: v.note
          }
        }).then(function (data) {
          closeModal();
          toast(data.message, 'success');
          renderAdmin();
        }).catch(fail);
      });
  }

  // --- Lịch sử thao tác ----------------------------------------------------

  function loadAdminAudits(host) {
    api('admin', { query: { view: 'audits', limit: 200 } }).then(function (data) {
      var rows = (data.audits || []).map(function (a) {
        return '<tr class="border-t border-slate-100">' +
          '<td class="px-2 py-2 text-xs whitespace-nowrap">' + esc(fmtTimestamp(a.ts)) + '</td>' +
          '<td class="px-2 py-2 text-xs font-medium">' + esc(a.actorName || a.actorUsername) + '</td>' +
          '<td class="px-2 py-2 text-xs">' + esc(a.entity) + '</td>' +
          '<td class="px-2 py-2 text-xs font-semibold text-medical-700">' + esc(a.action) + '</td>' +
          '<td class="px-2 py-2 text-[11px] text-slate-500 max-w-xs truncate" title="' + esc(a.newValue) + '">' +
          esc(a.newValue || a.oldValue || '') + '</td>' +
          '<td class="px-2 py-2 text-[11px] text-slate-400">' + esc(a.ip) + '</td></tr>';
      }).join('');
      host.innerHTML = adminCard('Lịch sử thao tác (200 dòng gần nhất)', '',
        '<p class="text-xs text-slate-500 mb-3">Mọi thao tác sửa dữ liệu, duyệt đơn, khoá kỳ và đổi cấu hình đều được ghi lại kèm người thực hiện, thời điểm và giá trị trước - sau.</p>' +
        tableWrap([
          { label: 'Thời điểm' }, { label: 'Người thực hiện' }, { label: 'Đối tượng' },
          { label: 'Thao tác' }, { label: 'Nội dung' }, { label: 'IP' }
        ], rows, 900));
    }).catch(function (err) {
      host.innerHTML = emptyBox(err.message || 'Không tải được lịch sử thao tác.');
      fail(err);
    });
  }

  var ADMIN_LOADERS = {
    employees: loadAdminEmployees,
    departments: loadAdminDepartments,
    roles: loadAdminRoles,
    accounts: loadAdminAccounts,
    worktime: loadAdminWorkTime,
    shifts: loadAdminShifts,
    holidays: loadAdminHolidays,
    symbols: loadAdminSymbols,
    roster: function (host) { S.rosterPanel = null; loadAdminRoster(host, null); },
    periods: loadAdminPeriods,
    audits: loadAdminAudits
  };

  // =========================================================================
  //  BÁO CÁO THÁNG (mục IX, X) + XUẤT EXCEL (XI) + XUẤT PDF (XII)
  // =========================================================================

  var REPORT_KINDS = {
    timesheet: 'BẢNG CHẤM CÔNG THÁNG',
    duty: 'BẢNG TỔNG HỢP CHẤM TRỰC THÁNG',
    combined: 'BẢNG CHẤM CÔNG VÀ CHẤM TRỰC'
  };

  /** Chuẩn bị các ô chọn của khung báo cáo. Chỉ chạy một lần cho mỗi phiên. */
  function initReportFilters() {
    var monthSel = el('ccReportMonth');
    var yearSel = el('ccReportYear');
    if (monthSel.options.length) return;
    var parts = vnParts();
    var thisYear = num(parts.year, 2026);
    for (var m = 1; m <= 12; m++) {
      monthSel.appendChild(optionNode(String(m), MONTH_NAMES[m - 1]));
    }
    for (var y = thisYear + 1; y >= thisYear - 5; y--) {
      yearSel.appendChild(optionNode(String(y), 'Năm ' + y));
    }
    monthSel.value = String(num(parts.month, 1));
    yearSel.value = String(thisYear);
  }

  function optionNode(value, label) {
    var o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    return o;
  }

  /** Bộ phận: Quản trị và Phụ trách chọn được, Cán bộ chỉ thấy số liệu của mình. */
  function fillReportDepartments() {
    var sel = el('ccReportDepartment');
    var keep = sel.value;
    sel.innerHTML = '';
    sel.appendChild(optionNode('', 'Toàn trạm'));
    (S.departments || []).forEach(function (d) {
      sel.appendChild(optionNode(d.id, d.name));
    });
    if (keep) sel.value = keep;
  }

  function loadReports() {
    initReportFilters();
    if (!S.departments.length && S.role !== 'STAFF') {
      api('admin', { query: { view: 'departments' } }).then(function (data) {
        S.departments = data.departments || [];
        fillReportDepartments();
      }).catch(function () { /* Không có quyền đọc danh mục thì để trống Toàn trạm. */ });
    } else {
      fillReportDepartments();
    }
    if (S.report) renderReport(); else runReport();
  }

  function runReport() {
    var kind = el('ccReportKind').value || 'combined';
    var month = el('ccReportMonth').value;
    var year = el('ccReportYear').value;
    var departmentId = el('ccReportDepartment').value;
    var table = el('ccReportTable');
    table.innerHTML = spinner('Đang tổng hợp số liệu...');
    el('ccReportMeta').innerHTML = '';

    var query = { view: kind, month: month, year: year };
    if (departmentId) query.departmentId = departmentId;
    api('reports', { query: query }).then(function (data) {
      S.report = data;
      S.report.kind = kind;
      renderReport();
    }).catch(function (err) {
      S.report = null;
      table.innerHTML = emptyBox(err.message || 'Không lập được báo cáo.');
      fail(err);
    });
  }

  function renderReport() {
    var r = S.report;
    if (!r) return;
    var meta = r.meta;
    el('ccReportMeta').innerHTML =
      '<div class="bg-white rounded-2xl shadow-sm p-4">' +
      '<p class="text-xs text-slate-500 uppercase">' + esc(meta.org.parentName) + '</p>' +
      '<p class="font-bold text-slate-800">' + esc(meta.org.name) + '</p>' +
      '<h2 class="text-lg font-black text-medical-700 mt-2">' + esc(r.title) + '</h2>' +
      '<p class="text-sm text-slate-600">' + esc(meta.periodLabel) + ' — ' + esc(meta.scopeLabel) + '</p>' +
      '<div class="flex flex-wrap gap-2 mt-2 text-xs">' +
      badge(r.rows.length + ' cán bộ', 'bg-medical-50 text-medical-800') +
      badge(meta.days.length + ' ngày', 'bg-slate-100 text-slate-700') +
      (meta.locked ? badge('Kỳ đã khoá — số liệu đã chốt', 'bg-slate-800 text-white')
        : badge('Kỳ đang mở — số liệu còn thay đổi', 'bg-amber-100 text-amber-800')) +
      '</div>' +
      '<p class="text-[11px] text-slate-400 mt-2">Người lập biểu: ' + esc(meta.preparedBy) +
      ' — lập lúc ' + esc(meta.preparedAt) + '</p>' +
      (isAdmin() && !meta.locked
        ? '<div class="flex flex-wrap items-center gap-2 mt-3 pt-3 border-t border-slate-100">' +
          '<span class="text-xs font-semibold text-slate-600"><i class="fas fa-sliders mr-1 text-medical-600"></i>Điều chỉnh dữ liệu báo cáo:</span>' +
          '<button type="button" data-cc-act="report-punch-add" class="px-3 py-1.5 bg-medical-600 hover:bg-medical-700 text-white rounded-lg text-xs font-semibold"><i class="fas fa-plus mr-1"></i>Thêm lượt chấm</button>' +
          '<button type="button" data-cc-act="punch-bulk-add" data-period="' + esc(meta.period) + '" class="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold"><i class="fas fa-layer-group mr-1"></i>Chấm hàng loạt</button>' +
          '<button type="button" data-cc-act="report-leave-add" class="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-semibold"><i class="fas fa-calendar-plus mr-1"></i>Ghi nhận nghỉ phép</button>' +
          '<span class="text-[11px] text-slate-400 ml-auto">Bấm vào tên cán bộ hoặc từng ô ngày trong bảng để thêm / sửa / xoá dữ liệu.</span>' +
          '</div>'
        : '') +
      '</div>';

    var html = r.kind === 'timesheet' ? reportTimesheetHtml(r)
      : r.kind === 'duty' ? reportDutyHtml(r) : reportCombinedHtml(r);
    el('ccReportTable').innerHTML = html;
  }

  /** Chú giải ký hiệu, in kèm bảng để người đọc không phải tra cứu. */
  function symbolLegend(sym, leaveTypes) {
    var items = legendItems(sym, leaveTypes);
    return '<div class="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500 mt-3">' +
      items.map(function (it) {
        return '<span><strong class="text-slate-700">' + esc(it[0]) + '</strong> = ' + esc(it[1]) + '</span>';
      }).join('') +
      '<span><strong class="text-slate-700">' + esc(sym.present + sym.separator + sym.duty) +
      '</strong> = vừa làm hành chính vừa trực</span></div>';
  }

  /** Danh sách [ký hiệu, ý nghĩa]: 8 ký hiệu cố định + mọi ký hiệu bổ sung, bỏ trùng. */
  function legendItems(sym, leaveTypes) {
    var items = [
      [sym.present, 'có mặt (công hành chính)'], [sym.halfPresent, 'nửa ngày'],
      [sym.duty, 'trực'], [sym.leave, 'nghỉ phép'], [sym.absent, 'nghỉ không lý do'],
      [sym.missing, 'thiếu lượt chấm'], [sym.holiday, 'ngày lễ'], [sym.weekend, 'cuối tuần']
    ];
    var seen = {};
    items.forEach(function (it) { seen[it[0]] = true; });
    (leaveTypes || []).forEach(function (t) {
      if (!t || !t.symbol || seen[t.symbol]) return;
      seen[t.symbol] = true;
      var wv = Number(t.workValue) || 0;
      items.push([t.symbol, String(t.name || '').toLowerCase() + (wv ? ' (' + fmtNum(wv) + ' công)' : '')]);
    });
    return items;
  }

  function dayHeaderCells(days, cls) {
    return days.map(function (d) {
      return '<th class="px-1 py-1 text-center ' + (DAY_TYPE_CLASS[d.dayType] || '') + ' ' + (cls || '') + '" ' +
        'title="' + esc(d.weekdayName + ', ' + fmtDateVN(d.date) + (d.holidayName ? ' — ' + d.holidayName : '')) + '">' +
        '<div class="font-bold">' + d.day + '</div>' +
        '<div class="text-[9px] font-normal text-slate-500">' + esc(d.weekdayShort) + '</div></th>';
    }).join('');
  }

  function reportTimesheetHtml(r) {
    var days = r.meta.days;
    var sym = r.meta.symbols;
    var head =
      '<thead><tr class="bg-slate-50 text-[10px] uppercase text-slate-500">' +
      '<th class="px-2 py-1 text-center sticky left-0 bg-slate-50 z-10">STT</th>' +
      '<th class="px-2 py-1 text-left sticky left-10 bg-slate-50 z-10 min-w-[10rem]">Họ và tên</th>' +
      '<th class="px-2 py-1 text-left">Chức vụ</th>' +
      '<th class="px-2 py-1 text-left">Bộ phận</th>' +
      dayHeaderCells(days) +
      '<th class="px-2 py-1 text-center bg-medical-50">Tổng ngày công HC</th>' +
      '<th class="px-2 py-1 text-center bg-medical-50">Tổng giờ HC</th>' +
      '<th class="px-2 py-1 text-center bg-amber-50">Nghỉ phép</th>' +
      '<th class="px-2 py-1 text-center bg-amber-50">Nghỉ khác</th>' +
      '<th class="px-2 py-1 text-center bg-indigo-50">Tổng ca trực</th>' +
      '<th class="px-2 py-1 text-center bg-indigo-50">Tổng giờ trực</th>' +
      '<th class="px-2 py-1 text-center bg-indigo-50">Trực ngày thường</th>' +
      '<th class="px-2 py-1 text-center bg-indigo-50">Trực T7, CN</th>' +
      '<th class="px-2 py-1 text-center bg-red-50">Trực lễ, Tết</th>' +
      '<th class="px-2 py-1 text-left min-w-[10rem]">Ghi chú</th>' +
      '</tr></thead>';

    var body = r.rows.map(function (row) {
      var t = row.totals;
      return '<tr class="border-t border-slate-100 hover:bg-slate-50">' +
        '<td class="px-2 py-1 text-center text-slate-500 sticky left-0 bg-white">' + row.index + '</td>' +
        '<td class="px-2 py-1 font-medium text-slate-800 sticky left-10 bg-white whitespace-nowrap">' +
        (isAdmin()
          ? '<button type="button" data-cc-act="report-emp-detail" data-id="' + esc(row.employee.id) + '" data-period="' + esc(r.meta.period) + '" class="text-left hover:text-medical-700 hover:underline">' + esc(row.employee.fullName) + '</button>'
          : esc(row.employee.fullName)) + '</td>' +
        '<td class="px-2 py-1 text-xs">' + esc(row.employee.position) + '</td>' +
        '<td class="px-2 py-1 text-xs">' + esc(row.employee.departmentName) + '</td>' +
        row.days.map(function (d) {
          return '<td class="px-1 py-1 text-center text-[11px] font-semibold ' + (DAY_TYPE_CLASS[d.dayType] || '') +
            (isAdmin() && !r.meta.locked ? ' cursor-pointer hover:ring-1 hover:ring-medical-500' : '') + '" ' +
            (isAdmin() && !r.meta.locked ? 'data-cc-act="report-cell-adjust" data-id="' + esc(row.employee.id) + '" data-date="' + esc(d.date) + '" data-period="' + esc(r.meta.period) + '" ' : '') +
            'title="' + esc(dayTooltip(d)) + '">' + esc(d.symbol) + '</td>';
        }).join('') +
        '<td class="px-2 py-1 text-center font-bold bg-medical-50">' + esc(fmtNum(t.adminDays)) + '</td>' +
        '<td class="px-2 py-1 text-center bg-medical-50">' + esc(fmtNum(t.adminHours)) + '</td>' +
        '<td class="px-2 py-1 text-center bg-amber-50">' + esc(fmtNum(t.annualLeaveDays)) + '</td>' +
        '<td class="px-2 py-1 text-center bg-amber-50">' + esc(fmtNum(t.otherLeaveDays)) + '</td>' +
        '<td class="px-2 py-1 text-center font-bold bg-indigo-50">' + t.dutyShifts + '</td>' +
        '<td class="px-2 py-1 text-center bg-indigo-50">' + esc(fmtNum(t.dutyHours)) + '</td>' +
        '<td class="px-2 py-1 text-center bg-indigo-50">' + t.dutyWeekday + '</td>' +
        '<td class="px-2 py-1 text-center bg-indigo-50">' + t.dutyWeekend + '</td>' +
        '<td class="px-2 py-1 text-center bg-red-50">' + t.dutyHoliday + '</td>' +
        '<td class="px-2 py-1 text-[11px] text-slate-500">' + esc(row.note || '') + '</td>' +
        '</tr>';
    }).join('');

    var g = r.grandTotals;
    var foot = '<tfoot><tr class="border-t-2 border-slate-300 bg-slate-100 font-bold text-xs">' +
      '<td class="px-2 py-2 text-center sticky left-0 bg-slate-100"></td>' +
      '<td class="px-2 py-2 sticky left-10 bg-slate-100">TỔNG CỘNG</td>' +
      '<td colspan="2"></td>' +
      '<td colspan="' + days.length + '"></td>' +
      '<td class="px-2 py-2 text-center">' + esc(fmtNum(g.adminDays)) + '</td>' +
      '<td class="px-2 py-2 text-center">' + esc(fmtNum(g.adminHours)) + '</td>' +
      '<td class="px-2 py-2 text-center">' + esc(fmtNum(g.annualLeaveDays)) + '</td>' +
      '<td class="px-2 py-2 text-center">' + esc(fmtNum(g.otherLeaveDays)) + '</td>' +
      '<td class="px-2 py-2 text-center">' + g.dutyShifts + '</td>' +
      '<td class="px-2 py-2 text-center">' + esc(fmtNum(g.dutyHours)) + '</td>' +
      '<td class="px-2 py-2 text-center">' + g.dutyWeekday + '</td>' +
      '<td class="px-2 py-2 text-center">' + g.dutyWeekend + '</td>' +
      '<td class="px-2 py-2 text-center">' + g.dutyHoliday + '</td>' +
      '<td></td></tr></tfoot>';

    return reportShell(head + '<tbody>' + body + '</tbody>' + foot, 1600) +
      symbolLegend(sym, r.meta.leaveTypes) +
      (g.convertedAdminDays ? '<p class="text-[11px] text-purple-700 mt-2">Trong kỳ có ' + esc(fmtNum(g.convertedAdminDays)) +
        ' ngày công quy đổi (từ ca trực hoặc ký hiệu như công tác, đi học) theo quy định của đơn vị. Con số này KHÔNG nằm trong cột Tổng ngày công hành chính.</p>' : '');
  }

  function dayTooltip(d) {
    var bits = [fmtDateVN(d.date)];
    if (d.firstIn) bits.push('vào ' + d.firstIn);
    if (d.lastOut) bits.push('ra ' + d.lastOut);
    if (d.adminHours) bits.push(fmtNum(d.adminHours) + ' giờ HC');
    if (d.dutyNames && d.dutyNames.length) bits.push('trực: ' + d.dutyNames.join(', '));
    else if (d.dutyShifts) bits.push(d.dutyShifts + ' ca trực');
    if (d.leaveType) bits.push('nghỉ: ' + leaveTypeName(d.leaveType));
    if (d.late) bits.push('đi muộn');
    if (d.earlyLeave) bits.push('về sớm');
    if (d.missing) bits.push('thiếu lượt chấm');
    return bits.join(' — ');
  }

  function reportDutyHtml(r) {
    var head = '<thead><tr class="bg-slate-50 text-[10px] uppercase text-slate-500">' +
      '<th class="px-2 py-1 text-center">STT</th>' +
      '<th class="px-2 py-1 text-left">Họ và tên</th>' +
      '<th class="px-2 py-1 text-left">Bộ phận</th>' +
      '<th class="px-2 py-1 text-center">Ca trực ngày thường</th>' +
      '<th class="px-2 py-1 text-center">Ca trực cuối tuần</th>' +
      '<th class="px-2 py-1 text-center">Ca trực ngày lễ, Tết</th>' +
      '<th class="px-2 py-1 text-center bg-indigo-50">Tổng số ca</th>' +
      '<th class="px-2 py-1 text-center bg-indigo-50">Tổng số giờ trực</th>' +
      '<th class="px-2 py-1 text-center">Đã bấm nhận ca</th>' +
      '<th class="px-2 py-1 text-left min-w-[12rem]">Ngày trực trong tháng</th>' +
      '</tr></thead>';

    var body = r.rows.map(function (row) {
      return '<tr class="border-t border-slate-100 hover:bg-slate-50">' +
        '<td class="px-2 py-1 text-center text-slate-500">' + row.index + '</td>' +
        '<td class="px-2 py-1 font-medium text-slate-800 whitespace-nowrap">' + esc(row.fullName) + '</td>' +
        '<td class="px-2 py-1 text-xs">' + esc(row.departmentName) + '</td>' +
        '<td class="px-2 py-1 text-center">' + row.dutyWeekday + '</td>' +
        '<td class="px-2 py-1 text-center">' + row.dutyWeekend + '</td>' +
        '<td class="px-2 py-1 text-center">' + row.dutyHoliday + '</td>' +
        '<td class="px-2 py-1 text-center font-bold bg-indigo-50">' + row.dutyShifts + '</td>' +
        '<td class="px-2 py-1 text-center bg-indigo-50">' + esc(fmtNum(row.dutyHours)) + '</td>' +
        '<td class="px-2 py-1 text-center text-xs">' + row.dutyCheckedIn + ' / ' + row.dutyShifts +
        (row.dutyNotCheckedIn ? ' <i class="fas fa-triangle-exclamation text-amber-500" title="' +
          row.dutyNotCheckedIn + ' ca chưa bấm nhận ca"></i>' : '') + '</td>' +
        '<td class="px-2 py-1 text-[11px] text-slate-600">' + (row.dates.length
          ? row.dates.map(function (d) {
            return '<span class="inline-block px-1.5 py-0.5 rounded mr-1 mb-1 ' + (DAY_TYPE_CLASS[d.dayType] || 'bg-slate-100') +
              '" title="' + esc(d.shifts.join(', ')) + '">' + d.day + (d.checkedIn ? '' : '*') + '</span>';
          }).join('')
          : '<span class="text-slate-400 italic">không có ca trực</span>') + '</td>' +
        '</tr>';
    }).join('');

    var g = r.grandTotals;
    var foot = '<tfoot><tr class="border-t-2 border-slate-300 bg-slate-100 font-bold text-xs">' +
      '<td></td><td class="px-2 py-2">TỔNG CỘNG</td><td></td>' +
      '<td class="px-2 py-2 text-center">' + g.dutyWeekday + '</td>' +
      '<td class="px-2 py-2 text-center">' + g.dutyWeekend + '</td>' +
      '<td class="px-2 py-2 text-center">' + g.dutyHoliday + '</td>' +
      '<td class="px-2 py-2 text-center">' + g.dutyShifts + '</td>' +
      '<td class="px-2 py-2 text-center">' + esc(fmtNum(g.dutyHours)) + '</td>' +
      '<td class="px-2 py-2 text-center">' + g.dutyCheckedIn + '</td><td></td></tr></tfoot>';

    return reportShell(head + '<tbody>' + body + '</tbody>' + foot, 1100) +
      '<p class="text-[11px] text-slate-400 mt-3">Dấu * sau số ngày nghĩa là suất trực đã được phân lịch nhưng chưa có ai bấm nhận ca. ' +
      'Bảng này chỉ chứa số liệu công trực, không có một con số công hành chính nào lẫn vào.</p>';
  }

  function reportCombinedHtml(r) {
    var head = '<thead>' +
      '<tr class="bg-slate-50 text-[10px] uppercase text-slate-500">' +
      '<th rowspan="2" class="px-2 py-1 text-center">STT</th>' +
      '<th rowspan="2" class="px-2 py-1 text-left">Họ và tên</th>' +
      '<th rowspan="2" class="px-2 py-1 text-left">Chức vụ</th>' +
      '<th rowspan="2" class="px-2 py-1 text-left">Bộ phận</th>' +
      '<th colspan="5" class="px-2 py-1 text-center bg-medical-100 text-medical-800">Công hành chính</th>' +
      '<th colspan="5" class="px-2 py-1 text-center bg-indigo-100 text-indigo-800">Công trực (sổ riêng)</th>' +
      '<th rowspan="2" class="px-2 py-1 text-center bg-purple-50">Ngày công quy đổi (trực, ký hiệu)</th>' +
      '<th rowspan="2" class="px-2 py-1 text-left min-w-[12rem]">Ghi chú</th>' +
      '</tr>' +
      '<tr class="bg-slate-50 text-[10px] uppercase text-slate-500">' +
      '<th class="px-2 py-1 text-center bg-medical-50">Ngày công</th>' +
      '<th class="px-2 py-1 text-center bg-medical-50">Giờ công</th>' +
      '<th class="px-2 py-1 text-center bg-medical-50">Nghỉ phép</th>' +
      '<th class="px-2 py-1 text-center bg-medical-50">Nghỉ khác</th>' +
      '<th class="px-2 py-1 text-center bg-medical-50">Nghỉ không lý do</th>' +
      '<th class="px-2 py-1 text-center bg-indigo-50">Ngày thường</th>' +
      '<th class="px-2 py-1 text-center bg-indigo-50">Cuối tuần</th>' +
      '<th class="px-2 py-1 text-center bg-indigo-50">Lễ, Tết</th>' +
      '<th class="px-2 py-1 text-center bg-indigo-50">Tổng ca</th>' +
      '<th class="px-2 py-1 text-center bg-indigo-50">Tổng giờ</th>' +
      '</tr></thead>';

    var body = r.rows.map(function (row) {
      return '<tr class="border-t border-slate-100 hover:bg-slate-50">' +
        '<td class="px-2 py-1 text-center text-slate-500">' + row.index + '</td>' +
        '<td class="px-2 py-1 font-medium text-slate-800 whitespace-nowrap">' +
        '<button type="button" data-cc-act="employee-detail" data-id="' + esc(row.employeeId) +
        '" class="hover:text-medical-700 hover:underline text-left">' + esc(row.fullName) + '</button></td>' +
        '<td class="px-2 py-1 text-xs">' + esc(row.position) + '</td>' +
        '<td class="px-2 py-1 text-xs">' + esc(row.departmentName) + '</td>' +
        '<td class="px-2 py-1 text-center font-bold bg-medical-50">' + esc(fmtNum(row.adminDays)) + '</td>' +
        '<td class="px-2 py-1 text-center bg-medical-50">' + esc(fmtNum(row.adminHours)) + '</td>' +
        '<td class="px-2 py-1 text-center bg-medical-50">' + esc(fmtNum(row.annualLeaveDays)) + '</td>' +
        '<td class="px-2 py-1 text-center bg-medical-50">' + esc(fmtNum(row.otherLeaveDays)) + '</td>' +
        '<td class="px-2 py-1 text-center bg-medical-50">' + esc(fmtNum(row.absentDays)) + '</td>' +
        '<td class="px-2 py-1 text-center bg-indigo-50">' + row.dutyWeekday + '</td>' +
        '<td class="px-2 py-1 text-center bg-indigo-50">' + row.dutyWeekend + '</td>' +
        '<td class="px-2 py-1 text-center bg-indigo-50">' + row.dutyHoliday + '</td>' +
        '<td class="px-2 py-1 text-center font-bold bg-indigo-50">' + row.dutyShifts + '</td>' +
        '<td class="px-2 py-1 text-center bg-indigo-50">' + esc(fmtNum(row.dutyHours)) + '</td>' +
        '<td class="px-2 py-1 text-center bg-purple-50">' + (row.convertedAdminDays ? esc(fmtNum(row.convertedAdminDays)) : '—') + '</td>' +
        '<td class="px-2 py-1 text-[11px] text-slate-500">' + esc(row.note || '') + '</td>' +
        '</tr>';
    }).join('');

    var g = r.grandTotals;
    var foot = '<tfoot><tr class="border-t-2 border-slate-300 bg-slate-100 font-bold text-xs">' +
      '<td></td><td class="px-2 py-2">TỔNG CỘNG</td><td></td><td></td>' +
      '<td class="px-2 py-2 text-center">' + esc(fmtNum(g.adminDays)) + '</td>' +
      '<td class="px-2 py-2 text-center">' + esc(fmtNum(g.adminHours)) + '</td>' +
      '<td class="px-2 py-2 text-center">' + esc(fmtNum(g.annualLeaveDays)) + '</td>' +
      '<td class="px-2 py-2 text-center">' + esc(fmtNum(g.otherLeaveDays)) + '</td>' +
      '<td></td>' +
      '<td class="px-2 py-2 text-center">' + g.dutyWeekday + '</td>' +
      '<td class="px-2 py-2 text-center">' + g.dutyWeekend + '</td>' +
      '<td class="px-2 py-2 text-center">' + g.dutyHoliday + '</td>' +
      '<td class="px-2 py-2 text-center">' + g.dutyShifts + '</td>' +
      '<td class="px-2 py-2 text-center">' + esc(fmtNum(g.dutyHours)) + '</td>' +
      '<td class="px-2 py-2 text-center">' + esc(fmtNum(g.convertedAdminDays)) + '</td>' +
      '<td></td></tr></tfoot>';

    return reportShell(head + '<tbody>' + body + '</tbody>' + foot, 1400) +
      '<p class="text-[11px] text-slate-400 mt-3">Hai nhóm cột nằm riêng và không cộng vào nhau: một ca trực không tự trở thành một ngày công hành chính. ' +
      'Cột cuối chỉ khác 0 khi Quản trị đã bật quy định quy đổi cho một ca trực hoặc một ký hiệu (công tác, đi học...). Bấm vào tên cán bộ để xem chi tiết từng ngày.</p>';
  }

  function reportShell(inner, minWidth) {
    return '<div class="bg-white rounded-2xl shadow-sm p-3 overflow-x-auto">' +
      '<table class="w-full text-sm border-collapse" style="min-width:' + minWidth + 'px">' + inner + '</table></div>';
  }

  // -------------------------------------------------------------------------
  //  XUẤT EXCEL (mục XI) - tự dựng tệp .xlsx đúng chuẩn OOXML
  // -------------------------------------------------------------------------
  //  Tệp được dựng ngay trên máy người dùng, không gọi dịch vụ ngoài và không
  //  phụ thuộc thư viện tải từ Internet, nên phòng máy của trạm dùng được cả
  //  khi đường truyền ra ngoài bị chặn. Tệp mở ra là bảng tính thật, sửa và in
  //  được trong Excel, không phải CSV đổi đuôi.
  // -------------------------------------------------------------------------

  var CRC_TABLE = null;

  function crc32(bytes) {
    if (!CRC_TABLE) {
      CRC_TABLE = new Int32Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        CRC_TABLE[n] = c;
      }
    }
    var crc = -1;
    for (var i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 0xFF];
    return (crc ^ -1) >>> 0;
  }

  function utf8(str) {
    return new TextEncoder().encode(str);
  }

  /**
   * Gói các tệp thành ZIP theo phương thức "stored" (không nén).
   *
   * Không nén để khỏi phải nhúng một bộ deflate: tệp bảng công một tháng chỉ
   * vài trăm KB nên kích thước không phải vấn đề, còn Excel đọc stored ZIP hoàn
   * toàn bình thường.
   */
  function zipFiles(entries) {
    var chunks = [];
    var central = [];
    var offset = 0;

    var u16 = function (v) { return [v & 0xFF, (v >>> 8) & 0xFF]; };
    var u32 = function (v) { return [v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF]; };

    entries.forEach(function (entry) {
      var nameBytes = utf8(entry.name);
      var dataBytes = utf8(entry.data);
      var crc = crc32(dataBytes);
      var header = [].concat(
        u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(0), u16(0),
        u32(crc), u32(dataBytes.length), u32(dataBytes.length),
        u16(nameBytes.length), u16(0)
      );
      chunks.push(new Uint8Array(header), nameBytes, dataBytes);
      central.push({ name: nameBytes, crc: crc, size: dataBytes.length, offset: offset });
      offset += header.length + nameBytes.length + dataBytes.length;
    });

    var centralStart = offset;
    var centralSize = 0;
    central.forEach(function (c) {
      var rec = [].concat(
        u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(0), u16(0),
        u32(c.crc), u32(c.size), u32(c.size),
        u16(c.name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(c.offset)
      );
      chunks.push(new Uint8Array(rec), c.name);
      centralSize += rec.length + c.name.length;
    });

    chunks.push(new Uint8Array([].concat(
      u32(0x06054b50), u16(0), u16(0), u16(central.length), u16(central.length),
      u32(centralSize), u32(centralStart), u16(0)
    )));

    return new Blob(chunks, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  function xmlEsc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
      // Ký tự điều khiển không hợp lệ trong XML 1.0 sẽ làm Excel báo tệp hỏng.
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
  }

  function colName(index) {
    var name = '';
    var n = index;
    while (n >= 0) {
      name = String.fromCharCode(65 + (n % 26)) + name;
      n = Math.floor(n / 26) - 1;
    }
    return name;
  }

  /**
   * Chỉ số kiểu ô trong styles.xml dưới đây. Giữ thành hằng số có tên để phần
   * dựng bảng đọc được, thay vì rải các con số 0..9 khắp nơi.
   */
  var XS = {
    BASE: 0, TITLE: 1, SUBTITLE: 2, HEAD: 3, HEAD_WEEKEND: 4, HEAD_HOLIDAY: 5,
    TEXT: 6, TEXT_CENTER: 7, NUMBER: 8, TOTAL_TEXT: 9, TOTAL_NUMBER: 10,
    CELL_WEEKEND: 11, CELL_HOLIDAY: 12, SIGN: 13, NOTE: 14
  };

  function stylesXml() {
    var border = '<border><left style="thin"><color rgb="FF000000"/></left><right style="thin"><color rgb="FF000000"/></right>' +
      '<top style="thin"><color rgb="FF000000"/></top><bottom style="thin"><color rgb="FF000000"/></bottom></border>';
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="5">' +
      '<font><sz val="10"/><name val="Times New Roman"/></font>' +
      '<font><b/><sz val="14"/><name val="Times New Roman"/></font>' +
      '<font><sz val="11"/><name val="Times New Roman"/></font>' +
      '<font><b/><sz val="10"/><name val="Times New Roman"/></font>' +
      '<font><b/><i/><sz val="10"/><name val="Times New Roman"/></font>' +
      '</fonts>' +
      '<fills count="6">' +
      '<fill><patternFill patternType="none"/></fill>' +
      '<fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFE0F2FE"/><bgColor indexed="64"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFFEF9C3"/><bgColor indexed="64"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFFEE2E2"/><bgColor indexed="64"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/><bgColor indexed="64"/></patternFill></fill>' +
      '</fills>' +
      '<borders count="2"><border/>' + border + '</borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="15">' +
      // 0 BASE
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" applyFont="1"/>' +
      // 1 TITLE
      '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
      // 2 SUBTITLE
      '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
      // 3 HEAD
      '<xf numFmtId="0" fontId="3" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
      // 4 HEAD_WEEKEND
      '<xf numFmtId="0" fontId="3" fillId="3" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
      // 5 HEAD_HOLIDAY
      '<xf numFmtId="0" fontId="3" fillId="4" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
      // 6 TEXT
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>' +
      // 7 TEXT_CENTER
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
      // 8 NUMBER
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
      // 9 TOTAL_TEXT
      '<xf numFmtId="0" fontId="3" fillId="5" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>' +
      // 10 TOTAL_NUMBER
      '<xf numFmtId="0" fontId="3" fillId="5" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
      // 11 CELL_WEEKEND
      '<xf numFmtId="0" fontId="0" fillId="3" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
      // 12 CELL_HOLIDAY
      '<xf numFmtId="0" fontId="0" fillId="4" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
      // 13 SIGN
      '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
      // 14 NOTE
      '<xf numFmtId="0" fontId="4" fillId="0" borderId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>' +
      '</cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>';
  }

  /**
   * Dựng một sheet từ mảng hai chiều các ô { v, s, t } và danh sách vùng gộp.
   * Ô ghi dạng inlineStr nên không cần bảng sharedStrings riêng - tệp to hơn
   * một chút nhưng ít chỗ sai hơn nhiều.
   */
  function sheetXml(rows, opts) {
    var options = opts || {};
    var rowsXml = rows.map(function (cells, rowIndex) {
      var r = rowIndex + 1;
      var cellsXml = cells.map(function (cell, colIndex) {
        if (cell == null) return '';
        var value = typeof cell === 'object' ? cell.v : cell;
        var style = typeof cell === 'object' && cell.s != null ? cell.s : XS.BASE;
        var ref = colName(colIndex) + r;
        if (value === '' || value == null) return '<c r="' + ref + '" s="' + style + '"/>';
        var isNumber = typeof cell === 'object' ? cell.t === 'n' : false;
        if (isNumber) return '<c r="' + ref + '" s="' + style + '"><v>' + Number(value) + '</v></c>';
        return '<c r="' + ref + '" s="' + style + '" t="inlineStr"><is><t xml:space="preserve">' +
          xmlEsc(value) + '</t></is></c>';
      }).join('');
      var height = options.rowHeights && options.rowHeights[rowIndex];
      return '<row r="' + r + '"' + (height ? ' ht="' + height + '" customHeight="1"' : '') + '>' + cellsXml + '</row>';
    }).join('');

    var cols = (options.cols || []).map(function (c, i) {
      return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + c + '" customWidth="1"/>';
    }).join('');

    var merges = (options.merges || []);
    var freeze = options.freeze
      ? '<sheetView showGridLines="0" workbookViewId="0" tabSelected="1"><pane xSplit="' + options.freeze.x +
        '" ySplit="' + options.freeze.y + '" topLeftCell="' + colName(options.freeze.x) + (options.freeze.y + 1) +
        '" activePane="bottomRight" state="frozen"/></sheetView>'
      : '<sheetView showGridLines="0" workbookViewId="0" tabSelected="1"/>';

    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetViews>' + freeze + '</sheetViews>' +
      '<sheetFormatPr defaultRowHeight="15"/>' +
      (cols ? '<cols>' + cols + '</cols>' : '') +
      '<sheetData>' + rowsXml + '</sheetData>' +
      (merges.length ? '<mergeCells count="' + merges.length + '">' +
        merges.map(function (m) { return '<mergeCell ref="' + m + '"/>'; }).join('') + '</mergeCells>' : '') +
      '<printOptions horizontalCentered="1"/>' +
      '<pageMargins left="0.35" right="0.35" top="0.5" bottom="0.5" header="0.2" footer="0.2"/>' +
      '<pageSetup paperSize="9" orientation="' + (options.orientation || 'landscape') +
      '" fitToWidth="1" fitToHeight="0" scale="' + (options.scale || 70) + '"/>' +
      '</worksheet>';
  }

  /** Đóng gói một hoặc nhiều sheet thành tệp .xlsx rồi tải về. */
  function downloadXlsx(fileName, sheets) {
    var entries = [
      {
        name: '[Content_Types].xml',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          sheets.map(function (s, i) {
            return '<Override PartName="/xl/worksheets/sheet' + (i + 1) +
              '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
          }).join('') +
          '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
          '</Types>'
      },
      {
        name: '_rels/.rels',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
          '</Relationships>'
      },
      {
        name: 'xl/workbook.xml',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
          'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
          sheets.map(function (s, i) {
            return '<sheet name="' + xmlEsc(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>';
          }).join('') + '</sheets></workbook>'
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          sheets.map(function (s, i) {
            return '<Relationship Id="rId' + (i + 1) +
              '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' +
              (i + 1) + '.xml"/>';
          }).join('') +
          '<Relationship Id="rId' + (sheets.length + 1) +
          '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
          '</Relationships>'
      },
      { name: 'xl/styles.xml', data: stylesXml() }
    ];
    sheets.forEach(function (s, i) {
      entries.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: s.xml });
    });

    var blob = zipFiles(entries);
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    // Thu hồi sau một nhịp để Safari trên iPhone kịp bắt đầu tải.
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  /** Khối tiêu đề dùng chung cho cả ba tệp xuất, theo mẫu văn bản của trạm. */
  function excelHeaderRows(r, width) {
    var meta = r.meta;
    var last = colName(width - 1);
    var rows = [
      [{ v: meta.org.parentName, s: XS.SUBTITLE }],
      [{ v: meta.org.name, s: XS.SUBTITLE }],
      [],
      [{ v: r.title, s: XS.TITLE }],
      [{ v: meta.periodLabel, s: XS.SUBTITLE }],
      [{ v: meta.scopeLabel + (meta.locked ? ' — số liệu đã chốt' : ''), s: XS.SUBTITLE }],
      []
    ];
    var merges = [
      'A1:' + last + '1', 'A2:' + last + '2', 'A4:' + last + '4',
      'A5:' + last + '5', 'A6:' + last + '6'
    ];
    return { rows: rows, merges: merges, headerRowCount: rows.length };
  }

  /** Khối chữ ký cuối biểu (mục XII): người lập biểu, người kiểm tra, phụ trách. */
  function excelSignatureRows(r, width) {
    var org = r.meta.org;
    var third = Math.max(1, Math.floor(width / 3));
    var rows = [[], []];
    var dateRow = new Array(width);
    dateRow[Math.max(0, width - third)] = { v: 'Bát Xát, ngày ..... tháng ..... năm .........', s: XS.SIGN };
    rows.push(dateRow);

    var titleRow = new Array(width);
    titleRow[0] = { v: org.preparedByTitle, s: XS.SIGN };
    titleRow[third] = { v: org.checkedByTitle, s: XS.SIGN };
    titleRow[Math.min(width - 1, third * 2)] = { v: org.approvedByTitle, s: XS.SIGN };
    rows.push(titleRow);

    var hintRow = new Array(width);
    hintRow[0] = { v: '(Ký, ghi rõ họ tên)', s: XS.SIGN };
    hintRow[third] = { v: '(Ký, ghi rõ họ tên)', s: XS.SIGN };
    hintRow[Math.min(width - 1, third * 2)] = { v: '(Ký, ghi rõ họ tên)', s: XS.SIGN };
    rows.push(hintRow);
    rows.push([], [], []);

    var nameRow = new Array(width);
    nameRow[0] = { v: r.meta.preparedBy, s: XS.SIGN };
    rows.push(nameRow);
    rows.push([{ v: 'Biểu do hệ thống chấm công điện tử của Trạm Y tế Bát Xát lập lúc ' +
      r.meta.preparedAt + '. Ký hiệu trên biểu do đơn vị tự đặt trong phần Cài đặt.', s: XS.NOTE }]);
    return rows;
  }

  function headStyleFor(dayType) {
    return dayType === 'HOLIDAY' ? XS.HEAD_HOLIDAY : dayType === 'WEEKEND' ? XS.HEAD_WEEKEND : XS.HEAD;
  }

  function cellStyleFor(dayType) {
    return dayType === 'HOLIDAY' ? XS.CELL_HOLIDAY : dayType === 'WEEKEND' ? XS.CELL_WEEKEND : XS.TEXT_CENTER;
  }

  /** Sheet 1 - BẢNG CHẤM CÔNG THÁNG. */
  function timesheetSheet(r) {
    var days = r.meta.days;
    var fixed = ['STT', 'Mã CB', 'Họ và tên', 'Chức vụ', 'Bộ phận'];
    var tail = ['Tổng ngày công HC', 'Tổng giờ công HC', 'Nghỉ phép', 'Nghỉ khác',
      'Nghỉ không lý do', 'Tổng số ca trực', 'Tổng giờ trực', 'Trực ngày thường',
      'Trực T7, CN', 'Trực lễ, Tết', 'Ngày công quy đổi (trực, ký hiệu)', 'Ghi chú'];
    var width = fixed.length + days.length + tail.length;
    var header = excelHeaderRows(r, width);
    var rows = header.rows.slice();

    rows.push(
      fixed.map(function (h) { return { v: h, s: XS.HEAD }; })
        .concat(days.map(function (d) { return { v: String(d.day), s: headStyleFor(d.dayType) }; }))
        .concat(tail.map(function (h) { return { v: h, s: XS.HEAD }; }))
    );
    rows.push(
      fixed.map(function () { return { v: '', s: XS.HEAD }; })
        .concat(days.map(function (d) { return { v: d.weekdayShort, s: headStyleFor(d.dayType) }; }))
        .concat(tail.map(function () { return { v: '', s: XS.HEAD }; }))
    );
    var headerRow = header.headerRowCount + 1;
    var merges = header.merges.slice();
    for (var c = 0; c < fixed.length; c++) {
      merges.push(colName(c) + headerRow + ':' + colName(c) + (headerRow + 1));
    }
    for (var t = 0; t < tail.length; t++) {
      var col = colName(fixed.length + days.length + t);
      merges.push(col + headerRow + ':' + col + (headerRow + 1));
    }

    r.rows.forEach(function (row) {
      var tt = row.totals;
      rows.push([
        { v: row.index, s: XS.TEXT_CENTER, t: 'n' },
        { v: row.employee.code, s: XS.TEXT_CENTER },
        { v: row.employee.fullName, s: XS.TEXT },
        { v: row.employee.position, s: XS.TEXT },
        { v: row.employee.departmentName, s: XS.TEXT }
      ].concat(row.days.map(function (d, i) {
        return { v: d.symbol, s: cellStyleFor(days[i] ? days[i].dayType : d.dayType) };
      })).concat([
        { v: tt.adminDays, s: XS.NUMBER, t: 'n' },
        { v: tt.adminHours, s: XS.NUMBER, t: 'n' },
        { v: tt.annualLeaveDays, s: XS.NUMBER, t: 'n' },
        { v: tt.otherLeaveDays, s: XS.NUMBER, t: 'n' },
        { v: tt.absentDays, s: XS.NUMBER, t: 'n' },
        { v: tt.dutyShifts, s: XS.NUMBER, t: 'n' },
        { v: tt.dutyHours, s: XS.NUMBER, t: 'n' },
        { v: tt.dutyWeekday, s: XS.NUMBER, t: 'n' },
        { v: tt.dutyWeekend, s: XS.NUMBER, t: 'n' },
        { v: tt.dutyHoliday, s: XS.NUMBER, t: 'n' },
        { v: tt.convertedAdminDays, s: XS.NUMBER, t: 'n' },
        { v: row.note || '', s: XS.TEXT }
      ]));
    });

    var g = r.grandTotals;
    rows.push([
      { v: '', s: XS.TOTAL_NUMBER }, { v: '', s: XS.TOTAL_NUMBER },
      { v: 'TỔNG CỘNG', s: XS.TOTAL_TEXT }, { v: '', s: XS.TOTAL_TEXT }, { v: '', s: XS.TOTAL_TEXT }
    ].concat(days.map(function () { return { v: '', s: XS.TOTAL_NUMBER }; })).concat([
      { v: g.adminDays, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.adminHours, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.annualLeaveDays, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.otherLeaveDays, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.absentDays, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.dutyShifts, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.dutyHours, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.dutyWeekday, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.dutyWeekend, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.dutyHoliday, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.convertedAdminDays, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: '', s: XS.TOTAL_TEXT }
    ]));

    var sym = r.meta.symbols;
    rows.push([]);
    rows.push([{ v: 'Ký hiệu: ' + legendItems(sym, r.meta.leaveTypes).map(function (it) { return it[0] + ' = ' + it[1]; }).join('; ') + '; ' +
      sym.present + sym.separator + sym.duty + ' = vừa làm hành chính vừa trực.', s: XS.NOTE }]);
    rows.push([{ v: 'Công trực được ghi thành sổ riêng và KHÔNG cộng vào ngày công hành chính. ' +
      'Cột "Ngày công quy đổi (trực, ký hiệu)" chỉ khác 0 khi đơn vị có quy định quy đổi cho ca trực hoặc cho ký hiệu (công tác, đi học...).', s: XS.NOTE }]);
    excelSignatureRows(r, width).forEach(function (row) { rows.push(row); });

    var cols = [5, 8, 24, 16, 16].concat(days.map(function () { return 3.6; }))
      .concat([9, 9, 8, 8, 9, 8, 8, 9, 8, 8, 10, 26]);

    return {
      name: 'Chấm công ' + r.meta.period,
      xml: sheetXml(rows, {
        cols: cols, merges: merges, orientation: 'landscape', scale: 55,
        freeze: { x: 5, y: headerRow + 1 }
      })
    };
  }

  /** Sheet 2 - BẢNG TỔNG HỢP CHẤM TRỰC THÁNG. */
  function dutySheet(r) {
    var headers = ['STT', 'Mã CB', 'Họ và tên', 'Bộ phận', 'Ca trực ngày thường',
      'Ca trực cuối tuần', 'Ca trực ngày lễ, Tết', 'Tổng số ca', 'Tổng số giờ trực',
      'Đã bấm nhận ca', 'Chưa bấm nhận ca', 'Các ngày trực trong tháng'];
    var width = headers.length;
    var header = excelHeaderRows(r, width);
    var rows = header.rows.slice();
    rows.push(headers.map(function (h) { return { v: h, s: XS.HEAD }; }));

    r.rows.forEach(function (row) {
      rows.push([
        { v: row.index, s: XS.TEXT_CENTER, t: 'n' },
        { v: row.code, s: XS.TEXT_CENTER },
        { v: row.fullName, s: XS.TEXT },
        { v: row.departmentName, s: XS.TEXT },
        { v: row.dutyWeekday, s: XS.NUMBER, t: 'n' },
        { v: row.dutyWeekend, s: XS.NUMBER, t: 'n' },
        { v: row.dutyHoliday, s: XS.NUMBER, t: 'n' },
        { v: row.dutyShifts, s: XS.NUMBER, t: 'n' },
        { v: row.dutyHours, s: XS.NUMBER, t: 'n' },
        { v: row.dutyCheckedIn, s: XS.NUMBER, t: 'n' },
        { v: row.dutyNotCheckedIn, s: XS.NUMBER, t: 'n' },
        { v: row.dates.map(function (d) { return d.day; }).join(', '), s: XS.TEXT }
      ]);
    });

    var g = r.grandTotals;
    rows.push([
      { v: '', s: XS.TOTAL_NUMBER }, { v: '', s: XS.TOTAL_NUMBER },
      { v: 'TỔNG CỘNG', s: XS.TOTAL_TEXT }, { v: '', s: XS.TOTAL_TEXT },
      { v: g.dutyWeekday, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.dutyWeekend, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.dutyHoliday, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.dutyShifts, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.dutyHours, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.dutyCheckedIn, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.dutyShifts - g.dutyCheckedIn, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: '', s: XS.TOTAL_TEXT }
    ]);
    rows.push([]);
    rows.push([{ v: 'Biểu này chỉ chứa số liệu công trực. Số ca và số giờ trực lấy theo định mức của ca trực do đơn vị khai báo.', s: XS.NOTE }]);
    excelSignatureRows(r, width).forEach(function (row) { rows.push(row); });

    return {
      name: 'Chấm trực ' + r.meta.period,
      xml: sheetXml(rows, {
        cols: [5, 8, 24, 18, 11, 11, 11, 9, 10, 10, 10, 34],
        merges: header.merges, orientation: 'landscape', scale: 80,
        freeze: { x: 4, y: header.headerRowCount + 1 }
      })
    };
  }

  /** Sheet 3 - TỔNG HỢP CÔNG + TRỰC, hai nhóm cột tách rời. */
  function combinedSheet(r) {
    var width = 17;
    var header = excelHeaderRows(r, width);
    var rows = header.rows.slice();
    var headerRow = header.headerRowCount + 1;

    rows.push([
      { v: 'STT', s: XS.HEAD }, { v: 'Mã CB', s: XS.HEAD }, { v: 'Họ và tên', s: XS.HEAD },
      { v: 'Chức vụ', s: XS.HEAD }, { v: 'Bộ phận', s: XS.HEAD },
      { v: 'CÔNG HÀNH CHÍNH', s: XS.HEAD }, { v: '', s: XS.HEAD }, { v: '', s: XS.HEAD },
      { v: '', s: XS.HEAD }, { v: '', s: XS.HEAD },
      { v: 'CÔNG TRỰC (SỔ RIÊNG)', s: XS.HEAD }, { v: '', s: XS.HEAD }, { v: '', s: XS.HEAD },
      { v: '', s: XS.HEAD }, { v: '', s: XS.HEAD },
      { v: 'Ngày công quy đổi (trực, ký hiệu)', s: XS.HEAD }, { v: 'Ghi chú', s: XS.HEAD }
    ]);
    rows.push([
      { v: '', s: XS.HEAD }, { v: '', s: XS.HEAD }, { v: '', s: XS.HEAD },
      { v: '', s: XS.HEAD }, { v: '', s: XS.HEAD },
      { v: 'Ngày công', s: XS.HEAD }, { v: 'Giờ công', s: XS.HEAD },
      { v: 'Nghỉ phép', s: XS.HEAD }, { v: 'Nghỉ khác', s: XS.HEAD }, { v: 'Nghỉ không lý do', s: XS.HEAD },
      { v: 'Ngày thường', s: XS.HEAD }, { v: 'Cuối tuần', s: XS.HEAD }, { v: 'Lễ, Tết', s: XS.HEAD },
      { v: 'Tổng ca', s: XS.HEAD }, { v: 'Tổng giờ', s: XS.HEAD },
      { v: '', s: XS.HEAD }, { v: '', s: XS.HEAD }
    ]);

    var merges = header.merges.concat([
      'F' + headerRow + ':J' + headerRow,
      'K' + headerRow + ':O' + headerRow
    ]);
    [0, 1, 2, 3, 4, 15, 16].forEach(function (c) {
      merges.push(colName(c) + headerRow + ':' + colName(c) + (headerRow + 1));
    });

    r.rows.forEach(function (row) {
      rows.push([
        { v: row.index, s: XS.TEXT_CENTER, t: 'n' },
        { v: row.code, s: XS.TEXT_CENTER },
        { v: row.fullName, s: XS.TEXT },
        { v: row.position, s: XS.TEXT },
        { v: row.departmentName, s: XS.TEXT },
        { v: row.adminDays, s: XS.NUMBER, t: 'n' },
        { v: row.adminHours, s: XS.NUMBER, t: 'n' },
        { v: row.annualLeaveDays, s: XS.NUMBER, t: 'n' },
        { v: row.otherLeaveDays, s: XS.NUMBER, t: 'n' },
        { v: row.absentDays, s: XS.NUMBER, t: 'n' },
        { v: row.dutyWeekday, s: XS.NUMBER, t: 'n' },
        { v: row.dutyWeekend, s: XS.NUMBER, t: 'n' },
        { v: row.dutyHoliday, s: XS.NUMBER, t: 'n' },
        { v: row.dutyShifts, s: XS.NUMBER, t: 'n' },
        { v: row.dutyHours, s: XS.NUMBER, t: 'n' },
        { v: row.convertedAdminDays, s: XS.NUMBER, t: 'n' },
        { v: row.note || '', s: XS.TEXT }
      ]);
    });

    var g = r.grandTotals;
    rows.push([
      { v: '', s: XS.TOTAL_NUMBER }, { v: '', s: XS.TOTAL_NUMBER },
      { v: 'TỔNG CỘNG', s: XS.TOTAL_TEXT }, { v: '', s: XS.TOTAL_TEXT }, { v: '', s: XS.TOTAL_TEXT },
      { v: g.adminDays, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.adminHours, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.annualLeaveDays, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.otherLeaveDays, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: '', s: XS.TOTAL_NUMBER },
      { v: g.dutyWeekday, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.dutyWeekend, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.dutyHoliday, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.dutyShifts, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.dutyHours, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: g.convertedAdminDays, s: XS.TOTAL_NUMBER, t: 'n' },
      { v: '', s: XS.TOTAL_TEXT }
    ]);
    rows.push([]);
    rows.push([{ v: 'Hai nhóm cột nằm riêng và không cộng vào nhau: một ca trực không tự trở thành một ngày công hành chính.', s: XS.NOTE }]);
    excelSignatureRows(r, width).forEach(function (row) { rows.push(row); });

    return {
      name: 'Tổng hợp ' + r.meta.period,
      xml: sheetXml(rows, {
        cols: [5, 8, 24, 16, 16, 9, 9, 9, 9, 10, 10, 9, 8, 8, 9, 12, 30],
        merges: merges, orientation: 'landscape', scale: 70,
        freeze: { x: 5, y: headerRow + 1 }
      })
    };
  }

  /**
   * Xuất Excel: tải đủ cả ba báo cáo của kỳ đang xem rồi ghi thành một tệp ba
   * sheet, đúng ba biểu mà mục XI yêu cầu.
   */
  function exportExcel() {
    if (!S.report) return toast('Hãy lập báo cáo trước khi xuất tệp.', 'warn');
    var meta = S.report.meta;
    var query = { month: String(num(meta.period.slice(5, 7), 1)), year: meta.period.slice(0, 4) };
    var departmentId = el('ccReportDepartment').value;
    if (departmentId) query.departmentId = departmentId;
    var btn = el('ccExportExcel');
    btn.disabled = true;
    var label = btn.innerHTML;
    btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i>Đang tạo tệp...';

    Promise.all(['timesheet', 'duty', 'combined'].map(function (view) {
      var q = { view: view };
      Object.keys(query).forEach(function (k) { q[k] = query[k]; });
      return api('reports', { query: q });
    })).then(function (res) {
      var sheets = [timesheetSheet(res[0]), dutySheet(res[1]), combinedSheet(res[2])];
      downloadXlsx('Bang-cham-cong-cham-truc-' + meta.period + '.xlsx', sheets);
      toast('Đã tạo tệp Excel gồm ba biểu: bảng chấm công, bảng chấm trực và bảng tổng hợp.', 'success');
    }).catch(function (err) {
      toast(err.message || 'Không tạo được tệp Excel.', 'error');
      fail(err);
    }).then(function () {
      btn.disabled = false;
      btn.innerHTML = label;
    });
  }

  // -------------------------------------------------------------------------
  //  XUẤT PDF (mục XII) - dựng bản in A4 rồi gọi hộp thoại in của máy
  // -------------------------------------------------------------------------
  //  Dùng cơ chế in của trình duyệt thay vì một thư viện sinh PDF vì phông của
  //  các thư viện đó không có đủ dấu tiếng Việt. Đường "In / Lưu thành PDF" thì
  //  dùng đúng phông hệ thống, chữ có dấu hiển thị đúng, và trên iPhone cũng có
  //  sẵn lựa chọn lưu thành tệp PDF trong hộp thoại in.
  // -------------------------------------------------------------------------

  function exportPdf() {
    if (!S.report) return toast('Hãy lập báo cáo trước khi xuất PDF.', 'warn');
    var r = S.report;
    var meta = r.meta;
    var org = meta.org;

    var printable = r.kind === 'timesheet' ? printTimesheetTable(r)
      : r.kind === 'duty' ? printDutyTable(r) : printCombinedTable(r);

    el('ccPrint').innerHTML =
      '<div class="cc-print-doc">' +
      '<div style="text-align:center">' +
      '<div style="font-size:11pt">' + esc(org.parentName) + '</div>' +
      '<div style="font-size:12pt;font-weight:bold;text-transform:uppercase">' + esc(org.name) + '</div>' +
      '<div style="font-size:15pt;font-weight:bold;margin-top:8px">' + esc(r.title) + '</div>' +
      '<div style="font-size:12pt">' + esc(meta.periodLabel) + '</div>' +
      '<div style="font-size:10pt;font-style:italic">' + esc(meta.scopeLabel) + '</div>' +
      '</div>' +
      printable +
      printLegend(r) +
      printSignatures(r) +
      '</div>';

    // Chờ một nhịp vẽ để bảng có kích thước thật trước khi mở hộp thoại in.
    window.requestAnimationFrame(function () {
      window.setTimeout(function () { window.print(); }, 60);
    });
    toast('Trong hộp thoại in, chọn "Lưu thành PDF" (iPhone: Tuỳ chọn khác > Lưu vào Tệp) để có tệp PDF.', 'info', 7000);
  }

  function printTimesheetTable(r) {
    var days = r.meta.days;
    var g = r.grandTotals;
    return '<table class="cc-print-table"><thead>' +
      '<tr><th rowspan="2">STT</th><th rowspan="2">Họ và tên</th><th rowspan="2">Chức vụ</th>' +
      '<th colspan="' + days.length + '">Ngày trong tháng</th>' +
      '<th rowspan="2">Ngày công HC</th><th rowspan="2">Giờ công HC</th>' +
      '<th rowspan="2">Nghỉ phép</th><th rowspan="2">Nghỉ khác</th>' +
      '<th rowspan="2">Tổng ca trực</th><th rowspan="2">Giờ trực</th>' +
      '<th rowspan="2">Trực T7, CN</th><th rowspan="2">Trực lễ, Tết</th><th rowspan="2">Ghi chú</th></tr>' +
      '<tr>' + days.map(function (d) {
        return '<th class="' + printDayClass(d.dayType) + '">' + d.day + '</th>';
      }).join('') + '</tr></thead><tbody>' +
      r.rows.map(function (row) {
        var t = row.totals;
        return '<tr><td class="c">' + row.index + '</td><td>' + esc(row.employee.fullName) + '</td>' +
          '<td>' + esc(row.employee.position) + '</td>' +
          row.days.map(function (d, i) {
            return '<td class="c ' + printDayClass(days[i] ? days[i].dayType : d.dayType) + '">' + esc(d.symbol) + '</td>';
          }).join('') +
          '<td class="c b">' + esc(fmtNum(t.adminDays)) + '</td><td class="c">' + esc(fmtNum(t.adminHours)) + '</td>' +
          '<td class="c">' + esc(fmtNum(t.annualLeaveDays)) + '</td><td class="c">' + esc(fmtNum(t.otherLeaveDays)) + '</td>' +
          '<td class="c b">' + t.dutyShifts + '</td><td class="c">' + esc(fmtNum(t.dutyHours)) + '</td>' +
          '<td class="c">' + t.dutyWeekend + '</td><td class="c">' + t.dutyHoliday + '</td>' +
          '<td>' + esc(row.note || '') + '</td></tr>';
      }).join('') +
      '<tr class="cc-print-total"><td colspan="3">TỔNG CỘNG</td>' +
      '<td colspan="' + days.length + '"></td>' +
      '<td class="c">' + esc(fmtNum(g.adminDays)) + '</td><td class="c">' + esc(fmtNum(g.adminHours)) + '</td>' +
      '<td class="c">' + esc(fmtNum(g.annualLeaveDays)) + '</td><td class="c">' + esc(fmtNum(g.otherLeaveDays)) + '</td>' +
      '<td class="c">' + g.dutyShifts + '</td><td class="c">' + esc(fmtNum(g.dutyHours)) + '</td>' +
      '<td class="c">' + g.dutyWeekend + '</td><td class="c">' + g.dutyHoliday + '</td><td></td></tr>' +
      '</tbody></table>';
  }

  function printDutyTable(r) {
    var g = r.grandTotals;
    return '<table class="cc-print-table"><thead><tr>' +
      '<th>STT</th><th>Họ và tên</th><th>Bộ phận</th><th>Ca ngày thường</th>' +
      '<th>Ca cuối tuần</th><th>Ca lễ, Tết</th><th>Tổng số ca</th><th>Tổng số giờ</th><th>Các ngày trực</th>' +
      '</tr></thead><tbody>' +
      r.rows.map(function (row) {
        return '<tr><td class="c">' + row.index + '</td><td>' + esc(row.fullName) + '</td>' +
          '<td>' + esc(row.departmentName) + '</td>' +
          '<td class="c">' + row.dutyWeekday + '</td><td class="c">' + row.dutyWeekend + '</td>' +
          '<td class="c">' + row.dutyHoliday + '</td><td class="c b">' + row.dutyShifts + '</td>' +
          '<td class="c">' + esc(fmtNum(row.dutyHours)) + '</td>' +
          '<td>' + esc(row.dates.map(function (d) { return d.day; }).join(', ')) + '</td></tr>';
      }).join('') +
      '<tr class="cc-print-total"><td colspan="3">TỔNG CỘNG</td>' +
      '<td class="c">' + g.dutyWeekday + '</td><td class="c">' + g.dutyWeekend + '</td>' +
      '<td class="c">' + g.dutyHoliday + '</td><td class="c">' + g.dutyShifts + '</td>' +
      '<td class="c">' + esc(fmtNum(g.dutyHours)) + '</td><td></td></tr></tbody></table>';
  }

  function printCombinedTable(r) {
    var g = r.grandTotals;
    return '<table class="cc-print-table"><thead>' +
      '<tr><th rowspan="2">STT</th><th rowspan="2">Họ và tên</th><th rowspan="2">Chức vụ</th><th rowspan="2">Bộ phận</th>' +
      '<th colspan="4">Công hành chính</th><th colspan="5">Công trực (sổ riêng)</th>' +
      '<th rowspan="2">Quy đổi</th><th rowspan="2">Ghi chú</th></tr>' +
      '<tr><th>Ngày công</th><th>Giờ công</th><th>Nghỉ phép</th><th>Nghỉ khác</th>' +
      '<th>Ngày thường</th><th>Cuối tuần</th><th>Lễ, Tết</th><th>Tổng ca</th><th>Tổng giờ</th></tr>' +
      '</thead><tbody>' +
      r.rows.map(function (row) {
        return '<tr><td class="c">' + row.index + '</td><td>' + esc(row.fullName) + '</td>' +
          '<td>' + esc(row.position) + '</td><td>' + esc(row.departmentName) + '</td>' +
          '<td class="c b">' + esc(fmtNum(row.adminDays)) + '</td><td class="c">' + esc(fmtNum(row.adminHours)) + '</td>' +
          '<td class="c">' + esc(fmtNum(row.annualLeaveDays)) + '</td><td class="c">' + esc(fmtNum(row.otherLeaveDays)) + '</td>' +
          '<td class="c">' + row.dutyWeekday + '</td><td class="c">' + row.dutyWeekend + '</td>' +
          '<td class="c">' + row.dutyHoliday + '</td><td class="c b">' + row.dutyShifts + '</td>' +
          '<td class="c">' + esc(fmtNum(row.dutyHours)) + '</td>' +
          '<td class="c">' + (row.convertedAdminDays ? esc(fmtNum(row.convertedAdminDays)) : '') + '</td>' +
          '<td>' + esc(row.note || '') + '</td></tr>';
      }).join('') +
      '<tr class="cc-print-total"><td colspan="4">TỔNG CỘNG</td>' +
      '<td class="c">' + esc(fmtNum(g.adminDays)) + '</td><td class="c">' + esc(fmtNum(g.adminHours)) + '</td>' +
      '<td class="c">' + esc(fmtNum(g.annualLeaveDays)) + '</td><td class="c">' + esc(fmtNum(g.otherLeaveDays)) + '</td>' +
      '<td class="c">' + g.dutyWeekday + '</td><td class="c">' + g.dutyWeekend + '</td>' +
      '<td class="c">' + g.dutyHoliday + '</td><td class="c">' + g.dutyShifts + '</td>' +
      '<td class="c">' + esc(fmtNum(g.dutyHours)) + '</td>' +
      '<td class="c">' + esc(fmtNum(g.convertedAdminDays)) + '</td><td></td></tr></tbody></table>';
  }

  function printDayClass(dayType) {
    return dayType === 'HOLIDAY' ? 'cc-print-holiday' : dayType === 'WEEKEND' ? 'cc-print-weekend' : '';
  }

  function printLegend(r) {
    if (r.kind === 'duty') {
      return '<p class="cc-print-note">Biểu này chỉ chứa số liệu công trực, không có số liệu công hành chính.</p>';
    }
    var s = r.meta.symbols;
    return '<p class="cc-print-note">Ký hiệu: ' + legendItems(s, r.meta.leaveTypes).map(function (it) {
      return '<strong>' + esc(it[0]) + '</strong> ' + esc(it[1]);
    }).join('; ') + '; <strong>' + esc(s.present + s.separator + s.duty) +
      '</strong> vừa làm hành chính vừa trực. Ô vàng là thứ Bảy, Chủ nhật; ô đỏ là ngày nghỉ lễ. ' +
      'Công trực là sổ riêng, không cộng vào ngày công hành chính.</p>';
  }

  function printSignatures(r) {
    var org = r.meta.org;
    return '<div class="cc-print-date">Bát Xát, ngày ..... tháng ..... năm .........</div>' +
      '<table class="cc-print-sign"><tr>' +
      '<td><div class="t">' + esc(org.preparedByTitle) + '</div><div class="h">(Ký, ghi rõ họ tên)</div>' +
      '<div class="n">' + esc(r.meta.preparedBy) + '</div></td>' +
      '<td><div class="t">' + esc(org.checkedByTitle) + '</div><div class="h">(Ký, ghi rõ họ tên)</div><div class="n"></div></td>' +
      '<td><div class="t">' + esc(org.approvedByTitle) + '</div><div class="h">(Ký, ghi rõ họ tên)</div><div class="n"></div></td>' +
      '</tr></table>';
  }

  // =========================================================================
  //  CÀI LÊN MÀN HÌNH CHÍNH (Web App / PWA)
  // =========================================================================
  //  Không làm ứng dụng riêng ở giai đoạn này. Trang này tự khai báo manifest
  //  và service worker riêng trong phạm vi /chamcong, nên thêm vào màn hình
  //  chính là mở ra toàn màn hình, bấm công nhanh như một ứng dụng thật.
  // =========================================================================

  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;
  }

  function isIos() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      // iPad từ iPadOS 13 báo là Macintosh nhưng có cảm ứng.
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function setupInstall() {
    var bar = el('ccInstallBar');
    var hint = el('ccInstallHint');
    var hintText = el('ccInstallHintText');

    if (isStandalone()) return;

    if (isIos()) {
      // Safari trên iPhone không có beforeinstallprompt, phải hướng dẫn bằng lời.
      hintText.textContent = 'Trên iPhone và iPad: bấm nút Chia sẻ ở thanh dưới của Safari, ' +
        'chọn "Thêm vào MH chính" để dùng như một ứng dụng.';
      hint.classList.remove('hidden');
      return;
    }

    window.addEventListener('beforeinstallprompt', function (event) {
      event.preventDefault();
      S.installEvent = event;
      if (window.localStorage.getItem('tyt-chamcong-install-dismissed') === '1') return;
      bar.classList.remove('hidden');
    });

    window.addEventListener('appinstalled', function () {
      S.installEvent = null;
      bar.classList.add('hidden');
      toast('Đã thêm Chấm công TYT vào màn hình chính.', 'success');
    });
  }

  function doInstall() {
    var bar = el('ccInstallBar');
    if (!S.installEvent) {
      bar.classList.add('hidden');
      return toast('Thiết bị này chưa hỗ trợ thêm tự động. Hãy dùng menu của trình duyệt và chọn "Thêm vào màn hình chính".', 'info', 6000);
    }
    S.installEvent.prompt();
    S.installEvent.userChoice.then(function () {
      S.installEvent = null;
      bar.classList.add('hidden');
    });
  }

  function dismissInstall() {
    el('ccInstallBar').classList.add('hidden');
    try {
      window.localStorage.setItem('tyt-chamcong-install-dismissed', '1');
    } catch (err) { /* chế độ riêng tư chặn ghi thì thôi, chỉ mất việc ghi nhớ */ }
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    // Phạm vi /chamcong để service worker của phân hệ này không đụng tới
    // service worker thông báo của trang chính.
    navigator.serviceWorker.register('/chamcong-sw.js', { scope: '/chamcong' })
      .catch(function () { /* thiếu service worker thì phân hệ vẫn chạy bình thường */ });
  }

  // =========================================================================
  //  AN TOÀN CHẤM CÔNG - bảng điều khiển cho người phụ trách / quản trị
  //
  //  Mọi dữ liệu đã được máy chủ lọc theo phạm vi quản lý. Màn hình này chỉ
  //  XEM bằng chứng và ghi KẾT LUẬN của con người: không có nút sửa hay xoá
  //  lượt chấm gốc, ảnh selfie chỉ xem (mỗi lần xem được ghi nhật ký).
  // =========================================================================

  var SEC_TABS = [
    { key: 'dashboard', label: 'Tổng quan', icon: 'fa-gauge-high', perm: 'security.view' },
    { key: 'alerts', label: 'Cảnh báo', icon: 'fa-triangle-exclamation', perm: 'security.view' },
    { key: 'devices', label: 'Thiết bị', icon: 'fa-mobile-screen', perm: 'security.view' },
    { key: 'selfduty', label: 'Ca tự nhận', icon: 'fa-user-clock', perm: 'security.view' },
    { key: 'attempts', label: 'Sổ bằng chứng', icon: 'fa-list-check', perm: 'security.view' },
    { key: 'adjustments', label: 'Lịch sử điều chỉnh', icon: 'fa-clock-rotate-left', perm: 'security.view' },
    { key: 'sessions', label: 'Phiên đăng nhập', icon: 'fa-user-lock', perm: 'security.review' },
    { key: 'settings', label: 'Cấu hình', icon: 'fa-sliders', perm: 'security.view' },
    { key: 'audit', label: 'Kiểm toán', icon: 'fa-link', perm: 'audits.view' }
  ];
  var ALERT_STATUS_LABEL = { OPEN: 'Mới', REVIEWING: 'Đang xem xét', RESOLVED: 'Đã xử lý', DISMISSED: 'Bỏ qua' };
  var RESOLUTION_LABEL = { VALID: 'Hợp lệ', VIOLATION: 'Vi phạm', TECHNICAL: 'Lỗi kỹ thuật', OTHER: 'Khác' };
  var ATTEMPT_KIND_LABEL = {
    PUNCH_IN: 'Chấm vào', PUNCH_OUT: 'Chấm ra', DUTY_IN: 'Nhận ca trực', DUTY_OUT: 'Kết ca trực', DEVICE_REGISTER: 'Đăng ký thiết bị'
  };
  var TH = 'px-2 py-1.5 text-left font-semibold';
  var TD = 'px-2 py-1.5 align-top';

  function canSecurity() { return isAdmin(); }

  function secTabs() {
    return SEC_TABS.filter(function (t) { return can(t.perm); });
  }

  function renderSecurity() {
    var tabs = secTabs();
    if (!tabs.length) { el('ccSecBody').innerHTML = emptyBox('Vai trò của bạn không có quyền xem mục này.'); return; }
    if (!tabs.some(function (t) { return t.key === S.secTab; })) S.secTab = tabs[0].key;
    el('ccSecTabs').innerHTML = tabs.map(function (t) {
      var active = t.key === S.secTab;
      return '<button type="button" data-cc-act="sec-tab" data-id="' + t.key + '" class="px-3 py-2 rounded-lg text-sm font-medium ' +
        (active ? 'bg-medical-600 text-white' : 'bg-slate-50 text-slate-700 hover:bg-slate-100') + '">' +
        '<i class="fas ' + t.icon + ' mr-1"></i>' + esc(t.label) + '</button>';
    }).join('') +
      (can('kiosk.qr') ? '<button type="button" data-cc-act="kiosk-open" class="ml-auto px-3 py-2 rounded-lg text-sm font-bold bg-slate-800 text-white">' +
        '<i class="fas fa-qrcode mr-1"></i>Màn hình QR tại Trạm</button>' : '');
    var loader = {
      dashboard: loadSecDashboard, alerts: loadSecAlerts, devices: loadSecDevices, selfduty: loadSecSelfDuty,
      attempts: loadSecAttempts, adjustments: loadSecAdjustments, sessions: loadSecSessions,
      settings: loadSecSettings, audit: renderSecAudit
    }[S.secTab];
    if (loader) loader();
  }

  function secCard(title, inner, toolbar) {
    return '<div class="bg-white rounded-2xl shadow-sm p-4">' +
      '<div class="flex flex-wrap items-center gap-2 mb-3"><h2 class="font-bold text-slate-700 text-sm">' + esc(title) + '</h2>' +
      '<div class="ml-auto flex flex-wrap items-center gap-2">' + (toolbar || '') + '</div></div>' + inner + '</div>';
  }

  function secBody(html) { el('ccSecBody').innerHTML = html; }

  function secFail(err) {
    secBody(secCard('Không tải được dữ liệu', emptyBox((err && err.message) || 'Có lỗi xảy ra.')));
    fail(err);
  }

  function kpi(label, value, tone, hint) {
    return '<div class="rounded-xl border p-3 ' + (tone || 'border-slate-200 bg-white') + '">' +
      '<p class="text-[11px] uppercase tracking-wide opacity-70">' + esc(label) + '</p>' +
      '<p class="text-2xl font-black tabular-nums">' + esc(value) + '</p>' +
      (hint ? '<p class="text-[11px] opacity-70">' + esc(hint) + '</p>' : '') + '</div>';
  }

  function toneFor(n, level) {
    if (!n) return 'border-slate-200 bg-white text-slate-700';
    return level === 'RED' ? 'border-red-200 bg-red-50 text-red-800'
      : level === 'YELLOW' ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800';
  }

  function tinyInput(id, value, type) {
    return '<input id="' + id + '" type="' + type + '" value="' + esc(value || '') + '" class="px-2 py-1 border border-slate-300 rounded-lg text-xs">';
  }

  function tinySelect(id, options, value) {
    return '<select id="' + id + '" class="px-2 py-1 border border-slate-300 rounded-lg text-xs">' + options.map(function (o) {
      return '<option value="' + esc(o.value) + '"' + (String(o.value) === String(value || '') ? ' selected' : '') + '>' + esc(o.label) + '</option>';
    }).join('') + '</select>';
  }

  function onChange(ids, fn) {
    ids.forEach(function (id) { var n = el(id); if (n) n.addEventListener('change', fn); });
  }

  // --- Tổng quan --------------------------------------------------------------

  function loadSecDashboard() {
    var date = S.secDate || (S.today && S.today.today) || '';
    secBody(spinner('Đang tổng hợp số liệu an toàn...'));
    api('security', { query: { view: 'dashboard', date: date } }).then(function (d) {
      S.secDate = d.date;
      var t = d.today.attempts, ta = d.today.alerts, m = d.month.attempts, ma = d.month.alerts;
      var posture = d.posture || {};
      var chip = function (ok, label) {
        return badge((ok ? '✓ ' : '✗ ') + label, ok ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800');
      };
      var max = 1;
      (d.series || []).forEach(function (r) { max = Math.max(max, r.green + r.yellow + r.red); });
      var chart = '<div class="flex items-end gap-[2px] h-32">' + (d.series || []).map(function (r) {
        var h = function (n) { return Math.round((n / max) * 120); };
        return '<div class="flex-1 flex flex-col justify-end" title="' + esc(fmtDateVN(r.date) + ': ' + r.green + ' xanh, ' + r.yellow + ' vàng, ' + r.red + ' đỏ') + '">' +
          '<div class="bg-red-500" style="height:' + h(r.red) + 'px"></div>' +
          '<div class="bg-amber-400" style="height:' + h(r.yellow) + 'px"></div>' +
          '<div class="bg-emerald-500" style="height:' + h(r.green) + 'px"></div></div>';
      }).join('') + '</div>';

      var html =
        secCard('Tình trạng bảo vệ', '<div class="flex flex-wrap gap-2">' +
          chip(posture.geofenceConfigured, 'Vùng chấm công') + chip(posture.requireDevice, 'Bắt buộc thiết bị đã duyệt') +
          chip(posture.selfieMode === 'REQUIRED', 'Selfie: ' + posture.selfieMode) + chip(posture.qrMode !== 'OFF', 'QR: ' + posture.qrMode) +
          chip(posture.fourEyes, 'Nguyên tắc bốn mắt') + chip(posture.singleSession, 'Một phiên / tài khoản') + '</div>',
          tinyInput('ccSecDate', d.date, 'date')) +
        secCard('Hôm nay ' + fmtDateVN(d.date), '<div class="grid grid-cols-2 md:grid-cols-6 gap-2">' +
          kpi('Lượt chấm', t.total, 'border-slate-200 bg-white') +
          kpi('Xanh', t.green, toneFor(t.green, 'GREEN')) +
          kpi('Vàng', t.yellow, toneFor(t.yellow, 'YELLOW')) +
          kpi('Đỏ', t.red, toneFor(t.red, 'RED')) +
          kpi('Bị chặn', t.rejected, toneFor(t.rejected, 'RED')) +
          kpi('Cảnh báo mở', ta.open, toneFor(ta.open, 'YELLOW'), ta.total + ' cảnh báo trong ngày') + '</div>') +
        secCard('Tháng ' + d.period, '<div class="grid grid-cols-2 md:grid-cols-6 gap-2 mb-4">' +
          kpi('Lượt chấm', m.total, 'border-slate-200 bg-white') +
          kpi('Vàng', m.yellow, toneFor(m.yellow, 'YELLOW')) +
          kpi('Đỏ', m.red, toneFor(m.red, 'RED')) +
          kpi('Vi phạm đã kết luận', ma.violations, toneFor(ma.violations, 'RED')) +
          kpi('Điều chỉnh', d.month.adjustments, 'border-slate-200 bg-white', d.month.selfApprovedAdjustments + ' tự duyệt') +
          kpi('Cảnh báo mở', ma.open, toneFor(ma.open, 'YELLOW')) + '</div>' + chart +
          '<p class="text-[11px] text-slate-500 mt-1">Cột: số lượt chấm theo ngày (xanh / vàng / đỏ).</p>') +
        '<div class="grid md:grid-cols-3 gap-4">' +
        secCard('Việc chờ xử lý', '<div class="grid grid-cols-2 gap-2">' +
          kpi('Thiết bị chờ duyệt', d.pending.devices, toneFor(d.pending.devices, 'YELLOW')) +
          kpi('Ca tự nhận chờ', d.pending.selfDuty, toneFor(d.pending.selfDuty, 'YELLOW')) +
          kpi('Thiết bị dùng chung', d.sharedDevices, toneFor(d.sharedDevices, 'RED')) +
          kpi('Phiên đang mở', d.activeSessions, 'border-slate-200 bg-white') + '</div>') +
        secCard('Cảnh báo theo loại (tháng)', (d.byCategory || []).length ? '<div class="space-y-1">' + d.byCategory.map(function (c) {
          return '<div class="flex items-center gap-2 text-xs">' + riskBadge(c.level) + '<span class="flex-1">' + esc(c.label) + '</span><strong>' + c.n + '</strong></div>';
        }).join('') + '</div>' : emptyBox('Không có cảnh báo.')) +
        secCard('Nhiều cảnh báo nhất (tháng)', (d.topPeople || []).length ? '<div class="space-y-1">' + d.topPeople.map(function (p) {
          return '<div class="flex items-center gap-2 text-xs"><span class="flex-1">' + esc(p.name || p.employeeId) + '</span><strong>' + p.count + '</strong></div>';
        }).join('') + '</div><p class="text-[11px] text-slate-500 mt-2">Số cảnh báo chỉ là tín hiệu để xem lại, không phải kết luận vi phạm.</p>'
          : emptyBox('Không có.')) +
        '</div>';
      secBody(html);
      onChange(['ccSecDate'], function () { S.secDate = el('ccSecDate').value; loadSecDashboard(); });
    }).catch(secFail);
  }

  // --- Cảnh báo ---------------------------------------------------------------

  function loadSecAlerts() {
    var f = S.secAlertFilter || (S.secAlertFilter = { status: 'ACTIVE', level: '' });
    secBody(spinner());
    api('security', { query: { view: 'alerts', status: f.status, level: f.level } }).then(function (d) {
      S.secAlerts = d.alerts || [];
      var toolbar = tinySelect('ccSecAlertStatus', [
        { value: 'ACTIVE', label: 'Đang mở' }, { value: '', label: 'Tất cả' }, { value: 'RESOLVED', label: 'Đã xử lý' }, { value: 'DISMISSED', label: 'Bỏ qua' }
      ], f.status) + tinySelect('ccSecAlertLevel', [
        { value: '', label: 'Mọi mức' }, { value: 'RED', label: 'Đỏ' }, { value: 'YELLOW', label: 'Vàng' }
      ], f.level);
      var list = S.secAlerts.map(function (a) {
        var open = a.status === 'OPEN' || a.status === 'REVIEWING';
        return '<div class="border border-slate-200 rounded-xl p-3" style="border-left:4px solid ' + (a.level === 'RED' ? '#dc2626' : '#f59e0b') + '">' +
          '<div class="flex flex-wrap items-center gap-2 mb-1">' + riskBadge(a.level) +
          badge(a.categoryLabel, 'bg-slate-100 text-slate-700') +
          badge(ALERT_STATUS_LABEL[a.status] || a.status, open ? 'bg-sky-100 text-sky-800' : 'bg-slate-100 text-slate-600') +
          '<span class="text-[11px] text-slate-400 ml-auto">' + esc(fmtDateVN(a.day)) + ' ' + esc(a.time) + '</span></div>' +
          '<p class="text-sm font-semibold text-slate-800">' + esc(a.title) + '</p>' +
          (a.employeeName ? '<p class="text-xs text-slate-700">Cán bộ: ' + esc(a.employeeName) + '</p>' : '') +
          '<p class="text-xs text-slate-600">Nguyên nhân: ' + esc(a.cause) + '</p>' +
          (a.handledByName ? '<p class="text-xs text-slate-500">Người xử lý: ' + esc(a.handledByName) +
            (a.resolution ? ' - kết quả: ' + esc(RESOLUTION_LABEL[a.resolution] || a.resolution) : '') +
            (a.resolutionNote ? ' - ' + esc(a.resolutionNote) : '') + '</p>' : '') +
          (a.evidence ? '<details class="mt-1"><summary class="text-xs text-medical-700 cursor-pointer">Bằng chứng</summary>' +
            '<pre class="text-[11px] bg-slate-50 rounded p-2 overflow-x-auto whitespace-pre-wrap">' + esc(JSON.stringify(a.evidence, null, 2)) + '</pre></details>' : '') +
          '<div class="flex flex-wrap gap-2 mt-2">' +
          (a.attemptId ? '<button type="button" data-cc-act="sec-attempt" data-id="' + esc(a.attemptId) + '" class="px-3 py-1 bg-slate-100 rounded-lg text-xs">Xem lượt chấm #' + esc(a.attemptId) + '</button>' : '') +
          (can('security.review') ? '<button type="button" data-cc-act="sec-alert-handle" data-id="' + esc(a.id) + '" class="px-3 py-1 bg-medical-600 text-white rounded-lg text-xs font-semibold">' +
            (open ? 'Xử lý' : 'Mở lại / sửa kết luận') + '</button>' : '') +
          '</div></div>';
      }).join('');
      secBody(secCard('Cảnh báo (' + S.secAlerts.length + ')', '<div class="space-y-2">' + (list || emptyBox('Không có cảnh báo nào.')) + '</div>' +
        '<p class="text-[11px] text-slate-500 mt-3">Mức VÀNG/ĐỎ là tín hiệu tự động. Chỉ người xử lý được kết luận "vi phạm" sau khi xem bằng chứng.</p>', toolbar));
      onChange(['ccSecAlertStatus', 'ccSecAlertLevel'], function () {
        S.secAlertFilter = { status: el('ccSecAlertStatus').value, level: el('ccSecAlertLevel').value };
        loadSecAlerts();
      });
    }).catch(secFail);
  }

  function openAlertHandle(id) {
    var a = (S.secAlerts || []).filter(function (x) { return String(x.id) === String(id); })[0];
    if (!a) return;
    var html = '<p class="text-sm font-semibold text-slate-800 mb-1">' + esc(a.title) + '</p>' +
      '<p class="text-xs text-slate-600 mb-3">' + esc(a.cause) + '</p>' +
      field('Trạng thái', select('status', [
        { value: 'REVIEWING', label: 'Đang xem xét' }, { value: 'RESOLVED', label: 'Đã xử lý (đóng)' },
        { value: 'DISMISSED', label: 'Bỏ qua (đóng)' }, { value: 'OPEN', label: 'Mở lại' }
      ], a.status === 'OPEN' ? 'REVIEWING' : a.status)) +
      field('Kết quả (khi đóng)', select('resolution', [
        { value: '', label: '-- chọn --' }, { value: 'VALID', label: 'Hợp lệ - không có gian lận' },
        { value: 'TECHNICAL', label: 'Lỗi kỹ thuật (GPS, camera, mạng...)' }, { value: 'VIOLATION', label: 'Vi phạm (đã xác minh)' },
        { value: 'OTHER', label: 'Khác' }
      ], a.resolution || '')) +
      field('Nhận xét', textarea('note', '', 3), 'Bắt buộc khi đóng. Kết luận vi phạm cần nêu cụ thể bằng chứng đã xem (≥ 15 ký tự).') +
      submitRow('Lưu kết luận');
    openModal('Xử lý cảnh báo', html, function () {
      var v = modalValues();
      api('security', { body: { action: 'alert_update', id: a.id, status: v.status, resolution: v.resolution, note: v.note } }).then(function (data) {
        closeModal();
        toast(data.message, 'success');
        loadSecAlerts();
      }).catch(fail);
    });
  }

  // --- Lượt chấm & ảnh ----------------------------------------------------------

  /** Ảnh selfie: tải bằng phiếu đăng nhập rồi hiển thị qua blob URL (ảnh không có đường dẫn công khai). */
  function loadSelfieInto(imgId, attemptId, frame) {
    var img = el(imgId);
    if (!img) return;
    fetch('/api/attendance/security?view=selfie&id=' + encodeURIComponent(attemptId) + (frame ? '&frame=' + frame : ''), {
      headers: { Authorization: 'Bearer ' + (S.session ? S.session.token : '') }, cache: 'no-store'
    }).then(function (res) {
      if (!res.ok) return res.json().catch(function () { return {}; }).then(function (d) { throw new Error(d.error || 'Không tải được ảnh.'); });
      return res.blob();
    }).then(function (blob) {
      var url = URL.createObjectURL(blob);
      img.onload = function () { setTimeout(function () { URL.revokeObjectURL(url); }, 1000); };
      img.src = url;
      img.classList.remove('hidden');
    }).catch(function (err) {
      img.insertAdjacentHTML('afterend', '<p class="text-xs text-slate-500">' + esc(err.message) + '</p>');
    });
  }

  function openAttemptDetail(id) {
    openModal('Lượt chấm #' + id, spinner(), null);
    api('security', { query: { view: 'attempt', id: id } }).then(function (d) {
      if (el('ccModal').classList.contains('hidden')) return;
      var a = d.attempt;
      var row = function (k, v) { return '<tr class="border-t border-slate-100"><td class="' + TD + ' text-slate-500 w-40">' + esc(k) + '</td><td class="' + TD + '">' + v + '</td></tr>'; };
      var map = a.lat != null ? '<a class="text-medical-700 underline" target="_blank" rel="noopener noreferrer" href="https://www.openstreetmap.org/?mlat=' +
        encodeURIComponent(a.lat) + '&mlon=' + encodeURIComponent(a.lng) + '#map=18/' + encodeURIComponent(a.lat) + '/' + encodeURIComponent(a.lng) + '">' +
        esc(Number(a.lat).toFixed(6) + ', ' + Number(a.lng).toFixed(6)) + '</a>' : '—';
      var html = '<div class="flex flex-wrap items-center gap-2 mb-2">' + riskBadge(a.riskLevel) +
        badge(a.result === 'ACCEPTED' ? 'Được ghi nhận' : 'Bị chặn', a.result === 'ACCEPTED' ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800') +
        '<span class="text-xs text-slate-500">' + esc(ATTEMPT_KIND_LABEL[a.kind] || a.kind) + '</span></div>' +
        '<table class="w-full text-xs mb-3"><tbody>' +
        row('Cán bộ', esc(a.employeeName || '—')) +
        row('Giờ máy chủ', esc(fmtDateVN(a.workDate) + ' ' + a.serverTime)) +
        row('Lệch đồng hồ máy', a.clockSkewMs != null ? esc(Math.round(a.clockSkewMs / 1000) + ' giây') : '—') +
        row('Vị trí', map) +
        row('Sai số GPS', a.accuracyM != null ? esc(Math.round(a.accuracyM) + ' m') : '—') +
        row('Cách Trạm', a.distanceM != null ? esc(Math.round(a.distanceM) + ' m') + (a.geofenceOk === 'false' || a.geofenceOk === false ? ' ' + badge('ngoài vùng', 'bg-red-100 text-red-800') : '') : '—') +
        row('Thiết bị', esc(d.device ? (d.device.label || '') + ' (' + (DEVICE_STATUS_LABEL[d.device.status] || d.device.status) + ')' : 'không xác định') +
          ' · chữ ký ' + (String(a.deviceSignatureOk) === 'true' ? '✓' : '✗')) +
        row('IP / trình duyệt', esc((a.ip || '—') + ' · ' + (a.browser || '') + (a.ipGeo ? ' · ' + a.ipGeo : ''))) +
        row('Khuôn mặt', esc(a.faceScore != null ? 'tương đồng ' + Math.round(a.faceScore * 100) + '%' : 'chưa đối chiếu') + ' · người thật: ' + esc(a.livenessResult || '—')) +
        row('QR tại Trạm', a.qrUsed ? '✓' : '—') +
        '</tbody></table>' +
        (a.reasons && a.reasons.length ? '<p class="text-xs font-semibold text-slate-600 mb-1">Lý do:</p>' + reasonsHtml(a.reasons) : '<p class="text-xs text-emerald-700">Không có dấu hiệu bất thường.</p>') +
        (a.aiVerdict ? '<p class="text-[11px] text-slate-500 mt-2">AI tham khảo (không dùng để kết luận): ' + esc(a.aiVerdict.note || JSON.stringify(a.aiVerdict)) + '</p>' : '');
      if (d.canViewSelfie) {
        html += '<div class="grid grid-cols-2 gap-2 mt-3">' +
          '<div><p class="text-[11px] text-slate-500 mb-1">Khung nhìn thẳng</p><img id="ccSelfieN" class="hidden w-full rounded-lg border" alt="Ảnh selfie"></div>' +
          '<div><p class="text-[11px] text-slate-500 mb-1">Khung động tác</p><img id="ccSelfieA" class="hidden w-full rounded-lg border" alt="Ảnh động tác"></div></div>' +
          '<p class="text-[11px] text-slate-400 mt-1">Ảnh chỉ để xem; mỗi lần xem được ghi vào nhật ký kiểm toán.</p>';
      } else if (a.hasSelfie) {
        html += '<p class="text-xs text-slate-500 mt-3">Có ảnh selfie - cần quyền xem xét bằng chứng để xem.</p>';
      }
      if ((d.alerts || []).length) {
        html += '<p class="text-xs font-semibold text-slate-600 mt-3 mb-1">Cảnh báo liên quan:</p>' + d.alerts.map(function (x) {
          return '<p class="text-xs">' + riskBadge(x.level) + ' ' + esc(x.title) + ' - ' + esc(ALERT_STATUS_LABEL[x.status] || x.status) + '</p>';
        }).join('');
      }
      html += '<div class="flex flex-wrap gap-2 pt-3 border-t border-slate-200 mt-3">' +
        (d.canViewSelfie && can('security.review') ? '<button type="button" data-cc-act="sec-template" data-id="' + esc(a.id) +
          '" class="px-3 py-1.5 bg-slate-800 text-white rounded-lg text-xs">Dùng ảnh này làm ảnh mẫu khuôn mặt</button>' : '') +
        '<button type="button" data-cc-act="modal-cancel" class="px-3 py-1.5 bg-slate-100 rounded-lg text-xs">Đóng</button></div>';
      el('ccModalBody').innerHTML = html;
      if (d.canViewSelfie) {
        loadSelfieInto('ccSelfieN', a.id, '');
        if (a.kind !== 'DEVICE_REGISTER') loadSelfieInto('ccSelfieA', a.id, 'action');
      }
    }).catch(function (err) { el('ccModalBody').innerHTML = emptyBox(err.message || 'Không tải được lượt chấm.'); });
  }

  function loadSecAttempts() {
    var f = S.secAttemptFilter || (S.secAttemptFilter = { date: (S.today && S.today.today) || '', result: '', level: '' });
    secBody(spinner());
    api('security', { query: { view: 'attempts', date: f.date, result: f.result, level: f.level } }).then(function (d) {
      var rows = (d.attempts || []).map(function (a) {
        return '<tr class="border-t border-slate-100 hover:bg-slate-50 cursor-pointer" data-cc-act="sec-attempt" data-id="' + esc(a.id) + '">' +
          '<td class="' + TD + ' tabular-nums">' + esc(a.serverTime) + '</td>' +
          '<td class="' + TD + '">' + esc(a.employeeName) + '</td>' +
          '<td class="' + TD + '">' + esc(ATTEMPT_KIND_LABEL[a.kind] || a.kind) + '</td>' +
          '<td class="' + TD + '">' + riskBadge(a.riskLevel) + '</td>' +
          '<td class="' + TD + '">' + (a.result === 'ACCEPTED' ? 'Ghi nhận' : '<span class="text-red-700 font-semibold">Chặn</span>') + '</td>' +
          '<td class="' + TD + '">' + (a.distanceM != null ? esc(Math.round(a.distanceM) + ' m') : '—') + '</td>' +
          '<td class="' + TD + ' text-slate-600">' + esc((a.reasons || []).map(function (r) { return r.code; }).join(', ')) + '</td></tr>';
      }).join('');
      var toolbar = tinyInput('ccSecAttDate', f.date, 'date') +
        tinySelect('ccSecAttResult', [{ value: '', label: 'Mọi kết quả' }, { value: 'ACCEPTED', label: 'Ghi nhận' }, { value: 'REJECTED', label: 'Bị chặn' }], f.result) +
        tinySelect('ccSecAttLevel', [{ value: '', label: 'Mọi mức' }, { value: 'GREEN', label: 'Xanh' }, { value: 'YELLOW', label: 'Vàng' }, { value: 'RED', label: 'Đỏ' }], f.level);
      secBody(secCard('Sổ bằng chứng lượt chấm', rows ? '<div class="overflow-x-auto"><table class="w-full text-xs min-w-[720px]"><thead><tr class="bg-slate-50 text-slate-500">' +
        '<th class="' + TH + '">Giờ</th><th class="' + TH + '">Cán bộ</th><th class="' + TH + '">Thao tác</th><th class="' + TH + '">Mức</th>' +
        '<th class="' + TH + '">Kết quả</th><th class="' + TH + '">Cách Trạm</th><th class="' + TH + '">Mã lý do</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
        : emptyBox('Không có lượt chấm nào.'), toolbar));
      onChange(['ccSecAttDate', 'ccSecAttResult', 'ccSecAttLevel'], function () {
        S.secAttemptFilter = { date: el('ccSecAttDate').value, result: el('ccSecAttResult').value, level: el('ccSecAttLevel').value };
        loadSecAttempts();
      });
    }).catch(secFail);
  }

  // --- Thiết bị ---------------------------------------------------------------

  function loadSecDevices() {
    var status = S.secDeviceStatus === undefined ? 'PENDING' : S.secDeviceStatus;
    secBody(spinner());
    api('security', { query: { view: 'devices', status: status } }).then(function (d) {
      var review = isAdmin();
      var list = (d.devices || []).map(function (x) {
        return '<div class="border border-slate-200 rounded-xl p-3">' +
          '<div class="flex flex-wrap items-center gap-2 mb-1"><span class="font-semibold text-sm">' + esc(x.employeeName || '—') + '</span>' +
          (x.stationCode ? badge('Trạm: ' + x.stationCode, 'bg-medical-50 text-medical-800') : '') +
          badge(DEVICE_STATUS_LABEL[x.status] || x.status, x.status === 'APPROVED' ? 'bg-emerald-100 text-emerald-800' : x.status === 'PENDING' ? 'bg-amber-100 text-amber-800' : 'bg-red-100 text-red-800') +
          (x.accountsOnDevice > 1 ? badge('Dùng chung ' + x.accountsOnDevice + ' tài khoản', 'bg-red-100 text-red-800') : '') +
          (x.hasFaceTemplate ? badge('Có ảnh mẫu', 'bg-slate-100 text-slate-600') : badge('Chưa có ảnh mẫu', 'bg-slate-100 text-slate-500')) +
          '<span class="text-[11px] text-slate-400 ml-auto">' + esc(fmtTimestamp(x.createdAt)) + '</span></div>' +
          '<p class="text-xs text-slate-600">' + esc((x.label || '') + ' · ' + (x.platform || '') + ' · ' + (x.browser || '')) + '</p>' +
          '<p class="text-[11px] text-slate-500">Mã thiết bị ' + esc(String(x.deviceHash || '').slice(0, 16)) + '… · IP ' + esc(x.firstIp || '—') +
          (x.lastIp && x.lastIp !== x.firstIp ? ' → ' + esc(x.lastIp) : '') + (x.lastSeenAt ? ' · dùng gần nhất ' + esc(fmtTimestamp(x.lastSeenAt)) : '') + '</p>' +
          (x.requestReason ? '<p class="text-xs text-slate-600">Lý do: ' + esc(x.requestReason) + '</p>' : '') +
          (x.decidedByName ? '<p class="text-xs text-slate-500">Người xử lý: ' + esc(x.decidedByName) + (x.decisionNote ? ' - ' + esc(x.decisionNote) : '') + '</p>' : '') +
          '<div class="flex flex-wrap gap-2 mt-2">' +
          (x.registrationAttemptId ? '<button type="button" data-cc-act="sec-attempt" data-id="' + esc(x.registrationAttemptId) + '" class="px-3 py-1 bg-slate-100 rounded-lg text-xs">Ảnh đăng ký</button>' : '') +
          (review && x.status === 'PENDING' ? '<button type="button" data-cc-act="sec-device" data-id="' + esc(x.id) + '" data-decision="APPROVE" class="px-3 py-1 bg-emerald-600 text-white rounded-lg text-xs font-semibold">Duyệt</button>' +
            '<button type="button" data-cc-act="sec-device" data-id="' + esc(x.id) + '" data-decision="REJECT" class="px-3 py-1 bg-red-600 text-white rounded-lg text-xs">Từ chối</button>' : '') +
          (review && x.status === 'APPROVED' ? '<button type="button" data-cc-act="sec-device" data-id="' + esc(x.id) + '" data-decision="REVOKE" class="px-3 py-1 bg-red-600 text-white rounded-lg text-xs">Thu hồi</button>' : '') +
          '</div></div>';
      }).join('');
      secBody(secCard('Thiết bị chấm công', '<div class="space-y-2">' + (list || emptyBox('Không có thiết bị nào.')) + '</div>',
        tinySelect('ccSecDevStatus', [{ value: 'PENDING', label: 'Chờ duyệt' }, { value: 'APPROVED', label: 'Đã duyệt' },
          { value: 'REJECTED', label: 'Từ chối' }, { value: 'REVOKED', label: 'Thu hồi' }, { value: '', label: 'Tất cả' }], status)));
      onChange(['ccSecDevStatus'], function () { S.secDeviceStatus = el('ccSecDevStatus').value; loadSecDevices(); });
    }).catch(secFail);
  }

  function decideDevice(id, decision) {
    var label = { APPROVE: 'Duyệt thiết bị', REJECT: 'Từ chối thiết bị', REVOKE: 'Thu hồi thiết bị' }[decision];
    var html = (decision === 'APPROVE'
      ? '<p class="text-sm text-slate-600 mb-3">Hãy xem ảnh đăng ký trước khi duyệt. Ảnh này sẽ làm ảnh mẫu khuôn mặt nếu cán bộ chưa có.</p>' +
        checkbox('replaceTemplate', 'Thay ảnh mẫu hiện có bằng ảnh đăng ký này', false)
      : '<p class="text-sm text-slate-600 mb-3">Thiết bị sẽ không dùng chấm công được nữa. Lịch sử cũ vẫn được giữ nguyên.</p>') +
      field('Ghi chú', textarea('note', '', 2), decision === 'APPROVE' ? 'Không bắt buộc.' : 'Bắt buộc (≥ 5 ký tự).') + submitRow(label);
    openModal(label, html, function () {
      var v = modalValues();
      api('security', { body: { action: 'device_decide', id: id, decision: decision, note: v.note, replaceTemplate: !!v.replaceTemplate } }).then(function (data) {
        closeModal();
        toast(data.message, 'success');
        loadSecDevices();
      }).catch(fail);
    });
  }

  // --- Ca trực tự nhận ------------------------------------------------------------

  function loadSecSelfDuty() {
    secBody(spinner());
    api('security', { query: { view: 'self_duty' } }).then(function (d) {
      var list = (d.items || []).map(function (x) {
        return '<div class="border border-slate-200 rounded-xl p-3">' +
          '<div class="flex flex-wrap items-center gap-2 mb-1"><span class="font-semibold text-sm">' + esc(x.employeeName) + '</span>' +
          riskBadge(x.riskLevel) + '</div>' +
          '<p class="text-xs text-slate-600">' + esc(x.shiftName + ' (' + x.shiftTime + ') ngày ' + fmtDateVN(x.dutyDate)) + '</p>' +
          '<p class="text-xs text-slate-500">Nhận ca ' + esc(x.checkIn || '—') + ' · kết ca ' + esc(x.checkOut || '—') + '</p>' +
          '<div class="flex flex-wrap gap-2 mt-2">' +
          (x.checkInAttemptId ? '<button type="button" data-cc-act="sec-attempt" data-id="' + esc(x.checkInAttemptId) + '" class="px-3 py-1 bg-slate-100 rounded-lg text-xs">Bằng chứng nhận ca</button>' : '') +
          (x.checkOutAttemptId ? '<button type="button" data-cc-act="sec-attempt" data-id="' + esc(x.checkOutAttemptId) + '" class="px-3 py-1 bg-slate-100 rounded-lg text-xs">Bằng chứng kết ca</button>' : '') +
          (can('security.review') ? '<button type="button" data-cc-act="sec-selfduty" data-id="' + esc(x.id) + '" data-decision="APPROVE" class="px-3 py-1 bg-emerald-600 text-white rounded-lg text-xs font-semibold">Xác nhận</button>' +
            '<button type="button" data-cc-act="sec-selfduty" data-id="' + esc(x.id) + '" data-decision="REJECT" class="px-3 py-1 bg-red-600 text-white rounded-lg text-xs">Không xác nhận</button>' : '') +
          '</div></div>';
      }).join('');
      secBody(secCard('Ca trực tự nhận chờ xác nhận', '<p class="text-xs text-slate-500 mb-3">Ca tự nhận ngoài lịch chỉ được tính giờ trực sau khi được xác nhận.</p>' +
        '<div class="space-y-2">' + (list || emptyBox('Không có ca nào chờ xác nhận.')) + '</div>'));
    }).catch(secFail);
  }

  function decideSelfDuty(id, decision) {
    var approve = decision === 'APPROVE';
    openModal(approve ? 'Xác nhận ca trực' : 'Không xác nhận ca trực',
      field('Ghi chú', textarea('note', '', 2), approve ? 'Không bắt buộc.' : 'Bắt buộc (≥ 5 ký tự).') + submitRow(approve ? 'Xác nhận' : 'Không xác nhận'),
      function () {
        var v = modalValues();
        api('security', { body: { action: 'self_duty_decide', id: id, decision: decision, note: v.note } }).then(function (data) {
          closeModal();
          toast(data.message, 'success');
          loadSecSelfDuty();
        }).catch(fail);
      });
  }

  // --- Lịch sử điều chỉnh -------------------------------------------------------

  function describeRecord(r) {
    if (!r) return '—';
    if (r.punchType) return (r.punchType === 'IN' ? 'Vào ' : 'Ra ') + (r.time || '') + (r.state && r.state !== 'ACTIVE' ? ' [' + r.state + ']' : '');
    return 'Nhận ' + (r.checkIn || '—') + ', kết ' + (r.checkOut || '—');
  }

  function loadSecAdjustments() {
    var period = S.secAdjPeriod || currentPeriod();
    secBody(spinner());
    api('security', { query: { view: 'adjustments', period: period } }).then(function (d) {
      var rows = (d.adjustments || []).map(function (x) {
        return '<tr class="border-t border-slate-100">' +
          '<td class="' + TD + '">' + esc(fmtTimestamp(x.createdAt)) + '</td>' +
          '<td class="' + TD + '">' + esc(x.employeeName) + '<br><span class="text-slate-400">' + esc(fmtDateVN(x.workDate)) + '</span></td>' +
          '<td class="' + TD + '">' + esc((x.targetType === 'PUNCH' ? 'Lượt chấm' : 'Nhật ký trực') + ' · ' + ({ CREATE: 'bổ sung', REPLACE: 'thay thế', VOID: 'huỷ hiệu lực' }[x.operation] || x.operation)) + '</td>' +
          '<td class="' + TD + '">' + esc(describeRecord(x.beforeData)) + '</td>' +
          '<td class="' + TD + '">' + esc(describeRecord(x.afterData)) + '</td>' +
          '<td class="' + TD + '">' + esc(x.reason) + '</td>' +
          '<td class="' + TD + '">' + esc(x.requestedByName || '') + '</td>' +
          '<td class="' + TD + '">' + esc(x.approvedByName || '') + (x.selfApproved ? ' ' + badge('tự duyệt', 'bg-amber-100 text-amber-800') : '') + '</td></tr>';
      }).join('');
      secBody(secCard('Lịch sử điều chỉnh (chỉ ghi thêm, không sửa được)', rows
        ? '<div class="overflow-x-auto"><table class="w-full text-xs min-w-[900px]"><thead><tr class="bg-slate-50 text-slate-500">' +
          '<th class="' + TH + '">Thời điểm</th><th class="' + TH + '">Cán bộ / ngày</th><th class="' + TH + '">Thao tác</th>' +
          '<th class="' + TH + '">Trước</th><th class="' + TH + '">Sau</th><th class="' + TH + '">Lý do</th>' +
          '<th class="' + TH + '">Người đề nghị</th><th class="' + TH + '">Người duyệt</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
        : emptyBox('Không có điều chỉnh nào trong kỳ.'), tinyInput('ccSecAdjPeriod', period, 'month')));
      onChange(['ccSecAdjPeriod'], function () { S.secAdjPeriod = el('ccSecAdjPeriod').value; loadSecAdjustments(); });
    }).catch(secFail);
  }

  // --- Phiên đăng nhập ----------------------------------------------------------

  function loadSecSessions() {
    secBody(spinner());
    api('security', { query: { view: 'sessions' } }).then(function (d) {
      var counts = {};
      (d.sessions || []).forEach(function (x) { counts[x.userId] = (counts[x.userId] || 0) + 1; });
      var rows = (d.sessions || []).map(function (x) {
        return '<tr class="border-t border-slate-100">' +
          '<td class="' + TD + '">' + esc(x.name || x.username) + (counts[x.userId] > 1 ? ' ' + badge(counts[x.userId] + ' phiên', 'bg-amber-100 text-amber-800') : '') + '</td>' +
          '<td class="' + TD + '">' + esc(x.browser || '') + '</td>' +
          '<td class="' + TD + '">' + esc(x.ip || '—') + (x.lastIp && x.lastIp !== x.ip ? ' → ' + esc(x.lastIp) : '') +
          (x.ipChanges ? ' ' + badge('đổi IP ' + x.ipChanges + ' lần', 'bg-amber-100 text-amber-800') : '') + '</td>' +
          '<td class="' + TD + '">' + esc(fmtTimestamp(x.createdAt)) + '</td>' +
          '<td class="' + TD + '">' + esc(fmtTimestamp(x.lastSeenAt)) + '</td>' +
          '<td class="' + TD + '">' + (x.current ? badge('Phiên này', 'bg-medical-100 text-medical-800')
            : '<button type="button" data-cc-act="sec-session-revoke" data-id="' + esc(x.id) + '" class="text-red-600 hover:underline">Đóng phiên</button>') + '</td></tr>';
      }).join('');
      secBody(secCard('Phiên đăng nhập đang mở', rows
        ? '<div class="overflow-x-auto"><table class="w-full text-xs min-w-[720px]"><thead><tr class="bg-slate-50 text-slate-500">' +
          '<th class="' + TH + '">Tài khoản</th><th class="' + TH + '">Trình duyệt</th><th class="' + TH + '">IP</th>' +
          '<th class="' + TH + '">Bắt đầu</th><th class="' + TH + '">Hoạt động gần nhất</th><th class="' + TH + '"></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
        : emptyBox('Không có phiên nào.')));
    }).catch(secFail);
  }

  function revokeSessionUi(id) {
    openModal('Đóng phiên đăng nhập', field('Lý do', textarea('reason', '', 2)) + submitRow('Đóng phiên'), function () {
      var v = modalValues();
      api('security', { body: { action: 'session_revoke', id: id, reason: v.reason } }).then(function (data) {
        closeModal();
        toast(data.message, 'success');
        loadSecSessions();
      }).catch(fail);
    });
  }

  // --- Cấu hình -----------------------------------------------------------------

  function loadSecSettings() {
    secBody(spinner());
    api('security', { query: { view: 'settings' } }).then(function (d) {
      var s = d.settings;
      var g = s.geofence || {};
      var stGeos = s.stationGeofences || {};
      S.secStations = d.stations || [];
      S.secApprovedDevices = d.approvedDevices || [];
      var dis = d.canConfigure ? '' : 'disabled';
      var modes = [{ value: 'OFF', label: 'Tắt' }, { value: 'OPTIONAL', label: 'Không bắt buộc (thiếu → VÀNG)' }, { value: 'REQUIRED', label: 'Bắt buộc (thiếu → ĐỎ)' }];
      var numField = function (label, name, value, hint) { return field(label, input(name, value, 'number', 'step="any" ' + dis), hint); };

      var stationCards = S.secStations.length
        ? S.secStations.map(function (st) {
            var cfg = stGeos[st.code] || { enabled: true, lat: null, lng: null, radiusM: g.radiusM || 150, maxAccuracyM: g.maxAccuracyM || 100, restrictDevices: false, allowedDeviceIds: [] };
            var allowedSet = new Set(cfg.allowedDeviceIds || []);
            var devChecks = S.secApprovedDevices.length
              ? '<div class="max-h-32 overflow-y-auto border border-slate-200 rounded-lg p-2 bg-white space-y-1">' +
                S.secApprovedDevices.map(function (dev) {
                  var chk = allowedSet.has(dev.id) || allowedSet.has(dev.deviceHash) ? ' checked' : '';
                  return '<label class="flex items-center gap-2 text-xs text-slate-700">' +
                    '<input type="checkbox" data-cc-st-dev="' + esc(st.code) + '" value="' + esc(dev.id) + '"' + chk + ' ' + dis + '>' +
                    '<span>' + esc(dev.employeeName || '—') + ' · ' + esc(dev.label) + (dev.stationCode ? ' [' + esc(dev.stationCode) + ']' : '') + '</span></label>';
                }).join('') + '</div>'
              : '<p class="text-[11px] text-slate-400">Chưa có thiết bị nào được duyệt để gán cho điểm trạm này.</p>';
            return '<div class="border border-slate-200 rounded-xl p-3 bg-slate-50" data-cc-st-box="' + esc(st.code) + '" data-cc-st-name="' + esc(st.name) + '">' +
              '<div class="flex flex-wrap items-center gap-2 mb-2">' +
              '<span class="font-bold text-sm text-medical-800">' + esc(st.name) + '</span>' +
              badge(st.code, 'bg-slate-200 text-slate-700') +
              '<label class="ml-auto flex items-center gap-1.5 text-xs"><input type="checkbox" data-cc-st-field="enabled" ' + (cfg.enabled !== false ? 'checked ' : '') + dis + '> Bật GPS điểm trạm</label>' +
              '</div>' +
              '<div class="grid grid-cols-2 md:grid-cols-4 gap-2 mb-2">' +
              '<div><label class="block text-[11px] text-slate-500">Vĩ độ (Lat)</label><input type="number" step="any" data-cc-st-field="lat" value="' + esc(cfg.lat == null ? '' : cfg.lat) + '" ' + dis + ' class="w-full px-2 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"></div>' +
              '<div><label class="block text-[11px] text-slate-500">Kinh độ (Lng)</label><input type="number" step="any" data-cc-st-field="lng" value="' + esc(cfg.lng == null ? '' : cfg.lng) + '" ' + dis + ' class="w-full px-2 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"></div>' +
              '<div><label class="block text-[11px] text-slate-500">Bán kính (m)</label><input type="number" data-cc-st-field="radiusM" value="' + esc(cfg.radiusM || 150) + '" ' + dis + ' class="w-full px-2 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"></div>' +
              '<div><label class="block text-[11px] text-slate-500">Sai số GPS tối đa (m)</label><input type="number" data-cc-st-field="maxAccuracyM" value="' + esc(cfg.maxAccuracyM || 100) + '" ' + dis + ' class="w-full px-2 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"></div>' +
              '</div>' +
              (d.canConfigure ? '<button type="button" data-cc-act="sec-station-geo-here" data-station="' + esc(st.code) + '" class="mb-2 px-3 py-1 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg text-xs font-medium"><i class="fas fa-location-crosshairs mr-1 text-medical-600"></i>Lấy đúng vị trí GPS hiện tại cho điểm trạm này</button>' : '') +
              '<div class="mt-2 pt-2 border-t border-slate-200">' +
              '<label class="flex items-center gap-2 text-xs font-medium text-slate-700 mb-1.5"><input type="checkbox" data-cc-st-field="restrictDevices" ' + (cfg.restrictDevices ? 'checked ' : '') + dis + '> Chỉ cho phép các thiết bị chấm công được chọn bên dưới chấm tại điểm trạm này</label>' +
              devChecks + '</div></div>';
          }).join('')
        : emptyBox('Chưa có danh mục điểm trạm nào trong hệ thống.');

      var html = '<form id="ccSecSettingsForm" onsubmit="return false">' +
        '<div class="grid md:grid-cols-2 gap-4">' +
        '<div><h3 class="font-semibold text-sm text-slate-700 mb-2">Vùng chấm công mặc định (máy chủ tự tính khoảng cách)</h3>' +
        '<label class="flex items-center gap-2 mb-2 text-sm"><input name="geoEnabled" type="checkbox" ' + (g.enabled ? 'checked ' : '') + dis + '> Bật kiểm tra vùng chấm công</label>' +
        '<div class="grid grid-cols-2 gap-2">' + numField('Vĩ độ Trạm chính', 'geoLat', g.lat) + numField('Kinh độ Trạm chính', 'geoLng', g.lng) + '</div>' +
        (d.canConfigure ? '<button type="button" data-cc-act="sec-geo-here" class="mb-3 px-3 py-1.5 bg-slate-100 rounded-lg text-xs"><i class="fas fa-location-crosshairs mr-1"></i>Lấy vị trí hiện tại (đứng tại Trạm)</button>' : '') +
        '<div class="grid grid-cols-2 gap-2">' + numField('Bán kính (m)', 'geoRadius', g.radiusM) + numField('Sai số GPS tối đa (m)', 'geoAccuracy', g.maxAccuracyM) + '</div></div>' +
        '<div><h3 class="font-semibold text-sm text-slate-700 mb-2">Xác minh</h3>' +
        '<label class="flex items-center gap-2 mb-2 text-sm"><input name="requireDevice" type="checkbox" ' + (s.requireDevice ? 'checked ' : '') + dis + '> Bắt buộc thiết bị đã duyệt</label>' +
        field('Selfie trực tiếp', select('selfieMode', modes, s.selfieMode, dis)) +
        field('QR động tại Trạm', select('qrMode', modes, s.qrMode, dis), 'QR không bao giờ là yếu tố duy nhất.') +
        '<div class="grid grid-cols-2 gap-2">' + numField('Đổi mã QR sau (giây)', 'qrRotateSec', s.qrRotateSec) + numField('Mã QR sống (giây)', 'qrTtlSec', s.qrTtlSec) + '</div>' +
        '<label class="flex items-center gap-2 mb-2 text-sm"><input name="aiFaceCheck" type="checkbox" ' + (s.aiFaceCheck ? 'checked ' : '') + dis + '> Dùng AI tham khảo đối chiếu khuôn mặt (chỉ nâng lên VÀNG)</label>' +
        numField('Ngưỡng tương đồng khuôn mặt (0-1)', 'faceMatchThreshold', s.faceMatchThreshold) + '</div>' +
        '<div><h3 class="font-semibold text-sm text-slate-700 mb-2">Phát hiện bất thường</h3>' +
        '<div class="grid grid-cols-2 gap-2">' + numField('Tốc độ di chuyển tối đa (km/h)', 'maxSpeedKmh', s.maxSpeedKmh) +
        numField('Lệch đồng hồ tối đa (giây)', 'maxClockSkewSec', s.maxClockSkewSec) +
        numField('Thử thách sống (giây)', 'challengeTtlSec', s.challengeTtlSec) +
        numField('Ngưỡng điều chỉnh / tháng', 'maxAdjustmentsPerMonth', s.maxAdjustmentsPerMonth) + '</div></div>' +
        '<div><h3 class="font-semibold text-sm text-slate-700 mb-2">Quản trị & dữ liệu</h3>' +
        '<label class="flex items-center gap-2 mb-2 text-sm"><input name="fourEyes" type="checkbox" ' + (s.fourEyes ? 'checked ' : '') + dis + '> Nguyên tắc bốn mắt cho điều chỉnh của Quản trị</label>' +
        '<label class="flex items-center gap-2 mb-2 text-sm"><input name="singleSession" type="checkbox" ' + (s.singleSession ? 'checked ' : '') + dis + '> Mỗi tài khoản một phiên đăng nhập</label>' +
        numField('Giữ ảnh selfie (ngày)', 'selfieRetentionDays', s.selfieRetentionDays, 'Quá hạn thì ảnh tự xoá hằng ngày; ảnh mẫu khuôn mặt được giữ riêng.') + '</div>' +
        '</div>' +
        '<div class="mt-5 pt-4 border-t border-slate-200">' +
        '<h3 class="font-bold text-sm text-slate-800 mb-1"><i class="fas fa-map-location-dot text-medical-600 mr-1"></i>Cấu hình vị trí GPS và thiết bị chấm công theo từng điểm trạm</h3>' +
        '<p class="text-xs text-slate-500 mb-3">Mỗi điểm trạm có thể cấu hình toạ độ GPS riêng và danh sách thiết bị chấm công được phép tại điểm đó. Khi cán bộ thuộc điểm trạm chấm công, máy chủ đối chiếu đúng GPS và thiết bị của điểm trạm tương ứng.</p>' +
        '<div class="space-y-3">' + stationCards + '</div></div>' +
        '<div class="mt-4">' +
        (d.canConfigure ? field('Lý do thay đổi', textarea('reason', '', 2), 'Bắt buộc (≥ 10 ký tự) nếu thay đổi làm giảm mức bảo vệ.') +
          '<div class="flex flex-wrap gap-2"><button type="button" data-cc-act="sec-settings-save" class="px-4 py-2 bg-medical-600 text-white rounded-lg text-sm font-semibold">Lưu cấu hình</button>' +
          '<button type="button" data-cc-act="sec-purge" class="px-4 py-2 bg-slate-100 rounded-lg text-sm">Xoá ảnh quá hạn ngay</button></div>'
          : '<p class="text-xs text-slate-500">Bạn chỉ có quyền xem cấu hình.</p>') +
        '</div></form>';
      secBody(secCard('Cấu hình an toàn chấm công', html));
    }).catch(secFail);
  }

  function secFormValues() {
    var out = {};
    qsa('[name]', el('ccSecSettingsForm')).forEach(function (f) {
      out[f.getAttribute('name')] = f.type === 'checkbox' ? f.checked : f.value;
    });
    return out;
  }

  function collectStationGeofences() {
    var out = {};
    var numOrNull = function (x) { return x === '' || x == null ? null : Number(x); };
    qsa('[data-cc-st-box]', el('ccSecSettingsForm')).forEach(function (box) {
      var code = box.getAttribute('data-cc-st-box');
      var name = box.getAttribute('data-cc-st-name') || code;
      var readField = function (f) {
        var n = qs('[data-cc-st-field="' + f + '"]', box);
        if (!n) return null;
        return n.type === 'checkbox' ? n.checked : n.value;
      };
      var devs = qsa('input[data-cc-st-dev]:checked', box).map(function (cb) { return cb.value; });
      out[code] = {
        stationCode: code,
        stationName: name,
        enabled: !!readField('enabled'),
        lat: numOrNull(readField('lat')),
        lng: numOrNull(readField('lng')),
        radiusM: Number(readField('radiusM')) || 150,
        maxAccuracyM: Number(readField('maxAccuracyM')) || 100,
        restrictDevices: !!readField('restrictDevices'),
        allowedDeviceIds: devs
      };
    });
    return out;
  }

  function saveSecSettings() {
    var v = secFormValues();
    var numOrNull = function (x) { return x === '' || x == null ? null : Number(x); };
    var settings = {
      geofence: { enabled: v.geoEnabled, lat: numOrNull(v.geoLat), lng: numOrNull(v.geoLng), radiusM: Number(v.geoRadius), maxAccuracyM: Number(v.geoAccuracy) },
      stationGeofences: collectStationGeofences(),
      requireDevice: v.requireDevice, selfieMode: v.selfieMode, qrMode: v.qrMode,
      qrRotateSec: Number(v.qrRotateSec), qrTtlSec: Number(v.qrTtlSec), challengeTtlSec: Number(v.challengeTtlSec),
      maxSpeedKmh: Number(v.maxSpeedKmh), faceMatchThreshold: Number(v.faceMatchThreshold), aiFaceCheck: v.aiFaceCheck,
      selfieRetentionDays: Number(v.selfieRetentionDays), fourEyes: v.fourEyes, singleSession: v.singleSession,
      maxClockSkewSec: Number(v.maxClockSkewSec), maxAdjustmentsPerMonth: Number(v.maxAdjustmentsPerMonth)
    };
    api('security', { body: { action: 'settings_save', settings: settings, reason: v.reason } }).then(function (data) {
      toast(data.message, 'success');
      loadSecSettings();
    }).catch(fail);
  }

  function fillGeoHere() {
    toast('Đang lấy vị trí...', 'info');
    getLocation().then(function (loc) {
      var form = el('ccSecSettingsForm');
      qs('[name="geoLat"]', form).value = loc.lat.toFixed(6);
      qs('[name="geoLng"]', form).value = loc.lng.toFixed(6);
      toast('Đã điền vị trí hiện tại (sai số ~' + Math.round(loc.accuracy) + ' m). Bấm Lưu cấu hình để áp dụng.', 'success', 6000);
    }).catch(fail);
  }

  function fillStationGeoHere(stationCode) {
    toast('Đang lấy toạ độ GPS chính xác cho điểm trạm ' + stationCode + '...', 'info');
    getLocation().then(function (loc) {
      var box = qs('[data-cc-st-box="' + stationCode + '"]', el('ccSecSettingsForm'));
      if (!box) return;
      qs('[data-cc-st-field="lat"]', box).value = loc.lat.toFixed(6);
      qs('[data-cc-st-field="lng"]', box).value = loc.lng.toFixed(6);
      toast('Đã lấy vị trí GPS cho điểm trạm ' + stationCode + ' (sai số ~' + Math.round(loc.accuracy) + ' m). Bấm Lưu cấu hình để lưu lại.', 'success', 6000);
    }).catch(fail);
  }

  // --- Kiểm toán ----------------------------------------------------------------

  function renderSecAudit() {
    secBody(secCard('Toàn vẹn nhật ký kiểm toán',
      '<p class="text-sm text-slate-600 mb-3">Mỗi dòng nhật ký mang dấu băm SHA-256 nối với dòng trước. Sửa hay xoá bất kỳ dòng nào ' +
      '(kể cả trực tiếp trong cơ sở dữ liệu) sẽ làm đứt chuỗi. Bấm kiểm tra để máy chủ tính lại toàn bộ chuỗi.</p>' +
      '<button type="button" data-cc-act="sec-audit-verify" class="px-4 py-2 bg-medical-600 text-white rounded-lg text-sm font-semibold">' +
      '<i class="fas fa-link mr-1"></i>Kiểm tra chuỗi băm</button><div id="ccSecAuditResult" class="mt-3"></div>'));
  }

  function verifyAudit() {
    var box = el('ccSecAuditResult');
    box.innerHTML = spinner('Đang tính lại chuỗi băm...');
    api('security', { query: { view: 'audit_verify' } }).then(function (d) {
      box.innerHTML = '<div class="rounded-xl border p-3 text-sm ' + (d.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-red-200 bg-red-50 text-red-800') + '">' +
        '<p class="font-bold">' + esc(d.message) + '</p>' +
        '<p class="text-xs mt-1">Số dòng có chuỗi băm: ' + esc(d.total) + (d.legacyRows ? ' · dòng cũ trước khi nâng cấp (không có băm): ' + esc(d.legacyRows) : '') + '</p></div>';
    }).catch(function (err) { box.innerHTML = ''; fail(err); });
  }

  // --- Màn hình QR tại Trạm -------------------------------------------------------

  var KIOSK = { timer: null, id: '', lib: null };

  function loadQrLib() {
    if (window.qrcode) return Promise.resolve(window.qrcode);
    if (KIOSK.lib) return KIOSK.lib;
    KIOSK.lib = new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js';
      script.crossOrigin = 'anonymous';
      script.onload = function () { resolve(window.qrcode); };
      script.onerror = function () { KIOSK.lib = null; reject(new Error('Không tải được thư viện vẽ QR.')); };
      document.head.appendChild(script);
    });
    return KIOSK.lib;
  }

  function openKiosk() {
    var host = document.createElement('div');
    host.id = 'ccKiosk';
    host.className = 'fixed inset-0 z-[100] bg-white flex flex-col items-center justify-center p-6 text-center';
    host.innerHTML = '<p class="text-lg font-bold text-medical-800 mb-2">' + esc((S.settings && S.settings.org && S.settings.org.name) || 'TRẠM Y TẾ BÁT XÁT') + '</p>' +
      '<p class="text-sm text-slate-600 mb-4">Quét mã bằng camera điện thoại hoặc nút Quét trong trang Chấm công. Mã đổi liên tục, mỗi mã chỉ dùng một lần.</p>' +
      '<div id="ccKioskQr" class="w-72 h-72 md:w-96 md:h-96 flex items-center justify-center"></div>' +
      '<p id="ccKioskCode" class="mt-4 text-4xl md:text-6xl font-black tracking-[0.3em] tabular-nums text-slate-900">------</p>' +
      '<p id="ccKioskTimer" class="text-xs text-slate-500 mt-2">&nbsp;</p>' +
      '<button type="button" id="ccKioskClose" class="mt-6 px-4 py-2 bg-slate-100 rounded-lg text-sm">Đóng màn hình QR</button>';
    document.body.appendChild(host);
    el('ccKioskClose').addEventListener('click', closeKiosk);
    KIOSK.id = '';
    var tick = function () {
      api('security', { body: { action: 'qr_next', currentId: KIOSK.id } }).then(function (d) {
        el('ccKioskTimer').textContent = 'Mã hiện tại hết hạn lúc ' + hhmm(d.expiresAt) + ' · tự đổi khi có người dùng';
        if (d.same) return;
        KIOSK.id = d.id;
        el('ccKioskCode').textContent = d.code;
        loadQrLib().then(function (qrcode) {
          var qr = qrcode(0, 'M');
          // Đường dẫn để camera điện thoại mở thẳng trang Chấm công với mã điền sẵn.
          qr.addData(window.location.origin + '/chamcong#qr=' + encodeURIComponent(d.code));
          qr.make();
          el('ccKioskQr').innerHTML = qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true });
          var svg = qs('svg', el('ccKioskQr'));
          if (svg) { svg.setAttribute('width', '100%'); svg.setAttribute('height', '100%'); }
        }).catch(function () {
          el('ccKioskQr').innerHTML = '<p class="text-sm text-slate-500">Không vẽ được QR - cán bộ nhập mã chữ bên dưới.</p>';
        });
      }).catch(function (err) {
        el('ccKioskTimer').textContent = (err && err.message) || 'Mất kết nối, đang thử lại...';
      });
    };
    tick();
    KIOSK.timer = setInterval(tick, 2000);
  }

  function closeKiosk() {
    if (KIOSK.timer) clearInterval(KIOSK.timer);
    KIOSK.timer = null;
    var host = el('ccKiosk');
    if (host) host.parentNode.removeChild(host);
  }

  // =========================================================================
  //  GẮN SỰ KIỆN
  // =========================================================================
  //  Toàn bộ trang không dùng một thuộc tính onclick nào. Các nút cố định gắn
  //  trực tiếp; các nút do JavaScript sinh ra được xử lý qua một bộ điều phối
  //  đọc data-cc-act, nên thêm nút mới không phải sửa chỗ gắn sự kiện.
  // =========================================================================

  /** Bảng điều phối: tên thao tác -> việc cần làm, đọc dữ liệu từ data-*. */
  var ACTIONS = {
    'modal-submit': function () { if (modalSubmit) modalSubmit(); },
    'modal-cancel': function () { closeModal(); },
    'more-menu': function () { openMoreMenu(); },
    'go-view': function (node) { closeModal(); go(node.getAttribute('data-view')); },
    'go-change-password': function () { closeModal(); openChangePassword(false); },
    'go-logout': function () { closeModal(); doLogout(); },

    // An toàn chấm công
    'sec-tab': function (node) { S.secTab = node.getAttribute('data-id'); renderSecurity(); },
    'sec-attempt': function (node) { openAttemptDetail(node.getAttribute('data-id')); },
    'sec-alert-handle': function (node) { openAlertHandle(node.getAttribute('data-id')); },
    'sec-device': function (node) { decideDevice(node.getAttribute('data-id'), node.getAttribute('data-decision')); },
    'sec-selfduty': function (node) { decideSelfDuty(node.getAttribute('data-id'), node.getAttribute('data-decision')); },
    'sec-session-revoke': function (node) { revokeSessionUi(node.getAttribute('data-id')); },
    'sec-settings-save': function () { saveSecSettings(); },
    'sec-geo-here': function () { fillGeoHere(); },
    'sec-station-geo-here': function (node) { fillStationGeoHere(node.getAttribute('data-station')); },
    'sec-audit-verify': function () { verifyAudit(); },
    'sec-template': function (node) {
      var id = node.getAttribute('data-id');
      confirmBox('Dùng ảnh nhìn thẳng của lượt chấm #' + id + ' làm ảnh mẫu khuôn mặt của cán bộ?', function () {
        api('security', { body: { action: 'template_enroll', attemptId: id } }).then(function (d) { closeModal(); toast(d.message, 'success'); }).catch(fail);
      }, 'Dùng làm ảnh mẫu');
    },
    'sec-purge': function () {
      confirmBox('Xoá ngay các ảnh selfie đã quá thời hạn lưu giữ? Thao tác này không hoàn tác được.', function () {
        api('security', { body: { action: 'purge_selfies' } }).then(function (d) { closeModal(); toast(d.message, 'success'); }).catch(fail);
      }, 'Xoá ảnh quá hạn');
    },
    'kiosk-open': function () { closeModal(); openKiosk(); },

    // Trang chủ
    'duty-in': function (node) { doDutyCheck(node.getAttribute('data-id'), 'in'); },
    'duty-self': function (node) { doSelfDutyCheck(node); },
    'duty-out': function (node) { doDutyCheck(node.getAttribute('data-id'), 'out'); },
    'device-register': function () { closeModal(); openDeviceRegister(); },
    'device-rekey': function () { rekeyDevice(); },
    'adjust-open': function (node) { closeModal(); openAdjustForm(node.getAttribute('data-attempt') || ''); },
    'presence-retry': function () { closeModal(); if (SEC.retry) SEC.retry(); },

    // Yêu cầu của cán bộ
    'cancel-request': function (node) { cancelRequest(node.getAttribute('data-id')); },
    'cancel-leave': function (node) { cancelLeave(node.getAttribute('data-id')); },

    // Theo dõi và duyệt
    'employee-detail': function (node) { openEmployeeDetail(node.getAttribute('data-id'), null); },
    'decide-request': function (node) {
      decide('decide-request', node.getAttribute('data-id'), node.getAttribute('data-decision'));
    },
    'decide-leave': function (node) {
      decide('decide-leave', node.getAttribute('data-id'), node.getAttribute('data-decision'));
    },
    'detail-period': function (node) {
      openEmployeeDetail(node.getAttribute('data-id'), node.getAttribute('data-period'));
    },
    'punch-add': function (node) {
      openPunchForm(node.getAttribute('data-id'), node.getAttribute('data-period'));
    },
    'punch-bulk-add': function (node) {
      var id = node.getAttribute('data-id');
      openBulkPunchForm(id ? [id] : null, node.getAttribute('data-period'));
    },
    'approval-page': function (node) {
      AP.page = num(node.getAttribute('data-page'), 1);
      renderApprovals();
    },
    'approval-select-all': function () {
      filteredApprovals().forEach(function (it) { if (it.status === 'PENDING') AP.sel[it.key] = true; });
      renderApprovals();
    },
    'approval-select-none': function () { AP.sel = {}; renderApprovals(); },
    'approval-bulk': function (node) { decideBulk(node.getAttribute('data-decision')); },
    'approval-filter-emp': function (node) {
      var sel = el('ccApprovalEmp');
      sel.value = node.getAttribute('data-id');
      if (sel.value !== node.getAttribute('data-id')) sel.value = '';
      AP.page = 1;
      renderApprovals();
      var box = el('ccApprovalList');
      if (box && box.getBoundingClientRect().top > window.innerHeight) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    'notify-page': function (node) {
      NT.page = num(node.getAttribute('data-page'), 1);
      renderNotifications();
      var list = el('ccNotifyList');
      if (list) list.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    'manage-select-all': function () {
      qsa('input[data-cc-bulk-emp]').forEach(function (cb) { cb.checked = true; });
    },
    'manage-select-unpunched': function () {
      qsa('input[data-cc-bulk-emp]').forEach(function (cb) { cb.checked = cb.getAttribute('data-punched') === '0'; });
    },
    'manage-select-none': function () {
      qsa('input[data-cc-bulk-emp]').forEach(function (cb) { cb.checked = false; });
    },
    'bulk-modal-all': function () {
      qsa('input[data-cc-bulk-modal-emp]', el('ccModalBody')).forEach(function (cb) { cb.checked = true; });
    },
    'bulk-modal-none': function () {
      qsa('input[data-cc-bulk-modal-emp]', el('ccModalBody')).forEach(function (cb) { cb.checked = false; });
    },
    'duty-log-edit': function (node) { openDutyLogForm(node.getAttribute('data-id')); },
    'duty-log-void': function (node) {
      var assignmentId = node.getAttribute('data-id');
      var ctx = S.detail || {};
      openModal('Huỷ nhật ký chấm trực',
        field('Lý do huỷ (bắt buộc)', textarea('reason', '', 2)) + submitRow('Huỷ nhật ký trực'),
        function () {
          var v = modalValues();
          if (String(v.reason || '').trim().length < 5) return toast('Nhập lý do (tối thiểu 5 ký tự).', 'warn');
          api('admin', { body: { action: 'duty_log_void', assignmentId: assignmentId, reason: v.reason } }).then(function (data) {
            toast(data.message, 'success');
            if (S.view === 'reports') runReport();
            if (S.view === 'manage') loadOverview();
            if (ctx.employeeId) openEmployeeDetail(ctx.employeeId, ctx.period); else closeModal();
          }).catch(fail);
        });
    },
    'leave-add': function (node) { openLeaveAdminForm(node.getAttribute('data-id'), null); },
    'leave-edit': function (node) {
      var lid = node.getAttribute('data-id');
      var leaves = (S.detailData && S.detailData.leaves) || [];
      var found = leaves.filter(function (x) { return x.id === lid; })[0];
      if (!found) return;
      openLeaveAdminForm((S.detail && S.detail.employeeId) || '', found);
    },
    'leave-delete': function (node) { deleteLeaveAdmin(node.getAttribute('data-id')); },
    'report-emp-detail': function (node) {
      openEmployeeDetail(node.getAttribute('data-id'), node.getAttribute('data-period'));
    },
    'report-cell-adjust': function (node) {
      var empId = node.getAttribute('data-id');
      var date = node.getAttribute('data-date');
      var period = node.getAttribute('data-period');
      openModal('Điều chỉnh dữ liệu ngày ' + fmtDateVN(date),
        '<p class="text-xs text-slate-500 mb-3">Chọn thao tác thêm hoặc xem/xoá dữ liệu chấm công, chấm trực, nghỉ phép cho ngày ' + esc(fmtDateVN(date)) + '.</p>' +
        '<div class="grid gap-2">' +
        '<button type="button" data-cc-act="report-cell-punch" data-id="' + esc(empId) + '" data-date="' + esc(date) + '" data-period="' + esc(period) + '" class="w-full text-left px-4 py-2.5 rounded-xl bg-medical-50 hover:bg-medical-100 text-medical-800 text-sm font-semibold"><i class="fas fa-plus mr-2"></i>Thêm lượt chấm công (Vào / Ra)</button>' +
        '<button type="button" data-cc-act="report-cell-leave" data-id="' + esc(empId) + '" data-date="' + esc(date) + '" class="w-full text-left px-4 py-2.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 text-sm font-semibold"><i class="fas fa-calendar-plus mr-2"></i>Đánh ký hiệu / ghi nhận nghỉ cho ngày này (Ô, TS, CT, H...)</button>' +
        '<button type="button" data-cc-act="report-emp-detail" data-id="' + esc(empId) + '" data-period="' + esc(period) + '" class="w-full text-left px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-sm font-semibold"><i class="fas fa-list-check mr-2"></i>Xem chi tiết tháng để sửa / xoá dữ liệu</button>' +
        '</div>', null);
    },
    'report-cell-punch': function (node) {
      openPunchForm(node.getAttribute('data-id'), node.getAttribute('data-period'), node.getAttribute('data-date'));
    },
    'report-cell-leave': function (node) {
      openLeaveAdminForm(node.getAttribute('data-id'), null, node.getAttribute('data-date'));
    },
    'report-punch-add': function () {
      var period = (S.report && S.report.meta && S.report.meta.period) || currentPeriod();
      if (S.employees && S.employees.length) {
        openPunchForm('', period);
      } else {
        api('admin', { query: { view: 'employees' } }).then(function (d) {
          S.employees = d.employees || [];
          openPunchForm('', period);
        }).catch(fail);
      }
    },
    'report-leave-add': function () {
      var period = (S.report && S.report.meta && S.report.meta.period) || currentPeriod();
      if (S.employees && S.employees.length) {
        openLeaveAdminForm('', null, period + '-01');
      } else {
        api('admin', { query: { view: 'employees' } }).then(function (d) {
          S.employees = d.employees || [];
          openLeaveAdminForm('', null, period + '-01');
        }).catch(fail);
      }
    },
    'punch-delete': function (node) {
      var id = node.getAttribute('data-id');
      var ctx = S.detail || {};
      openModal('Huỷ hiệu lực lượt chấm',
        '<p class="text-sm text-slate-600 mb-3">Lượt chấm gốc không bị xoá: nó được chuyển sang trạng thái "đã huỷ hiệu lực" ' +
        'và vẫn nằm trong sổ bằng chứng. Nếu bật nguyên tắc bốn mắt, thao tác chờ người khác duyệt.</p>' +
        field('Lý do (bắt buộc)', textarea('reason', '', 2)) + submitRow('Huỷ hiệu lực'),
        function () {
          var v = modalValues();
          if (String(v.reason || '').trim().length < 5) return toast('Nhập lý do (tối thiểu 5 ký tự).', 'warn');
          api('admin', { body: { action: 'punch_delete', id: id, reason: v.reason } }).then(function (data) {
            toast(data.message, 'success');
            if (S.view === 'reports') runReport();
            if (S.view === 'manage') loadOverview();
            if (ctx.employeeId) openEmployeeDetail(ctx.employeeId, ctx.period); else closeModal();
          }).catch(fail);
        });
    },

    // Cán bộ
    'emp-new': function () { openEmployeeForm(null); },
    'emp-edit': function (node) { openEmployeeForm(node.getAttribute('data-id')); },
    'emp-delete': function (node) {
      var id = node.getAttribute('data-id');
      confirmBox('Xoá hồ sơ cán bộ này? Nếu cán bộ đã có dữ liệu chấm công, hệ thống chỉ chuyển sang trạng thái Ngừng làm việc để bảng công các tháng trước không bị mất người.', function () {
        api('admin', { body: { action: 'employee_delete', id: id } }).then(function (data) {
          closeModal();
          toast(data.message, 'success');
          renderAdmin();
        }).catch(fail);
      }, 'Xoá');
    },
    'emp-account': function (node) { openCreateAccountForm(node.getAttribute('data-id')); },
    'emp-unlink': function (node) {
      var id = node.getAttribute('data-id');
      confirmBox('Bỏ gán tài khoản khỏi hồ sơ cán bộ này? Cán bộ sẽ không đăng nhập chấm công được nữa nhưng vẫn còn trên bảng công.', function () {
        api('admin', { body: { action: 'account_unlink', employeeId: id } }).then(function (data) {
          closeModal();
          toast(data.message, 'success');
          renderAdmin();
        }).catch(fail);
      }, 'Bỏ gán');
    },

    // Bộ phận
    'dept-new': function () { openDepartmentForm(null); },
    'dept-edit': function (node) { openDepartmentForm(node.getAttribute('data-id')); },
    'dept-delete': function (node) {
      var id = node.getAttribute('data-id');
      confirmBox('Xoá bộ phận này? Bộ phận còn cán bộ sẽ không xoá được.', function () {
        api('admin', { body: { action: 'department_delete', id: id } }).then(function (data) {
          closeModal();
          toast(data.message, 'success');
          renderAdmin();
        }).catch(fail);
      }, 'Xoá');
    },

    // Vai trò
    'role-new': function () { openRoleForm(null); },
    'role-edit': function (node) { openRoleForm(node.getAttribute('data-id')); },
    'role-delete': function (node) {
      var id = node.getAttribute('data-id');
      confirmBox('Xoá vai trò này? Vai trò còn cán bộ đang mang sẽ không xoá được - hãy đổi vai trò của họ hoặc chuyển vai trò sang Ngừng dùng.', function () {
        api('admin', { body: { action: 'role_delete', id: id } }).then(function (data) {
          closeModal();
          toast(data.message, 'success');
          renderAdmin();
        }).catch(fail);
      }, 'Xoá');
    },

    // Tài khoản
    'acc-grant': function (node) {
      var id = node.getAttribute('data-id');
      var granted = node.getAttribute('data-granted') === '1';
      confirmBox(granted
        ? 'Cấp quyền vào phân hệ Chấm công cho tài khoản này?'
        : 'Thu hồi quyền vào phân hệ Chấm công của tài khoản này? Quyền mất hiệu lực ngay ở thao tác kế tiếp của người đó.',
        function () {
          api('admin', { body: { action: 'account_grant', userId: id, granted: granted } }).then(function (data) {
            closeModal();
            toast(data.message, 'success');
            renderAdmin();
          }).catch(fail);
        }, granted ? 'Cấp quyền' : 'Thu hồi');
    },
    'acc-link': function (node) { openLinkAccountForm(node.getAttribute('data-id')); },
    'acc-reset': function (node) {
      var id = node.getAttribute('data-id');
      openModal('Đặt lại mật khẩu',
        '<p class="text-sm text-slate-600 mb-3">Mật khẩu mới có hiệu lực ngay và cán bộ bắt buộc đổi lại ở lần đăng nhập kế tiếp.</p>' +
        field('Mật khẩu mới', input('password', '', 'text'), 'Để trống thì hệ thống tự sinh mật khẩu tạm.') +
        submitRow('Đặt lại mật khẩu'),
        function () {
          var v = modalValues();
          api('admin', { body: { action: 'account_reset_password', userId: id, password: v.password } })
            .then(function (data) {
              closeModal();
              showTemporaryPassword(data.message, data.temporaryPassword, '');
            }).catch(fail);
        });
    },

    // Thời gian làm việc
    'worktime-save': function () { saveWorkTime(); },
    'admin-refresh': function () { renderAdmin(); },

    // Ca trực
    'shift-new': function () { openShiftForm(null); },
    'shift-edit': function (node) { openShiftForm(node.getAttribute('data-id')); },
    'shift-delete': function (node) {
      var id = node.getAttribute('data-id');
      confirmBox('Xoá ca trực này? Ca đã được dùng trong lịch trực sẽ chỉ chuyển sang trạng thái Ngừng dùng.', function () {
        api('admin', { body: { action: 'shift_delete', id: id } }).then(function (data) {
          closeModal();
          toast(data.message, 'success');
          renderAdmin();
        }).catch(fail);
      }, 'Xoá');
    },
    'shift-seed': function () {
      confirmBox('Nạp danh mục ca trực mẫu (trực đêm thường, trực ngày, trực cuối tuần, trực ngày lễ)? Các ca đang có không bị thay đổi, đơn vị vẫn sửa lại giờ theo quy định của mình.', function () {
        api('admin', { body: { action: 'seed_defaults' } }).then(function (data) {
          closeModal();
          toast(data.message, 'success');
          renderAdmin();
        }).catch(fail);
      }, 'Nạp ca mẫu');
    },

    // Ngày nghỉ, lễ
    'holiday-new': function () { openHolidayForm(null); },
    'holiday-seed-vn': function () {
      var yearEl = el('ccHolidaySeedYear');
      var year = yearEl ? Number(yearEl.value) : new Date().getFullYear();
      confirmBox('Tự động thêm các ngày nghỉ lễ, Tết Việt Nam (Tết Dương lịch, Tết Nguyên đán, Giỗ Tổ Hùng Vương, 30/4, 1/5, Quốc khánh 2/9) cho năm ' + year + '? Các mục đã tồn tại sẽ không bị ghi đè.', function () {
        api('admin', { body: { action: 'holiday_seed_vn', year: year } }).then(function (data) {
          closeModal();
          toast(data.message, 'success', 6000);
          renderAdmin();
        }).catch(fail);
      }, 'Tự động thêm');
    },
    'holiday-edit': function (node) { openHolidayForm(node.getAttribute('data-id')); },
    'holiday-delete': function (node) {
      var id = node.getAttribute('data-id');
      confirmBox('Xoá ngày nghỉ này khỏi danh mục? Bảng công của các tháng liên quan sẽ được tính lại theo danh mục mới.', function () {
        api('admin', { body: { action: 'holiday_delete', id: id } }).then(function (data) {
          closeModal();
          toast(data.message, 'success');
          renderAdmin();
        }).catch(fail);
      }, 'Xoá');
    },

    // Ký hiệu, loại nghỉ, đơn vị
    'symbols-save': function () { saveSymbols(); },
    'org-save': function () { saveOrg(); },
    'leavetype-new': function () { openLeaveTypeForm(null); },
    'leavetype-edit': function (node) { openLeaveTypeForm(node.getAttribute('data-id')); },
    'leavetype-delete': function (node) { deleteLeaveType(node.getAttribute('data-id')); },

    // Lịch trực
    'roster-load': function () { loadAdminRoster(el('ccAdminBody'), rosterPeriod()); },
    'roster-add': function (node) { openRosterAssignForm(node.getAttribute('data-date')); },
    'roster-remove': function (node) {
      var id = node.getAttribute('data-id');
      var period = rosterPeriod();
      api('admin', { body: { action: 'roster_remove', id: id } }).then(function (data) {
        toast(data.message, 'success');
        loadAdminRoster(el('ccAdminBody'), period);
      }).catch(fail);
    },
    'roster-copy': function () {
      var period = rosterPeriod();
      confirmBox('Sao chép lịch trực của tháng trước sang ' + periodLabel(period) +
        '? Các suất đã có trong tháng này được giữ nguyên, hệ thống chỉ thêm những suất còn thiếu theo đúng thứ tự ngày.',
        function () {
          api('admin', { body: { action: 'roster_copy_previous', period: period } }).then(function (data) {
            closeModal();
            toast(data.message, 'success');
            loadAdminRoster(el('ccAdminBody'), period);
          }).catch(fail);
        }, 'Sao chép');
    },
    'roster-auto': function () { openRosterAutoForm(); },
    'roster-rules': function () {
      S.rosterPanel = 'rules';
      loadAdminRoster(el('ccAdminBody'), rosterPeriod());
    },
    'roster-open-rules': function () {
      closeModal();
      S.rosterPanel = 'rules';
      loadAdminRoster(el('ccAdminBody'), (S.rosterPreview && S.rosterPreview.period) || rosterPeriod());
    },
    'roster-panel-back': function () {
      S.rosterPanel = null;
      loadAdminRoster(el('ccAdminBody'), rosterPeriod());
    },
    'roster-filter-clear': function () {
      S.rosterFilter = null;
      if (S.rosterData) renderRosterBody(el('ccAdminBody'));
    },
    'roster-preview-save': function () { saveRosterPreview(); },
    'roster-preview-again': function () { previewAgain(); },
    'scope-save': function () { saveScopeSettings(); },
    'wp-new': function () { openWorkplaceForm(null); },
    'wp-edit': function (node) { openWorkplaceForm(node.getAttribute('data-id')); },
    'wp-delete': function (node) {
      scopeAction('workplace_delete', node.getAttribute('data-id'),
        'Xoá nơi làm việc này? Nếu đã được dùng trong hồ sơ, quy tắc hoặc lịch trực thì chỉ chuyển sang ngừng sử dụng.', 'Xoá');
    },
    'grp-new': function () { openGroupForm(null); },
    'grp-edit': function (node) { openGroupForm(node.getAttribute('data-id')); },
    'grp-delete': function (node) {
      scopeAction('duty_group_delete', node.getAttribute('data-id'),
        'Xoá nhóm trực này? Nếu đang được quy tắc sử dụng thì chỉ chuyển sang ngừng sử dụng.', 'Xoá');
    },
    'rule-new': function () { openDutyRuleForm(null); },
    'rule-edit': function (node) { openDutyRuleForm(node.getAttribute('data-id')); },
    'rule-lock': function (node) { scopeAction('duty_rule_status', node.getAttribute('data-id'), null, null, { status: 'LOCKED' }); },
    'rule-activate': function (node) { scopeAction('duty_rule_status', node.getAttribute('data-id'), null, null, { status: 'ACTIVE' }); },
    'rule-delete': function (node) {
      scopeAction('duty_rule_delete', node.getAttribute('data-id'),
        'Xoá quy tắc này? Nếu quy tắc đã sinh suất trực thì chỉ được khoá, lịch đã lưu giữ nguyên.', 'Xoá');
    },
    'sec-new': function () { openSecondmentForm(); },
    'sec-approve': function (node) {
      scopeAction('secondment_decide', node.getAttribute('data-id'),
        'Xác nhận quyết định điều động này? Cán bộ sẽ được phép phân trực tại điểm trạm nhận trong khoảng ngày đã ghi.', 'Xác nhận', { decision: 'APPROVED' });
    },
    'sec-revoke': function (node) {
      scopeAction('secondment_decide', node.getAttribute('data-id'),
        'Thu hồi quyết định điều động? Các lần phân lịch sau sẽ không dùng nữa; suất đã phân giữ nguyên.', 'Thu hồi', { decision: 'REVOKED' });
    },
    'roster-rules-reset': function () { resetRosterRules(); },
    'roster-import': function () { openRosterImportForm(); },
    'roster-clear': function () { openRosterClear(); },
    'roster-restore': function (node) { restoreRosterSnapshot(node.getAttribute('data-period'), node.getAttribute('data-id')); },

    // Khoá kỳ
    'period-lock': function (node) { openPeriodLock(node.getAttribute('data-id'), true); },
    'period-unlock': function (node) { openPeriodLock(node.getAttribute('data-id'), false); },
    'period-lock-new': function () { openPeriodLock(null, true); }
  };

  function bindEvents() {
    // --- Đăng nhập ---
    el('ccLoginForm').addEventListener('submit', function (event) {
      event.preventDefault();
      doLogin();
    });
    el('ccTogglePassword').addEventListener('click', function () {
      var field2 = el('ccLoginPassword');
      var icon = qs('i', el('ccTogglePassword'));
      var showing = field2.type === 'text';
      field2.type = showing ? 'password' : 'text';
      if (icon) icon.className = showing ? 'fas fa-eye' : 'fas fa-eye-slash';
    });

    // --- Thanh trên và thanh bên ---
    el('ccLogoutBtn').addEventListener('click', doLogout);
    el('ccChangePasswordBtn').addEventListener('click', function () { openChangePassword(false); });
    el('ccRefreshBtn').addEventListener('click', refreshAll);
    el('ccNotifyBtn').addEventListener('click', function () { go('notifications'); });
    el('ccMobileMenuBtn').addEventListener('click', openMoreMenu);

    // --- Trang chủ: hai nút chấm công ---
    el('ccPunchInBtn').addEventListener('click', function () { doPunch('IN'); });
    el('ccPunchOutBtn').addEventListener('click', function () { doPunch('OUT'); });

    // --- Lịch trực ---
    el('ccDutyReload').addEventListener('click', loadDutySchedule);
    el('ccDutyPeriod').addEventListener('change', loadDutySchedule);
    el('ccDutyScope').addEventListener('change', loadDutySchedule);

    // --- Bảng công cá nhân ---
    el('ccSheetReload').addEventListener('click', loadMyTimesheet);
    el('ccSheetPeriod').addEventListener('change', loadMyTimesheet);

    // --- Yêu cầu ---
    el('ccNewAdjustBtn').addEventListener('click', function () { openAdjustForm(); });
    el('ccNewSwapBtn').addEventListener('click', function () { openSwapForm(); });
    el('ccNewLeaveBtn').addEventListener('click', function () { openLeaveForm(); });

    // --- Theo dõi bộ phận ---
    el('ccManageReload').addEventListener('click', loadOverview);
    el('ccApprovalReload').addEventListener('click', loadApprovals);
    el('ccApprovalStatus').addEventListener('change', function () { AP.page = 1; loadApprovals(); });
    ['ccApprovalEmp', 'ccApprovalKind'].forEach(function (id) {
      el(id).addEventListener('change', function () { AP.page = 1; renderApprovals(); });
    });
    el('ccApprovalList').addEventListener('change', function (event) {
      var key = event.target && event.target.getAttribute('data-cc-ap-sel');
      if (!key) return;
      AP.sel[key] = event.target.checked;
      renderApprovals();
    });
    el('ccApprovalBulk').addEventListener('change', function (event) {
      if (!event.target || !event.target.hasAttribute('data-cc-ap-page')) return;
      var on = event.target.checked;
      var list = filteredApprovals();
      var from = (AP.page - 1) * AP_PAGE_SIZE;
      list.slice(from, from + AP_PAGE_SIZE).forEach(function (it) {
        if (it.status === 'PENDING') AP.sel[it.key] = on;
      });
      renderApprovals();
    });

    // --- Báo cáo ---
    el('ccReportRun').addEventListener('click', runReport);
    el('ccReportKind').addEventListener('change', runReport);
    el('ccExportExcel').addEventListener('click', exportExcel);
    el('ccExportPdf').addEventListener('click', exportPdf);

    // --- Thông báo ---
    el('ccMarkAllRead').addEventListener('click', markNotificationsRead);

    // --- Hộp thoại ---
    el('ccModalClose').addEventListener('click', closeModal);
    el('ccModal').addEventListener('click', function (event) {
      // Bấm ra ngoài khung để đóng, bấm trong khung thì không.
      if (event.target === el('ccModal')) closeModal();
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !el('ccModal').classList.contains('hidden')) closeModal();
    });

    // --- Cài lên màn hình chính ---
    el('ccInstallBtn').addEventListener('click', doInstall);
    el('ccInstallDismiss').addEventListener('click', dismissInstall);

    // --- Bộ lọc lịch trực và ô điểm trạm → nơi làm việc trong hộp thoại ---
    document.addEventListener('change', function (event) {
      var t = event.target;
      if (!t || !t.getAttribute) return;
      var key = t.getAttribute('data-cc-rfilter');
      if (key) {
        rosterFilter()[key] = t.value;
        if (key === 'station') { rosterFilter().workplace = ''; rosterFilter().employee = ''; }
        if (S.rosterData) renderRosterBody(el('ccAdminBody'));
        return;
      }
      if (t.getAttribute('data-cc-stationfor')) syncWorkplaceOptions(t);
    });

    // --- Bộ điều phối cho mọi nút do JavaScript sinh ra ---
    document.addEventListener('click', function (event) {
      var node = event.target.closest('[data-cc-act], [data-cc-view], [data-cc-tab]');
      if (!node) return;

      var tab = node.getAttribute('data-cc-tab');
      if (tab) {
        S.adminTab = tab;
        renderAdmin();
        return;
      }

      var view = node.getAttribute('data-cc-view');
      if (view) {
        closeModal();
        go(view);
        return;
      }

      var act = node.getAttribute('data-cc-act');
      var handler = ACTIONS[act];
      if (handler) {
        event.preventDefault();
        handler(node);
      }
    });

    // Enter trong hộp thoại một dòng cũng gửi được, cho nhanh trên máy tính.
    el('ccModalBody').addEventListener('keydown', function (event) {
      if (event.key !== 'Enter' || event.shiftKey) return;
      if (event.target.tagName === 'TEXTAREA') return;
      if (!modalSubmit) return;
      event.preventDefault();
      modalSubmit();
    });

    // Có mạng trở lại: gửi các ý định chấm lúc mất mạng thành đề nghị điều chỉnh.
    window.addEventListener('online', syncOffline);

    // Quay lại phân hệ sau khi khoá màn hình: làm mới số liệu để hai nút chấm
    // công không còn ở trạng thái của lần mở trước.
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible') return;
      if (!S.session || el('ccApp').classList.contains('hidden')) return;
      refreshToday();
    });
  }

  // =========================================================================
  //  KHỞI ĐỘNG
  // =========================================================================

  function start() {
    bindEvents();
    setupInstall();
    registerServiceWorker();

    var org = (S.settings && S.settings.org && S.settings.org.name) || 'TRẠM Y TẾ BÁT XÁT';
    el('ccLoginOrg').textContent = org;

    var fromLink = takeQrFromLink();
    /* Trang đang mở sẵn mà cán bộ quét QR lần nữa trong cùng thẻ. */
    window.addEventListener('hashchange', function () {
      if (takeQrFromLink()) announceQrFromLink();
    });

    var saved = null;
    try {
      saved = JSON.parse(window.localStorage.getItem(SESSION_KEY) || 'null');
    } catch (err) {
      saved = null;
    }
    if (saved && saved.token && saved.expiresAt > Date.now()) {
      S.session = saved;
      boot();
      if (fromLink) announceQrFromLink();
    } else {
      if (fromLink) announceQrFromLink();
      window.localStorage.removeItem(SESSION_KEY);
      el('ccLogin').classList.remove('hidden');
      el('ccLoginUsername').focus();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
