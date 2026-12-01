/**
 * Ô kê đơn thuốc theo Phụ lục I - Thông tư 26/2025/TT-BYT và cách ghi đơn của Trạm.
 *
 * Biến các ô <textarea data-rx-editor> (ô "Thuốc kê đơn" ở bảng điều khiển trạm,
 * màn hình Y sĩ/Bác sĩ, tuyến trên và cửa sổ Đơn thuốc A5) thành bảng nhập từng
 * thuốc, ghi đúng cách:
 *   - Tên hoạt chất và nồng độ/hàm lượng trên cùng một dòng: "Paracetamol 500mg".
 *     Hàm lượng không viết phân số: "1/2g" tự đổi thành "0,5g".
 *   - Tổng số lượng cả đợt điều trị (liều lượng): "20 viên", tự tính từ liều
 *     mỗi lần x số lần/ngày x số ngày khi bác sĩ chưa tự nhập.
 *   - Cách dùng ghi riêng, cụ thể: đường dùng (uống, tiêm bắp, tiêm tĩnh mạch,
 *     tiêm dưới da, bôi, thụt hậu môn...), liều mỗi lần, số lần trong ngày, số
 *     ngày dùng và chỉ dẫn đặc biệt (ngậm dưới lưỡi, uống ngay sau bữa ăn...).
 *   - Số lượng chỉ có một chữ số thì ghi số 0 phía trước: "01 viên".
 *
 * Ô textarea gốc vẫn giữ (ẩn đi) và luôn chứa bản văn bản mỗi thuốc một dòng
 * dạng "Tên thuốc hàm lượng | Số lượng | Cách dùng", nên mọi chỗ đang đọc/ghi
 * .value (đồng bộ hai đầu cầu, lịch sử cuộc gọi, AI dự thảo) chạy như cũ. Gán
 * .value bằng mã thì bảng tự vẽ lại.
 *
 * Thứ tự thuốc trên đơn: tiêm/truyền -> uống -> dùng ngoài -> khác (yêu cầu của
 * Trạm).
 *
 * Ô <textarea|input data-rx-advice> (lời dặn) có thêm các nút chèn nhanh lời
 * dặn của thầy thuốc.
 */
