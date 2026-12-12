// The store side of the app: shop directory, ordering ahead, the shop's order queue and the end-of-day close.
// app.js hands in the pieces it shares (api, session, storage, the QR code screen).

export function initMarket(h) {
  const { $, api, toast, kwacha, guard, store, key } = h;
  let directory = [];
  let orders = { mine: [], incoming: [] };
  let viewing = null;       // { shop, products } while the shop sheet is open
  let cart = {};            // product id -> quantity, for the shop being viewed

  const itemsText = (items) => items.map((i) => `${i.qty} × ${i.name}`).join(', ');
  const OPEN = ['placed', 'preparing', 'ready'];
  const LABEL = { placed: 'Sent to the shop', preparing: 'Being prepared', ready: 'Ready to collect', collected: 'Collected', cancelled: 'Cancelled' };
  const make = (tag, props = {}, ...kids) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...kids);
    return node;
  };
  const needOnline = () => { if (!navigator.onLine) throw new Error('This needs a connection'); };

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

  // ---- Customer: directory
  function renderShops() {
    const q = $('shop-search').value.trim().toLowerCase();
    const shown = directory.filter((s) => !q || `${s.name} ${s.area}`.toLowerCase().includes(q));
    $('shops-empty').hidden = shown.length > 0;
    $('shops').replaceChildren(...shown.map((s) => {
      const li = make('li', { tabIndex: 0 });
      li.setAttribute('role', 'button');
      li.append(
        make('span', {}, `${s.fav ? '★ ' : ''}${s.name}`, make('small', { textContent: `${s.area || 'Lusaka'} · ${s.items} ${s.items === 1 ? 'item' : 'items'}` })),
        make('span', { className: `pill ${s.isOpen ? 'on' : 'off'}`, textContent: s.isOpen ? 'Open' : 'Closed' }),
      );
      li.onclick = guard(() => openShop(s.id));
      li.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); li.click(); } };
      return li;
    }));
  }
  $('shop-search').oninput = renderShops;

  async function openShop(id, prefill = []) {
    needOnline();
    viewing = await api(`shop/view?id=${id}`);
    cart = {};
    for (const i of prefill) if (viewing.products.some((p) => p.id === i.id && !p.soldOut)) cart[i.id] = i.qty;
    $('sv-note').value = '';
    renderShopView();
    if (!$('shop-view').open) $('shop-view').showModal();
  }

  function renderShopView() {
    const { shop, products } = viewing;
    $('sv-name').textContent = shop.name;
    $('sv-meta').textContent = `${shop.area || 'Lusaka'} · ${shop.isOpen ? 'Open now' : 'Closed right now'}`;
    $('sv-fav').textContent = shop.fav ? '★ Favourite' : '☆ Favourite';
    $('sv-products').replaceChildren(...products.map((p) => {
      const qty = cart[p.id] || 0;
      const li = make('li', { className: qty ? 'picked' : '' });
      const hint = p.soldOut ? ' · sold out' : p.left !== null ? ` · ${p.left} left` : '';
      const stepper = make('span', { className: 'stepper' });
      const mk = (text, delta, label) => make('button', {
        type: 'button', textContent: text, ariaLabel: `${label} ${p.name}`, disabled: p.soldOut || !shop.isOpen,
        onclick: () => { cart[p.id] = Math.max(0, Math.min(20, qty + delta)); renderShopView(); },
      });
      stepper.append(mk('−', -1, 'Remove'), make('b', { textContent: qty }), mk('+', 1, 'Add'));
      li.append(make('span', {}, p.name, make('small', { textContent: kwacha(p.price) + hint })), stepper);
      return li;
    }));
    const total = products.reduce((n, p) => n + p.price * (cart[p.id] || 0), 0);
    $('sv-order').textContent = total ? `Place order · ${kwacha(total)}` : 'Pick items to order';
    $('sv-order').disabled = !total || !shop.isOpen;
  }

  $('sv-fav').onclick = guard(async () => {
    const { shop } = viewing;
    await api('favorite', { shopId: shop.id, on: !shop.fav });
    shop.fav = !shop.fav;
    renderShopView();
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

  // ---- Customer: my orders
  function renderMyOrders() {
    const recent = orders.mine.filter((o) => OPEN.includes(o.status) || o.updated_at > Date.now() / 1000 - 3 * 86400);
    $('my-orders-card').hidden = recent.length === 0;
    $('my-orders').replaceChildren(...recent.map((o) => {
      const li = make('li', { className: 'order' });
      li.append(
        make('span', {}, `#${o.id} · ${o.shop}`, make('small', { textContent: itemsText(o.items) }),
          make('small', { className: o.status === 'ready' ? 'ready' : '', textContent: `${LABEL[o.status]} · ${kwacha(o.total)}` })),
      );
      const actions = make('span', { className: 'actions' });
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
        make('span', {}, `#${o.id} · ${o.customer}`, make('small', { textContent: itemsText(o.items) + (o.note ? ` — “${o.note}”` : '') }),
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
