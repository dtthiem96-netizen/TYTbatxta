/**
 * Tra cứu lịch sử khám của người bệnh ở màn hình điểm trạm.
 *
 * Gắn vào mọi phần tử <div data-patient-history data-idcard-input="ID ô số thẻ">:
 * hiện nút "Tra cứu lịch sử khám", gọi GET /api/call-logs?patientId=... và liệt
 * kê các lần khám trước của đúng số BHYT/CCCD đó: ngày giờ, điểm trạm, cán bộ,
 * chẩn đoán, diễn biến lâm sàng, thuốc đã kê và lời dặn. Tự tra lại khi số thẻ
 * trong ô thay đổi. Khi chưa có số thẻ mà có ô họ tên (data-name-input), tra
 * cứu theo đúng họ tên, gồm cả lịch sử khám sức khỏe nhập từ báo cáo của TTYT
 * khu vực Bát Xát (hiện kèm ngày sinh, địa chỉ để cán bộ đối chiếu đúng người).
 *
 * Phiếu đăng nhập lấy từ phiên CMS (cán bộ nhận cuộc gọi trong CMS) hoặc phiên
 * điểm trạm. Máy chủ chỉ trả lịch sử thuộc điểm trạm của tài khoản.
 */
(function () {
  'use strict';

  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function token() {
    try {
      const cms = typeof window.getCmsAdminSession === 'function' ? window.getCmsAdminSession() : null;
      if (cms && cms.token) return cms.token;
    } catch (e) { /* bỏ qua */ }
    try {
      return typeof window.getStationToken === 'function' ? window.getStationToken() : '';
    } catch (e) { return ''; }
  }

  const STYLE = `
    .phx { margin-top: 6px; font-size: 11px; color: #e2e8f0; }
    .phx-bar { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
    .phx-btn { border: 1px solid #0ea5e9; color: #7dd3fc; background: transparent; border-radius: 8px; padding: 3px 9px; font-size: 11px; font-weight: 700; cursor: pointer; }
    .phx-status { font-size: 10.5px; color: #94a3b8; }
    .phx-list { margin-top: 6px; display: flex; flex-direction: column; gap: 6px; max-height: 320px; overflow-y: auto; }
    .phx-item { border: 1px solid #334155; background: rgba(15, 23, 42, .6); border-radius: 10px; padding: 6px 8px; }
    .phx-when { font-weight: 800; color: #fbbf24; }
    .phx-meta { color: #94a3b8; font-size: 10px; }
    .phx-k { font-size: 9.5px; font-weight: 800; text-transform: uppercase; color: #67e8f9; margin-top: 4px; }
    .phx-v { white-space: pre-line; }
  `;

  function injectStyle() {
    if (document.getElementById('phx-style')) return;
    const st = document.createElement('style');
    st.id = 'phx-style';
    st.textContent = STYLE;
    document.head.appendChild(st);
  }

  function rxLines(text) {
    return String(text || '').split(/\r?\n/).filter(Boolean).map((line, i) => {
      const p = line.split('|').map(x => x.trim());
      if (p.length >= 3) return `${i + 1}. ${p[0]}${p[1] ? ' × ' + p[1] : ''}\n   ${p.slice(2).join(' ')}`;
      return `${i + 1}. ${line.replace(/^\s*\d+\s*[.)]\s*/, '')}`;
    }).join('\n');
  }

  /** Ngày sinh, giới, địa chỉ lưu trong vitalsJson của bản ghi nhập từ báo cáo. */
  function extra(log) {
    let v = {};
    try { v = log.vitalsJson ? JSON.parse(log.vitalsJson) : {}; } catch (e) { v = {}; }
    const who = [log.patientName, v.dob ? 'SN ' + v.dob : '', v.gender, v.address].filter(Boolean).join(' · ');
    return who && (v.dob || v.address) ? `<div class="phx-meta">${esc(who)}</div>` : '';
  }

  function renderItem(log) {
    const block = (k, v) => v ? `<div class="phx-k">${esc(k)}</div><div class="phx-v">${esc(v)}</div>` : '';
    return `<div class="phx-item">
      <div><span class="phx-when">${esc(log.callDate || '')} ${esc(log.callTime || '')}</span></div>
      ${extra(log)}
      <div class="phx-meta">${esc(log.stationName || log.stationCode || '')}${log.operatorName ? ' · Cán bộ: ' + esc(log.operatorName) : ''}${log.signerName ? ' · Kê đơn: ' + esc(log.signerName) : ''}</div>
      ${block('Chẩn đoán', log.diagnosis)}
      ${block('Diễn biến lâm sàng', log.clinicalNotes)}
      ${block('Thuốc đã kê', rxLines(log.prescription))}
      ${block('Lời dặn', log.doctorAdvice)}
    </div>`;
  }

  function mount(box) {
    if (!box || box.dataset.phxReady === 'true') return;
    box.dataset.phxReady = 'true';
    injectStyle();
    box.classList.add('phx');
    box.innerHTML = `<div class="phx-bar">
        <button type="button" class="phx-btn"><i class="fas fa-clock-rotate-left"></i> Tra cứu lịch sử khám</button>
        <span class="phx-status">Theo số BHYT/CCCD của người bệnh</span>
      </div>
      <div class="phx-list"></div>`;
    const btn = box.querySelector('.phx-btn');
    const status = box.querySelector('.phx-status');
    const list = box.querySelector('.phx-list');
    const inputId = box.dataset.idcardInput;
    const nameInputId = box.dataset.nameInput;
    let lastId = '';
    let seq = 0;

    const currentCard = () => {
      const el = inputId ? document.getElementById(inputId) : null;
      return String((el && el.value) || '').replace(/\s+/g, '').toUpperCase();
    };
    const currentName = () => {
      const el = nameInputId ? document.getElementById(nameInputId) : null;
      return String((el && el.value) || '').replace(/\s+/g, ' ').trim();
    };
    // Khoá tra cứu: ưu tiên số thẻ, thiếu thẻ thì theo họ tên.
    const currentId = () => {
      const card = currentCard();
      if (card) return 'id:' + card;
      const name = currentName();
      return name.length >= 4 ? 'name:' + name : '';
    };

    async function load(force) {
      const id = currentId();
      if (!id) {
        status.textContent = nameInputId ? 'Chưa có số BHYT/CCCD hoặc họ tên để tra cứu.' : 'Chưa có số BHYT/CCCD để tra cứu.';
        list.innerHTML = '';
        lastId = '';
        return;
      }
      if (!force && id === lastId) return;
      lastId = id;
      const my = ++seq;
      status.textContent = 'Đang tra cứu...';
      try {
        const t = token();
        const byName = id.startsWith('name:');
        const query = byName ? 'patientName=' + encodeURIComponent(id.slice(5)) : 'patientId=' + encodeURIComponent(id.slice(3));
        const res = await fetch('/api/call-logs?limit=50&' + query, {
          headers: t ? { Authorization: 'Bearer ' + t } : {}
        });
        const data = await res.json().catch(() => null);
        if (my !== seq) return;
        if (!res.ok || !data || data.success !== true) {
          status.textContent = (data && data.error) || 'Không tra cứu được lịch sử khám.';
          list.innerHTML = '';
          return;
        }
        // Lượt đang gọi (chưa có đơn) vẫn hiện, nhưng xếp theo thời gian mới nhất trước.
        const logs = (data.callLogs || []).filter(l => l.diagnosis || l.prescription || l.clinicalNotes || l.doctorAdvice);
        const how = byName ? ' (theo họ tên, đối chiếu ngày sinh)' : '';
        status.textContent = logs.length ? `${logs.length} lần khám đã lưu${how}` : 'Chưa có lần khám nào được lưu' + how + '.';
        list.innerHTML = logs.map(renderItem).join('');
      } catch (err) {
        if (my === seq) status.textContent = 'Không kết nối được máy chủ để tra cứu.';
      }
    }

    btn.addEventListener('click', () => load(true));
    const el = inputId ? document.getElementById(inputId) : null;
    if (el) {
      el.addEventListener('change', () => load(false));
    }
    const nameEl = nameInputId ? document.getElementById(nameInputId) : null;
    if (nameEl) nameEl.addEventListener('change', () => load(false));
    if (el) {
      // Số thẻ được điền bằng mã (người dân tự nhập ở đầu bên kia) thì kiểm tra định kỳ nhẹ.
      setInterval(() => { if (box.offsetParent !== null && currentId() !== lastId) load(false); }, 4000);
    }
  }

  function mountAll() {
    document.querySelectorAll('[data-patient-history]').forEach(mount);
  }

  window.PatientHistory = { mount, mountAll };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountAll, { once: true });
  } else {
    mountAll();
  }
})();