(function () {
  'use strict';

  /* Đường dùng: nhãn in ra đầu cột cách dùng, nhóm để xếp thứ tự. */
  const ROUTES = [
    { key: 'tiem_bap', label: 'Tiêm bắp', rank: 0 },
    { key: 'tiem_tm', label: 'Tiêm tĩnh mạch', rank: 0 },
    { key: 'tiem_dd', label: 'Tiêm dưới da', rank: 0 },
    { key: 'truyen', label: 'Truyền tĩnh mạch', rank: 0 },
    { key: 'tiem', label: 'Tiêm', rank: 0 },
    { key: 'uong', label: 'Uống', rank: 1 },
    { key: 'ngam', label: 'Ngậm dưới lưỡi', rank: 1 },
    { key: 'boi', label: 'Bôi ngoài da', rank: 2 },
    { key: 'nho_mat', label: 'Nhỏ mắt', rank: 2 },
    { key: 'nho_mui', label: 'Nhỏ mũi', rank: 2 },
    { key: 'nho_tai', label: 'Nhỏ tai', rank: 2 },
    { key: 'xit', label: 'Xịt', rank: 2 },
    { key: 'dat', label: 'Đặt', rank: 2 },
    { key: 'thut', label: 'Thụt hậu môn', rank: 2 },
    { key: 'ngoai', label: 'Dùng ngoài', rank: 2 },
    { key: 'khac', label: 'Khác', rank: 3 }
  ];
  const ROUTE_BY_KEY = Object.fromEntries(ROUTES.map(r => [r.key, r]));
  // Nhãn dài trước để "Tiêm tĩnh mạch" không bị khớp nhầm thành "Tiêm".
  const ROUTES_BY_LABEL = ROUTES.filter(r => r.key !== 'khac').slice().sort((a, b) => b.label.length - a.label.length);

  const UNITS = ['viên', 'gói', 'ống', 'lọ', 'chai', 'tuýp', 'túi', 'hộp', 'ml', 'vỉ', 'miếng', 'giọt', 'nhát xịt', 'g'];
  const SPECIAL = [
    'Uống ngay sau bữa ăn',
    'Uống lúc đói, trước bữa ăn 30 phút',
    'Nuốt nguyên viên với nước (không nhai, nghiền, bẻ viên)',
    'Ngậm dưới lưỡi',
    'Uống khi sốt trên 38,5°C, cách nhau ít nhất 6 giờ',
    'Tiêm bắp sâu',
    'Tiêm tĩnh mạch chậm',
    'Thử phản ứng trước khi tiêm',
    'Bôi lớp mỏng lên vùng tổn thương'
  ];
  const ADVICE = [
    'Ăn nhạt, kiêng các chất kích thích, đồ chua cay.',
    'Nghỉ ngơi, uống nhiều nước.',
    'Miễn lao động nặng một (01) tháng.',
    'Ngừng thuốc nếu thấy triệu chứng khó chịu (tác dụng phụ, tai biến...) và báo ngay cho thầy thuốc biết để xử trí.',
    'Khám lại sau 05 ngày hoặc khi có dấu hiệu bất thường; khi đi khám lại mang theo đơn này kèm các kết quả khám bệnh trước đây.'
  ];

  // \b của JavaScript không nhận chữ có dấu, nên so khớp theo chuỗi con.
  const RE_TIEM = /(tiêm|truyền|tĩnh mạch|dưới da)/i;
  const RE_UONG = /(uống|ngậm|nhai|sủi|pha (?:với|vào) nước)/i;
  const RE_NGOAI = /(bôi|thoa|nhỏ mắt|nhỏ mũi|nhỏ tai|nhỏ|xịt|đặt|dán|súc miệng|súc họng|rửa|dùng ngoài|xông|khí dung|đắp|thụt)/i;
  const RE_NAME_TIEM = /(tiêm|truyền|\binj\b|ống tiêm|lọ bột pha tiêm)/i;
  const RE_NAME_NGOAI = /(mỡ|kem bôi|\bgel\b|thuốc nhỏ|dung dịch nhỏ|xịt|thuốc đặt|viên đặt|cao dán|miếng dán)/i;
  const RE_NAME_UONG = /(viên|gói|siro|cốm|hỗn dịch uống|dung dịch uống|\btab\b|\bcap\b)/i;

  /** Nhóm đường dùng (tiem/uong/ngoai/khac) đoán từ cách dùng rồi tới tên thuốc. */
  function inferGroup(name, dose) {
    const d = String(dose || '');
    if (RE_TIEM.test(d)) return 'tiem';
    if (RE_UONG.test(d)) return 'uong';
    if (RE_NGOAI.test(d)) return 'ngoai';
    const n = String(name || '');
    if (RE_NAME_TIEM.test(n)) return 'tiem';
    if (RE_NAME_NGOAI.test(n)) return 'ngoai';
    if (RE_NAME_UONG.test(n) || /viên|gói/i.test(d)) return 'uong';
    return 'khac';
  }
  const GROUP_RANK = { tiem: 0, uong: 1, ngoai: 2, khac: 3 };

  /** Đường dùng chi tiết đoán từ một đoạn cách dùng tự do. */
  function inferRouteKey(name, dose) {
    const d = String(dose || '').toLowerCase();
    for (const r of ROUTES_BY_LABEL) if (d.includes(r.label.toLowerCase())) return r.key;
    if (/thoa|bôi/.test(d)) return 'boi';
    const g = inferGroup(name, dose);
    return g === 'tiem' ? 'tiem' : g === 'uong' ? 'uong' : g === 'ngoai' ? 'ngoai' : 'khac';
  }

  /** Một chữ số (nhỏ hơn 10, số nguyên) thì ghi thêm số 0 phía trước. */
  function pad2(v) {
    const s = String(v == null ? '' : v).trim();
    return /^\d$/.test(s) ? '0' + s : s;
  }
  /** "5 viên" -> "05 viên"; số lượng không phải số thì giữ nguyên. */
  function padQty(qty) {
    return String(qty || '').trim().replace(/^(\d)(?!\d|[.,]\d)/, '0$1');
  }
  const toNum = (v) => Number(String(v == null ? '' : v).trim().replace(',', '.'));
  /** Số thập phân kiểu Việt Nam: 0.5 -> "0,5". */
  const viNum = (n) => String(Math.round(n * 1000) / 1000).replace('.', ',');

  /** Hàm lượng không viết phân số: "1/2g" -> "0,5g", "1/4 mg" -> "0,25 mg"; dấu chấm thập phân -> dấu phẩy. */
  function fixStrength(s) {
    return String(s || '')
      .replace(/(^|[^\d.,])(\d+)\s*\/\s*(\d+)(?=\s*[a-zA-Zµ%])/g, (m, pre, a, b) => (Number(b) ? pre + viNum(Number(a) / Number(b)) : m))
      .replace(/(\d)\.(\d)/g, '$1,$2');
  }

  const STRENGTH_RE = /^(.*?[^\s])\s+((?:\d+(?:[.,]\d+)?|\d+\s*\/\s*\d+)\s*(?:mg|g|mcg|µg|ml|l|iu|ui|đvqt|%)(?:\s*\/\s*(?:\d+(?:[.,]\d+)?\s*)?(?:mg|g|ml|l|liều|viên|giọt))?(?:\s*\+\s*.+)?)$/i;

  /** "Paracetamol 500mg" -> { active: "Paracetamol", strength: "500mg" }. */
  function splitName(name) {
    const s = String(name || '').trim();
    const m = s.match(STRENGTH_RE);
    return m ? { active: m[1].trim(), strength: m[2].trim() } : { active: s, strength: '' };
  }

  /** "15 viên" -> { amount: "15", unit: "viên" }. */
  function splitQty(qty) {
    const m = String(qty || '').trim().match(/^([\d.,]+)\s*(.*)$/);
    if (!m) return { amount: '', unit: String(qty || '').trim() };
    return { amount: m[1].replace(/^0+(?=\d)/, ''), unit: m[2].trim() };
  }

  /** Dựng câu cách dùng: "Uống 01 viên/lần × 03 lần/ngày, dùng 05 ngày. Uống ngay sau bữa ăn." */
  function composeDose(r) {
    const route = ROUTE_BY_KEY[r.route] || null;
    const parts = [];
    let head = '';
    if (r.perDose) head = `${pad2(r.perDose)} ${String(r.perDoseUnit || r.unit || '').trim()}/lần`.replace(/\s+\/lần$/, '/lần');
    if (r.times) head += `${head ? ' × ' : ''}${pad2(r.times)} lần/ngày`;
    const note = String(r.note || '').trim();
    const noteHasRoute = note && RE_TIEM.test(note) + RE_UONG.test(note) + RE_NGOAI.test(note) > 0
      && inferGroup('', note) === inferGroup('', route ? route.label : '');
    let label = route && route.key !== 'khac' ? route.label : '';
    if (!head && noteHasRoute) label = ''; // cách dùng cũ đã tự ghi đường dùng
    if (!head && !r.days) {
      // Chưa tách liều: "Uống" + cách dùng gõ tự do trên cùng một câu.
      if (!label) return note;
      return note ? `${label} ${note.charAt(0).toLowerCase()}${note.slice(1)}` : label;
    }
    const first = [label, head].filter(Boolean).join(' ');
    if (first) parts.push(first);
    if (r.days) parts.push(`dùng ${pad2(r.days)} ngày`);
    let out = parts.join(', ');
    if (note) out = out ? `${out}. ${note.charAt(0).toUpperCase()}${note.slice(1)}` : note;
    return out;
  }

  /** Đọc ngược câu cách dùng do composeDose dựng (cách dùng cũ gõ tự do thì vào ô chỉ dẫn). */
  function parseDose(dose, name) {
    let s = String(dose || '').trim();
    const out = { route: '', perDose: '', perDoseUnit: '', times: '', days: '', note: '' };
    for (const r of ROUTES_BY_LABEL) {
      if (s.toLowerCase().startsWith(r.label.toLowerCase() + ' ') || s.toLowerCase() === r.label.toLowerCase()
        || s.toLowerCase().startsWith(r.label.toLowerCase() + ',')) {
        out.route = r.key;
        s = s.slice(r.label.length).replace(/^[\s,]+/, '');
        break;
      }
    }
    const m = s.match(/^(?:([\d.,]+)\s*([^\s/×x]*)\s*\/\s*lần)?\s*(?:[×x]\s*)?(?:(\d+)\s*lần\s*\/\s*ngày)?\s*,?\s*(?:dùng\s*(\d+)\s*ngày)?\s*\.?\s*(.*)$/i);
    if (out.route && m && (m[1] || m[3] || m[4])) {
      out.perDose = m[1] ? m[1].replace(/^0+(?=\d)/, '') : '';
      out.perDoseUnit = m[2] || '';
      out.times = m[3] ? m[3].replace(/^0+(?=\d)/, '') : '';
      out.days = m[4] ? m[4].replace(/^0+(?=\d)/, '') : '';
      out.note = (m[5] || '').trim();
    } else {
      out.note = out.route ? s : String(dose || '').trim();
      if (!out.route) out.route = inferRouteKey(name, dose);
    }
    return out;
  }

  /** Một dòng văn bản -> { name, qty, dose }. Nhận cả "Tên | SL | Cách dùng" và gõ tự do "Tên - cách dùng". */
  function parseLine(line) {
    const clean = String(line || '').replace(/^\s*(?:\d+\s*[.)\-]|[-•*])\s*/, '').trim();
    if (!clean) return null;
    if (clean.includes('|')) {
      const parts = clean.split('|').map(p => p.trim());
      return { name: parts[0] || '', qty: parts[1] || '', dose: parts.slice(2).filter(Boolean).join(' - ') };
    }
    const split = clean.split(/\s+[-–—]\s+/);
    const name = (split.shift() || '').trim();
    let dose = split.join(' - ').trim();
    let qty = '';
    const qtyMatch = clean.match(/(?:SL|Số lượng)\s*[:=]?\s*([\d.,]+\s*[^\s,;.]*)/i);
    if (qtyMatch) {
      qty = qtyMatch[1].trim();
      dose = dose.replace(qtyMatch[0], '').replace(/^[\s,;.-]+|[\s,;.-]+$/g, '');
    }
    return { name, qty, dose };
  }

  function parseText(text) {
    return String(text || '').split(/\r?\n/).map(parseLine).filter(Boolean);
  }

  function rankOf(it) {
    if (it.route && ROUTE_BY_KEY[it.route]) return ROUTE_BY_KEY[it.route].rank;
    return GROUP_RANK[inferGroup(it.name, it.dose)];
  }

  /** Sắp thứ tự tiêm -> uống -> dùng ngoài -> khác, giữ nguyên thứ tự trong cùng nhóm. */
  function sortByRoute(items) {
    return items
      .map((it, i) => ({ it, i, rank: rankOf(it) }))
      .sort((a, b) => a.rank - b.rank || a.i - b.i)
      .map(x => x.it);
  }

  /** Danh sách thuốc đưa vào bản in: đã sắp thứ tự, hàm lượng không phân số, số lượng có số 0. */
  function forPrint(items) {
    return sortByRoute((items || []).filter(it => it && (it.name || it.dose || it.qty)))
      .map(it => ({ name: fixStrength(it.name || ''), qty: padQty(it.qty), dose: it.dose || '' }));
  }

  function rowName(r) {
    return [String(r.active || '').trim(), fixStrength(r.strength).trim()].filter(Boolean).join(' ');
  }

  function serializeRows(rows) {
    return sortByRoute(rows.filter(r => String(r.active || '').trim()))
      .map(r => {
        const amount = String(r.amount || '').trim();
        const unit = String(r.unit || '').trim();
        const qty = amount ? `${padQty(amount)} ${unit}`.trim() : unit;
        return `${rowName(r)} | ${qty} | ${composeDose(r)}`;
      })
      .join('\n');
  }

  function rowsFromText(text) {
    return parseText(text).map(it => {
      const q = splitQty(it.qty);
      const n = splitName(it.name);
      const d = parseDose(it.dose, it.name);
      return {
        active: n.active, strength: n.strength, amount: q.amount, unit: q.unit,
        route: d.route, perDose: d.perDose, perDoseUnit: d.perDoseUnit || q.unit, times: d.times, days: d.days, note: d.note,
        amountManual: !!q.amount
      };
    });
  }

  /** Tổng số lượng cả đợt = liều mỗi lần × số lần/ngày × số ngày (khi cùng đơn vị). */
  function autoAmount(r) {
    const per = toNum(r.perDose);
    const times = toNum(r.times);
    const days = toNum(r.days);
    if (!(per > 0 && times > 0 && days > 0)) return '';
    if (r.unit && r.perDoseUnit && r.unit.trim() !== r.perDoseUnit.trim()) return '';
    return String(Math.ceil(per * times * days));
  }

  /* ----------------------------- Giao diện ----------------------------- */

  const STYLE = `
    .rxe { display: flex; flex-direction: column; gap: 6px; font-size: 12px; }
    .rxe-head { font-size: 10px; opacity: .8; }
    .rxe-row { display: grid; grid-template-columns: 22px minmax(0, 1fr) 28px; gap: 6px; align-items: start; border-radius: 10px; padding: 6px; border: 1px solid var(--rxe-line); background: var(--rxe-card); }
    .rxe-no { font-weight: 800; text-align: center; padding-top: 6px; }
    .rxe-fields { display: grid; grid-template-columns: minmax(0, 1fr); gap: 5px; }
    .rxe-g2 { display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr); gap: 5px; }
    .rxe-g4 { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(0, .8fr) minmax(0, .9fr) minmax(0, .8fr) minmax(0, .8fr); gap: 5px; }
    @media (max-width: 520px) { .rxe-g4 { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); } }
    .rxe-sec { font-size: 9.5px; font-weight: 800; text-transform: uppercase; letter-spacing: .04em; opacity: .7; margin-top: 2px; }
    .rxe input, .rxe select { width: 100%; min-width: 0; box-sizing: border-box; border-radius: 7px; border: 1px solid var(--rxe-line); background: var(--rxe-input); color: inherit; padding: 5px 7px; font-size: 12px; font-family: inherit; }
    .rxe input:focus, .rxe select:focus { outline: none; border-color: var(--rxe-focus); }
    .rxe label { display: block; font-size: 9.5px; font-weight: 700; opacity: .75; margin-bottom: 2px; }
    .rxe input.rxe-missing { border-color: #ef4444; box-shadow: 0 0 0 1px #ef4444 inset; }
    .rxe-preview { font-size: 11px; font-style: italic; opacity: .9; padding: 3px 2px 0; }
    .rxe-warn { font-size: 10.5px; color: #f59e0b; }
    .rxe-del { border: 0; background: transparent; color: #ef4444; cursor: pointer; font-size: 14px; padding-top: 4px; }
    .rxe-add { align-self: flex-start; border: 1px dashed var(--rxe-focus); background: transparent; color: var(--rxe-focus); border-radius: 8px; padding: 4px 10px; font-size: 11px; font-weight: 700; cursor: pointer; }
    .rxe-empty { font-style: italic; opacity: .7; font-size: 11px; }
    .rxe--dark { --rxe-line: #334155; --rxe-card: rgba(15, 23, 42, .55); --rxe-input: #1e293b; --rxe-focus: #22d3ee; color: #f1f5f9; }
    .rxe--light { --rxe-line: #a7f3d0; --rxe-card: rgba(236, 253, 245, .7); --rxe-input: #fff; --rxe-focus: #059669; color: #064e3b; }
    .rxa { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
    .rxa button { border: 1px solid var(--rxe-line, #cbd5e1); background: transparent; color: inherit; border-radius: 999px; padding: 2px 8px; font-size: 10.5px; cursor: pointer; opacity: .9; }
    .rxa--dark button { --rxe-line: #475569; color: #e2e8f0; }
    .rxa--light button { --rxe-line: #d8b4fe; color: #581c87; }
  `;

  function injectStyle() {
    if (document.getElementById('rxe-style')) return;
    const st = document.createElement('style');
    st.id = 'rxe-style';
    st.textContent = STYLE;
    document.head.appendChild(st);
  }

  function ensureLists() {
    const make = (id, items) => {
      if (document.getElementById(id)) return;
      const dl = document.createElement('datalist');
      dl.id = id;
      items.forEach(v => { const o = document.createElement('option'); o.value = v; dl.appendChild(o); });
      document.body.appendChild(dl);
    };
    make('rxe-units', UNITS);
    make('rxe-special', SPECIAL);
  }

  const nativeTaValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');

  function attach(textarea) {
    if (!textarea || textarea.dataset.rxeReady === 'true') return;
    textarea.dataset.rxeReady = 'true';
    injectStyle();
    ensureLists();

    const dark = /bg-slate-(?:7|8|9)00/.test(textarea.className);
    const root = document.createElement('div');
    root.className = 'rxe ' + (dark ? 'rxe--dark' : 'rxe--light');
    textarea.insertAdjacentElement('afterend', root);
    textarea.style.display = 'none';

    let rows = [];
    let writing = false;
    let pendingText = null;

    function write() {
      pendingText = null; // người đang gõ sửa sau cùng thì bản của họ được giữ
      const text = serializeRows(rows);
      if (nativeTaValue.get.call(textarea) === text) return;
      writing = true;
      nativeTaValue.set.call(textarea, text);
      writing = false;
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      textarea.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function input(cls, value, placeholder, attrs) {
      const el = document.createElement('input');
      el.type = (attrs && attrs.type) || 'text';
      el.className = cls;
      el.value = value || '';
      el.placeholder = placeholder || '';
      if (attrs && attrs.type === 'number') { el.min = '0'; el.step = 'any'; el.inputMode = 'decimal'; }
      if (attrs && attrs.list) el.setAttribute('list', attrs.list);
      return el;
    }

    function field(labelText, control) {
      const wrap = document.createElement('div');
      const lb = document.createElement('label');
      lb.textContent = labelText;
      wrap.appendChild(lb);
      wrap.appendChild(control);
      return wrap;
    }

    function section(text) {
      const d = document.createElement('div');
      d.className = 'rxe-sec';
      d.textContent = text;
      return d;
    }

    function render() {
      root.innerHTML = '';
      const head = document.createElement('div');
      head.className = 'rxe-head';
      head.textContent = 'Mỗi thuốc: tên hoạt chất + hàm lượng (cùng một dòng), tổng số lượng cả đợt, cách dùng ghi riêng. Đơn tự xếp: tiêm → uống → dùng ngoài.';
      root.appendChild(head);

      if (!rows.length) {
        const empty = document.createElement('div');
        empty.className = 'rxe-empty';
        empty.textContent = 'Chưa kê thuốc. Bấm "Thêm thuốc" để kê từng khoản.';
        root.appendChild(empty);
      }

      rows.forEach((row, idx) => {
        const card = document.createElement('div');
        card.className = 'rxe-row';
        const no = document.createElement('div');
        no.className = 'rxe-no';
        no.textContent = String(idx + 1);
        const fields = document.createElement('div');
        fields.className = 'rxe-fields';

        const active = input('rxe-name', row.active, 'VD: Paracetamol');
        const strength = input('rxe-strength', row.strength, 'VD: 500mg, 0,5g');
        const amount = input('rxe-amount', row.amount, 'Tự tính', { type: 'number' });
        const unit = input('rxe-unit', row.unit, 'viên', { list: 'rxe-units' });
        const route = document.createElement('select');
        route.className = 'rxe-route';
        ROUTES.forEach(r => { const o = document.createElement('option'); o.value = r.key; o.textContent = r.label; route.appendChild(o); });
        route.value = row.route || 'uong';
        const perDose = input('rxe-per', row.perDose, 'VD: 1', { type: 'number' });
        const perUnit = input('rxe-per-unit', row.perDoseUnit, 'viên', { list: 'rxe-units' });
        const times = input('rxe-times', row.times, 'VD: 3', { type: 'number' });
        const days = input('rxe-days', row.days, 'VD: 5', { type: 'number' });
        const note = input('rxe-note', row.note, 'VD: Uống ngay sau bữa ăn', { list: 'rxe-special' });
        const preview = document.createElement('div');
        preview.className = 'rxe-preview';
        const warn = document.createElement('div');
        warn.className = 'rxe-warn';

        const nameLine = document.createElement('div');
        nameLine.className = 'rxe-g2';
        nameLine.appendChild(field('Tên hoạt chất', active));
        nameLine.appendChild(field('Nồng độ/hàm lượng', strength));
        const qtyLine = document.createElement('div');
        qtyLine.className = 'rxe-g2';
        qtyLine.appendChild(field('Tổng số lượng cả đợt', amount));
        qtyLine.appendChild(field('Đơn vị', unit));
        const useLine = document.createElement('div');
        useLine.className = 'rxe-g4';
        useLine.appendChild(field('Đường dùng', route));
        useLine.appendChild(field('Mỗi lần', perDose));
        useLine.appendChild(field('Đơn vị/lần', perUnit));
        useLine.appendChild(field('Lần/ngày', times));
        useLine.appendChild(field('Số ngày', days));

        fields.appendChild(nameLine);
        fields.appendChild(qtyLine);
        fields.appendChild(section('Cách dùng'));
        fields.appendChild(useLine);
        fields.appendChild(field('Chỉ dẫn đặc biệt (nếu có)', note));
        fields.appendChild(preview);
        fields.appendChild(warn);

        const refresh = () => {
          if (!row.amountManual) {
            const a = autoAmount(row);
            row.amount = a;
            amount.value = a;
          }
          amount.classList.toggle('rxe-missing', !!String(row.active || '').trim() && !String(row.amount || '').trim());
          const qty = row.amount ? `${padQty(row.amount)} ${row.unit || ''}`.trim() : '...';
          preview.textContent = `${rowName(row) || '...'} × ${qty}  —  ${composeDose(row) || '...'}`;
          warn.textContent = /\d\s*\/\s*\d/.test(row.strength || '') ? 'Hàm lượng không viết phân số: sẽ in ' + fixStrength(row.strength) + '.' : '';
          write();
        };
        const bind = (el, key, evt) => el.addEventListener(evt || 'input', () => { row[key] = el.value; refresh(); });
        bind(active, 'active');
        bind(strength, 'strength');
        strength.addEventListener('blur', () => { const f = fixStrength(strength.value); if (f !== strength.value) { strength.value = f; row.strength = f; refresh(); } });
        amount.addEventListener('input', () => { row.amount = amount.value; row.amountManual = !!amount.value; refresh(); });
        unit.addEventListener('input', () => {
          const followed = !row.perDoseUnit || row.perDoseUnit === row.unit;
          row.unit = unit.value;
          if (followed) { row.perDoseUnit = unit.value; perUnit.value = unit.value; }
          refresh();
        });
        bind(route, 'route', 'change');
        bind(perDose, 'perDose');
        bind(perUnit, 'perDoseUnit');
        bind(times, 'times');
        bind(days, 'days');
        bind(note, 'note');

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'rxe-del';
        del.title = 'Xoá thuốc này';
        del.innerHTML = '<i class="fas fa-trash-alt"></i>';
        del.addEventListener('click', () => { rows.splice(idx, 1); write(); render(); });

        card.appendChild(no);
        card.appendChild(fields);
        card.appendChild(del);
        root.appendChild(card);
        // Vẽ dòng xem trước ngay (không ghi lại vào ô gốc khi chưa có gì đổi).
        const qty0 = row.amount ? `${padQty(row.amount)} ${row.unit || ''}`.trim() : '...';
        preview.textContent = `${rowName(row) || '...'} × ${qty0}  —  ${composeDose(row) || '...'}`;
        amount.classList.toggle('rxe-missing', !!String(row.active || '').trim() && !String(row.amount || '').trim());
      });

      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'rxe-add';
      add.innerHTML = '<i class="fas fa-plus"></i> Thêm thuốc';
      add.addEventListener('click', () => {
        rows.push({ active: '', strength: '', amount: '', unit: 'viên', route: 'uong', perDose: '', perDoseUnit: 'viên', times: '', days: '', note: '', amountManual: false });
        render();
        const last = root.querySelectorAll('.rxe-name');
        if (last.length) last[last.length - 1].focus();
      });
      root.appendChild(add);
    }

    // Rời khỏi bảng thì xếp lại thứ tự thuốc tiêm -> uống -> dùng ngoài.
    root.addEventListener('focusout', (e) => {
      if (e.relatedTarget && root.contains(e.relatedTarget)) return;
      if (pendingText !== null) {
        rows = sortByRoute(rowsFromText(pendingText));
        pendingText = null;
        render();
        return;
      }
      const sorted = sortByRoute(rows);
      if (sorted.some((r, i) => r !== rows[i])) { rows = sorted; render(); }
    });

    // Mã khác gán .value (đồng bộ từ đầu cầu bên kia, AI dự thảo...) -> vẽ lại.
    Object.defineProperty(textarea, 'value', {
      configurable: true,
      get() { return nativeTaValue.get.call(this); },
      set(v) {
        nativeTaValue.set.call(this, v);
        if (writing) return;
        // Đang gõ dở trong bảng thì không vẽ lại (mất con trỏ): để khi rời bảng.
        if (root.contains(document.activeElement)) {
          if (String(v) !== serializeRows(rows)) pendingText = String(v);
          return;
        }
        pendingText = null;
        rows = sortByRoute(rowsFromText(v));
        render();
      }
    });

    rows = sortByRoute(rowsFromText(nativeTaValue.get.call(textarea)));
    render();
  }

  /** Nút chèn nhanh lời dặn của thầy thuốc dưới ô lời dặn. */
  function attachAdvice(el) {
    if (!el || el.dataset.rxaReady === 'true') return;
    el.dataset.rxaReady = 'true';
    injectStyle();
    const dark = /bg-slate-(?:7|8|9)00/.test(el.className);
    const box = document.createElement('div');
    box.className = 'rxa ' + (dark ? 'rxa--dark' : 'rxa--light');
    const labels = ['Ăn nhạt, kiêng chất kích thích', 'Nghỉ ngơi, uống nhiều nước', 'Miễn lao động nặng', 'Ngừng thuốc khi khó chịu', 'Hẹn khám lại'];
    ADVICE.forEach((text, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = '+ ' + labels[i];
      b.title = text;
      b.addEventListener('click', () => {
        const cur = String(el.value || '').trim();
        if (cur.includes(text)) return;
        el.value = cur ? `${cur.replace(/[.\s]*$/, '.')} ${text}` : text;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
      box.appendChild(b);
    });
    el.insertAdjacentElement('afterend', box);
  }

  function attachAll() {
    document.querySelectorAll('textarea[data-rx-editor]').forEach(attach);
    document.querySelectorAll('[data-rx-advice]').forEach(attachAdvice);
  }

  window.RxEditor = { attach, attachAll, parseText, parseLine, inferGroup, sortByRoute, forPrint, padQty, fixStrength, serializeRows, rowsFromText, composeDose };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', attachAll, { once: true });
  } else {
    attachAll();
  }
})();
