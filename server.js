// FIGHTBID 플랫폼 서버: 비공개 입찰 · 결제(에스크로 상태관리) · 알림톡. 외부 패키지 없음(Node 22+).
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const E = process.env;
const PORT = +E.PORT || 3000, ADMIN_TOKEN = E.ADMIN_TOKEN || '', FEE = +E.FEE_RATE || 0.01;
const TOSS_SECRET = E.TOSS_SECRET_KEY || '', TOSS_CLIENT = E.TOSS_CLIENT_KEY || '';
const MOCK = !TOSS_SECRET; // 키가 없으면 모의 결제 모드(개발용)
const BASE = E.BASE_URL || `http://localhost:${PORT}`;
const FRONT = E.FRONT_URL || BASE + '/auction.html'; // 입찰 페이지 주소(GitHub Pages 등)
const ORIGIN = E.ALLOWED_ORIGIN || ''; // 예: https://apthink-cyber.github.io

const db = new DatabaseSync(E.DB_FILE || path.join(__dirname, 'fightbid.db'));
db.exec(`
CREATE TABLE IF NOT EXISTS auctions(id INTEGER PRIMARY KEY, fighter TEXT, gym TEXT, event TEXT, event_date TEXT,
 deadline TEXT, slots INTEGER DEFAULT 20, min_bid INTEGER DEFAULT 300000, status TEXT DEFAULT 'open');
CREATE TABLE IF NOT EXISTS bids(id INTEGER PRIMARY KEY, auction_id INTEGER, name TEXT, phone TEXT, email TEXT,
 amount INTEGER, paid INTEGER DEFAULT 0, status TEXT DEFAULT 'pending', token TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS payments(id INTEGER PRIMARY KEY, bid_id INTEGER, order_id TEXT UNIQUE, amount INTEGER,
 payment_key TEXT, status TEXT DEFAULT 'ready', kind TEXT);
CREATE TABLE IF NOT EXISTS outbox(id INTEGER PRIMARY KEY, bid_id INTEGER, phone TEXT, template TEXT, vars TEXT, status TEXT, created_at TEXT);
`);
const q = (sql, ...a) => db.prepare(sql).all(...a), one = (sql, ...a) => db.prepare(sql).get(...a), run = (sql, ...a) => db.prepare(sql).run(...a);
const now = () => new Date().toISOString();
const tierOf = r => r <= 2 ? 'MAIN CHAMPION' : r <= 6 ? 'UPPER CONTENDER' : r <= 14 ? 'MIDDLE FIGHTER' : r <= 20 ? 'LOWER SUPPORTER' : null;

