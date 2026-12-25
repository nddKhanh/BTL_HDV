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
  cart: renderCart, orders: renderOrders, chat: renderChat, admin: renderAdmin, system: renderSystem,
};
async function route() {
  const [, name = '', arg] = location.hash.replace(/^#\/?/, '#/').split('/');
  clearInterval(state.heroTimer);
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
    <div class="cover" data-detail="${esc(p.id)}"><img loading="lazy" src="${esc(cover(p))}" alt="${esc(p.name)}"></div>
    <div class="title" data-detail="${esc(p.id)}">${esc(p.name)}</div>
    <div class="author">${esc(authorOf(p) || categoryName(p.categoryId))}</div>
    <div class="price">${vnd(p.priceVnd)}</div>
    <button class="add" data-add="${esc(p.id)}" ${out ? 'disabled' : ''}>${out ? 'Hết hàng' : 'Thêm vào giỏ'}</button>
  </div>`;
}
function bindCards(root = document) {
  $$('[data-add]', root).forEach(b => b.onclick = () => addToCart(state.products.find(p => p.id === b.dataset.add)));
  $$('[data-detail]', root).forEach(b => b.onclick = () => showDetail(b.dataset.detail));
}

function showDetail(id) {
  const p = state.products.find(x => x.id === id);
  const out = p.availableStock <= 0;
  const m = $('#modal');
  m.innerHTML = `<div class="modal-box">
    <button class="modal-close" aria-label="Đóng">✕</button>
    <img src="${esc(cover(p))}" alt="${esc(p.name)}">
    <div>
      <h2>${esc(p.name)}</h2>
      <div class="meta">
        ${authorOf(p) ? `<span>Tác giả</span><b>${esc(authorOf(p))}</b>` : ''}
        <span>Danh mục</span><b><a href="#/c/${esc(p.categoryId)}">${esc(categoryName(p.categoryId))}</a></b>
        <span>Mã sách</span><b>${esc(p.sku)}</b>
        <span>Tình trạng</span><b>${out ? 'Hết hàng' : `Còn ${p.availableStock} cuốn`}</b>
      </div>
      <div class="price">${vnd(p.priceVnd)}</div>
      <p>${esc(blurbOf(p))}</p>
      <div class="row">
        <input type="number" id="detail-qty" min="1" max="99" value="1" style="width:80px" ${out ? 'disabled' : ''}>
        <button class="primary" id="detail-add" ${out ? 'disabled' : ''}>${out ? 'Hết hàng' : 'Thêm vào giỏ'}</button>
      </div>
    </div></div>`;
  m.hidden = false;
  const close = () => { m.hidden = true; };
  m.onclick = e => { if (e.target === m || e.target.closest('.modal-close') || e.target.closest('a')) close(); };
  $('#detail-add').onclick = () => { addToCart(p, Math.max(1, +$('#detail-qty').value || 1)); close(); };
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('#modal').hidden = true; });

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

// ---------- Cart ----------
function saveCart() {
  localStorage.setItem('cart', JSON.stringify(state.cart));
  $('#cart-count').textContent = state.cart.reduce((s, i) => s + i.quantity, 0);
}
function addToCart(p, qty = 1) {
  const line = state.cart.find(i => i.productId === p.id);
  if (line) line.quantity = Math.min(99, line.quantity + qty);
  else state.cart.push({ productId: p.id, name: p.name, priceVnd: p.priceVnd, imageUrl: p.imageUrl, quantity: qty });
  saveCart();
  toast(`Đã thêm “${p.name}” vào giỏ`);
}
function renderCart() {
  $('#view').innerHTML = `
    <div class="crumb"><a href="#/">Trang chủ</a> › Giỏ hàng</div>
    <div class="two-col">
      <div class="card"><h2>Giỏ hàng của bạn</h2><div class="table-wrap"><table class="table" id="cart-table"></table></div>
        <p class="total">Tạm tính: <strong id="cart-total">0 ₫</strong></p></div>
      <form class="card" id="checkout-form">
        <h2>Thông tin đặt hàng</h2>
        <label>Email<input name="email" type="email" required value="khach@example.vn"></label>
        <label>Địa chỉ giao hàng<textarea name="address" required rows="3">1 Cầu Giấy, Hà Nội</textarea></label>
        <button class="primary" type="submit">Đặt hàng</button>
        <p class="hint">Không cần tài khoản. Order Service lấy báo giá và giữ kho ở Catalog, rồi chuyển đơn sang <code>CONFIRMED</code>.</p>
      </form>
    </div>`;
  drawCart();
  $('#checkout-form').addEventListener('submit', checkout);
}
function drawCart() {
  const rows = state.cart.map((i, idx) => `
    <tr><td><img src="${esc(i.imageUrl || NO_COVER)}" alt=""></td><td>${esc(i.name)}</td>
      <td class="num hide-sm">${vnd(i.priceVnd)}</td>
      <td class="num"><input type="number" min="1" max="99" value="${i.quantity}" data-qty="${idx}"></td>
      <td class="num">${vnd(i.priceVnd * i.quantity)}</td>
      <td><button class="danger" data-del="${idx}">✕</button></td></tr>`).join('');
  $('#cart-table').innerHTML = state.cart.length
    ? `<tr><th></th><th>Sách</th><th class="num hide-sm">Đơn giá</th><th class="num">SL</th><th class="num">Thành tiền</th><th></th></tr>${rows}`
    : '<tr><td class="muted">Giỏ hàng trống. <a href="#/" style="color:var(--red)">Tiếp tục mua sắm</a>.</td></tr>';
  $('#cart-total').textContent = vnd(state.cart.reduce((s, i) => s + i.priceVnd * i.quantity, 0));
  $$('[data-qty]').forEach(inp => inp.onchange = () => {
    state.cart[+inp.dataset.qty].quantity = Math.max(1, Math.min(99, +inp.value || 1)); saveCart(); drawCart();
  });
  $$('[data-del]').forEach(b => b.onclick = () => { state.cart.splice(+b.dataset.del, 1); saveCart(); drawCart(); });
}
async function checkout(e) {
  e.preventDefault();
  if (!state.cart.length) return toast('Giỏ hàng trống', true);
  const f = e.target;
  const order = await api('/api/orders', { method: 'POST', body: {
    customerEmail: f.email.value, shippingAddress: f.address.value,
    items: state.cart.map(i => ({ productId: i.productId, quantity: i.quantity })),
  } });
  state.orders.unshift({ id: order.id, checkoutKey: order.checkoutKey, createdAt: order.createdAt, totalVnd: order.totalVnd });
  localStorage.setItem('orders', JSON.stringify(state.orders));
  state.cart = []; saveCart();
  toast('Đặt hàng thành công, đơn đang chờ thanh toán');
  state.openAfter = order;
  location.hash = '#/orders';
}

// ---------- Orders ----------
function renderOrders() {
  $('#view').innerHTML = `
    <div class="crumb"><a href="#/">Trang chủ</a> › Đơn hàng</div>
    <div class="two-col">
      <div class="card">
        <h2>Đơn đã đặt trên trình duyệt này</h2>
        <ul id="order-list" class="list"></ul>
        <details><summary>Tra cứu đơn khác</summary>
          <form id="lookup-form" class="inline" style="margin-top:8px">
            <input name="id" placeholder="Mã đơn" required><input name="key" placeholder="Checkout key" required>
            <button type="submit">Xem</button></form></details>
      </div>
      <div class="card" id="order-detail"><p class="muted">Chọn một đơn để xem chi tiết.</p></div>
    </div>`;
  $('#order-list').innerHTML = state.orders.map(o => `
    <li data-open="${esc(o.id)}"><span><b>#${esc(o.id.slice(0, 8))}</b>
      <span class="muted">${new Date(o.createdAt).toLocaleString('vi-VN')}</span></span>
      <span>${vnd(o.totalVnd)}</span></li>`).join('') || '<li class="muted">Chưa có đơn nào.</li>';
  $$('[data-open]').forEach(li => li.onclick = () => {
    const o = state.orders.find(x => x.id === li.dataset.open); openOrder(o.id, o.checkoutKey);
  });
  $('#lookup-form').addEventListener('submit', e => { e.preventDefault(); openOrder(e.target.id.value.trim(), e.target.key.value.trim()); });
  if (state.openAfter) { openOrder(state.openAfter.id, state.openAfter.checkoutKey); state.openAfter = null; }
}

async function openOrder(id, key) {
  const box = $('#order-detail');
  const order = await api(`/api/orders/${id}`, { headers: { 'X-Checkout-Key': key } });
  const [payment, shipment, notes] = await Promise.all([
    api(`/ops/payments/${id}`, { quiet: true }).catch(() => null),
    api(`/ops/shipments/${id}`, { quiet: true }).catch(() => null),
    api(`/ops/notifications/${id}`, { quiet: true }).catch(() => []),
  ]);
  const canPay = order.status === 'CONFIRMED' && payment?.status !== 'DECLINED';
  const canCancel = ['CONFIRMED', 'PAID'].includes(order.status) && (!shipment || shipment.status === 'CREATED');
  box.innerHTML = `
    <div class="row" style="justify-content:space-between"><h2>Đơn #${esc(order.id.slice(0, 8))}</h2>${statusTag(order.status)}</div>
    <p class="muted">${esc(order.customerEmail)} · ${esc(order.shippingAddress)}</p>
    <table class="table">
      ${order.items.map(i => `<tr><td>${esc(i.name)}</td><td class="num">× ${i.quantity}</td><td class="num">${vnd(i.unitPriceVnd * i.quantity)}</td></tr>`).join('')}
      <tr><td><b>Tổng</b></td><td></td><td class="num"><b>${vnd(order.totalVnd)}</b></td></tr>
    </table>
    <div class="steps">
      <div class="step"><b>Order</b>${statusTag(order.status)}</div>
      <div class="step"><b>Payment</b>${payment ? statusTag(payment.status) + ` <span class="muted">${esc(payment.method)}</span>` : '<span class="muted">chưa có</span>'}</div>
      <div class="step"><b>Shipping</b>${shipment ? statusTag(shipment.status) + (shipment.trackingCode ? `<div class="muted">${esc(shipment.trackingCode)}</div>` : '') : '<span class="muted">chưa có</span>'}</div>
    </div>
    ${canPay ? `
      <form id="pay-form" class="inline">
        <select name="method"><option value="CARD">Thẻ</option><option value="BANK_TRANSFER">Chuyển khoản</option><option value="EWALLET">Ví điện tử</option></select>
        <label class="check" style="margin:0;white-space:nowrap"><input type="checkbox" name="fail"> Giả lập thất bại</label>
        <button class="primary" type="submit">Thanh toán</button>
      </form>` : ''}
    ${payment?.status === 'DECLINED' && order.status === 'CONFIRMED' ? '<p class="hint">Thanh toán bị từ chối. Payment idempotent theo đơn nên không trả lại được, chỉ có thể hủy đơn.</p>' : ''}
    <div class="row" style="margin-top:10px">
      ${canCancel ? '<button class="danger" id="cancel-order">Hủy đơn</button>' : ''}
      <button id="reload-order">Làm mới</button>
    </div>
    <h2 style="margin-top:16px">Thông báo (Notification Service)</h2>
    <ul class="timeline">${(notes || []).map(n => `<li><b>${esc(n.eventType)}</b> · <span class="muted">${new Date(n.createdAt).toLocaleString('vi-VN')}</span><br>${esc(n.message)}</li>`).join('') || '<li class="muted">Chưa có</li>'}</ul>
    <details style="margin-top:12px"><summary class="muted">Checkout key</summary><code>${esc(key)}</code></details>`;
  $('#reload-order').onclick = () => openOrder(id, key);
  $('#pay-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const r = await api(`/api/orders/${id}/pay`, { method: 'POST', headers: { 'X-Checkout-Key': key },
      body: { method: e.target.method.value, simulateFailure: e.target.fail.checked } });
    toast(r.payment.status === 'AUTHORIZED' ? 'Thanh toán thành công, đã tạo vận đơn' : 'Thanh toán bị từ chối', r.payment.status !== 'AUTHORIZED');
    openOrder(id, key);
  });
  $('#cancel-order')?.addEventListener('click', async () => {
    await api(`/api/orders/${id}/cancel`, { method: 'POST', headers: { 'X-Checkout-Key': key } });
    toast('Đã hủy đơn, kho đã được hoàn' + (order.status === 'PAID' ? ' và tiền đã hoàn' : ''));
    openOrder(id, key);
  });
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
