/**
 * Ô kê đơn thuốc theo Phụ lục I - Thông tư 26/2025/TT-BYT.
 *
 * Biến các ô <textarea data-rx-editor> (ô "Thuốc kê đơn" ở bảng điều khiển trạm,
 * màn hình Y sĩ/Bác sĩ, tuyến trên và cửa sổ Đơn thuốc A5) thành bảng nhập từng
 * thuốc: tên thuốc theo hoạt chất + nồng độ/hàm lượng, đường dùng, số lượng
 * (kèm đơn vị) và liều dùng, cách dùng.
 *
 * Ô textarea gốc vẫn giữ nguyên (ẩn đi) và luôn chứa bản văn bản mỗi thuốc một
 * dòng dạng "Tên thuốc, hàm lượng | Số lượng | Liều dùng, cách dùng", nên mọi
 * chỗ đang đọc/ghi .value (đồng bộ hai đầu cầu, lịch sử cuộc gọi, AI dự thảo)
 * chạy như cũ. Gán .value bằng mã thì bảng tự vẽ lại.
 *
 * Thứ tự thuốc trên đơn: thuốc tiêm/truyền -> thuốc uống -> thuốc dùng ngoài ->
 * thuốc khác (theo yêu cầu của Trạm). Số lượng dưới 10 được ghi số 0 phía trước
 * (Điều 6 khoản 7 Thông tư 26/2025/TT-BYT), ví dụ "05 viên".
 */