// ---------- 결제(PG) 어댑터: 토스페이먼츠 ----------
const tossAuth = 'Basic ' + Buffer.from(TOSS_SECRET + ':').toString('base64');
async function tossCall(p, body) {
  const r = await fetch('https://api.tosspayments.com' + p, { method: 'POST', headers: { Authorization: tossAuth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json(); if (!r.ok) throw new Error(j.message || 'PG 오류'); return j;
}
const pg = {
  confirm: (paymentKey, orderId, amount) => MOCK ? Promise.resolve({ paymentKey }) : tossCall('/v1/payments/confirm', { paymentKey, orderId, amount }),
  cancel: (paymentKey, reason) => MOCK ? Promise.resolve({}) : tossCall(`/v1/payments/${encodeURIComponent(paymentKey)}/cancel`, { cancelReason: reason }),
};

// ---------- 알림톡 어댑터: 솔라피(Solapi) ----------
async function notify(bid, template, vars) {
  const id = run('INSERT INTO outbox(bid_id,phone,template,vars,status,created_at) VALUES(?,?,?,?,?,?)', bid.id, bid.phone, template, JSON.stringify(vars), 'queued', now()).lastInsertRowid;
  if (!E.SOLAPI_KEY) { run("UPDATE outbox SET status='mock' WHERE id=?", id); console.log('[알림톡-모의]', bid.phone, template, vars); return; }
  const tpl = E['ALIMTALK_TPL_' + template]; // 예: ALIMTALK_TPL_RANK_DROP=KA01TP...
  if (!tpl) return run("UPDATE outbox SET status='no_template' WHERE id=?", id);
  try {
    const date = now(), salt = crypto.randomBytes(16).toString('hex');
    const sig = crypto.createHmac('sha256', E.SOLAPI_SECRET).update(date + salt).digest('hex');
    const variables = Object.fromEntries(Object.entries(vars).map(([k, v]) => [`#{${k}}`, String(v)]));
    const r = await fetch('https://api.solapi.com/messages/v4/send', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `HMAC-SHA256 apiKey=${E.SOLAPI_KEY}, date=${date}, salt=${salt}, signature=${sig}` },
      body: JSON.stringify({ message: { to: bid.phone.replace(/\D/g, ''), from: E.SENDER_PHONE, kakaoOptions: { pfId: E.KAKAO_PFID, templateId: tpl, variables } } }) });
    run('UPDATE outbox SET status=? WHERE id=?', r.ok ? 'sent' : 'failed', id);
  } catch { run("UPDATE outbox SET status='failed' WHERE id=?", id); }
}

// ---------- 순위 ----------
const heldOrder = aid => q("SELECT * FROM bids WHERE auction_id=? AND status IN ('held','won') ORDER BY amount DESC, updated_at ASC, id ASC", aid);
const rankOf = (aid, bidId) => { const l = heldOrder(aid); const i = l.findIndex(b => b.id === bidId); return { rank: i < 0 ? null : i + 1, total: l.length }; };
async function notifyDrops(aid, before) { // 커트라인(20위) 안에 있다가 밖으로 밀린 업체에 알림
  const a = one('SELECT * FROM auctions WHERE id=?', aid), after = heldOrder(aid);
  for (const b of after) {
    const r = after.indexOf(b) + 1, was = before[b.id];
    if (was && was <= a.slots && r > a.slots) await notify(b, 'RANK_DROP', { fighter: a.fighter, rank: r, url: `${FRONT}#/a/${aid}` });
  }
}
const snapshot = aid => Object.fromEntries(heldOrder(aid).map((b, i) => [b.id, i + 1]));

// ---------- 유틸 ----------
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
const body = req => new Promise((ok, no) => { let s = ''; req.on('data', c => { s += c; if (s.length > 1e5) { req.destroy(); no(new Error('too large')); } }); req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { no(new Error('잘못된 요청')); } }); });
const isAdmin = req => { const t = (req.headers.authorization || '').replace('Bearer ', ''); return ADMIN_TOKEN && t.length === ADMIN_TOKEN.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(ADMIN_TOKEN)); };
const fail = (m, c = 400) => Object.assign(new Error(m), { code: c });
const pubAuction = a => ({ ...a, participants: heldOrder(a.id).length });
const validBid = (a, amount) => { if (!a || a.status !== 'open' || new Date(a.deadline) < new Date()) throw fail('마감되었거나 존재하지 않는 경매입니다.'); if (!Number.isInteger(amount) || amount < a.min_bid || amount % 10000) throw fail(`입찰가는 ${a.min_bid.toLocaleString()}원 이상, 1만 원 단위여야 합니다.`); };
function newPayment(bidId, amount, kind) { const orderId = `FB-${bidId}-${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`; run('INSERT INTO payments(bid_id,order_id,amount,kind) VALUES(?,?,?,?)', bidId, orderId, amount, kind); return orderId; }
async function refundBid(bid, reason) { // 결제한 건을 모두 취소
  for (const p of q("SELECT * FROM payments WHERE bid_id=? AND status='done'", bid.id)) { await pg.cancel(p.payment_key, reason); run("UPDATE payments SET status='canceled' WHERE id=?", p.id); }
  run("UPDATE bids SET status='refunded', updated_at=? WHERE id=?", now(), bid.id);
}

// ---------- 라우터 ----------
const routes = [];
const route = (m, re, fn) => routes.push([m, re, fn]);

route('GET', /^\/api\/config$/, async () => [200, { mock: MOCK, tossClientKey: TOSS_CLIENT }]);
route('GET', /^\/api\/auctions$/, async () => [200, q("SELECT * FROM auctions WHERE status!='cancelled' ORDER BY event_date").map(pubAuction)]);
route('GET', /^\/api\/auctions\/(\d+)$/, async (req, res, [id]) => { const a = one('SELECT * FROM auctions WHERE id=?', id); if (!a) throw fail('없는 경매입니다.', 404); return [200, pubAuction(a)]; });

