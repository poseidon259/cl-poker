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
    Object.assign(this, { table, name, token: crypto.randomUUID(), states: [], errors: [], auto: false, actions: 0 });
  }
  async connect() {
    this.ws = new WebSocket(`${BASE.replace("http", "ws")}/api/tables/${this.table}/ws`);
    await new Promise((r, j) => { this.ws.onopen = r; this.ws.onerror = () => j(new Error("Không nối được")); });
    this.ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === "error") return this.errors.push(m.message);
      this.s = m;
      this.check(m, e.data);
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
      if (s?.hole && i !== m.you) assert(shown.has(s.id), "Lộ bài người khác");
    });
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
const post = (smallBlind, startingStack) =>
  fetch(BASE + "/api/tables", { method: "POST", body: JSON.stringify({ smallBlind, startingStack }) });
const newTable = async (sb = 5, stack = 1000) => (await (await post(sb, stack)).json()).id;
const chips = (s) => s.seats.reduce((a, x) => a + (x?.stack ?? 0), 0) + (s.hand && !s.hand.done ? s.hand.pot : 0);
const seated = (table, names) => Promise.all(names.map(async (n) => (await new Client(table, n).connect()).join()));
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
    for (const [sb, stack] of [[3, 1000], [5, 99], [1, 1e7], [1, 200.5], ["5", 1000], [undefined, undefined]])
      assert.equal((await post(sb, stack)).status, 400);
    for (const [sb, stack] of [[1, 200], [2, 777], [5, 5000]]) {
      const [a, b] = await seated(await newTable(sb, stack), ["An", "Bình"]);
      await a.until((s) => s.hand && !s.hand.done);
      assert.deepEqual(a.s.blinds, [sb, sb * 2]);
      assert.equal(a.s.hand.pot, sb * 3);
      assert.equal(chips(a.s), stack * 2);
      a.close(); b.close();
    }
    ok("blind 1/2, 2/4, 5/10 và chip ban đầu tùy chỉnh; cấu hình sai bị từ chối");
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
