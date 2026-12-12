// Admin dashboard. Everything here comes from /api/admin/*, which the server only answers for ADMIN_PHONES.
const $ = (id) => document.getElementById(id);
const kwacha = (n) => `K${(n / 100).toFixed(2)}`;
const when = (t) => new Date(t * 1000).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};

try { document.documentElement.dataset.skin = localStorage.getItem('skin') || 'ember'; } catch {}

function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => ($('toast').hidden = true), 3500);
}

async function api(path, body) {
  const res = await fetch(`/api/admin/${path}`, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed'), { status: res.status });
  return data;
}

let tab = 'users';
let users = [];
let creditFor = null;

function stat(label, value, hint) {
  return el('div', { className: 'card stat' }, el('small', { textContent: label }), el('b', { textContent: value }),
    hint ? el('small', { textContent: hint }) : '');
}

async function loadStats() {
  const s = await api('summary');
  const count = (status) => s.payments.find((p) => p.status === status) || { count: 0, total: 0 };
  const paid = count('paid'), recovered = count('recovered'), rejected = count('rejected');
  $('stats').replaceChildren(
    stat('People', s.users.count, `${s.shops} with a shop`),
    stat('Money in balances', kwacha(s.users.balance)),
    stat('Held in offline wallets', kwacha(s.heldNow), 'right now'),
    stat('Payments, last 24h', s.last24h.count, kwacha(s.last24h.total)),
    stat('Settled payments', paid.count + recovered.count, kwacha(paid.total + recovered.total)),
    stat('Orders', s.orders.reduce((n, o) => n + o.count, 0), `${(s.orders.find((o) => o.status === 'collected') || { count: 0 }).count} collected`),
    stat('Needs attention', `${s.users.flagged} blocked`, `${recovered.count} recovered, ${rejected.count} rejected`),
  );
}

function userRow(u) {
  const info = el('span', {}, `${u.name}${u.shop ? ` · ${u.shop}` : ''}`,
    el('small', { textContent: `${u.phone} · joined ${when(u.created_at)}` }),
    el('small', { textContent: `Balance ${kwacha(u.balance)} · offline ${kwacha(u.held)}` }));
  if (u.flagged) info.prepend(el('small', { className: 'tag', textContent: 'BLOCKED ' }));
  const credit = el('button', { type: 'button', className: 'mini', textContent: 'Add money', onclick: () => openCredit(u) });
  const block = el('button', {
    type: 'button', className: 'mini', textContent: u.flagged ? 'Unblock' : 'Block',
    onclick: async () => {
      try { await api('flag', { userId: u.id, flagged: !u.flagged }); toast(u.flagged ? 'Unblocked' : 'Blocked'); await show(); }
      catch (e) { toast(e.message); }
    },
  });
  return el('li', { className: 'admin-row' }, info, el('span', { className: 'actions' }, credit, block));
}

async function show() {
  const list = $('rows');
  $('search').hidden = tab !== 'users';
  if (tab === 'users') {
    users = (await api('users')).users;
    const q = $('search').value.trim().toLowerCase();
    const shown = users.filter((u) => !q || `${u.name} ${u.phone} ${u.shop || ''}`.toLowerCase().includes(q));
    list.replaceChildren(...shown.map(userRow));
    $('empty').hidden = shown.length > 0;
  } else if (tab === 'payments') {
    const rows = (await api('payments')).payments;
    list.replaceChildren(...rows.map((p) => el('li', {},
      el('span', {}, `${p.payer} → ${p.merchant}`, el('small', { textContent: `${when(p.created_at)} · ${p.hash.slice(0, 10)}` })),
      el('span', { textContent: `${kwacha(p.amount)} · ${p.status}` }))));
    $('empty').hidden = rows.length > 0;
  } else {
    const rows = (await api('audit')).audit;
    list.replaceChildren(...rows.map((a) => el('li', {},
      el('span', {}, `${a.actor || 'Someone'}: ${a.action}${a.target ? ` → ${a.target}` : ''}`, el('small', { textContent: a.detail || '' })),
      el('span', { textContent: when(a.at) }))));
    $('empty').hidden = rows.length > 0;
  }
}

function openCredit(u) {
  creditFor = u;
  $('credit-title').textContent = `Add play money to ${u.name}`;
  $('credit-form').reset();
  $('credit').showModal();
}
$('credit-close').onclick = () => $('credit').close();
$('credit-form').onsubmit = async (event) => {
  event.preventDefault();
  const f = event.target;
  try {
    await api('credit', { userId: creditFor.id, amount: Math.round(Number(f.amount.value) * 100), note: f.note.value });
    $('credit').close();
    toast(`Added to ${creditFor.name}`);
    await Promise.all([loadStats(), show()]);
  } catch (e) { toast(e.message); }
};

$('tabs').onclick = async (event) => {
  const b = event.target.closest('[data-tab]');
  if (!b) return;
  tab = b.dataset.tab;
  document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x === b));
  await show().catch((e) => toast(e.message));
};
$('search').oninput = () => show().catch(() => {});
$('reload').onclick = () => Promise.all([loadStats(), show()]).then(() => toast('Updated')).catch((e) => toast(e.message));

try {
  await loadStats();
  $('dash').hidden = false;
  await show();
} catch (e) {
  $('denied').hidden = false;
  $('denied').textContent = e.status === 401 ? 'Log in to the app first, then open this page again.'
    : e.status === 403 ? 'This account is not an admin. Add its phone number to ADMIN_PHONES.' : e.message;
}