route('POST', /^\/api\/auctions\/(\d+)\/bids$/, async (req, res, [id]) => { // 입찰 접수(결제 전)
  const b = await body(req), a = one('SELECT * FROM auctions WHERE id=?', id), amount = +b.amount;
  validBid(a, amount);
  if (!b.name || !/^0\d{9,10}$/.test((b.phone || '').replace(/\D/g, '')) || !/^\S+@\S+\.\S+$/.test(b.email || '')) throw fail('업체명, 연락처, 이메일을 확인해 주세요.');
  if (!b.agree) throw fail('약관 및 환불 규정에 동의해 주세요.');
  const token = crypto.randomBytes(16).toString('hex');
  const bidId = run('INSERT INTO bids(auction_id,name,phone,email,amount,token,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)', id, b.name.slice(0, 60), b.phone.replace(/\D/g, ''), b.email, amount, token, now(), now()).lastInsertRowid;
  return [200, { bidId, token, orderId: newPayment(bidId, amount, 'bid'), amount, orderName: `${a.fighter} 스폰서 입찰` }];
});
route('POST', /^\/api\/bids\/(\d+)\/raise$/, async (req, res, [id]) => { // 증액(차액 결제)
  const b = await body(req), bid = one('SELECT * FROM bids WHERE id=?', id);
  if (!bid || bid.token !== b.token) throw fail('권한이 없습니다.', 403);
  if (bid.status !== 'held') throw fail('증액할 수 없는 상태입니다.');
  const a = one('SELECT * FROM auctions WHERE id=?', bid.auction_id), amount = +b.amount; validBid(a, amount);
  if (amount <= bid.amount) throw fail('현재 입찰가보다 높게 입력해 주세요.');
  return [200, { bidId: bid.id, orderId: newPayment(bid.id, amount - bid.amount, 'raise'), amount: amount - bid.amount, newTotal: amount, orderName: `${a.fighter} 입찰 증액` }];
});
route('POST', /^\/api\/payments\/confirm$/, async (req) => { // PG 결제 승인(성공 리다이렉트 후 호출)
  const { paymentKey, orderId, amount, newTotal } = await body(req);
  const p = one('SELECT * FROM payments WHERE order_id=?', orderId);
  if (!p || p.status !== 'ready' || p.amount !== +amount) throw fail('결제 정보가 일치하지 않습니다.');
  const bid = one('SELECT * FROM bids WHERE id=?', p.bid_id), a = one('SELECT * FROM auctions WHERE id=?', bid.auction_id);
  if (a.status !== 'open' || new Date(a.deadline) < new Date()) throw fail('입찰이 마감되어 결제할 수 없습니다.');
  const before = snapshot(a.id);
  await pg.confirm(paymentKey, orderId, p.amount);
  run("UPDATE payments SET status='done', payment_key=? WHERE id=?", paymentKey, p.id);
  run("UPDATE bids SET status='held', paid=paid+?, amount=?, updated_at=? WHERE id=?", p.amount, p.kind === 'raise' ? bid.amount + p.amount : bid.amount, now(), bid.id);
  await notifyDrops(a.id, before);
  return [200, { ok: true, bidId: bid.id }];
});
route('POST', /^\/api\/payments\/mock$/, async (req) => { // 모의 결제(키 미설정 시에만)
  if (!MOCK) throw fail('사용할 수 없습니다.', 404);
  const { orderId } = await body(req); const p = one('SELECT * FROM payments WHERE order_id=?', orderId); if (!p) throw fail('주문이 없습니다.');
  return [200, { paymentKey: 'mock_' + crypto.randomBytes(6).toString('hex'), orderId, amount: p.amount }];
});
route('GET', /^\/api\/bids\/(\d+)$/, async (req, res, [id], url) => { // 내 입찰 현황(내 순위만 공개)
  const bid = one('SELECT * FROM bids WHERE id=?', id);
  if (!bid || bid.token !== url.searchParams.get('token')) throw fail('권한이 없습니다.', 403);
  const a = one('SELECT * FROM auctions WHERE id=?', bid.auction_id), { rank, total } = rankOf(a.id, bid.id);
  return [200, { status: bid.status, amount: bid.amount, rank, total, tier: rank && tierOf(rank), inCut: rank ? rank <= a.slots : false, fighter: a.fighter, auctionStatus: a.status }];
});