(function () {
  'use strict';

  const ROUTES = [
    { key: 'tiem', label: 'Tiêm/truyền', rank: 0, verb: 'Tiêm' },
    { key: 'uong', label: 'Uống', rank: 1, verb: 'Uống' },
    { key: 'ngoai', label: 'Dùng ngoài', rank: 2, verb: 'Dùng ngoài:' },
    { key: 'khac', label: 'Khác', rank: 3, verb: '' }
  ];
  const ROUTE_BY_KEY = Object.fromEntries(ROUTES.map(r => [r.key, r]));

  // \b của JavaScript không nhận chữ có dấu, nên so khớp theo chuỗi con.
  const RE_TIEM = /(tiêm|truyền tĩnh mạch|truyền dịch|tĩnh mạch|tiêm bắp|dưới da|\btruyền\b)/i;
  const RE_UONG = /(uống|ngậm|nhai|sủi|pha (?:với|vào) nước)/i;
  const RE_NGOAI = /(bôi|thoa|nhỏ mắt|nhỏ mũi|nhỏ tai|nhỏ|xịt|đặt|dán|súc miệng|súc họng|rửa|dùng ngoài|xông|khí dung|đắp)/i;
  // Gợi ý theo tên/dạng bào chế khi cách dùng không nói rõ.
  const RE_NAME_TIEM = /(tiêm|truyền|\binj\b|ống tiêm|lọ bột pha tiêm)/i;
  const RE_NAME_NGOAI = /(mỡ|kem bôi|\bgel\b|thuốc nhỏ|dung dịch nhỏ|xịt|thuốc đặt|viên đặt|cao dán|miếng dán)/i;
  const RE_NAME_UONG = /(viên|gói|siro|cốm|hỗn dịch uống|dung dịch uống|\btab\b|\bcap\b)/i;

  /** Đoán đường dùng từ cách dùng, rồi tới tên thuốc/dạng bào chế. */
  function inferRoute(name, dose) {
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

  /** "5 viên" -> "05 viên"; số lượng không phải số thì giữ nguyên. */
  function padQty(qty) {
    const s = String(qty || '').trim();
    return s.replace(/^(\d)(?!\d|[.,]\d)/, '0$1');
  }

  /** Tách "15 viên" thành { amount: "15", unit: "viên" }. */
  function splitQty(qty) {
    const m = String(qty || '').trim().match(/^([\d.,]+)\s*(.*)$/);
    if (!m) return { amount: '', unit: String(qty || '').trim() };
    return { amount: String(Number(m[1].replace(',', '.')) || m[1]).replace(/^0+(?=\d)/, ''), unit: m[2].trim() };
  }

  /**
   * Một dòng văn bản -> { name, qty, dose }.
   * Nhận cả cách gõ có gạch đứng và cách gõ tự do "Paracetamol 500mg - uống...".
   */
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

  /** Sắp thứ tự tiêm -> uống -> dùng ngoài -> khác, giữ nguyên thứ tự trong cùng nhóm. */
  function sortByRoute(items) {
    return items
      .map((it, i) => ({ it, i, rank: ROUTE_BY_KEY[it.route || inferRoute(it.name, it.dose)].rank }))
      .sort((a, b) => a.rank - b.rank || a.i - b.i)
      .map(x => x.it);
  }

  /** Danh sách thuốc đưa vào bản in: đã sắp thứ tự và chuẩn hoá số lượng. */
  function forPrint(items) {
    return sortByRoute((items || []).filter(it => it && (it.name || it.dose || it.qty)))
      .map(it => ({ name: it.name || '', qty: padQty(it.qty), dose: it.dose || '' }));
  }

  /** Thêm động từ đường dùng vào cách dùng khi cách dùng chưa thể hiện. */
  function doseWithRoute(row) {
    const dose = String(row.dose || '').trim();
    const route = ROUTE_BY_KEY[row.route] || null;
    if (!route || !route.verb) return dose;
    // Đường dùng phải hiện rõ trên đơn: chỉ bỏ qua khi cách dùng đã ghi đúng nó.
    const explicit = RE_TIEM.test(dose) ? 'tiem' : RE_UONG.test(dose) ? 'uong' : RE_NGOAI.test(dose) ? 'ngoai' : '';
    if (explicit === route.key) return dose;
    return dose ? `${route.verb} ${dose}` : route.verb.replace(/:$/, '');
  }

  function serializeRows(rows) {
    return sortByRoute(rows.filter(r => String(r.name || '').trim()))
      .map(r => {
        const amount = String(r.amount || '').trim();
        const qty = amount ? `${padQty(amount)} ${String(r.unit || '').trim()}`.trim() : String(r.unit || '').trim();
        return `${String(r.name).trim()} | ${qty} | ${doseWithRoute(r)}`;
      })
      .join('\n');
  }

  function rowsFromText(text) {
    return parseText(text).map(it => {
      const q = splitQty(it.qty);
      return { name: it.name, amount: q.amount, unit: q.unit, dose: it.dose, route: inferRoute(it.name, it.dose), routeManual: false };
    });
  }

  /* ----------------------------- Giao diện ----------------------------- */

  const STYLE = `
    .rxe { display: flex; flex-direction: column; gap: 6px; font-size: 12px; }
    .rxe-head { display: flex; justify-content: space-between; align-items: center; gap: 6px; font-size: 10px; opacity: .8; }
    .rxe-row { display: grid; grid-template-columns: 22px minmax(0, 1fr) 28px; gap: 6px; align-items: start; border-radius: 10px; padding: 6px; border: 1px solid var(--rxe-line); background: var(--rxe-card); }
    .rxe-no { font-weight: 800; text-align: center; padding-top: 6px; }
    .rxe-fields { display: grid; grid-template-columns: minmax(0, 1fr); gap: 5px; }
    .rxe-line2 { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(0, .8fr) minmax(0, 1fr); gap: 5px; }
    .rxe input, .rxe select { width: 100%; min-width: 0; box-sizing: border-box; border-radius: 7px; border: 1px solid var(--rxe-line); background: var(--rxe-input); color: inherit; padding: 5px 7px; font-size: 12px; font-family: inherit; }
    .rxe input:focus, .rxe select:focus { outline: none; border-color: var(--rxe-focus); }
    .rxe label { display: block; font-size: 9.5px; font-weight: 700; opacity: .75; margin-bottom: 2px; }
    .rxe input.rxe-missing { border-color: #ef4444; box-shadow: 0 0 0 1px #ef4444 inset; }
    .rxe-del { border: 0; background: transparent; color: #ef4444; cursor: pointer; font-size: 14px; padding-top: 4px; }
    .rxe-add { align-self: flex-start; border: 1px dashed var(--rxe-focus); background: transparent; color: var(--rxe-focus); border-radius: 8px; padding: 4px 10px; font-size: 11px; font-weight: 700; cursor: pointer; }
    .rxe-empty { font-style: italic; opacity: .7; font-size: 11px; }
    .rxe--dark { --rxe-line: #334155; --rxe-card: rgba(15, 23, 42, .55); --rxe-input: #1e293b; --rxe-focus: #22d3ee; color: #f1f5f9; }
    .rxe--light { --rxe-line: #a7f3d0; --rxe-card: rgba(236, 253, 245, .7); --rxe-input: #fff; --rxe-focus: #059669; color: #064e3b; }
  `;

  function injectStyle() {
    if (document.getElementById('rxe-style')) return;
    const st = document.createElement('style');
    st.id = 'rxe-style';
    st.textContent = STYLE;
    document.head.appendChild(st);
  }

  const nativeValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');

  function attach(textarea) {
    if (!textarea || textarea.dataset.rxeReady === 'true') return;
    textarea.dataset.rxeReady = 'true';
    injectStyle();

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
      if (nativeValue.get.call(textarea) === text) return;
      writing = true;
      nativeValue.set.call(textarea, text);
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
      if (attrs && attrs.min !== undefined) el.min = attrs.min;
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

    function render() {
      root.innerHTML = '';
      const head = document.createElement('div');
      head.className = 'rxe-head';
      head.innerHTML = '<span>Thuốc điều trị: TT · Tên thuốc, nồng độ/hàm lượng · Số lượng · Liều dùng, cách dùng</span>';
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

        const name = input('rxe-name', row.name, 'Tên hoạt chất + nồng độ/hàm lượng, VD: Paracetamol 500mg');
        const route = document.createElement('select');
        route.className = 'rxe-route';
        ROUTES.forEach(r => {
          const o = document.createElement('option');
          o.value = r.key;
          o.textContent = r.label;
          route.appendChild(o);
        });
        route.value = row.route || 'khac';
        const amount = input('rxe-amount', row.amount, 'VD: 15', { type: 'number', min: 0 });
        const unit = input('rxe-unit', row.unit, 'viên', { list: 'rxe-units' });
        const dose = input('rxe-dose', row.dose, 'VD: Uống 1 viên x 3 lần/ngày, sau ăn');

        const line2 = document.createElement('div');
        line2.className = 'rxe-line2';
        line2.appendChild(field('Đường dùng', route));
        line2.appendChild(field('Số lượng', amount));
        line2.appendChild(field('Đơn vị', unit));

        fields.appendChild(field('Tên thuốc, nồng độ/hàm lượng', name));
        fields.appendChild(line2);
        fields.appendChild(field('Liều dùng, cách dùng', dose));

        const autoRoute = () => {
          if (row.routeManual) return;
          row.route = inferRoute(row.name, row.dose);
          route.value = row.route;
        };
        name.addEventListener('input', () => { row.name = name.value; autoRoute(); write(); });
        dose.addEventListener('input', () => { row.dose = dose.value; autoRoute(); write(); });
        // Mẫu đơn thuốc bắt buộc ghi số lượng: tô đỏ ô còn trống để bác sĩ nhập.
        const markQty = () => amount.classList.toggle('rxe-missing', !!String(row.name || '').trim() && !String(row.amount || '').trim());
        markQty();
        name.addEventListener('input', markQty);
        amount.addEventListener('input', () => { row.amount = amount.value; markQty(); write(); });
        unit.addEventListener('input', () => { row.unit = unit.value; write(); });
        route.addEventListener('change', () => {
          row.route = route.value;
          row.routeManual = true;
          write();
        });

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'rxe-del';
        del.title = 'Xoá thuốc này';
        del.innerHTML = '<i class="fas fa-trash-alt"></i>';
        del.addEventListener('click', () => {
          rows.splice(idx, 1);
          write();
          render();
        });

        card.appendChild(no);
        card.appendChild(fields);
        card.appendChild(del);
        root.appendChild(card);
      });

      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'rxe-add';
      add.innerHTML = '<i class="fas fa-plus"></i> Thêm thuốc';
      add.addEventListener('click', () => {
        rows.push({ name: '', amount: '', unit: 'viên', dose: '', route: 'uong', routeManual: false });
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
      if (sorted.some((r, i) => r !== rows[i])) {
        rows = sorted;
        render();
      }
    });

    // Mã khác gán .value (đồng bộ từ đầu cầu bên kia, AI dự thảo...) -> vẽ lại.
    Object.defineProperty(textarea, 'value', {
      configurable: true,
      get() { return nativeValue.get.call(this); },
      set(v) {
        nativeValue.set.call(this, v);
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

    rows = sortByRoute(rowsFromText(nativeValue.get.call(textarea)));
    render();
  }

  function ensureUnitList() {
    if (document.getElementById('rxe-units')) return;
    const dl = document.createElement('datalist');
    dl.id = 'rxe-units';
    ['viên', 'gói', 'ống', 'lọ', 'chai', 'tuýp', 'túi', 'hộp', 'ml', 'vỉ', 'miếng'].forEach(u => {
      const o = document.createElement('option');
      o.value = u;
      dl.appendChild(o);
    });
    document.body.appendChild(dl);
  }

  function attachAll() {
    ensureUnitList();
    document.querySelectorAll('textarea[data-rx-editor]').forEach(attach);
  }

  window.RxEditor = { attach, attachAll, parseText, parseLine, inferRoute, sortByRoute, forPrint, padQty, serializeRows };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', attachAll, { once: true });
  } else {
    attachAll();
  }
})();
