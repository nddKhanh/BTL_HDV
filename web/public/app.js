// Demo storefront for the bookstore microservices; talks to services through the nginx proxy.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const vnd = n => Number(n || 0).toLocaleString('vi-VN') + ' ₫';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const statusTag = s => `<span class="status s-${esc(s)}">${esc(s)}</span>`;
const NO_COVER = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 3"><rect width="2" height="3" fill="#e9e1d4"/><text x="1" y="1.7" font-size=".8" text-anchor="middle">📘</text></svg>');

const state = {
  categories: [],
  products: [],
  cart: JSON.parse(localStorage.getItem('cart') || '[]'),
  orders: JSON.parse(localStorage.getItem('orders') || '[]'),
  adminKey: sessionStorage.getItem('adminKey') || '',
};

function toast(msg, err = false) {
  const el = document.createElement('div');
  el.className = 'toast' + (err ? ' err' : '');
  el.textContent = msg;
  $('#toast').append(el);
  setTimeout(() => el.remove(), err ? 6000 : 2500);
}

async function api(path, { method = 'GET', body, headers = {}, quiet = false } = {}) {
  const res = await fetch(path, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = data?.error?.message || data?.message || data?.details || res.headers.get('WWW-Authenticate') || res.statusText;
    const err = new Error(`${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
    err.status = res.status;
    err.data = data;
    if (!quiet) toast(err.message, true);
    throw err;
  }
  return data;
}
const admin = (path, opts = {}) => api(path, { ...opts, headers: auth.token()
  ? { Authorization: 'Bearer ' + auth.token() } : { 'X-Admin-Key': state.adminKey } });

// ---------- Keycloak login (authorization code + PKCE) ----------
const auth = {
  base: location.origin + '/auth/realms/bookstore/protocol/openid-connect',
  client: 'bookstore-web',
  redirect: location.origin + '/oidc-callback',
  token() {
    const t = sessionStorage.getItem('accessToken');
    if (t && this.claims(t).exp * 1000 > Date.now() + 5000) return t;
    return null;
  },
  claims(t = this.token()) {
    try { return JSON.parse(decodeURIComponent(escape(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))))); } catch { return {}; }
  },
  isAdmin() { return (this.claims().realm_access?.roles || []).includes('admin'); },
  async login() {
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const stateId = b64url(crypto.getRandomValues(new Uint8Array(16)));
    // crypto.subtle only exists on https or localhost; plain PKCE is the fallback for LAN demos.
    const s256 = !!crypto.subtle;
    const challenge = s256 ? b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))) : verifier;
    sessionStorage.setItem('pkce', JSON.stringify({ verifier, stateId }));
    location.href = this.base + '/auth?' + new URLSearchParams({ client_id: this.client, response_type: 'code', scope: 'openid',
      redirect_uri: this.redirect, state: stateId, code_challenge: challenge, code_challenge_method: s256 ? 'S256' : 'plain' });
  },
  async callback() {
    const q = new URLSearchParams(location.search);
    const saved = JSON.parse(sessionStorage.getItem('pkce') || '{}');
    sessionStorage.removeItem('pkce');
    history.replaceState(null, '', '/#/admin');
    if (!q.get('code') || q.get('state') !== saved.stateId) { toast('Đăng nhập không hợp lệ, thử lại', true); return; }
    const res = await fetch(this.base + '/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code',
      client_id: this.client, code: q.get('code'), redirect_uri: this.redirect, code_verifier: saved.verifier }) });
    const t = await res.json();
    if (!res.ok) { toast('Keycloak từ chối: ' + (t.error_description || t.error), true); return; }
    sessionStorage.setItem('accessToken', t.access_token);
    sessionStorage.setItem('idToken', t.id_token);
    toast('Đã đăng nhập: ' + this.claims().preferred_username);
  },
  logout() {
    const idToken = sessionStorage.getItem('idToken');
    sessionStorage.removeItem('accessToken'); sessionStorage.removeItem('idToken');
    location.href = this.base + '/logout?' + new URLSearchParams({ client_id: this.client,
      post_logout_redirect_uri: location.origin + '/#/admin', ...(idToken ? { id_token_hint: idToken } : {}) });
  },
};
function b64url(bytes) { return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }

// ---------- Data ----------
const categoryName = id => state.categories.find(c => c.id === id)?.name || '';
const authorOf = p => (p.description || '').match(/Tác giả: (.+?)\.?$/)?.[1] || '';
const blurbOf = p => (p.description || '').replace(/\s*Tác giả: .+$/, '');
const cover = p => p.imageUrl || NO_COVER;

async function loadCatalog() {
  const [cats, page] = await Promise.all([api('/api/categories'), api('/api/products?size=100')]);
  state.categories = cats;
  state.products = page.items;
  $('#catbar').innerHTML = '<a href="#/all">Tất cả sản phẩm</a>' +
    cats.map(c => `<a href="#/c/${esc(c.id)}">${esc(c.name)}</a>`).join('');
}

// ---------- Router ----------
const routes = {
  '': renderHome, all: () => renderListing(), c: id => renderListing({ categoryId: id }),
  search: q => renderListing({ query: decodeURIComponent(q || '') }),
  p: renderProduct, cart: renderCart, checkout: renderCheckout, orders: renderOrders, order: renderOrder, chat: renderChat, admin: renderAdmin, system: renderSystem,
};
async function route() {
  const [, name = '', arg] = location.hash.replace(/^#\/?/, '#/').split('/');
  clearInterval(state.heroTimer);
  closeModal();
  document.body.dataset.route = name || 'home';
  $$('#catbar a').forEach(a => a.classList.toggle('active', a.getAttribute('href') === location.hash));
  window.scrollTo(0, 0);
  try { await (routes[name] || renderHome)(arg); } catch (e) { $('#view').innerHTML = `<div class="card">Không tải được trang: ${esc(e.message)}</div>`; }
}
window.addEventListener('hashchange', route);
$('#search-form').addEventListener('submit', e => {
  e.preventDefault();
  location.hash = '#/search/' + encodeURIComponent($('#search').value.trim());
});

// ---------- Book cards ----------
function bookCard(p) {
  const out = p.availableStock <= 0;
  return `<div class="book">
    ${out ? '<span class="tag-out">Hết hàng</span>' : ''}
    <a class="cover" href="#/p/${esc(p.id)}"><img loading="lazy" src="${esc(cover(p))}" alt="${esc(p.name)}"></a>
    <a class="title" href="#/p/${esc(p.id)}">${esc(p.name)}</a>
    <div class="author">${esc(authorOf(p) || categoryName(p.categoryId))}</div>
    <div class="price">${vnd(p.priceVnd)}</div>
    <button class="add" data-add="${esc(p.id)}" ${out ? 'disabled' : ''}>${out ? 'Hết hàng' : 'Thêm vào giỏ'}</button>
  </div>`;
}
// ---------- Shared shop helpers ----------
const PAY_METHODS = [
  ['COD', 'Thanh toán khi nhận hàng (COD)', '💵'],
  ['MOMO', 'Ví MoMo', '📱'],
  ['ZALOPAY', 'ZaloPay', '💠'],
  ['BANK_TRANSFER', 'Chuyển khoản ngân hàng', '🏦'],
  ['CARD', 'Thẻ ATM / Visa / Mastercard', '💳'],
];
const PROVINCES = ['Hà Nội', 'TP. Hồ Chí Minh', 'Hải Phòng', 'Đà Nẵng', 'Cần Thơ', 'Huế', 'An Giang', 'Bắc Ninh', 'Cà Mau', 'Cao Bằng',
  'Đắk Lắk', 'Điện Biên', 'Đồng Nai', 'Đồng Tháp', 'Gia Lai', 'Hà Tĩnh', 'Hưng Yên', 'Khánh Hòa', 'Lai Châu', 'Lâm Đồng', 'Lạng Sơn',
  'Lào Cai', 'Nghệ An', 'Ninh Bình', 'Phú Thọ', 'Quảng Ngãi', 'Quảng Ninh', 'Quảng Trị', 'Sơn La', 'Tây Ninh', 'Thái Nguyên',
  'Thanh Hóa', 'Tuyên Quang', 'Vĩnh Long'];
const ORDER_LABEL = { PENDING: 'Đang xử lý', CONFIRMED: 'Chờ thanh toán', PAID: 'Đã thanh toán', CANCELLED: 'Đã hủy' };
const PAY_LABEL = { AUTHORIZED: 'Thành công', DECLINED: 'Bị từ chối', REFUNDED: 'Đã hoàn tiền' };
const SHIP_LABEL = { CREATED: 'Đang chuẩn bị hàng', SHIPPED: 'Đang giao', CANCELLED: 'Đã hủy' };
const methodLabel = m => PAY_METHODS.find(x => x[0] === m)?.[1] || m;
const pill = (s, labels) => `<span class="status s-${esc(s)}">${esc(labels[s] || s)}</span>`;
const cartCount = () => state.cart.reduce((s, i) => s + i.quantity, 0);
const cartTotal = () => state.cart.reduce((s, i) => s + i.priceVnd * i.quantity, 0);
const shortId = id => id.slice(0, 8).toUpperCase();

function friendlyError(err) {
  if (!err.status) return 'Không kết nối được tới cửa hàng. Vui lòng kiểm tra mạng và thử lại.';
  if (err.status === 409) return 'Một số sách không còn đủ số lượng. Vui lòng giảm số lượng rồi đặt lại.';
  if (err.status === 422) return 'Một số sách trong giỏ đã ngừng bán. Vui lòng xóa khỏi giỏ rồi đặt lại.';
  if (err.status === 429) return 'Bạn thao tác hơi nhanh, vui lòng đợi vài giây rồi thử lại.';
  if (err.status >= 500) return 'Hệ thống đang bận, vui lòng thử lại sau ít phút.';
  return err.message.replace(/^\d+: /, '');
}

function openModal(html, bind) {
  const m = $('#modal');
  m.innerHTML = html;
  m.hidden = false;
  m.onclick = e => { if (e.target === m || e.target.closest('.modal-close, [data-close]')) closeModal(); };
  bind?.(m);
}
function closeModal() { $('#modal').hidden = true; }
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

const stepper = (val, attrs = '') => `<div class="qty"><button type="button" data-step="-1" aria-label="Giảm">−</button><input type="number" inputmode="numeric" min="1" max="99" value="${val}" ${attrs}><button type="button" data-step="1" aria-label="Tăng">+</button></div>`;
function bindSteppers(root, onChange) {
  $$('.qty', root).forEach(q => {
    const inp = $('input', q);
    const set = v => { inp.value = Math.max(1, Math.min(+inp.max || 99, v || 1)); onChange?.(inp); };
    $$('[data-step]', q).forEach(b => b.onclick = () => set(+inp.value + +b.dataset.step));
    inp.onchange = () => set(+inp.value);
  });
}

function bindCards(root = document) {
  $$('[data-add]', root).forEach(b => b.onclick = () => addToCart(state.products.find(p => p.id === b.dataset.add)));
}

// ---------- Product page ----------
async function renderProduct(id) {
  const p = state.products.find(x => x.id === id) || await api('/api/products/' + id);
  const out = p.availableStock <= 0;
  const related = state.products.filter(x => x.categoryId === p.categoryId && x.id !== p.id).slice(0, 6);
  $('#view').innerHTML = `
    <div class="crumb"><a href="#/">Trang chủ</a> › <a href="#/c/${esc(p.categoryId)}">${esc(categoryName(p.categoryId))}</a> › ${esc(p.name)}</div>
    <div class="card product">
      <div class="product-cover"><img src="${esc(cover(p))}" alt="${esc(p.name)}"></div>
      <div class="product-info">
        <h1>${esc(p.name)}</h1>
        <div class="product-price">${vnd(p.priceVnd)}</div>
        <ul class="product-meta">
          ${authorOf(p) ? `<li>Tác giả: <b>${esc(authorOf(p))}</b></li>` : ''}
          <li>Danh mục: <a href="#/c/${esc(p.categoryId)}"><b>${esc(categoryName(p.categoryId))}</b></a></li>
          <li>Mã sách: <b>${esc(p.sku)}</b></li>
          <li>Tình trạng: ${out ? '<b class="bad">Hết hàng</b>' : `<b class="ok">Còn ${p.availableStock} cuốn</b>`}</li>
        </ul>
        ${out ? '<p class="notice">Sách tạm hết hàng. Bạn xem thử các sách cùng danh mục bên dưới nhé.</p>' : `
        <div class="buy-box">
          <div class="buy-qty"><span>Số lượng</span>${stepper(1, `id="p-qty" max="${Math.min(99, p.availableStock)}"`)}</div>
          <div class="buy-actions">
            <button class="outline big" id="p-add">🛒 Thêm vào giỏ hàng</button>
            <button class="primary big" id="p-buy">Mua ngay</button>
          </div>
        </div>`}
        <ul class="perks">
          <li>🚚 Giao hàng toàn quốc, miễn phí vận chuyển</li>
          <li>💳 Thanh toán khi nhận hàng, MoMo, ZaloPay, chuyển khoản hoặc thẻ</li>
          <li>↩️ Hủy đơn trước khi giao, tiền được hoàn tự động</li>
        </ul>
      </div>
    </div>
    <div class="card"><h2>Giới thiệu sách</h2><p class="blurb">${esc(blurbOf(p))}</p></div>
    ${related.length ? `<section class="shelf"><div class="shelf-head"><h3>Sách cùng danh mục</h3><a href="#/c/${esc(p.categoryId)}">Xem thêm »</a></div>
      <div class="books">${related.map(bookCard).join('')}</div></section>` : ''}`;
  bindCards($('#view'));
  if (out) return;
  bindSteppers($('.buy-box'));
  const qty = () => +$('#p-qty').value || 1;
  $('#p-add').onclick = () => addToCart(p, qty());
  $('#p-buy').onclick = () => { addToCart(p, qty(), { silent: true }); location.hash = '#/checkout'; };
}

// ---------- Cart ----------
function saveCart() {
  localStorage.setItem('cart', JSON.stringify(state.cart));
  $('#cart-count').textContent = cartCount();
}
function addToCart(p, qty = 1, { silent = false } = {}) {
  const max = Math.min(99, p.availableStock ?? 99);
  let line = state.cart.find(i => i.productId === p.id);
  if (!line) {
    line = { productId: p.id, name: p.name, priceVnd: p.priceVnd, imageUrl: p.imageUrl, quantity: 0 };
    state.cart.push(line);
  }
  line.stock = max;
  const wanted = line.quantity + qty;
  line.quantity = Math.min(max, wanted);
  saveCart();
  const link = $('.cart-link');
  link.classList.remove('bump'); void link.offsetWidth; link.classList.add('bump');
  if (!silent) showMiniCart(p, wanted > max ? max : 0);
}
const cartLines = () => state.cart.map((i, idx) => `
  <div class="line">
    <a href="#/p/${esc(i.productId)}" class="line-img"><img src="${esc(i.imageUrl || NO_COVER)}" alt=""></a>
    <div class="line-info">
      <a href="#/p/${esc(i.productId)}" class="line-name">${esc(i.name)}</a>
      <span class="muted">${vnd(i.priceVnd)}</span>
      <button type="button" class="link-btn" data-del="${idx}">Xóa</button>
    </div>
    ${stepper(i.quantity, `data-idx="${idx}" max="${i.stock || 99}"`)}
    <b class="line-total">${vnd(i.priceVnd * i.quantity)}</b>
  </div>`).join('');
function bindCartLines(root, redraw) {
  bindSteppers(root, inp => { state.cart[+inp.dataset.idx].quantity = +inp.value; saveCart(); redraw(); });
  $$('[data-del]', root).forEach(b => b.onclick = () => { state.cart.splice(+b.dataset.del, 1); saveCart(); redraw(); });
}
function showMiniCart(p, cappedAt) {
  const draw = () => {
    if (!state.cart.length) return closeModal();
    openModal(`<div class="modal-box mini" role="dialog" aria-label="Giỏ hàng">
      <div class="mini-head">✓ Đã thêm “${esc(p.name)}” vào giỏ hàng<button class="modal-close" aria-label="Đóng">✕</button></div>
      <div class="mini-body">
        ${cappedAt ? `<p class="notice warn">Sách này chỉ còn ${cappedAt} cuốn nên giỏ hàng giữ tối đa ${cappedAt}.</p>` : ''}
        <h3>Giỏ hàng của bạn (${cartCount()} sản phẩm)</h3>
        <div class="lines">${cartLines()}</div>
        <div class="mini-foot">
          <a href="javascript:void 0" class="back-link" data-close>‹ Tiếp tục mua hàng</a>
          <div class="mini-sum"><div>Tổng: <b class="price-red">${vnd(cartTotal())}</b></div>
            <button class="primary big" id="mini-checkout">Tiến hành thanh toán</button></div>
        </div>
      </div></div>`, m => {
      bindCartLines(m, () => { cappedAt = 0; draw(); });
      $('#mini-checkout', m).onclick = () => { closeModal(); location.hash = '#/checkout'; };
    });
  };
  draw();
}
const emptyCart = () => `<div class="card empty"><div class="icon">🛒</div><h2>Giỏ hàng đang trống</h2>
  <p class="muted">Chọn vài cuốn sách bạn thích rồi quay lại đây nhé.</p><a class="btn-red" href="#/all">Tiếp tục mua sắm</a></div>`;
function renderCart() {
  const draw = () => {
    $('#view').innerHTML = `<div class="crumb"><a href="#/">Trang chủ</a> › Giỏ hàng</div>` + (state.cart.length ? `
      <div class="cart-page">
        <div class="card"><h2>Giỏ hàng của bạn (${cartCount()} sản phẩm)</h2><div class="lines">${cartLines()}</div>
          <a href="#/all" class="back-link" style="display:inline-block;margin-top:14px">‹ Tiếp tục mua hàng</a></div>
        <div class="card summary">
          <div class="sum-row"><span>Tạm tính</span><span>${vnd(cartTotal())}</span></div>
          <div class="sum-row"><span>Phí vận chuyển</span><span class="ok">Miễn phí</span></div>
          <div class="sum-row grand"><span>Tổng cộng</span><b>${vnd(cartTotal())}</b></div>
          <button class="primary big block" id="go-checkout">Thanh toán</button>
        </div>
      </div>` : emptyCart());
    if (!state.cart.length) return;
    bindCartLines($('#view'), draw);
    $('#go-checkout').onclick = () => { location.hash = '#/checkout'; };
  };
  draw();
}

// ---------- Checkout ----------
const SAMPLE_BUYER = { email: 'khach@example.vn', name: 'Nguyễn Văn An', phone: '0912345678', address: 'Số 1 Cầu Giấy, Phường Cầu Giấy', province: 'Hà Nội', note: '' };
function renderCheckout() {
  if (!state.cart.length) {
    $('#view').innerHTML = `<div class="crumb"><a href="#/">Trang chủ</a> › Thanh toán</div>` + emptyCart();
    return;
  }
  const b = JSON.parse(localStorage.getItem('buyer') || '{}');
  const field = (name, label, type = 'text', extra = '') => `<div class="field"><label>${label}<input name="${name}" type="${type}" value="${esc(b[name] || '')}" ${extra}></label><small class="err-msg"></small></div>`;
  $('#view').innerHTML = `
    <div class="crumb"><a href="#/">Trang chủ</a> › <a href="#/cart">Giỏ hàng</a> › Thanh toán</div>
    <form class="checkout" id="checkout-form" novalidate>
      <div class="card">
        <div class="row" style="justify-content:space-between"><h2>Thông tin nhận hàng</h2><button type="button" class="link-btn" id="fill-sample">Điền thông tin mẫu</button></div>
        ${field('name', 'Họ và tên', 'text', 'autocomplete="name" placeholder="Nguyễn Văn A"')}
        ${field('phone', 'Số điện thoại', 'tel', 'autocomplete="tel" inputmode="tel" placeholder="09xxxxxxxx"')}
        ${field('email', 'Email (nhận thông báo đơn hàng)', 'email', 'autocomplete="email" placeholder="ban@email.com"')}
        ${field('address', 'Địa chỉ chi tiết', 'text', 'autocomplete="street-address" placeholder="Số nhà, đường, phường/xã"')}
        <div class="field"><label>Tỉnh / thành phố<select name="province"><option value="">Chọn tỉnh / thành phố</option>
          ${PROVINCES.map(p => `<option ${p === b.province ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select></label><small class="err-msg"></small></div>
        <div class="field"><label>Ghi chú (tùy chọn)<textarea name="note" rows="2" placeholder="Ví dụ: giao giờ hành chính">${esc(b.note || '')}</textarea></label></div>
      </div>
      <div class="card">
        <h2>Vận chuyển</h2>
        <div class="pay-opt static"><span>🚚 Giao hàng tiêu chuẩn (2–4 ngày)</span><b class="ok">Miễn phí</b></div>
        <h2 style="margin-top:20px">Phương thức thanh toán</h2>
        <div class="pay-list">${PAY_METHODS.map(([v, label, ico], i) => `
          <label class="pay-opt"><input type="radio" name="method" value="${v}" ${(b.method || 'COD') === v || (!b.method && !i) ? 'checked' : ''}><span>${label}</span><span class="ico">${ico}</span></label>`).join('')}</div>
        <details class="demo-box"><summary>Chế độ demo</summary>
          <label class="check"><input type="checkbox" name="fail"> Giả lập giao dịch bị từ chối</label>
          <p class="hint">Dùng để trình diễn Payment Service từ chối và luồng hủy đơn bù trừ.</p></details>
      </div>
      <div class="card summary">
        <h2>Đơn hàng (${cartCount()} sản phẩm)</h2>
        <div class="lines">${state.cart.map(i => `<div class="line compact"><span class="line-img"><img src="${esc(i.imageUrl || NO_COVER)}" alt=""><i>${i.quantity}</i></span>
          <span class="line-name">${esc(i.name)}</span><span>${vnd(i.priceVnd * i.quantity)}</span></div>`).join('')}</div>
        <div class="sum-row" style="margin-top:10px"><span>Tạm tính</span><span>${vnd(cartTotal())}</span></div>
        <div class="sum-row"><span>Phí vận chuyển</span><span class="ok">Miễn phí</span></div>
        <div class="sum-row grand"><span>Tổng cộng</span><b>${vnd(cartTotal())}</b></div>
        <p class="notice bad" id="checkout-error" hidden></p>
        <button class="primary big block" type="submit" id="place-order">ĐẶT HÀNG</button>
        <a href="#/cart" class="back-link" style="display:block;margin-top:12px">‹ Quay về giỏ hàng</a>
      </div>
    </form>`;
  const f = $('#checkout-form');
  $('#fill-sample').onclick = () => { Object.entries(SAMPLE_BUYER).forEach(([k, v]) => { f[k].value = v; }); validate(f); };
  $$('input, select', f).forEach(el => el.addEventListener('input', () => { if (el.classList.contains('invalid')) validate(f, el); }));
  f.addEventListener('submit', placeOrder);
}
function validate(f, only) {
  const rules = {
    name: v => v.length >= 2 || 'Vui lòng nhập họ và tên',
    phone: v => /^(0|\+84)\d{9}$/.test(v.replace(/[\s.]/g, '')) || 'Số điện thoại gồm 10 chữ số, bắt đầu bằng 0',
    email: v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) || 'Email chưa đúng định dạng',
    address: v => v.length >= 5 || 'Vui lòng nhập địa chỉ nhận hàng',
    province: v => !!v || 'Vui lòng chọn tỉnh / thành phố',
  };
  let first = null;
  Object.entries(rules).forEach(([k, rule]) => {
    if (only && f[k] !== only) return;
    const r = rule(f[k].value.trim());
    const msg = r === true ? '' : r;
    f[k].classList.toggle('invalid', !!msg);
    f[k].closest('.field').querySelector('.err-msg').textContent = msg;
    if (msg && !first) first = f[k];
  });
  return first;
}
async function placeOrder(e) {
  e.preventDefault();
  const f = e.target;
  const bad = validate(f);
  if (bad) { bad.focus(); bad.scrollIntoView({ block: 'center', behavior: 'smooth' }); return; }
  const v = k => f[k].value.trim();
  const buyer = { name: v('name'), phone: v('phone'), email: v('email'), address: v('address'), province: v('province'), note: v('note'), method: f.method.value };
  localStorage.setItem('buyer', JSON.stringify(buyer));
  const btn = $('#place-order'), errBox = $('#checkout-error');
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span>Đang đặt hàng…'; errBox.hidden = true;
  let order;
  try {
    order = await api('/api/orders', { method: 'POST', quiet: true, body: {
      customerEmail: buyer.email,
      shippingAddress: [`${buyer.name} · ${buyer.phone}`, `${buyer.address}, ${buyer.province}`, buyer.note && `Ghi chú: ${buyer.note}`].filter(Boolean).join('\n'),
      items: state.cart.map(i => ({ productId: i.productId, quantity: i.quantity })),
    } });
  } catch (err) {
    errBox.textContent = friendlyError(err); errBox.hidden = false;
    btn.disabled = false; btn.textContent = 'ĐẶT HÀNG';
    return;
  }
  rememberOrder(order);
  state.cart = []; saveCart();
  state.placed = { id: order.id, method: buyer.method };
  try {
    const r = await api(`/api/orders/${order.id}/pay`, { method: 'POST', quiet: true, headers: { 'X-Checkout-Key': order.checkoutKey },
      body: { method: buyer.method, simulateFailure: f.fail.checked } });
    state.placed.payment = r.payment.status;
  } catch (err) { state.placed.payError = friendlyError(err); }
  location.hash = '#/order/' + order.id;
}
function rememberOrder(o) {
  if (state.orders.some(x => x.id === o.id)) return;
  state.orders.unshift({ id: o.id, checkoutKey: o.checkoutKey, createdAt: o.createdAt, totalVnd: o.totalVnd });
  localStorage.setItem('orders', JSON.stringify(state.orders));
}

// ---------- Orders ----------
async function renderOrders() {
  $('#view').innerHTML = `
    <div class="crumb"><a href="#/">Trang chủ</a> › Đơn hàng của tôi</div>
    <div class="card"><h2>Đơn hàng của tôi</h2><div id="order-list"><p class="muted">Đang tải…</p></div></div>
    <div class="card"><h2>Tra cứu đơn hàng khác</h2>
      <p class="hint">Nhập mã đơn và mã tra cứu được cấp khi đặt hàng.</p>
      <form id="lookup-form" class="inline"><input name="id" placeholder="Mã đơn" required><input name="key" placeholder="Mã tra cứu" required><button class="primary" type="submit">Tra cứu</button></form>
      <p class="notice bad" id="lookup-error" hidden></p></div>`;
  $('#lookup-form').addEventListener('submit', async e => {
    e.preventDefault();
    const id = e.target.id.value.trim(), key = e.target.key.value.trim();
    try { const o = await api(`/api/orders/${id}`, { quiet: true, headers: { 'X-Checkout-Key': key } }); rememberOrder({ ...o, checkoutKey: key }); location.hash = '#/order/' + id; }
    catch (err) { const box = $('#lookup-error'); box.textContent = err.status === 404 || err.status === 403 || err.status === 400 ? 'Không tìm thấy đơn với mã này.' : friendlyError(err); box.hidden = false; }
  });
  if (!state.orders.length) {
    $('#order-list').innerHTML = '<div class="empty"><div class="icon">📦</div><p class="muted">Bạn chưa có đơn hàng nào trên trình duyệt này.</p><a class="btn-red" href="#/all">Mua sắm ngay</a></div>';
    return;
  }
  const details = await Promise.all(state.orders.slice(0, 20).map(o =>
    api(`/api/orders/${o.id}`, { quiet: true, headers: { 'X-Checkout-Key': o.checkoutKey } }).catch(() => null)));
  $('#order-list').innerHTML = state.orders.slice(0, 20).map((o, i) => {
    const d = details[i];
    const items = d ? d.items.map(x => x.name) : [];
    return `<a class="order-row" href="#/order/${esc(o.id)}">
      <span><b>Đơn #${esc(shortId(o.id))}</b><br><span class="muted">${new Date(o.createdAt).toLocaleString('vi-VN')}</span></span>
      <span class="order-items">${esc(items[0] || '')}${items.length > 1 ? ` <span class="muted">và ${items.length - 1} sách khác</span>` : ''}</span>
      <span class="order-right"><b>${vnd(o.totalVnd)}</b>${d ? pill(d.status, ORDER_LABEL) : '<span class="muted">Không tải được</span>'}</span>
    </a>`;
  }).join('');
}

async function renderOrder(id) {
  const saved = state.orders.find(o => o.id === id);
  const crumb = `<div class="crumb"><a href="#/">Trang chủ</a> › <a href="#/orders">Đơn hàng của tôi</a> › Đơn #${esc(shortId(id || ''))}</div>`;
  if (!saved) { $('#view').innerHTML = crumb + '<div class="card empty"><p>Không tìm thấy đơn này trên trình duyệt. Hãy tra cứu bằng mã đơn và mã tra cứu.</p><a class="btn-red" href="#/orders">Tra cứu đơn hàng</a></div>'; return; }
  const key = saved.checkoutKey;
  const placed = state.placed?.id === id ? state.placed : null;
  state.placed = null;
  const order = await api(`/api/orders/${id}`, { quiet: true, headers: { 'X-Checkout-Key': key } });
  const [payment, shipment, notes] = await Promise.all([
    api(`/ops/payments/${id}`, { quiet: true }).catch(() => null),
    api(`/ops/shipments/${id}`, { quiet: true }).catch(() => null),
    api(`/ops/notifications/${id}`, { quiet: true }).catch(() => []),
  ]);
  const [who = '', where = '', note = ''] = order.shippingAddress.split('\n');
  const cancelled = order.status === 'CANCELLED';
  const declined = payment?.status === 'DECLINED';
  const stage = shipment?.status === 'SHIPPED' ? 4 : shipment ? 3 : order.status === 'PAID' ? 2 : 1;
  const canPay = order.status === 'CONFIRMED' && !declined;
  const canCancel = ['CONFIRMED', 'PAID'].includes(order.status) && (!shipment || shipment.status === 'CREATED');
  let banner = '';
  if (placed && !placed.payError && placed.payment === 'AUTHORIZED') {
    banner = `<div class="banner ok"><span class="tick">✓</span><div><h2>Đặt hàng thành công!</h2>
      Cảm ơn bạn đã mua sách. Đơn <b>#${esc(shortId(id))}</b> đang được chuẩn bị, thông báo sẽ gửi tới ${esc(order.customerEmail)}.</div></div>`;
  } else if (placed) {
    banner = `<div class="banner warn"><span class="tick">!</span><div><h2>Đã tạo đơn, nhưng chưa thanh toán được</h2>
      ${esc(placed.payError || (declined ? 'Giao dịch bị từ chối. Sách vẫn được giữ cho bạn; hãy hủy đơn này và đặt lại với phương thức khác.' : 'Vui lòng thanh toán lại bên dưới.'))}</div></div>`;
  }
  $('#view').innerHTML = crumb + banner + `
    <div class="order-page">
      <div>
        <div class="card">
          <div class="order-head"><div><h2 style="margin:0">Đơn hàng #${esc(shortId(id))}</h2>
            <span class="muted">Đặt lúc ${new Date(order.createdAt).toLocaleString('vi-VN')}</span></div>${pill(order.status, ORDER_LABEL)}</div>
          ${cancelled ? `<p class="notice bad" style="margin-top:14px">Đơn đã được hủy. Sách đã trả lại kho${payment?.status === 'REFUNDED' ? ', tiền đã được hoàn về ' + esc(methodLabel(payment.method)) : ''}.</p>` : `
          <div class="tracker">${['Đặt hàng', 'Đã thanh toán', 'Chuẩn bị hàng', 'Đang giao'].map((s, i) =>
            `<div data-n="${i + 1}" class="${i < stage ? 'done' : ''}">${s}</div>`).join('')}</div>
          ${shipment?.trackingCode ? `<p class="muted" style="text-align:center">Mã vận đơn: <b>${esc(shipment.trackingCode)}</b></p>` : ''}`}
          ${canPay ? `<form id="pay-form" class="pay-again"><h3>Thanh toán đơn hàng</h3>
            <div class="pay-list">${PAY_METHODS.map(([v, label, ico], i) => `<label class="pay-opt"><input type="radio" name="method" value="${v}" ${i ? '' : 'checked'}><span>${label}</span><span class="ico">${ico}</span></label>`).join('')}</div>
            <button class="primary big" type="submit" style="margin-top:12px">Thanh toán ${vnd(order.totalVnd)}</button></form>` : ''}
          ${declined && !cancelled && !placed ? '<p class="notice warn">Giao dịch bị từ chối. Bạn có thể hủy đơn để trả sách về kho rồi đặt lại.</p>' : ''}
          <div class="row" style="margin-top:14px">
            ${canCancel ? '<button class="danger" id="cancel-order">Hủy đơn hàng</button>' : ''}
            <a class="btn-outline" href="#/all">Tiếp tục mua sắm</a>
          </div>
        </div>
        <div class="card"><h2>Sản phẩm</h2>
          <div class="lines">${order.items.map(i => {
            const p = state.products.find(x => x.id === i.productId);
            return `<div class="line compact"><a class="line-img" href="#/p/${esc(i.productId)}"><img src="${esc(p ? cover(p) : NO_COVER)}" alt=""><i>${i.quantity}</i></a>
              <a class="line-name" href="#/p/${esc(i.productId)}">${esc(i.name)}<br><span class="muted">${vnd(i.unitPriceVnd)} × ${i.quantity}</span></a><span>${vnd(i.unitPriceVnd * i.quantity)}</span></div>`;
          }).join('')}</div>
          <div class="sum-row" style="margin-top:10px"><span>Phí vận chuyển</span><span class="ok">Miễn phí</span></div>
          <div class="sum-row grand"><span>Tổng cộng</span><b>${vnd(order.totalVnd)}</b></div>
        </div>
      </div>
      <aside>
        <div class="card">
          <h2>Thông tin nhận hàng</h2>
          <div class="kv"><span>Người nhận</span>${esc(who)}</div>
          <div class="kv"><span>Địa chỉ</span>${esc(where)}</div>
          ${note ? `<div class="kv"><span>Ghi chú</span>${esc(note.replace(/^Ghi chú: /, ''))}</div>` : ''}
          <div class="kv"><span>Email</span>${esc(order.customerEmail)}</div>
          <div class="kv"><span>Thanh toán</span>${payment ? `${esc(methodLabel(payment.method))} · ${pill(payment.status, PAY_LABEL)}` : 'Chưa thanh toán'}</div>
          <div class="kv"><span>Giao hàng</span>${shipment ? pill(shipment.status, SHIP_LABEL) : 'Chưa tạo vận đơn'}</div>
        </div>
        <details class="card tech"><summary><b>Theo dõi hệ thống</b> <span class="muted">(demo microservices)</span></summary>
          <div class="steps">
            <div class="step"><b>Order</b>${statusTag(order.status)}</div>
            <div class="step"><b>Payment</b>${payment ? statusTag(payment.status) : '<span class="muted">chưa có</span>'}</div>
            <div class="step"><b>Shipping</b>${shipment ? statusTag(shipment.status) : '<span class="muted">chưa có</span>'}</div>
          </div>
          <h3>Thông báo qua RabbitMQ</h3>
          <ul class="timeline">${(notes || []).map(n => `<li><b>${esc(n.eventType)}</b> · <span class="muted">${new Date(n.createdAt).toLocaleString('vi-VN')}</span><br>${esc(n.message)}</li>`).join('') || '<li class="muted">Chưa có</li>'}</ul>
          <div class="kv" style="margin-top:12px"><span>Mã đơn</span><code>${esc(id)}</code></div>
          <div class="kv"><span>Mã tra cứu (X-Checkout-Key)</span><code>${esc(key)}</code></div>
          <button id="reload-order">Làm mới</button>
        </details>
      </aside>
    </div>`;
  $('#reload-order').onclick = () => renderOrder(id);
  $('#pay-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('button[type=submit]', e.target);
    btn.disabled = true; btn.innerHTML = '<span class="spin"></span>Đang thanh toán…';
    state.placed = { id };
    try { state.placed.payment = (await api(`/api/orders/${id}/pay`, { method: 'POST', quiet: true, headers: { 'X-Checkout-Key': key }, body: { method: e.target.method.value, simulateFailure: false } })).payment.status; }
    catch (err) { state.placed.payError = friendlyError(err); }
    renderOrder(id);
  });
  $('#cancel-order')?.addEventListener('click', () => openModal(`<div class="modal-box confirm" role="dialog">
      <h2>Hủy đơn #${esc(shortId(id))}?</h2>
      <p>Sách sẽ được trả lại kho${order.status === 'PAID' ? ', vận đơn bị hủy và tiền được hoàn về phương thức đã thanh toán' : ''}. Thao tác này không hoàn tác được.</p>
      <div class="row" style="justify-content:flex-end"><button data-close>Giữ đơn</button><button class="primary" id="confirm-cancel">Hủy đơn</button></div></div>`, m => {
    $('#confirm-cancel', m).onclick = async () => {
      const b = $('#confirm-cancel', m); b.disabled = true; b.innerHTML = '<span class="spin"></span>Đang hủy…';
      try { await api(`/api/orders/${id}/cancel`, { method: 'POST', quiet: true, headers: { 'X-Checkout-Key': key } }); closeModal(); toast('Đã hủy đơn hàng'); renderOrder(id); }
      catch (err) { closeModal(); toast(friendlyError(err), true); }
    };
  }));
}


// ---------- Home ----------
const SLIDES = [
  { sku: 'BOOK-KID', title: 'Tủ sách thiếu nhi', text: 'Những câu chuyện kinh điển nuôi dưỡng trí tưởng tượng của các bạn nhỏ.', bg: 'linear-gradient(120deg,#c8102e,#f06543)', cat: 'Thiếu nhi' },
  { sku: 'BOOK-IT', title: 'Lập trình & công nghệ', text: 'Từ mã sạch đến kiến trúc microservices, sách cho người làm phần mềm.', bg: 'linear-gradient(120deg,#14324a,#2457a6)', cat: 'Công nghệ thông tin' },
  { sku: 'BOOK-SKL', title: 'Kỹ năng sống', text: 'Xây thói quen tốt, giao tiếp khéo và sống có mục đích.', bg: 'linear-gradient(120deg,#7a3b0c,#d98a1a)', cat: 'Kỹ năng sống' },
];
function renderHome() {
  const byCat = id => state.products.filter(p => p.categoryId === id);
  const catId = name => state.categories.find(c => c.name === name)?.id;
  // One book from each category, newest first, so the featured shelf mixes topics.
  const newest = state.categories.map(c => byCat(c.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]).filter(Boolean).slice(0, 6);
  $('#view').innerHTML = `
    <div class="hero">
      ${SLIDES.map((s, i) => `<div class="slide ${i ? '' : 'on'}" style="background:${s.bg}" data-go="${esc(catId(s.cat) || '')}">
        <div><h2>${esc(s.title)}</h2><p>${esc(s.text)}</p><span class="btn">Khám phá ngay</span></div>
        <div class="covers">${state.products.filter(p => p.sku.startsWith(s.sku)).slice(0, 3).map(p => `<img src="${esc(cover(p))}" alt="">`).join('')}</div>
      </div>`).join('')}
      <div class="dots">${SLIDES.map((_, i) => `<button data-dot="${i}" class="${i ? '' : 'on'}"></button>`).join('')}</div>
    </div>
    <section class="shelf"><div class="shelf-head"><h3>Sách nổi bật</h3><a href="#/all">Xem thêm »</a></div>
      <div class="books">${newest.map(bookCard).join('')}</div></section>
    ${state.categories.filter(c => byCat(c.id).length).map(c => `
      <section class="shelf"><div class="shelf-head"><h3>${esc(c.name)}</h3><a href="#/c/${esc(c.id)}">Xem thêm »</a></div>
        <div class="books">${byCat(c.id).slice(0, 6).map(bookCard).join('')}</div></section>`).join('')}`;
  bindCards();
  let cur = 0;
  const show = i => { cur = i; $$('.slide').forEach((s, k) => s.classList.toggle('on', k === i)); $$('.dots button').forEach((d, k) => d.classList.toggle('on', k === i)); };
  $$('.dots button').forEach(d => d.onclick = e => { e.stopPropagation(); show(+d.dataset.dot); });
  $$('.slide').forEach(s => s.onclick = () => { if (s.dataset.go) location.hash = '#/c/' + s.dataset.go; });
  state.heroTimer = setInterval(() => show((cur + 1) % SLIDES.length), 5000);
}

// ---------- Listing ----------
async function renderListing({ categoryId = '', query = '' } = {}, page = 0) {
  const q = new URLSearchParams({ page, size: 18 });
  if (query) q.set('query', query);
  if (categoryId) q.set('categoryId', categoryId);
  const res = await api('/api/products?' + q);
  const title = query ? `Kết quả tìm kiếm “${query}”` : categoryId ? categoryName(categoryId) : 'Tất cả sản phẩm';
  $('#search').value = query;
  $('#view').innerHTML = `
    <div class="crumb"><a href="#/">Trang chủ</a> › ${esc(title)}</div>
    <div class="listing">
      <aside class="side"><h4>Danh mục sản phẩm</h4>
        <a href="#/all" class="${!categoryId && !query ? 'active' : ''}">Tất cả sản phẩm</a>
        ${state.categories.map(c => `<a href="#/c/${esc(c.id)}" class="${c.id === categoryId ? 'active' : ''}">${esc(c.name)}</a>`).join('')}
      </aside>
      <section class="shelf"><div class="shelf-head"><h3>${esc(title)}</h3><span class="muted">${res.total} sản phẩm</span></div>
        <div class="books">${res.items.map(bookCard).join('') || '<p class="muted">Không có sách phù hợp.</p>'}</div>
        <div class="pager">${Math.ceil(res.total / res.size) > 1 ? Array.from({ length: Math.ceil(res.total / res.size) }, (_, i) =>
          `<button data-page="${i}" class="${i === res.page ? 'primary' : ''}">${i + 1}</button>`).join('') : ''}</div>
      </section>
    </div>`;
  res.items.forEach(p => { if (!state.products.some(x => x.id === p.id)) state.products.push(p); });
  bindCards();
  $$('[data-page]').forEach(b => b.onclick = () => renderListing({ categoryId, query }, +b.dataset.page));
}

// ---------- Chat ----------
function renderChat() {
  $('#view').innerHTML = `
    <div class="crumb"><a href="#/">Trang chủ</a> › Trợ lý AI</div>
    <div class="card">
      <h2>Trợ lý AI (RAG)</h2>
      <p class="hint">Trả lời dựa trên FAQ và danh sách sách đã được index.
        Nếu báo chưa sẵn sàng, vào <a href="#/admin" style="color:var(--red)">Quản trị</a> → Kho tri thức AI và bấm Reindex.</p>
      <div id="chat-log" class="chat-log"></div>
      <form id="chat-form" class="inline">
        <input name="q" placeholder="Ví dụ: Chính sách đổi trả thế nào? Có sách nào về microservices?" required>
        <button class="primary" type="submit">Gửi</button>
      </form>
      <div class="suggest">
        <button data-q="Chính sách đổi trả như thế nào?">Chính sách đổi trả</button>
        <button data-q="Bao lâu thì nhận được hàng?">Thời gian giao hàng</button>
        <button data-q="Có sách nào về microservices không?">Sách microservices</button>
        <button data-q="Gợi ý sách thiếu nhi cho bé 8 tuổi">Sách thiếu nhi</button>
      </div>
    </div>`;
  $('#chat-form').addEventListener('submit', e => { e.preventDefault(); const q = e.target.q.value.trim(); e.target.reset(); if (q) ask(q); });
  $$('.suggest button').forEach(b => b.onclick = () => ask(b.dataset.q));
}
function addMsg(cls, html) {
  const el = document.createElement('div'); el.className = 'msg ' + cls; el.innerHTML = html;
  $('#chat-log').append(el); el.scrollIntoView({ block: 'end' }); return el;
}
async function ask(q) {
  addMsg('me', esc(q));
  const pending = addMsg('bot', '<span class="muted">Đang trả lời…</span>');
  try {
    const r = await api('/api/chat', { method: 'POST', body: { question: q }, quiet: true });
    const src = (r.sources || []).map(s => esc(s.title || s.sourceId)).join(' · ');
    pending.innerHTML = esc(r.answer) + (src ? `<div class="src">Nguồn: ${src}</div>` : '');
  } catch (e) {
    pending.innerHTML = `<span style="color:var(--bad)">${esc(e.message)}</span>`;
  }
}

// ---------- Admin ----------
function renderAdmin() {
  $('#view').innerHTML = `
    <div class="crumb"><a href="#/">Trang chủ</a> › Quản trị</div>
    <div class="card"><h2>Đăng nhập quản trị</h2>
      <div id="login-box" class="row"></div>
      <details style="margin-top:10px"><summary class="muted">Hoặc dùng khóa quản trị (cho script, không cần Keycloak)</summary>
        <form id="admin-key-form" class="inline" style="margin-top:8px">
          <input name="key" type="password" placeholder="ADMIN_API_KEY trong file .env" required>
          <button type="submit">Lưu</button><span id="admin-key-state" class="muted" style="white-space:nowrap"></span>
        </form></details></div>
    <div class="two-col">
      <div class="card"><h2>Danh mục</h2><ul id="admin-categories" class="list"></ul>
        <form id="category-form" class="inline"><input name="name" placeholder="Tên danh mục mới" required><button type="submit">Thêm</button></form></div>
      <div class="card"><h2 id="product-form-title">Thêm sản phẩm</h2>
        <form id="product-form" class="stack">
          <input type="hidden" name="id">
          <div class="row"><label>SKU<input name="sku" required maxlength="80"></label>
            <label>Danh mục<select name="categoryId" required></select></label></div>
          <label>Tên sách<input name="name" required maxlength="200"></label>
          <label>Mô tả<textarea name="description" rows="2"></textarea></label>
          <label>Ảnh bìa (URL)<input name="imageUrl" maxlength="500" placeholder="/covers/... hoặc https://..."></label>
          <div class="row"><label>Giá (VND)<input name="priceVnd" type="number" min="0" required></label>
            <label>Tồn kho<input name="availableStock" type="number" min="0" required></label></div>
          <label class="check"><input name="active" type="checkbox" checked> Đang bán</label>
          <div class="row"><button class="primary" type="submit">Lưu</button><button type="button" id="product-form-reset">Hủy sửa</button></div>
        </form></div>
    </div>
    <div class="card"><h2>Sản phẩm</h2><div class="table-wrap"><table class="table" id="admin-products"></table></div></div>
    <div class="card"><h2>Kho tri thức AI</h2>
      <div class="row"><button id="load-faq">Nạp FAQ mẫu</button><button id="reindex" class="primary">Reindex (FAQ + sản phẩm)</button><span id="index-state" class="muted"></span></div>
      <form id="faq-form" class="stack">
        <div class="row"><label>Mã tài liệu<input name="sourceId" required placeholder="vd: payment-policy"></label><label>Tiêu đề<input name="title" required></label></div>
        <label>Nội dung<textarea name="content" rows="3" required></textarea></label>
        <button type="submit">Lưu tài liệu</button>
      </form></div>`;
  bindAdmin();
  drawAdmin();
}
function updateAdminState() {
  $('#admin-key-state').textContent = state.adminKey ? 'Đã lưu khóa cho phiên này' : 'Chưa có khóa';
  const c = auth.token() ? auth.claims() : null;
  $('#login-box').innerHTML = c
    ? `<span>Đã đăng nhập: <b>${esc(c.preferred_username)}</b> ${auth.isAdmin() ? statusTag('admin') : '<span class="status s-DECLINED">không có quyền admin</span>'}</span>
       <button id="logout-btn">Đăng xuất</button>`
    : `<button class="primary" id="login-btn">Đăng nhập bằng Keycloak</button>
       <span class="muted">Tài khoản demo: <code>admin</code> / <code>admin123</code> · không có quyền: <code>customer</code> / <code>customer123</code></span>`;
  $('#login-btn')?.addEventListener('click', () => auth.login());
  $('#logout-btn')?.addEventListener('click', () => auth.logout());
}
async function drawAdmin() {
  updateAdminState();
  await loadCatalog();
  $('#product-form [name=categoryId]').innerHTML = state.categories.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  $('#admin-categories').innerHTML = state.categories.map(c => `
    <li><span>${esc(c.name)} <span class="muted">(${state.products.filter(p => p.categoryId === c.id).length})</span></span><span class="row">
      <button data-rename="${esc(c.id)}">Đổi tên</button><button class="danger" data-delcat="${esc(c.id)}">Xóa</button></span></li>`).join('');
  $$('[data-rename]').forEach(b => b.onclick = async () => {
    const name = prompt('Tên mới', categoryName(b.dataset.rename)); if (!name) return;
    await admin(`/api/admin/categories/${b.dataset.rename}`, { method: 'PUT', body: { name } }); toast('Đã đổi tên'); drawAdmin();
  });
  $$('[data-delcat]').forEach(b => b.onclick = async () => {
    await admin(`/api/admin/categories/${b.dataset.delcat}`, { method: 'DELETE' }); toast('Đã xóa danh mục'); drawAdmin();
  });
  $('#admin-products').innerHTML = `<tr><th></th><th class="hide-sm">SKU</th><th>Tên</th><th class="hide-sm">Danh mục</th><th class="num">Giá</th><th class="num">Tồn kho</th><th></th></tr>` +
    state.products.map(p => `<tr>
      <td><img src="${esc(cover(p))}" alt=""></td><td class="hide-sm">${esc(p.sku)}</td><td>${esc(p.name)}</td><td class="hide-sm">${esc(categoryName(p.categoryId))}</td>
      <td class="num">${vnd(p.priceVnd)}</td>
      <td class="num"><input type="number" min="0" value="${p.availableStock}" data-stock="${esc(p.id)}"></td>
      <td><div class="row"><button data-edit="${esc(p.id)}">Sửa</button><button class="danger" data-delprod="${esc(p.id)}">Ngừng bán</button></div></td></tr>`).join('');
  $$('[data-stock]').forEach(inp => inp.onchange = async () => {
    await admin(`/api/admin/products/${inp.dataset.stock}/stock`, { method: 'PATCH', body: { availableStock: +inp.value } }); toast('Đã cập nhật tồn kho');
  });
  $$('[data-edit]').forEach(b => b.onclick = () => fillProductForm(state.products.find(p => p.id === b.dataset.edit)));
  $$('[data-delprod]').forEach(b => b.onclick = async () => {
    await admin(`/api/admin/products/${b.dataset.delprod}`, { method: 'DELETE' }); toast('Đã ngừng bán sản phẩm'); drawAdmin();
  });
}
function fillProductForm(p) {
  const f = $('#product-form');
  f.id.value = p.id; f.sku.value = p.sku; f.sku.disabled = true; f.name.value = p.name; f.categoryId.value = p.categoryId;
  f.description.value = p.description || ''; f.imageUrl.value = p.imageUrl || ''; f.priceVnd.value = p.priceVnd;
  f.availableStock.value = p.availableStock; f.availableStock.disabled = true; f.active.checked = p.active;
  $('#product-form-title').textContent = 'Sửa sản phẩm ' + p.sku;
  f.scrollIntoView({ behavior: 'smooth' });
}
function resetProductForm() {
  const f = $('#product-form'); f.reset(); f.id.value = ''; f.sku.disabled = false; f.availableStock.disabled = false;
  $('#product-form-title').textContent = 'Thêm sản phẩm';
}
function bindAdmin() {
  $('#admin-key-form').addEventListener('submit', e => {
    e.preventDefault(); state.adminKey = e.target.key.value.trim(); sessionStorage.setItem('adminKey', state.adminKey);
    e.target.reset(); updateAdminState(); toast('Đã lưu khóa quản trị');
  });
  $('#category-form').addEventListener('submit', async e => {
    e.preventDefault(); await admin('/api/admin/categories', { method: 'POST', body: { name: e.target.name.value } });
    e.target.reset(); toast('Đã thêm danh mục'); drawAdmin();
  });
  $('#product-form-reset').onclick = resetProductForm;
  $('#product-form').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    const base = { categoryId: f.categoryId.value, name: f.name.value, description: f.description.value, imageUrl: f.imageUrl.value, priceVnd: +f.priceVnd.value };
    if (f.id.value) await admin(`/api/admin/products/${f.id.value}`, { method: 'PUT', body: { ...base, active: f.active.checked } });
    else await admin('/api/admin/products', { method: 'POST', body: { ...base, sku: f.sku.value, availableStock: +f.availableStock.value } });
    toast('Đã lưu sản phẩm'); resetProductForm(); drawAdmin();
  });
  $('#faq-form').addEventListener('submit', async e => {
    e.preventDefault(); const f = e.target;
    await admin('/api/admin/knowledge/documents', { method: 'POST', body: { sourceId: f.sourceId.value, title: f.title.value, content: f.content.value } });
    f.reset(); toast('Đã lưu tài liệu, bấm Reindex để AI dùng được');
  });
  $('#load-faq').onclick = async () => {
    const docs = await api('/faq-sample.json');
    for (const d of docs) await admin('/api/admin/knowledge/documents', { method: 'POST', body: d });
    toast(`Đã nạp ${docs.length} tài liệu FAQ mẫu`);
  };
  $('#reindex').onclick = async () => {
    $('#index-state').textContent = 'Đang index…';
    try {
      const r = await admin('/api/admin/knowledge/reindex', { method: 'POST' });
      $('#index-state').innerHTML = `${statusTag(r.status)} ${r.documentCount} tài liệu · ${r.chunkCount} đoạn`;
    } catch (e) { $('#index-state').textContent = e.message; }
  };
}