// ---------- 관리자 ----------
const admin = (m, re, fn) => route(m, re, async (...a) => { if (!isAdmin(a[0])) throw fail('관리자 인증이 필요합니다.', 401); return fn(...a); });
admin('GET', /^\/api\/admin\/auctions\/(\d+)\/bids$/, async (req, res, [id]) => [200, q('SELECT id,name,phone,email,amount,paid,status,updated_at FROM bids WHERE auction_id=? ORDER BY amount DESC, updated_at ASC', id)]);
admin('GET', /^\/api\/admin\/outbox$/, async () => [200, q('SELECT * FROM outbox ORDER BY id DESC LIMIT 100')]);
admin('POST', /^\/api\/admin\/auctions$/, async (req) => {
  const b = await body(req);
  if (!b.fighter || !b.deadline || !b.event) throw fail('선수명, 대회명, 마감일시는 필수입니다.');
  const id = run('INSERT INTO auctions(fighter,gym,event,event_date,deadline,slots,min_bid) VALUES(?,?,?,?,?,?,?)', b.fighter, b.gym || '', b.event, b.event_date || '', new Date(b.deadline).toISOString(), +b.slots || 20, +b.min_bid || 300000).lastInsertRowid;
  return [200, { id }];
});
async function closeAuction(id) { // 마감: 상위 slots 낙찰, 나머지 전액 환불
  const a = one('SELECT * FROM auctions WHERE id=?', id); if (!a || a.status !== 'open') return null;
  const list = heldOrder(id); let won = 0, lost = 0;
  for (const [i, b] of list.entries()) {
    if (i < a.slots) { run("UPDATE bids SET status='won', updated_at=? WHERE id=?", now(), b.id); won++; await notify(b, 'WON', { fighter: a.fighter, rank: i + 1, tier: tierOf(i + 1) }); }
    else { await refundBid(b, '입찰 마감 - 커트라인 탈락'); lost++; await notify(b, 'LOST', { fighter: a.fighter }); }
  }
  for (const b of q("SELECT * FROM bids WHERE auction_id=? AND status='pending'", id)) run("UPDATE bids SET status='expired' WHERE id=?", b.id);
  run("UPDATE auctions SET status='closed' WHERE id=?", id);
  return { won, lost };
}
admin('POST', /^\/api\/admin\/auctions\/(\d+)\/close$/, async (req, res, [id]) => { const r = await closeAuction(+id); if (!r) throw fail('마감할 수 없는 상태입니다.'); return [200, r]; });
admin('POST', /^\/api\/admin\/auctions\/(\d+)\/settle$/, async (req, res, [id]) => { // 계체량 통과 확인 후 정산 확정
  const a = one('SELECT * FROM auctions WHERE id=?', id); if (!a || a.status !== 'closed') throw fail('마감된 경매만 정산할 수 있습니다.');
  const won = q("SELECT * FROM bids WHERE auction_id=? AND status='won'", id), gross = won.reduce((s, b) => s + b.paid, 0), fee = Math.round(gross * FEE);
  run("UPDATE bids SET status='settled', updated_at=? WHERE auction_id=? AND status='won'", now(), id);
  run("UPDATE auctions SET status='settled' WHERE id=?", id);
  return [200, { gross, fee, payout: gross - fee, note: '선수 계좌 이체는 PG 지급대행 또는 은행 이체로 별도 진행하세요. 제작비는 정산 시 별도 차감하세요.' }];
});
admin('POST', /^\/api\/admin\/auctions\/(\d+)\/cancel$/, async (req, res, [id]) => { // 경기 무산: 전액 환불 또는 다른 경매로 이월
  const b = await body(req), a = one('SELECT * FROM auctions WHERE id=?', id); if (!a || a.status === 'settled') throw fail('취소할 수 없는 경매입니다.');
  const target = b.carryTo ? one("SELECT * FROM auctions WHERE id=? AND status='open'", b.carryTo) : null;
  if (b.carryTo && !target) throw fail('이월할 경매가 올바르지 않습니다.');
  let n = 0;
  for (const bid of q("SELECT * FROM bids WHERE auction_id=? AND status IN ('held','won')", id)) {
    if (target) run("UPDATE bids SET auction_id=?, status='held', updated_at=? WHERE id=?", target.id, now(), bid.id);
    else await refundBid(bid, '경기 무산'); n++; await notify(bid, 'CANCELED', { fighter: a.fighter, action: target ? '차기 경기로 이월' : '전액 환불' });
  }
  run("UPDATE auctions SET status='cancelled' WHERE id=?", id);
  return [200, { processed: n }];
});

// ---------- 서버 ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
http.createServer(async (req, res) => {
  const url = new URL(req.url, BASE);
  if (ORIGIN) { res.setHeader('Access-Control-Allow-Origin', ORIGIN); res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization'); res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS'); res.setHeader('Vary', 'Origin'); }
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  try {
    if (url.pathname.startsWith('/api/')) {
      for (const [m, re, fn] of routes) { const mt = req.method === m && url.pathname.match(re); if (mt) { const [code, out] = await fn(req, res, mt.slice(1), url); return send(res, code, out); } }
      return send(res, 404, { error: '없는 API입니다.' });
    }
    const f = path.join(__dirname, 'public', path.normalize(url.pathname === '/' ? '/index.html' : url.pathname).replace(/^(\.\.[\/\\])+/, ''));
    if (!f.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
  } catch (e) { console.error(e.message); send(res, typeof e.code === 'number' ? e.code : 500, { error: typeof e.code === 'number' ? e.message : '서버 오류가 발생했습니다.' }); }
}).listen(PORT, () => console.log(`FIGHTBID 서버 실행: ${BASE} (${MOCK ? '모의 결제 모드' : '실결제 모드'})`));

setInterval(async () => { for (const a of q("SELECT id FROM auctions WHERE status='open' AND deadline < ?", now())) { try { await closeAuction(a.id); } catch (e) { console.error('자동 마감 실패', a.id, e.message); } } }, 30000);
