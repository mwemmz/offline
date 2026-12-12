// The store side of the app: shop directory, ordering ahead, the shop's order queue and the end-of-day close.
// app.js hands in the pieces it shares (api, session, storage, the QR code screen).
import { CATEGORIES } from './catalog.js';

export function initMarket(h) {
  const { $, api, toast, kwacha, guard, store, key } = h;
  let directory = [];
  let orders = { mine: [], incoming: [] };
  let viewing = null;       // { shop, products } while the shop sheet is open
  let cart = {};            // product id -> quantity, for the shop being viewed
  let category = 'All';
  let sort = 'az';

  const itemsText = (items) => items.map((i) => `${i.qty} × ${i.name}`).join(', ');
  const OPEN = ['placed', 'preparing', 'ready'];
  const STEPS = ['placed', 'preparing', 'ready', 'collected'];
  const LABEL = { placed: 'Sent to the shop', preparing: 'Being prepared', ready: 'Ready to collect', collected: 'Collected', cancelled: 'Cancelled' };
  const make = (tag, props = {}, ...kids) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...kids);
    return node;
  };
  const needOnline = () => { if (!navigator.onLine) throw new Error('This needs a connection'); };
  // A rounded tile with the shop's icon, tinted with its own colour.
  const tile = (icon, hue, big = false) => {
    const t = make('span', { className: big ? 'tile big' : 'tile', textContent: icon });
    t.style.setProperty('--h', hue);
    return t;
  };
  const restart = (el, cls) => { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); };

  async function loadCached() {
    orders = (await store.get(key('orders'))) || { mine: [], incoming: [] };
  }

  // Fetch shops and orders when online; otherwise keep showing the last copy.
  async function refresh() {
    if (!navigator.onLine || !h.session()) return;
    try {
      const [shops, fresh] = await Promise.all([api('shops'), api('orders')]);
      directory = shops.shops;
      orders = fresh;
      await store.set(key('orders'), fresh);
    } catch (e) {
      if (!e.offline && e.status !== 401) console.error(e);
    }
    render();
  }

  function render() {
    renderShops();
    renderMyOrders();
    renderQueue();
  }

  // ---- Customer: directory with categories, sorting and search
  const figures = (s) => [s.rating != null && `★ ${s.rating.toFixed(1)}`, s.orders > 0 && `${s.orders} ${s.orders === 1 ? 'order' : 'orders'}`, s.prepMin != null && `~${s.prepMin} min`]
    .filter(Boolean).join(' · ');

  function renderShops() {
    const present = ['All', ...(directory.some((s) => s.fav) ? ['★ Favourites'] : []), ...CATEGORIES.filter((c) => directory.some((s) => s.category === c))];
    if (!present.includes(category)) category = 'All';
    $('shop-cats').replaceChildren(...present.map((c) => make('button', {
      type: 'button', textContent: c, className: c === category ? 'on' : '',
      onclick: () => { category = c; renderShops(); },
    })));
    const q = $('shop-search').value.trim().toLowerCase();
    let shown = directory.filter((s) =>
      (category === 'All' || (category === '★ Favourites' ? s.fav : s.category === category))
      && (!q || `${s.name} ${s.area} ${s.category} ${s.tagline}`.toLowerCase().includes(q)));
    const by = { rating: (s) => -(s.rating ?? 0), fast: (s) => s.prepMin ?? 999, busy: (s) => -s.orders };
    shown = shown.slice().sort((a, b) => (b.isOpen - a.isOpen) || (by[sort] ? by[sort](a) - by[sort](b) : 0));
    $('shops-empty').hidden = shown.length > 0;
    $('shops').replaceChildren(...shown.map((s) => {
      const li = make('li', { tabIndex: 0, className: 'shopcard' });
      li.setAttribute('role', 'button');
      li.append(
        tile(s.icon, s.hue),
        make('span', { className: 'grow' }, `${s.fav ? '★ ' : ''}${s.name}`,
          make('small', { textContent: s.tagline || s.area }),
          make('small', { className: 'figline', textContent: figures(s) || `${s.items} ${s.items === 1 ? 'item' : 'items'}` })),
        make('span', { className: `pill ${s.isOpen ? 'on' : 'off'}`, textContent: s.isOpen ? 'Open' : 'Closed' }),
      );
      li.onclick = guard(() => openShop(s.id));
      li.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); li.click(); } };
      return li;
    }));
  }
  $('shop-search').oninput = renderShops;
  $('shop-sort').onclick = (event) => {
    const b = event.target.closest('[data-sort]');
    if (!b) return;
    sort = b.dataset.sort;
    document.querySelectorAll('#shop-sort button').forEach((x) => x.classList.toggle('on', x === b));
    renderShops();
  };
  $('surprise').onclick = guard(() => {
    const pool = directory.filter((s) => s.isOpen && s.items > 0);
    if (!pool.length) throw new Error('No open shops to pick from yet');
    const s = pool[Math.floor(Math.random() * pool.length)];
    toast(`Today: ${s.icon} ${s.name}`);
    return openShop(s.id);
  });

  // ---- Customer: one shop's page and basket
  async function openShop(id, prefill = []) {
    needOnline();
    viewing = await api(`shop/view?id=${id}`);
    cart = {};
    for (const i of prefill) if (viewing.products.some((p) => p.id === i.id && !p.soldOut)) cart[i.id] = i.qty;
    $('sv-note').value = '';
    renderShopView();
    if (!$('shop-view').open) $('shop-view').showModal();
  }

  function renderShopView(bump) {
    const { shop, products } = viewing;
    $('sv-hero').style.setProperty('--h', shop.hue);
    $('sv-tile').replaceWith(Object.assign(tile(shop.icon, shop.hue, true), { id: 'sv-tile' }));
    $('sv-name').textContent = shop.name;
    $('sv-meta').textContent = [shop.area, shop.hours, shop.isOpen ? 'Open now' : 'Closed right now'].filter(Boolean).join(' · ');
    $('sv-tagline').textContent = shop.tagline;
    $('sv-tagline').hidden = !shop.tagline;
    $('sv-fav').textContent = shop.fav ? '★' : '☆';
    $('sv-fav').ariaLabel = shop.fav ? 'Remove from favourites' : 'Add to favourites';
    $('sv-fav').classList.toggle('on', shop.fav);
    const stats = [[shop.rating != null ? `★ ${shop.rating.toFixed(1)}` : null, 'rating'], [shop.orders > 0 ? shop.orders : null, 'orders'], [shop.prepMin != null ? `~${shop.prepMin}m` : null, 'ready in']]
      .filter(([v]) => v !== null);
    $('sv-figs').replaceChildren(...stats.map(([v, label]) => make('span', { className: 'fig' }, make('b', { textContent: v }), make('small', { textContent: label }))));
    $('sv-figs').hidden = stats.length === 0;
    $('sv-products').replaceChildren(...products.map((p) => {
      const qty = cart[p.id] || 0;
      const off = p.soldOut || !shop.isOpen;
      const li = make('li', { className: `${qty ? 'picked' : ''} ${off ? 'off' : ''}`, onclick: (ev) => {
        if (off || ev.target.closest('button')) return;           // tapping a row adds one
        cart[p.id] = Math.min(20, qty + 1);
        renderShopView(true);
      } });
      const hint = p.soldOut ? 'Sold out' : p.left !== null ? `Only ${p.left} left` : '';
      const stepper = make('span', { className: 'stepper' });
      const mk = (text, delta, label) => make('button', {
        type: 'button', textContent: text, ariaLabel: `${label} ${p.name}`, disabled: off,
        onclick: () => { cart[p.id] = Math.max(0, Math.min(20, qty + delta)); renderShopView(true); },
      });
      stepper.append(mk('−', -1, 'Remove'), make('b', { textContent: qty }), mk('+', 1, 'Add'));
      li.append(
        make('span', { className: 'picon', textContent: p.icon || '🛍️' }),
        make('span', { className: 'grow' }, p.name, ...(p.tag ? [make('em', { className: 'badge', textContent: p.tag })] : []),
          make('small', { textContent: kwacha(p.price) + (hint ? ` · ${hint}` : '') })),
        stepper,
      );
      return li;
    }));
    const total = products.reduce((n, p) => n + p.price * (cart[p.id] || 0), 0);
    const count = Object.values(cart).reduce((n, q) => n + q, 0);
    $('sv-order').textContent = total ? `Place order · ${count} ${count === 1 ? 'item' : 'items'} · ${kwacha(total)}` : 'Pick items to order';
    $('sv-order').disabled = !total || !shop.isOpen;
    if (bump) restart($('sv-order'), 'bump');
  }

  $('sv-fav').onclick = guard(async () => {
    const { shop } = viewing;
    await api('favorite', { shopId: shop.id, on: !shop.fav });
    shop.fav = !shop.fav;
    renderShopView();
    restart($('sv-fav'), 'pop');
    refresh();
  });
  $('sv-close').onclick = () => $('shop-view').close();
  $('sv-order').onclick = guard(async () => {
    const items = Object.entries(cart).filter(([, qty]) => qty > 0).map(([id, qty]) => ({ id: Number(id), qty }));
    const r = await api('order', { shopId: viewing.shop.id, items, note: $('sv-note').value });
    $('shop-view').close();
    toast(`Order #${r.id} sent to ${viewing.shop.name}`);
    await refresh();
  });

  // ---- Customer: my orders with a progress bar
  function renderMyOrders() {
    const recent = orders.mine.filter((o) => OPEN.includes(o.status) || o.updated_at > Date.now() / 1000 - 3 * 86400);
    $('my-orders-card').hidden = recent.length === 0;
    $('my-orders').replaceChildren(...recent.map((o) => {
      const li = make('li', { className: 'order' });
      const step = STEPS.indexOf(o.status);
      const track = make('span', { className: 'track' }, ...STEPS.map((s, i) => make('i', { className: i <= step ? 'done' : '', title: LABEL[s] })));
      li.append(
        tile(o.icon, o.hue),
        make('span', { className: 'grow' }, `#${o.id} · ${o.shop}`, make('small', { textContent: itemsText(o.items) }),
          make('small', { className: o.status === 'ready' ? 'ready' : '', textContent: `${LABEL[o.status]} · ${kwacha(o.total)}` }),
          ...(o.status === 'cancelled' ? [] : [track])),
      );
      const actions = make('span', { className: 'actions' });
      // Demo shops have nobody to show a code, so the customer pays the order from their own phone.
      if (o.demo && o.status === 'ready') actions.append(make('button', { type: 'button', className: 'mini primary', textContent: `Pay ${kwacha(o.total)}`, onclick: guard(() => h.payNow(o)) }));
      if (o.status === 'placed') actions.append(make('button', { type: 'button', className: 'mini', textContent: 'Cancel', onclick: guard(() => setStatus(o.id, 'cancelled')) }));
      actions.append(make('button', { type: 'button', className: 'mini', textContent: 'Order again', onclick: guard(() => openShop(o.shopId, o.items)) }));
      li.append(actions);
      return li;
    }));
  }

  async function setStatus(id, status) {
    needOnline();
    await api('order/status', { id, status });
    await refresh();
  }

  // ---- Shop (owner or helper): the order queue
  function renderQueue() {
    const s = h.session();
    const works = !!(s?.shop || s?.till);
    $('queue-card').hidden = !works;
    if (!works) return;
    const open = orders.incoming.filter((o) => OPEN.includes(o.status));
    $('queue-empty').hidden = open.length > 0;
    $('queue').replaceChildren(...open.slice().reverse().map((o) => {
      const li = make('li', { className: 'order' });
      li.append(
        make('span', { className: 'grow' }, `#${o.id} · ${o.customer}`, make('small', { textContent: itemsText(o.items) + (o.note ? ` — “${o.note}”` : '') }),
          make('small', { className: o.status === 'ready' ? 'ready' : '', textContent: `${LABEL[o.status]} · ${kwacha(o.total)}` })),
      );
      const btn = (text, fn, cls = 'mini') => make('button', { type: 'button', className: cls, textContent: text, onclick: guard(fn) });
      const actions = make('span', { className: 'actions' });
      actions.append(btn(`Collect ${kwacha(o.total)}`, () => h.startRequest(o.total, itemsText(o.items), `o${o.id}`, { orderId: o.id }), 'mini primary'));
      if (o.status === 'placed') actions.append(btn('Start', () => setStatus(o.id, 'preparing')));
      if (o.status !== 'ready') actions.append(btn('Ready', () => setStatus(o.id, 'ready')));
      actions.append(btn('Cancel', () => setStatus(o.id, 'cancelled')));
      li.append(actions);
      return li;
    }));
  }

  // The payment for an order was accepted on this phone (possibly offline).
  async function markCollected(orderId) {
    const o = orders.incoming.find((x) => x.id === orderId);
    if (!o) return;
    o.status = 'collected';
    await store.set(key('orders'), orders);
    render();
  }

  const orderFor = (requestId) => {
    const m = /^o(\d+)$/.exec(requestId || '');
    return m ? orders.mine.find((o) => o.id === Number(m[1])) : null;
  };

  // ---- Shop owner: end of day
  async function openDay() {
    needOnline();
    renderDay(await api('close/today'));
    $('day-dialog').showModal();
  }

  function renderDay(r) {
    $('day-date').textContent = new Date(`${r.day}T12:00:00`).toLocaleDateString('en-GB', { dateStyle: 'full' });
    $('day-app').textContent = kwacha(r.app.total);
    $('day-count').textContent = `${r.app.count} ${r.app.count === 1 ? 'payment' : 'payments'}`;
    $('day-orders').textContent = r.orders.collected;
    $('day-cancel').textContent = `${r.orders.cancelled} cancelled`;
    $('day-products').replaceChildren(...(r.byProduct.length ? r.byProduct : [{ name: 'No product details yet', qty: 0, total: 0 }]).map((p) =>
      make('li', {}, make('span', { textContent: p.name }), make('span', { textContent: p.qty ? `${p.qty} sold · ${kwacha(p.total)}` : '' }))));
    const c = r.closing;
    $('day-form').cash.value = c ? c.cash / 100 : '';
    $('day-form').note.value = c?.note || '';
    $('day-total').textContent = c
      ? `Saved: ${kwacha(c.app_total)} in the app + ${kwacha(c.cash)} cash = ${kwacha(c.app_total + c.cash)}. You can change it and save again today.`
      : 'Counts payments that have reached the server. Payments still waiting to sync on a phone are not included yet.';
    $('day-recent').replaceChildren(...r.recent.map((d) => make('li', {},
      make('span', {}, d.day, make('small', { textContent: d.note || `${d.app_count} payments` })),
      make('span', { textContent: kwacha(d.app_total + d.cash) }))));
  }

  $('close-day').onclick = guard(openDay);
  $('day-close').onclick = () => $('day-dialog').close();
  $('day-form').onsubmit = guard(async (event) => {
    const f = event.target;
    const cash = f.cash.value === '' ? 0 : Math.round(Number(f.cash.value) * 100);
    renderDay(await api('close', { cash, note: f.note.value }));
    toast('Day saved');
  });

  return { render, refresh, loadCached, markCollected, orderFor, openShop };
}
