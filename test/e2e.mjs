// Người chơi giả lập nối vào server đang chạy. Dùng `npm run test:e2e`.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";

const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const STATE = ".wrangler/e2e";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let server;
async function startServer() {
  server = spawn(
    "npx",
    ["wrangler", "dev", "--port", PORT, "--persist-to", STATE, "--var", "TURN_MS:1200", "--var", "BETWEEN_HANDS_MS:150"],
    { stdio: ["ignore", "pipe", "pipe"], detached: true },
  );
  let log = "";
  server.stdout.on("data", (d) => (log += d));
  server.stderr.on("data", (d) => (log += d));
  server.log = () => log;
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(BASE)).ok) return; } catch { /* chưa sẵn sàng */ }
    await sleep(500);
  }
  throw new Error("Server không khởi động:\n" + log);
}
async function stopServer() {
  const done = new Promise((r) => server.once("exit", r));
  process.kill(-server.pid, "SIGTERM");
  await Promise.race([done, sleep(5000)]);
  await sleep(500);
}

class Client {
  constructor(table, name) {
    Object.assign(this, { table, name, token: crypto.randomUUID(), chat: [], history: [], errors: [], auto: false, actions: 0 });
  }
  async connect() {
    this.ws = new WebSocket(`${BASE.replace("http", "ws")}/api/tables/${this.table}/ws`);
    await new Promise((r, j) => { this.ws.onopen = r; this.ws.onerror = () => j(new Error("Không nối được")); });
    this.ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === "error") return this.errors.push(m.message);
      if (m.type === "chat") { assert(!e.data.includes(this.token)); this.chat = m.reset ? m.items : [...this.chat, ...m.items]; return; }
      if (m.type === "history") {
        assert(!e.data.includes(this.token));
        for (const h of m.items) {
          for (const p of h.players) p.hole.forEach((c, k) => assert(c === null || p.you || p.shown & (1 << k), "Lịch sử lộ bài"));
          assert.equal(h.players.reduce((a, p) => a + p.net, 0), 0);
        }
        const nos = m.items.map((h) => h.no);
        this.history = m.reset ? m.items : [...this.history.filter((h) => !nos.includes(h.no)), ...m.items];
        return;
      }
      this.s = m;
      assert.equal(m.ledger.reduce((a, x) => a + x.net, 0), 0, "Lời/lỗ không cân");
      this.check(m, e.data);
      if (this.foldAll && m.hand?.legal) this.fold(m);
      if (this.allIn && m.hand?.legal) this.shove(m);
      if (this.auto && m.hand?.legal) this.play(m);
    };
    this.send({ type: "hello", token: this.token });
    await this.until((s) => s);
    return this;
  }
  check(m, raw) {
    assert(!raw.includes(this.token) && !raw.includes('"deck"') && !raw.includes('"token"'), "Lộ bí mật");
    const shown = new Set(m.hand?.result?.shown.map((x) => x.id));
    m.seats.forEach((s, i) => {
      if (s?.hole && i !== m.you && !shown.has(s.id))
        s.hole.forEach((c, k) => assert(c === null || (m.hand.done && s.showing & (1 << k)), "Lộ bài người khác"));
    });
  }
  fold(m) { this.send({ type: "action", turn: m.hand.turn, action: { type: "fold" } }); }
  shove(m) {
    const { legal, turn } = m.hand;
    this.send({ type: "action", turn, action: legal.raise ? { type: "raise", to: legal.raise.max } : { type: legal.canCheck ? "check" : "call" } });
  }
  play(m) {
    const { legal, turn } = m.hand;
    const r = Math.random();
    let action = { type: legal.canCheck ? "check" : "call" };
    if (r < 0.15 && !legal.canCheck) action = { type: "fold" };
    else if (r < 0.4 && legal.raise) {
      const { min, max } = legal.raise;
      action = { type: "raise", to: r < 0.2 ? max : Math.min(max, min + 20) };
    }
    this.actions++;
    this.send({ type: "action", turn, action });
  }
  send(m) { this.ws.send(JSON.stringify(m)); }
  async join() { this.send({ type: "join", name: this.name }); await this.until((s) => s.you !== null); return this; }
  async until(f, ms = 15000) {
    const end = Date.now() + ms;
    while (!(this.s && f(this.s))) {
      if (Date.now() > end) throw new Error(`${this.name} chờ quá lâu: ${f}\n${JSON.stringify(this.s)}\n${this.errors}`);
      await sleep(10);
    }
    return this.s;
  }
  close() { this.ws.close(); }
}
const post = (bigBlind, startingStack, token) =>
  fetch(BASE + "/api/tables", { method: "POST", body: JSON.stringify({ bigBlind, startingStack, token }) });
