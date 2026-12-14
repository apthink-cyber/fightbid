// FIGHTBID 플랫폼 서버: 비공개 입찰 · 결제(에스크로 상태관리) · 알림톡. 외부 패키지 없음(Node 22+).
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const E = process.env;
const PORT = +E.PORT || 3000, ADMIN_TOKEN = E.ADMIN_TOKEN || '', FEE = +E.FEE_RATE || 0.01;
const TOSS_SECRET = E.TOSS_SECRET_KEY || '', TOSS_CLIENT = E.TOSS_CLIENT_KEY || '';
const MOCK = !TOSS_SECRET; // 키가 없으면 모의 결제 모드(개발용)
const SESSION_SECRET = E.SESSION_SECRET || ADMIN_TOKEN || crypto.randomBytes(32).toString('hex'); // 회원 토큰 서명 키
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
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE, password_hash TEXT, role TEXT, name TEXT,
 gym_name TEXT, contact TEXT, email TEXT, created_at TEXT);
`);
// 이미 만들어진 DB(유료 전환 후 영속 디스크 등)에 새 컬럼을 더합니다.
const addCol = (t, d) => { try { db.exec(`ALTER TABLE ${t} ADD COLUMN ${d}`); } catch {} };
addCol('bids', 'user_id INTEGER');
addCol('auctions', 'user_id INTEGER');
addCol('auctions', 'created_at TEXT');
db.exec('CREATE INDEX IF NOT EXISTS idx_bids_user ON bids(user_id); CREATE INDEX IF NOT EXISTS idx_auctions_user ON auctions(user_id);');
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

// ---------- 회원(스폰서 · 체육관/선수) 인증: 비밀번호 scrypt, 세션은 HMAC-SHA256 서명 토큰 ----------
const SESSION_TTL = 30 * 24 * 3600 * 1000; // 30일
const signToken = (uid, role) => {
  const p = Buffer.from(JSON.stringify({ uid, role, exp: Date.now() + SESSION_TTL })).toString('base64url');
  return p + '.' + crypto.createHmac('sha256', SESSION_SECRET).update(p).digest('base64url');
};
function verifyToken(t) {
  const [p, sig, extra] = String(t || '').split('.');
  if (!p || !sig || extra !== undefined) return null;
  const want = crypto.createHmac('sha256', SESSION_SECRET).update(p).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try { const x = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')); return x && x.uid && x.exp > Date.now() ? x : null; } catch { return null; }
}
const bearerOf = req => (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
const currentUser = req => { const t = verifyToken(bearerOf(req)); return t ? one('SELECT id,username,role,name,gym_name,contact,email,created_at FROM users WHERE id=?', t.uid) || null : null; };
const needUser = (req, role) => {
  const u = currentUser(req); if (!u) throw fail('로그인이 필요합니다.', 401);
  if (role && u.role !== role) throw fail(role === 'sponsor' ? '스폰서 계정 전용 기능입니다.' : '체육관·선수 계정 전용 기능입니다.', 403);
  return u;
};
// 입찰 접근 권한: 계정으로 접수한 입찰은 그 계정만, 비회원 입찰은 발급된 토큰만. (다른 계정·타인 토큰으로는 열람·증액 불가)
function bidAllowed(req, bid, token) {
  if (!bid) return false;
  if (bid.user_id != null) { const u = currentUser(req); return !!(u && u.id === bid.user_id); }
  return !!token && bid.token === token;
}
const hashPw = pw => { const salt = crypto.randomBytes(16).toString('hex'); return 's1$' + salt + '$' + crypto.scryptSync(String(pw), salt, 64).toString('hex'); };
const checkPw = (pw, stored) => {
  const [v, salt, h] = String(stored || '').split('$'); if (v !== 's1' || !salt || !h) return false;
  const a = Buffer.from(h, 'hex'), b = crypto.scryptSync(String(pw), salt, 64);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const pubUser = u => ({ id: u.id, username: u.username, role: u.role, name: u.name, gym_name: u.gym_name, contact: u.contact, email: u.email, created_at: u.created_at });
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
route('GET', /^\/api\/auctions$/, async () => [200, q("SELECT * FROM auctions WHERE status IN ('open','closed','settled') ORDER BY event_date").map(pubAuction)]);
route('GET', /^\/api\/auctions\/(\d+)$/, async (req, res, [id]) => { const a = one('SELECT * FROM auctions WHERE id=?', id); if (!a || (a.status !== 'open' && a.status !== 'closed' && a.status !== 'settled' && !isAdmin(req))) throw fail('없는 경매입니다.', 404); return [200, pubAuction(a)]; });

route('POST', /^\/api\/auctions\/(\d+)\/bids$/, async (req, res, [id]) => { // 입찰 접수(결제 전) — 로그인한 스폰서 계정만
  const b = await body(req), a = one('SELECT * FROM auctions WHERE id=?', id), amount = +b.amount, u = currentUser(req);
  if (!u) throw fail(bearerOf(req) ? '로그인 정보가 만료되었습니다. 스폰서로 다시 로그인해 주세요.' : '스폰서 로그인 후 입찰할 수 있습니다.', 401); // 비회원(게스트) 입찰은 받지 않습니다
  if (u.role !== 'sponsor') throw fail('스폰서 계정으로만 입찰할 수 있습니다.', 403); // 체육관·선수 계정 차단
  validBid(a, amount);
  const name = String(b.name || u.name).trim();
  const phone = String(b.phone || u.contact).replace(/\D/g, '');
  const email = String(b.email || u.email).trim();
  if (!name || !/^0\d{9,10}$/.test(phone) || !/^\S+@\S+\.\S+$/.test(email)) throw fail('업체명, 연락처, 이메일을 확인해 주세요.');
  if (!b.agree) throw fail('약관 및 환불 규정에 동의해 주세요.');
  if (one("SELECT id FROM bids WHERE auction_id=? AND user_id=? AND status IN ('held','won')", id, u.id))
    throw fail('이미 이 경매에 참여하고 있습니다. 내 입찰 현황에서 증액해 주세요.', 409);
  const bidId = run('INSERT INTO bids(auction_id,name,phone,email,amount,token,user_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)', id, name.slice(0, 60), phone, email, amount, null, u.id, now(), now()).lastInsertRowid;
  return [200, { bidId, orderId: newPayment(bidId, amount, 'bid'), amount, orderName: `${a.fighter} 스폰서 입찰` }];
});
route('POST', /^\/api\/bids\/(\d+)\/raise$/, async (req, res, [id]) => { // 증액(차액 결제) — 본인 스폰서 계정의 입찰만
  const b = await body(req), bid = one('SELECT * FROM bids WHERE id=?', id), u = currentUser(req);
  if (!u) throw fail(bearerOf(req) ? '로그인 정보가 만료되었습니다. 스폰서로 다시 로그인해 주세요.' : '스폰서 로그인 후 증액할 수 있습니다.', 401); // 비회원(게스트) 증액 차단
  if (u.role !== 'sponsor' || !bid || bid.user_id == null || bid.user_id !== u.id) throw fail('본인 스폰서 계정의 입찰만 증액할 수 있습니다.', 403);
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
  if (!bid || !bidAllowed(req, bid, url.searchParams.get('token'))) throw fail('권한이 없습니다.', 403);
  const a = one('SELECT * FROM auctions WHERE id=?', bid.auction_id), { rank, total } = rankOf(a.id, bid.id);
  return [200, { status: bid.status, amount: bid.amount, rank, total, tier: rank && tierOf(rank), inCut: rank ? rank <= a.slots : false, fighter: a.fighter, auctionStatus: a.status }];
});

// ---------- 회원 가입 · 로그인 ----------
route('POST', /^\/api\/auth\/register$/, async (req) => {
  const b = await body(req);
  const role = b.role === 'fighter' ? 'fighter' : b.role === 'sponsor' ? 'sponsor' : null;
  if (!role) throw fail('가입 유형(스폰서 / 체육관·선수)을 선택해 주세요.');
  const username = String(b.username || '').trim().toLowerCase();
  if (!/^[a-z0-9_]{4,20}$/.test(username)) throw fail('아이디는 영문 소문자·숫자·밑줄 4~20자로 입력해 주세요.');
  const pw = String(b.password || '');
  if (pw.length < 6 || pw.length > 100) throw fail('비밀번호는 6자 이상 입력해 주세요.');
  const name = String(b.name || '').trim();
  if (!name) throw fail(role === 'sponsor' ? '업체명을 입력해 주세요.' : '선수 이름을 입력해 주세요.');
  const contact = String(b.contact || '').replace(/\D/g, '');
  if (!/^0\d{9,10}$/.test(contact)) throw fail('연락처를 확인해 주세요. (예: 01012345678)');
  const email = String(b.email || '').trim();
  if (!/^\S+@\S+\.\S+$/.test(email)) throw fail('이메일을 확인해 주세요.');
  if (one('SELECT id FROM users WHERE username=?', username)) throw fail('이미 사용 중인 아이디입니다.', 409);
  const id = run('INSERT INTO users(username,password_hash,role,name,gym_name,contact,email,created_at) VALUES(?,?,?,?,?,?,?,?)',
    username, hashPw(pw), role, name.slice(0, 60), role === 'fighter' ? String(b.gym_name || '').trim().slice(0, 60) : '', contact, email.slice(0, 120), now()).lastInsertRowid;
  return [200, { token: signToken(id, role), user: pubUser(one('SELECT * FROM users WHERE id=?', id)) }];
});
route('POST', /^\/api\/auth\/login$/, async (req) => {
  const b = await body(req);
  const u = one('SELECT * FROM users WHERE username=?', String(b.username || '').trim().toLowerCase());
  if (!u || !checkPw(b.password, u.password_hash)) throw fail('아이디 또는 비밀번호가 올바르지 않습니다.', 401);
  return [200, { token: signToken(u.id, u.role), user: pubUser(u) }];
});
route('GET', /^\/api\/auth\/me$/, async (req) => [200, { user: pubUser(needUser(req)) }]);

// ---------- 스폰서: 내 입찰 현황 ----------
route('GET', /^\/api\/my\/bids$/, async (req) => {
  const u = needUser(req, 'sponsor');
  const rows = q(`SELECT b.id, b.auction_id, b.amount, b.paid, b.status, b.created_at, b.updated_at,
    a.fighter, a.gym, a.event, a.event_date, a.deadline, a.slots, a.status AS auction_status
    FROM bids b JOIN auctions a ON a.id = b.auction_id WHERE b.user_id = ? ORDER BY b.updated_at DESC, b.id DESC`, u.id);
  return [200, rows.map(b => {
    const { rank, total } = rankOf(b.auction_id, b.id);
    return { ...b, rank, total, tier: rank ? tierOf(rank) : null, inCut: rank ? rank <= b.slots : false };
  })];
});

// ---------- 체육관·선수: 내 경매 현황 · 경매 등록 신청 ----------
route('GET', /^\/api\/my\/auctions$/, async (req) => {
  const u = needUser(req, 'fighter');
  const rows = q('SELECT * FROM auctions WHERE user_id=? OR (user_id IS NULL AND fighter=?) ORDER BY id DESC', u.id, u.name);
  return [200, rows.map(a => {
    const held = heldOrder(a.id);
    return { ...pubAuction(a), participants: held.length, topBid: held.length ? held[0].amount : null,
      bids: held.map((b, i) => ({ rank: i + 1, name: b.name, amount: b.amount, paid: b.paid, status: b.status, updated_at: b.updated_at, tier: tierOf(i + 1) })) };
  })];
});
route('POST', /^\/api\/fighter\/auctions$/, async (req) => {
  const u = needUser(req, 'fighter'), b = await body(req);
  const event = String(b.event || '').trim(), dl = new Date(String(b.deadline || ''));
  if (!event || !String(b.deadline || '').trim()) throw fail('대회명과 입찰 마감 일시는 필수입니다.');
  if (isNaN(dl.getTime()) || dl < new Date()) throw fail('마감 일시는 지금 이후로 설정해 주세요.');
  const slots = Math.min(50, Math.max(1, +b.slots || 20));
  const minBid = Math.max(10000, Math.round((+b.min_bid || 300000) / 10000) * 10000);
  const auto = /^(1|true|yes)$/i.test(E.FTR_AUCTION_AUTO_OPEN || ''); // 테스트 시 바로 공개
  const id = run('INSERT INTO auctions(fighter,gym,event,event_date,deadline,slots,min_bid,status,user_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    String(b.fighter || u.name).trim().slice(0, 60) || u.name, String(b.gym || u.gym_name || '').trim().slice(0, 60),
    event.slice(0, 120), String(b.event_date || '').slice(0, 40), dl.toISOString(), slots, minBid, auto ? 'open' : 'pending', u.id, now()).lastInsertRowid;
  return [200, { id, status: auto ? 'open' : 'pending', message: auto ? '경매가 공개되었습니다.' : '경매 등록을 신청했습니다. 관리자 승인 후 입찰이 열립니다.' }];
});

// ---------- 관리자 ----------
const admin = (m, re, fn) => route(m, re, async (...a) => { if (!isAdmin(a[0])) throw fail('관리자 인증이 필요합니다.', 401); return fn(...a); });
admin('GET', /^\/api\/admin\/auctions\/(\d+)\/bids$/, async (req, res, [id]) => [200, q('SELECT id,name,phone,email,amount,paid,status,updated_at FROM bids WHERE auction_id=? ORDER BY amount DESC, updated_at ASC', id)]);
admin('GET', /^\/api\/admin\/outbox$/, async () => [200, q('SELECT * FROM outbox ORDER BY id DESC LIMIT 100')]);
admin('GET', /^\/api\/admin\/auctions$/, async () => [200, q(`SELECT a.*, u.username, u.name AS user_name, u.contact AS user_contact, u.email AS user_email,
  (SELECT COUNT(*) FROM bids b WHERE b.auction_id = a.id AND b.status IN ('held','won')) AS participants,
  (SELECT MAX(b.amount) FROM bids b WHERE b.auction_id = a.id AND b.status IN ('held','won')) AS top_bid
  FROM auctions a LEFT JOIN users u ON u.id = a.user_id
  ORDER BY CASE a.status WHEN 'pending' THEN 0 WHEN 'open' THEN 1 ELSE 2 END, a.id DESC`)]);
admin('GET', /^\/api\/admin\/users$/, async () => [200, q('SELECT id,username,role,name,gym_name,contact,email,created_at FROM users ORDER BY id DESC LIMIT 200')]);
admin('POST', /^\/api\/admin\/auctions\/(\d+)\/approve$/, async (req, res, [id]) => { // 선수 등록 신청 승인
  const a = one('SELECT * FROM auctions WHERE id=?', id);
  if (!a) throw fail('없는 경매입니다.', 404);
  if (a.status !== 'pending') throw fail('승인 대기 중인 경매만 승인할 수 있습니다.');
  if (new Date(a.deadline) < new Date()) throw fail('마감 일시가 지난 신청입니다. 관리자 화면에서 마감을 다시 열고 승인하세요.');
  run("UPDATE auctions SET status='open' WHERE id=?", id);
  return [200, { id: +id, status: 'open' }];
});
admin('POST', /^\/api\/admin\/auctions\/(\d+)\/reject$/, async (req, res, [id]) => { // 신청 반려
  const a = one('SELECT * FROM auctions WHERE id=?', id);
  if (!a || a.status !== 'pending') throw fail('반려할 수 있는 신청이 아닙니다.');
  run("UPDATE auctions SET status='rejected' WHERE id=?", id);
  return [200, { id: +id, status: 'rejected' }];
});
admin('POST', /^\/api\/admin\/auctions$/, async (req) => {
  const b = await body(req);
  if (!b.fighter || !b.deadline || !b.event) throw fail('선수명, 대회명, 마감일시는 필수입니다.');
  const id = run('INSERT INTO auctions(fighter,gym,event,event_date,deadline,slots,min_bid,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)', b.fighter, b.gym || '', b.event, b.event_date || '', new Date(b.deadline).toISOString(), +b.slots || 20, +b.min_bid || 300000, 'open', now()).lastInsertRowid;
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