// ---------- System ----------
function renderSystem() {
  $('#view').innerHTML = `
    <div class="crumb"><a href="#/">Trang chủ</a> › Tình trạng hệ thống</div>
    <div class="card"><h2>Tình trạng các service</h2><div id="health" class="health"></div><button id="health-refresh">Kiểm tra lại</button></div>
    <div class="card"><h2>Công cụ giám sát</h2>
      <p class="hint">Chỉ mở được trên máy chạy Docker. Grafana và Prometheus cần <code>docker compose --profile observability up -d</code>.</p>
      <div class="row">
        <a class="tool" target="_blank" href="${toolUrl(16686)}">Jaeger · tracing</a>
        <a class="tool" target="_blank" href="${toolUrl(3001)}/d/bookstore-overview">Grafana · dashboard</a>
        <a class="tool" target="_blank" href="${toolUrl(9090)}">Prometheus</a>
        <a class="tool" target="_blank" href="${toolUrl(15672)}">RabbitMQ</a>
        <a class="tool" target="_blank" href="/auth/admin/">Keycloak</a>
      </div></div>
    <div class="card"><h2>Kiến trúc</h2><pre class="arch">
Trình duyệt ──► web (nginx :3000) ── /auth ──► Keycloak (JWT cho quản trị)
                 └─ /api ──► api-gateway (rate limit · circuit breaker)
                              ├─► catalog-service  (catalog_db)
                              ├─► order-service    (order_db)
                              │     ├─► catalog  C1 báo giá · C2 giữ kho · C4 hoàn kho
                              │     ├─► payment-service   (payment_db)
                              │     ├─► shipping-service  (shipping_db)
                              │     └─ outbox ─► RabbitMQ ─► notification-service (notification_db)
                              └─► ai-rag-service   (knowledge_db + pgvector) ─► catalog C5
Mọi service ─► Jaeger (trace) · Prometheus (metrics) ─► Grafana</pre></div>`;
  $('#health-refresh').onclick = loadHealth;
  loadHealth();
}
const toolUrl = port => `${location.protocol}//${location.hostname}:${port}`;
async function loadHealth() {
  const svcs = [['gateway', 'API Gateway', 8080], ['catalog', 'Catalog', 8081], ['order', 'Order', 8082], ['ai-rag', 'AI RAG', 8083],
    ['payment', 'Payment', 8084], ['shipping', 'Shipping', 8085], ['notification', 'Notification', 8086]];
  $('#health').innerHTML = svcs.map(([k, n, p]) => `<div class="card" id="h-${k}"><b>${n}</b> <span class="muted">:${p}</span><div>…</div></div>`).join('');
  await Promise.all(svcs.map(async ([k]) => {
    let s = 'DOWN', checks = [];
    try { const r = await api(`/health/${k}`, { quiet: true }); s = r.status; checks = r.checks || []; }
    catch (e) { if (e.data?.status) { s = e.data.status; checks = e.data.checks || []; } }
    $(`#h-${k} div`).innerHTML = statusTag(s) + (checks.length ? `<div class="muted" style="margin-top:6px">${checks.map(c => `${esc(c.name)}: ${esc(c.status)}`).join('<br>')}</div>` : '');
  }));
}

// ---------- Start ----------
saveCart();
(location.pathname === '/oidc-callback' ? auth.callback() : Promise.resolve()).then(loadCatalog).then(route).catch(e => { $('#view').innerHTML = `<div class="card">Không kết nối được Catalog: ${esc(e.message)}</div>`; });