const newTable = async (bb = 10, stack = 1000) => (await (await post(bb, stack)).json()).id;
const chips = (s) => s.seats.reduce((a, x) => a + (x?.stack ?? 0), 0) + (s.hand && !s.hand.done ? s.hand.pot : 0);
const seated = async (table, names, start = true) => {
  const c = await Promise.all(names.map(async (n) => (await new Client(table, n).connect()).join()));
  await c[0].until((s) => s.readyCount === names.length);
  if (start) c[0].send({ type: "start" });
  return c;
};
const wait = async (f) => { for (let i = 0; !f(); i++) { assert(i < 500, "Chờ quá lâu: " + f); await sleep(10); } };
const ok = (t) => console.log("  ✓", t);

process.on("uncaughtException", async (e) => { console.error(e); try { process.kill(-server.pid, "SIGKILL"); } catch {} process.exit(1); });
rmSync(STATE, { recursive: true, force: true });
await startServer();
try {
  {
    const id = "zzzzzzzzzzzz";
    assert.equal((await (await fetch(`${BASE}/api/tables/${id}`)).json()).exists, false);
    await assert.rejects(new Client(id, "x").connect());
    ok("bàn không tồn tại bị từ chối");
  }
  {
    for (const [sb, stack] of [[1, 1000], [0, 1000], [-10, 1000], [2.5, 1000], [10, 99], [10001, 1e6], [2, 1e7], [2, 200.5], ["10", 1000], [undefined, undefined]])
      assert.equal((await post(sb, stack)).status, 400);
    for (const [bb, sb, stack] of [[2, 1, 200], [4, 2, 777], [10, 5, 5000], [25, 12, 2500], [3, 1, 300], [10000, 5000, 1e6]]) {
      const [a, b] = await seated(await newTable(bb, stack), ["An", "Bình"]);
      await a.until((s) => s.hand && !s.hand.done);
      assert.deepEqual(a.s.blinds, [sb, bb]);
      assert.equal(a.s.hand.pot, sb + bb);
      assert.equal(chips(a.s), stack * 2);
      a.close(); b.close();
    }
    ok("blind có sẵn hoặc tự chọn, chip ban đầu tùy chỉnh; cấu hình sai bị từ chối");
  }
  {
    const host = new Client("", "Chủ");
    const { id } = await (await post(10, 1000, host.token)).json();
    host.table = id;
    const [a, b] = await seated(id, ["An", "Bình"], false);
    await host.connect();
    await a.until((s) => !s.canStart);
    a.send({ type: "start" });
    await wait(() => a.errors.length);
    await host.join();
    assert(host.s.canStart && host.s.hostSeat === host.s.you);
    await sleep(800);
    assert.equal(host.s.hand, null);
    ok("không tự bắt đầu, người khác không bấm thay chủ bàn được");
    host.close();
    await a.until((s) => s.canStart);
    await host.connect();
    await a.until((s) => !s.canStart);
    ok("chủ bàn mất kết nối thì người khác bấm được, vào lại thì lấy lại quyền");
    host.send({ type: "start" });
    await a.until((s) => s.hand?.no === 1 && s.seats.filter((x) => x?.inHand).length === 3);
    const late = await (await new Client(id, "Muộn").connect()).join();
    await late.until((s) => s.hand.no >= 2 && s.seats[s.you].inHand, 20000);
    ok("chủ bàn bấm một lần, người vào sau tự được chia ở ván kế");
    a.auto = b.auto = late.auto = false;
    const errs = a.errors.length;
    a.send({ type: "show", cards: 3 });
    if (!a.s.hand.done) await wait(() => a.errors.length > errs);
    // Mọi người bỏ bài (hết giờ) cho đến khi có người thắng mà không phải lật bài.
    for (const x of [host, a, b, late]) x.foldAll = true;
    for (const x of [host, a, b, late]) if (x.s.hand?.legal) x.fold(x.s);
    const n = a.s.hand.no;
    await a.until((s) => s.hand.no > n && s.hand.done && s.hand.result.shown.length === 0, 30000);
    const mine = a.s.seats[a.s.you].hole;
    assert.equal(b.s.seats[a.s.you].hole, null);
    a.send({ type: "show", cards: 2 });
    await b.until((s) => s.seats[a.s.you].showing === 2);
    assert.deepEqual(b.s.seats[a.s.you].hole, [null, mine[1]]);
    const before = a.errors.length;
    a.send({ type: "show", cards: 7 });
    await wait(() => a.errors.length > before);
    a.send({ type: "show", cards: 1 });
    await b.until((s) => s.seats[a.s.you].showing === 3);
    assert.deepEqual(b.s.seats[a.s.you].hole, mine);
    await wait(() => b.history.at(-1).players.some((p) => p.name === a.name && p.shown === 3));
    assert.deepEqual(b.history.at(-1).players.find((p) => p.name === a.name).hole, mine);
    assert(b.history.at(-1).players.every((p) => p.name === a.name || p.you || p.hole.every((c) => c === null)));
    assert(b.s.seats.every((s, i) => !s || i === a.s.you || i === b.s.you || s.hole === null));
    await b.until((s) => !s.hand.done);
    assert.equal(b.s.seats[a.s.you].hole, null);
    ok("cho xem bài: chỉ khi ván kết thúc, lật từng lá hoặc cả hai, chỉ lộ bài của người bấm, ván sau ẩn lại");
    for (const x of [host, a, b, late]) x.foldAll = false;
    host.send({ type: "leave" });
    await a.until((s) => s.hostSeat >= 0 && s.seats[s.hostSeat].name !== "Chủ", 20000);
    ok("chủ bàn rời thì chuyển quyền");

    a.send({ type: "chat", text: "  chào <b>mọi</b>\n người " });
    await wait(() => b.chat.length === 1);
    assert.equal(b.chat[0].text, "chào <b>mọi</b> người");
    a.send({ type: "chat", text: "quá nhanh" });
    b.send({ type: "chat", text: "ế".repeat(300) });
    b.send({ type: "chat", text: "   " });
    b.send({ type: "chat", text: { x: 1 } });
    await wait(() => a.chat.length === 2);
    const viewer = await new Client(id, "Khán giả").connect();
    viewer.send({ type: "chat", text: "x" });
    await wait(() => viewer.errors.length && viewer.chat.length === 2);
    await sleep(200);
    assert.equal([...a.chat[1].text].length, 200);
    assert.equal(a.chat.length, 2);
    ok("chat: gửi cả bàn, có lịch sử, giới hạn độ dài và tốc độ, khán giả chỉ đọc");
    [a, b, late, viewer, host].forEach((x) => x.close());
  }
  {
    const t = await newTable();
    const c = await seated(t, ["An", "Bình", "Chi", "Dũng", "Em", "Phúc"]);
    const extra = await new Client(t, "Giang").connect();
    extra.send({ type: "join", name: "Giang" });
    while (!extra.errors.length) await sleep(10);
    assert.equal(extra.s.you, null);
    ok("người thứ 7 chỉ được xem");
    c.forEach((x) => { x.auto = true; if (x.s.hand?.legal) x.play(x.s); });
    const rebuy = setInterval(() => {
      for (const x of c) if (x.s.hand?.done && x.s.seats[x.s.you].stack === 0) x.send({ type: "rebuy" });
    }, 50);
    await extra.until((s) => s.hand?.no >= 40, 180000);
    clearInterval(rebuy);
    await sleep(100);
    assert.equal(chips(extra.s) % 1000, 0);
    assert.equal(chips(extra.s), extra.s.ledger.reduce((a, x) => a + x.bought - x.returned, 0));
    assert(extra.history.length >= 30 && extra.history.every((h) => h.players.every((p) => !p.you)));
    const again = await new Client(t, "Xem").connect();
    assert.equal(again.history.length, 30);
    again.close();
    ok(`6 người chơi ${extra.s.hand.no} ván, ${c.reduce((a, x) => a + x.actions, 0)} hành động, chip khớp, không lộ bài`);
    [...c, extra].forEach((x) => x.close());
  }
  {
    const t = await newTable();
    const [a, b] = await seated(t, ["An", "Bình"]);
    await a.until((s) => s.hand);
    const [now, other] = a.s.hand.legal ? [a, b] : [b, a];
    other.send({ type: "action", turn: other.s.hand.turn, action: { type: "call" } });
    now.send({ type: "action", turn: now.s.hand.turn - 1, action: { type: "call" } });
    now.send({ type: "action", turn: now.s.hand.turn, action: { type: "raise", to: 1e9 } });
    now.send({ type: "action", turn: now.s.hand.turn, action: { type: "hack" } });
    now.send({ type: "action", turn: now.s.hand.turn, action: null });
    now.send({ type: "rebuy" });
    now.ws.send("không phải json");
    while (now.errors.length < 5 || other.errors.length < 1) await sleep(10);
    ok("hành động sai lượt, trễ hoặc sai luật bị từ chối");

    const hole = now.s.seats[now.s.you].hole;
    now.close();
    await other.until((s) => s.seats.some((x) => x && !x.online));
    await now.connect();
    assert.deepEqual(now.s.seats[now.s.you].hole, hole);
    ok("rớt mạng vào lại đúng ghế, đúng bài");

    const no = now.s.hand.no;
    await other.until((s) => s.hand.no > no || s.hand.done);
    ok("hết giờ thì tự xử lý lượt");
    await other.until((s) => s.seats.filter((x) => x?.sittingOut).length >= 1, 20000);
    await sleep(600);
    assert.equal(other.s.hand.done, true);
    assert.equal(chips(other.s), 2000);
    ok("vắng 2 ván liên tiếp thì tạm nghỉ, bàn dừng");

    now.send({ type: "sitOut", value: false });
    other.send({ type: "sitOut", value: false });
    await now.until((s) => s.hand && !s.hand.done);
    now.send({ type: "leave" });
    await other.until((s) => s.seats.filter(Boolean).length === 1);
    assert.equal(other.s.hand.done, true);
    ok("rời bàn giữa ván thì bỏ bài, người còn lại thắng");
    const left = now.s.ledger.find((x) => x.you);
    assert(!left.seated && left.hands >= 1);
    await now.join();
    const back = now.s.ledger.find((x) => x.you);
    assert.equal(now.s.seats[now.s.you].stack, left.stack);
    assert.equal(back.net, left.net);
    assert.equal(back.hands, left.hands);
    assert.equal(back.bought, left.bought);
    assert.equal(now.s.ledger.length, 2);
    ok("rời bàn rồi vào lại: nhận đúng số chip còn lại, thống kê giữ nguyên, tổng lời/lỗ luôn bằng 0");
    // Thua hết rồi rời bàn: vào lại vẫn 0 chip, phải bấm nhận thêm.
    let loser = null;
    now.auto = other.auto = false;
    for (const x of [now, other]) x.allIn = true;
    for (const x of [now, other]) x.send({ type: "sitOut", value: false });
    for (const x of [now, other]) if (x.s.hand?.legal) x.shove(x.s);
    await wait(() => (loser = [now, other].find((x) => x.s.hand?.done && x.s.seats[x.s.you]?.stack === 0)));
    loser.send({ type: "leave" });
    await loser.until((s) => s.you === null);
    await loser.join();
    assert.equal(loser.s.seats[loser.s.you].stack, 0);
    loser.send({ type: "rebuy" });
    await loser.until((s) => s.ledger.find((x) => x.you).bought === 2000);
    ok("hết chip rồi rời bàn: vào lại vẫn 0 chip, nhận thêm thì được ghi vào sổ");
    now.close(); other.close();
  }
  {
    const t = await newTable();
    const [a, b] = await seated(t, ["An", "Bình"]);
    await a.until((s) => s.hand && !s.hand.done);
    const hole = a.s.seats[a.s.you].hole;
    const no = a.s.hand.no;
    await stopServer();
    await startServer();
    await a.connect();
    await b.connect();
    if (a.s.hand.no === no) assert.deepEqual(a.s.seats[a.s.you].hole, hole);
    assert.equal(chips(a.s), 2000);
    a.auto = b.auto = true;
    for (const x of [a, b]) x.send({ type: "sitOut", value: false });
    await a.until((s) => s.hand.no >= no + 2 || s.seats.some((x) => !x || x.stack === 0));
    ok("server khởi động lại giữa ván, bàn vẫn chơi tiếp");
    a.close(); b.close();
  }
  assert(!/Uncaught|✘/.test(server.log()), server.log());
  console.log("E2E đạt");
} finally {
  await stopServer();
}
process.exit(0);
