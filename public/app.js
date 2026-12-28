const $ = (s) => document.querySelector(s);
const fmt = (n) => n.toLocaleString("vi-VN");
const RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
const SUITS = ["♣", "♦", "♥", "♠"];
const SUIT_NAMES = ["chuồn", "rô", "cơ", "bích"];
const CATEGORY = {
  "high-card": "Mậu thầu",
  pair: "Đôi",
  "two-pair": "Hai đôi",
  "three-of-a-kind": "Ba lá",
  straight: "Sảnh",
  flush: "Thùng",
  "full-house": "Cù lũ",
  "four-of-a-kind": "Tứ quý",
  "straight-flush": "Thùng phá sảnh",
};

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

// ------------------------------------------------------------ lưu trên máy

const memory = {};
function load(key) {
  try { return localStorage.getItem(key) ?? memory[key]; } catch { return memory[key]; }
}
function save(key, value) {
  memory[key] = value;
  try { localStorage.setItem(key, value); } catch { /* chế độ riêng tư */ }
}
let token = load("poker-token");
if (!token) {
  token = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
  save("poker-token", token);
}

// ------------------------------------------------------------ điều hướng

const tableId = location.pathname.match(/^\/t\/([a-z0-9]{12})$/)?.[1];

// Chip ban đầu mặc định là 100 big blind, cho đến khi người dùng tự nhập số khác.
let stackEdited = false;
const blindChoice = () => $("#create").elements.blind.value;
const bigBlind = () => (blindChoice() === "custom" ? +$("#bb").value : +blindChoice());
function updateStack() {
  const custom = blindChoice() === "custom";
  $("#custom-blind").hidden = !custom;
  $("#bb").disabled = !custom; // ô đang ẩn thì không kiểm tra
  const bb = bigBlind();
  const ok = Number.isInteger(bb) && bb >= 2 && bb <= 10000;
  $("#bb-note").textContent = ok
    ? `Mức blind ${fmt(Math.floor(bb / 2))}/${fmt(bb)}.`
    : "Nhập số nguyên từ 2 đến 10.000.";
  if (!ok) {
    $("#stack-bb").textContent = "";
    return;
  }
  $("#stack").min = bb * 10;
  if (!stackEdited) $("#stack").value = bb * 100;
  $("#stack-bb").textContent =
    `Bằng ${fmt(Math.floor(+$("#stack").value / bb))} big blind. Tối thiểu ${fmt(bb * 10)} chip.`;
}
for (const r of $("#create").elements.blind) r.onchange = () => {
  updateStack();
  if (blindChoice() === "custom") $("#bb").select();
};
$("#bb").oninput = updateStack;
$("#stack").oninput = () => { stackEdited = true; updateStack(); };
updateStack();

$("#create").onsubmit = async (e) => {
  e.preventDefault();
  const button = $("#create button");
  button.disabled = true;
  $("#home-error").textContent = "";
  try {
    const r = await fetch("/api/tables", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, bigBlind: bigBlind(), startingStack: +$("#stack").value }),
    });
    if (!r.ok) throw new Error();
    location.href = "/t/" + (await r.json()).id;
  } catch {
    $("#home-error").textContent = "Chưa tạo được bàn. Hãy kiểm tra mạng rồi thử lại.";
    button.disabled = false;
  }
};

function showHome() {
  $("#home").hidden = false;
  // 10 J Q K A bích
  $("#fan").replaceChildren(...[8, 9, 10, 11, 12].map((r, i) => {
    const c = cardEl(r * 4 + 3);
    c.style.setProperty("--i", i - 2);
    return c;
  }));
}
async function openTable() {
  try {
    const r = await fetch("/api/tables/" + tableId);
    if (r.ok && !(await r.json()).exists) {
      showHome();
      $("#home-error").textContent = "Bàn này không còn nữa. Bạn có thể tạo bàn mới.";
      return;
    }
  } catch { /* mất mạng: connect() sẽ tự thử lại */ }
  $("#game").hidden = false;
  $("#name").value = load("poker-name") ?? "";
  connect();
}

// ------------------------------------------------------------ kết nối

let ws, retry = 0, pongTimer;
function connect() {
  const socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/tables/${tableId}/ws`);
  ws = socket;
  socket.onopen = () => socket.send(JSON.stringify({ type: "hello", token }));
  socket.onmessage = (e) => {
    clearTimeout(pongTimer);
    if (e.data === "pong") return;
    const msg = JSON.parse(e.data);
    if (msg.type === "error") return toast(msg.message);
    if (msg.type === "chat") return onChat(msg);
    if (msg.type === "history") return onHistory(msg);
    retry = 0;
    $("#offline").hidden = true;
    onState(msg);
  };
  socket.onclose = () => {
    if (ws !== socket) return;
    clearTimeout(pongTimer);
    $("#offline").hidden = false;
    $("#actions").hidden = true;
    setTimeout(connect, Math.min(8000, 500 * 2 ** retry++));
  };
}
function send(msg) {
  if (ws?.readyState === 1) ws.send(JSON.stringify(msg));
}
setInterval(() => {
  if (ws?.readyState !== 1) return;
  ws.send("ping");
  clearTimeout(pongTimer);
  const socket = ws;
  pongTimer = setTimeout(() => socket.close(), 8000);
}, 20000);

// ------------------------------------------------------------ trạng thái

let S = null;
let receivedAt = 0;
let shownBoard = 0; // số lá chung đang hiện, để mở dần khi all-in
let revealTimer = null;
let heldHand = null; // ván vừa xong, chờ hiệu ứng gom chip rồi mới hiện kết quả
let holdTimer = null;
const revealing = () => !!S.hand?.done && (shownBoard < S.hand.board.length || heldHand === S.hand.no);
function hold(ms) {
  heldHand = S.hand.no;
  clearTimeout(holdTimer);
  holdTimer = setTimeout(() => { heldHand = null; render(); }, ms);
}

function onState(s) {
  const sameHand = S?.hand && s.hand && S.hand.no === s.hand.no;
  const first = S === null;
  const justDone = sameHand && !S.hand.done && s.hand.done;
  S = s;
  receivedAt = performance.now();
  const target = s.hand?.board.length ?? 0;
  if (!sameHand) {
    clearTimeout(revealTimer);
    revealTimer = null;
    shownBoard = 0;
  }
  if (first || !s.hand?.done) shownBoard = target;
  else if (!revealTimer && shownBoard < target) revealTimer = setTimeout(reveal, 900);
  if (justDone && !revealTimer && fxOn()) hold(750);
  render();
}
function reveal() {
  shownBoard = shownBoard === 0 ? 3 : shownBoard + 1;
  if (shownBoard === S.hand.board.length && fxOn()) hold(600);
  revealTimer = shownBoard < S.hand.board.length ? setTimeout(reveal, 1000) : null;
  render();
}
const left = (ms) => Math.max(0, ms - (performance.now() - receivedAt));

// ------------------------------------------------------------ hiệu ứng

const calm = matchMedia("(prefers-reduced-motion: reduce)");
const fxOn = () => !calm.matches && !document.hidden;
const EASE = "cubic-bezier(.2,.75,.25,1)";
const DEAL_GAP = 70;

/** Tâm của phần tử, tính theo khung bàn chơi. */
function centerOf(e) {
  const a = e.getBoundingClientRect(), b = $("#stage").getBoundingClientRect();
  return [a.left + a.width / 2 - b.left, a.top + a.height / 2 - b.top];
}
/** Cho một bản sao tạm bay từ điểm này sang điểm khác rồi biến mất. */
function fly(node, from, to, { delay = 0, duration = 320, fade = false } = {}) {
  node.classList.add("fly");
  $("#fx").append(node);
  const at = ([x, y]) => `translate(${x}px, ${y}px) translate(-50%, -50%)`;
  const run = node.animate(
    [{ transform: at(from), opacity: 1 }, { transform: at(to) + (fade ? " rotate(50deg) scale(.7)" : ""), opacity: fade ? 0 : 1 }],
    { delay, duration, easing: EASE, fill: "both" },
  );
  node.style.visibility = "hidden";
  setTimeout(() => (node.style.visibility = ""), delay);
  run.finished.catch(() => {}).then(() => node.remove());
}
const chipPill = (n) => el("div", "bet", fmt(n));

function dealIn(card, delay) {
  const [x, y] = centerOf(card), [cx, cy] = centerOf($("#board"));
  card.animate(
    [{ transform: `translate(${cx - x}px, ${cy - y}px) rotate(-120deg) scale(.6)`, opacity: 0 }, { opacity: 1, offset: 0.25 }, { transform: "none", opacity: 1 }],
    { delay, duration: 340, easing: EASE, fill: "backwards" },
  );
}
function flipIn(card, delay) {
  card.animate(
    [{ transform: "perspective(400px) rotateY(-90deg) scale(1.08)" }, { transform: "none" }],
    { delay, duration: 260, easing: "ease-out", fill: "backwards" },
  );
}
/** Đổi số, đếm dần khi được yêu cầu. Gọi lại với cùng số đích thì không làm lại từ đầu. */
function setNumber(e, value, count) {
  if (e._target === value) return;
  const from = e._target;
  e._target = value;
  cancelAnimationFrame(e._raf);
  if (!count || from === undefined || !fxOn()) return setText(e, fmt(value));
  const t0 = performance.now() + 420;
  const step = (now) => {
    const k = Math.min(1, Math.max(0, (now - t0) / 500));
    setText(e, fmt(Math.round(from + (value - from) * (1 - (1 - k) ** 3))));
    if (k < 1) e._raf = requestAnimationFrame(step);
  };
  e._raf = requestAnimationFrame(step);
}

// ------------------------------------------------------------ vẽ bàn

function cardEl(card, small) {
  const suit = card & 3;
  const e = el("div", "card" + (small ? " small" : "") + (suit === 1 || suit === 2 ? " red" : ""));
  e.append(RANKS[card >> 2], el("i", "", SUITS[suit] + "\uFE0E"));
  e.setAttribute("role", "img");
  e.setAttribute("aria-label", `${RANKS[card >> 2]} ${SUIT_NAMES[suit]}`);
  return e;
}
function backEl(small) {
  const e = el("div", "card back" + (small ? " small" : ""));
  e.setAttribute("role", "img");
  e.setAttribute("aria-label", "Bài úp");
  return e;
}

// Ẩn bài của mình trên màn hình này, phòng người ngồi cạnh nhìn thấy.
let hideMine = load("poker-hide") === "1";
$("#peek").onclick = () => {
  hideMine = !hideMine;
  save("poker-hide", hideMine ? "1" : "0");
  render();
};
for (const b of document.querySelectorAll("[data-show]")) b.onclick = () => send({ type: "show", cards: +b.dataset.show });

// Các phần tử của bàn được giữ lại và chỉ sửa phần thay đổi, để hiệu ứng không bị ngắt.
const slots = Array.from({ length: 5 }, () => el("div", "slot"));
$("#board").append(...slots);
const seatEls = Array.from({ length: 6 }, () => {
  const e = {
    box: el("div", "seat"), head: el("div", "head"), avatar: el("div", "avatar"), initial: el("span"), hole: el("div", "hole"), plate: el("div", "plate"),
    name: el("b"), stack: el("span"), status: el("em"), timer: el("div", "timer"),
    dealer: el("div", "dealer", "D"), bubble: el("div", "bubble"), label: el("div", "label"), bet: el("div", "bet"),
    cards: [], turn: null,
  };
  e.dealer.title = "Dealer";
  e.plate.append(e.name, e.stack, e.status, e.timer);
  e.avatar.innerHTML = '<svg viewBox="0 0 60 60" aria-hidden="true"><circle cx="30" cy="30" r="28" pathLength="1"/></svg>';
  e.ring = e.avatar.querySelector("circle");
  e.avatar.append(e.initial);
  e.head.append(e.avatar, e.hole);
  e.box.append(e.head, e.plate, e.dealer, e.bubble, e.label);
  $("#seats").append(e.box, e.bet);
  return e;
});

/** Những gì đang hiện trên màn hình, để biết điều gì vừa thay đổi. */
let drawn = null;

const ACTION = {
  fold: () => "Bỏ bài", check: () => "Check",
  call: (a) => `Theo ${fmt(a.put)}`, bet: (a) => `Cược ${fmt(a.to)}`, raise: (a) => `Tố ${fmt(a.to)}`,
};

const TONES = ["#6d3f73", "#2f5f86", "#8a4b2c", "#2d6a5f", "#7a3346", "#4a5390"];

/** Ví dụ "Đôi K, chờ thùng". */
function hintText(h) {
  if (!h) return "";
  const name = CATEGORY[h.category] + (h.rank === null ? "" : " " + RANKS[h.rank - 2]);
  return [name, h.flushDraw && "chờ thùng", h.straightDraw && "chờ sảnh"].filter(Boolean).join(", ");
}

/** Các lá cần hiện ở một ghế. */
function holeOf(s, i, bestCards) {
  const { hand, you } = S;
  const me = i === you;
  const playing = s.inHand && !s.folded;
  if (!s.inHand || !(playing || me || s.showing)) return [];
  const shown = hand.result?.shown.some((x) => x.id === s.id) ? 3 : s.showing;
  if (!s.hole) return hand.done ? [] : [{ card: null }, { card: null }];
  return s.hole.map((c, k) => {
    const isPublic = !!(shown & (1 << k));
    const card = c === null || (me && hideMine && !isPublic) ? null : c;
    const best = playing && bestCards.has(c) && card !== null;
    return { card, best, dim: playing ? bestCards.size > 0 && !best : !isPublic };
  });
}

function render() {
  const { hand, seats, you } = S;
  const fx = drawn !== null && fxOn();
  const waiting = revealing();
  const result = waiting ? null : hand?.result;
  const newHand = !!hand && drawn?.no !== hand.no;
  const last = hand?.last && (newHand || drawn?.lastTurn !== hand.last.turn) ? hand.last : null;
  const winnings = new Map();
  if (hand?.result) {
    const { pots, refund } = hand.result;
    for (const w of pots.flatMap((p) => p.winners)) winnings.set(w.id, (winnings.get(w.id) ?? 0) + w.amount);
    if (waiting && refund) winnings.set(refund.id, (winnings.get(refund.id) ?? 0) + refund.amount);
  }
  const bestCards = new Set(
    result?.shown.filter((x) => result.pots[0].winners.some((w) => w.id === x.id)).flatMap((x) => x.best),
  );
  const oldBets = drawn && !newHand ? drawn.bets : [];
  let delay = 0; // các bước nối tiếp nhau: cược, gom chip, mở bài

  setText($("#info"), `Blind ${S.blinds.map(fmt).join("/")}`);
  setText($("#pot"), hand ? fmt(hand.pot) : "");
  $("#pot").classList.toggle("off", !hand);

  // Vị trí ghế phải đúng trước khi đo đường bay.
  seatEls.forEach((e, i) => {
    const pos = "p" + ((i - (you ?? 0) + 6) % 6);
    if (e.pos === pos) return;
    if (e.pos) for (const x of [e.box, e.bet]) x.classList.remove(e.pos);
    for (const x of [e.box, e.bet]) x.classList.add(pos);
    e.pos = pos;
  });

  if (last) {
    const i = seats.findIndex((s) => s?.id === last.id);
    if (i >= 0) {
      const e = seatEls[i];
      setText(e.label, last.allIn ? "All-in" : ACTION[last.kind](last));
      e.label.className = "label " + (last.allIn ? "allin" : last.kind);
      if (drawn) e.label.animate(
        [{ opacity: 0, transform: "translate(-50%, 6px)" }, { opacity: 1, transform: "translate(-50%, 0)", offset: 0.1 }, { opacity: 1, offset: 0.8 }, { opacity: 0, transform: "translate(-50%, 0)" }],
        { duration: 1700 },
      );
      if (fx && last.put > 0) {
        fly(chipPill(last.put), centerOf(e.plate), centerOf(e.bet), { duration: 260 });
        delay = 220;
        oldBets[i] = last.to;
      }
      if (fx && last.kind === "fold" && i !== you)
        for (const k of [0, 1]) fly(backEl(true), centerOf(e.hole), centerOf($("#board")), { delay: k * 60, duration: 420, fade: true });
    }
  }

  // Hết vòng cược: gom chip về pot.
  const streetEnded = !!hand && !newHand && drawn && (hand.board.length > drawn.dealt || (hand.done && !drawn.done));
  if (fx && streetEnded && oldBets.some(Boolean)) {
    oldBets.forEach((n, i) => n && fly(chipPill(n), centerOf(seatEls[i].bet), centerOf($("#pot")), { delay }));
    delay += 280;
  }

  // Bài chung.
  slots.forEach((slot, k) => {
    const c = hand && k < shownBoard ? hand.board[k] : null;
    if (slot._card !== c) {
      slot._card = c;
      slot.replaceChildren(...(c === null ? [] : [cardEl(c)]));
      if (c !== null && fx) {
        flipIn(slot.firstChild, delay);
        delay += 110;
      }
    }
    slot.firstChild?.classList.toggle("dim", bestCards.size > 0 && !bestCards.has(c));
    slot.firstChild?.classList.toggle("best", bestCards.has(c));
  });

  const award = !!result && drawn?.awarded !== hand.no;
  const dealOrder = hand ? seats.map((s, i) => i).filter((i) => seats[i]?.inHand)
    .sort((a, b) => ((a - hand.buttonSeat + 5) % 6) - ((b - hand.buttonSeat + 5) % 6)) : [];

  seats.forEach((s, i) => {
    const e = seatEls[i];
    const me = i === you;
    const playing = !!s?.inHand && !s.folded;
    const won = !!s && !!result && winnings.has(s.id);
    const flags = { me, empty: !s, turn: !!s?.toAct, win: won, out: !!s && (s.sittingOut || (s.inHand && s.folded)) };
    for (const [k, v] of Object.entries(flags)) e.box.classList.toggle(k, v);

    // Bài trên tay.
    const want = s ? holeOf(s, i, bestCards) : [];
    if (newHand || e.cards.length !== want.length || e.id !== s?.id) {
      e.hole.replaceChildren();
      e.cards = [];
    }
    want.forEach((w, k) => {
      const key = String(w.card);
      const old = e.cards[k];
      if (old?.key !== key) {
        const node = w.card === null ? backEl(!me) : cardEl(w.card, !me);
        if (old) old.node.replaceWith(node);
        else e.hole.append(node);
        e.cards[k] = { key, node };
        if (fx && newHand && !hand.done) dealIn(node, (k * dealOrder.length + dealOrder.indexOf(i)) * DEAL_GAP);
        else if (fx) flipIn(node, k * 90);
      }
      e.cards[k].node.classList.toggle("dim", !!w.dim);
      e.cards[k].node.classList.toggle("best", !!w.best);
    });
    const sameSeat = e.id === s?.id;
    e.id = s?.id;

    if (!s) {
      setText(e.name, "Trống");
      setText(e.initial, "");
      setText(e.stack, "");
      setText(e.status, "");
      e.stack._target = undefined;
    } else {
      const stack = s.stack - (waiting ? (winnings.get(s.id) ?? 0) : 0);
      setText(e.name, s.name);
      setText(e.initial, [...s.name][0].toUpperCase());
      e.avatar.style.setProperty("--tone", TONES[i]);
      if (!sameSeat) e.stack._target = undefined;
      setNumber(e.stack, stack, award && won);
      const best = result?.shown.find((x) => x.id === s.id);
      const hint = me && !hideMine && !waiting && !hand?.done ? hintText(hand?.hint) : "";
      setText(e.status, s.leaving ? "Đang rời bàn"
        : best ? CATEGORY[best.category]
        : s.showing ? "Cho xem bài"
        : !s.online ? "Mất mạng"
        : s.sittingOut ? "Tạm nghỉ"
        : playing && stack === 0 ? "All-in"
        : s.inHand && s.folded ? "Bỏ bài"
        : s.stack === 0 ? "Hết chip"
        : !S.started && S.hostSeat === i ? "Chủ bàn" : hint);
      if (award && won && fx)
        fly(chipPill(winnings.get(s.id)), centerOf($("#pot")), centerOf(e.plate), { delay: 60, duration: 520 });
    }

    // Đồng hồ của lượt đang chờ.
    const turn = s?.toAct ? hand.turn : null;
    if (e.turn !== turn) {
      e.turn = turn;
      e.clock?.cancel();
      const ms = left(S.deadlineIn ?? 0);
      e.ringClock?.cancel();
      e.clock = e.ringClock = null;
      if (turn !== null) {
        const part = ms / S.turnMs, timing = { duration: Math.max(1, ms), fill: "forwards" };
        e.clock = e.timer.animate([{ transform: `scaleX(${part})` }, { transform: "scaleX(0)" }], timing);
        e.ringClock = e.ring.animate([{ strokeDashoffset: 1 - part }, { strokeDashoffset: 1 }], timing);
      }
    }

    const bubble = s && !me ? bubbles.get(s.id) : null;
    e.bubble.hidden = !bubble;
    if (bubble) setText(e.bubble, bubble);
    e.dealer.hidden = !s || !hand || hand.buttonSeat !== i;

    const bet = s && hand && !hand.done ? s.bet : 0;
    e.bet.classList.toggle("off", !bet);
    setText(e.bet, bet ? fmt(bet) : "");
    if (fx && bet && (last?.id === s.id || newHand))
      e.bet.animate([{ opacity: 0 }, { opacity: 1 }], { delay: newHand ? 0 : 200, duration: 80, fill: "backwards" });
  });

  drawn = {
    no: hand?.no, lastTurn: hand?.last?.turn, dealt: hand?.board.length ?? 0, done: !!hand?.done,
    bets: seats.map((s) => (s && hand && !hand.done ? s.bet : 0)),
    awarded: result ? hand.no : drawn?.awarded,
  };

  // Khi đang mở dần bài all-in, giữ nguyên bảng cũ để không lộ kết quả sớm.
  if (!waiting) { renderLedger(); renderHistory(); }
  renderControls();
  tick();
}

function resultText({ pots }) {
  return pots.map((p, i) => {
    const label = pots.length === 1 ? "" : i === 0 ? " pot chính" : ` side pot ${i}`;
    return p.winners.length === 1
      ? `${p.winners[0].name} thắng${label} ${fmt(p.winners[0].amount)}`
      : `${p.winners.map((w) => w.name).join(", ")} chia${label} ${fmt(p.amount)}`;
  }).join(". ");
}

function setText(e, text) { if (e.textContent !== text) e.textContent = text; }

/** Cập nhật đồng hồ và dòng thông báo giữa bàn. */
function tick() {
  if (!S) return;
  $("#stage").classList.toggle("urgent", S.deadlineIn !== null && left(S.deadlineIn) < 8000);
  const { hand } = S;
  const mine = S.you !== null && S.seats[S.you].toAct;
  let text = "";
  if (hand?.done && revealing()) text = shownBoard < hand.board.length ? "All-in, đang mở bài…" : "";
  else if (hand?.done && hand.result && (S.nextHandIn === null || left(S.nextHandIn) > 1500)) text = resultText(hand.result);
  else if (hand && !hand.done) text = mine ? "Đến lượt bạn" : "";
  else if (S.nextHandIn !== null) text = "Sắp chia bài…";
  else if (!S.started && S.readyCount >= 2) text = S.canStart ? "Đã đủ người, bạn có thể bắt đầu" : "Đang chờ chủ bàn bắt đầu";
  else text = "Đang chờ thêm người chơi";
  setText($("#message"), text);
  $("#chat-turn").hidden = !mine;
  document.title = mine ? "Đến lượt bạn!" : "Bàn Poker";
}
setInterval(tick, 200);

// ------------------------------------------------------------ điều khiển

let raiseTurn = null;
let noticeAction = null;
function renderControls() {
  const { hand, you } = S;
  const seat = you === null ? null : S.seats[you];
  const legal = hand?.legal;
  $("#leave").hidden = !seat || seat.leaving;
  $("#sit").hidden = !seat || seat.sittingOut || seat.stack === 0;
  $("#sit").textContent = "Tạm nghỉ";
  $("#join").hidden = !!seat;
  $("#chat-form").hidden = !seat;
  $("#actions").hidden = !legal;
  $("#peek").hidden = !seat?.inHand;
  $("#peek").textContent = hideMine ? "Hiện bài" : "Ẩn bài";
  $("#show").hidden = !(seat?.inHand && hand.done && seat.showing !== 3 &&
    !revealing() && !hand.result.shown.some((x) => x.id === seat.id));

  if (!$("#show").hidden) {
    const [first, second, both] = document.querySelectorAll("[data-show]");
    [first, second].forEach((b, k) => {
      const c = seat.hole[k];
      b.hidden = !!(seat.showing & (1 << k));
      b.textContent = hideMine ? `Lá ${k + 1}` : RANKS[c >> 2] + SUITS[c & 3] + "\uFE0E";
    });
    both.hidden = seat.showing !== 0;
  }

  let notice = null;
  if (seat && !legal) {
    const active = seat.inHand && hand && !hand.done;
    if (seat.leaving) notice = ["Bạn sẽ rời bàn khi ván này kết thúc.", "Ở lại", { type: "join" }];
    else if (seat.stack === 0 && !active && !revealing())
      notice = ["Bạn đã hết chip.", `Nhận thêm ${fmt(S.startingStack)} chip`, { type: "rebuy" }];
    else if (seat.sittingOut) notice = ["Bạn đang tạm nghỉ.", "Chơi tiếp", { type: "sitOut", value: false }];
    else if (S.canStart && S.readyCount >= 2)
      notice = [`${S.readyCount} người đã vào bàn.`, "Bắt đầu", { type: "start" }];
    else if (!S.started && S.readyCount >= 2) notice = ["Chủ bàn sẽ bấm bắt đầu khi đủ người."];
    else if (hand && !hand.done && !seat.inHand) notice = ["Bạn sẽ được chia bài ở ván sau."];
    else if (S.seats.filter(Boolean).length === 1) notice = ["Gửi link mời cho bạn bè để bắt đầu."];
  }
  $("#notice").hidden = !notice;
  if (notice) {
    $("#notice p").textContent = notice[0];
    $("#notice button").hidden = !notice[1];
    $("#notice button").textContent = notice[1] ?? "";
    noticeAction = notice[2];
  }

  if (!legal) return;
  $("#call").textContent = legal.canCheck ? "Check"
    : legal.callAmount === seat.stack ? `All-in ${fmt(legal.callAmount)}` : `Theo ${fmt(legal.callAmount)}`;
  $("#sizing").hidden = $("#raise").hidden = !legal.raise;
  for (const b of document.querySelectorAll("#buttons button")) b.disabled = false;
  if (legal.raise && raiseTurn !== hand.turn) {
    raiseTurn = hand.turn;
    for (const e of [$("#amount-range"), $("#amount")]) {
      e.min = legal.raise.min;
      e.max = legal.raise.max;
    }
    setAmount(legal.raise.min);
    showExact(false);
    for (const b of document.querySelectorAll("[data-size]")) b.setAttribute("aria-pressed", b.dataset.size === "min");
  }
}

let amount = 0;
function setAmount(value, keepInput) {
  const { hand, seats, you } = S;
  const r = hand?.legal?.raise;
  if (!r) return;
  amount = Math.min(r.max, Math.max(r.min, Math.round(value) || r.min));
  $("#amount-range").value = amount;
  if (!keepInput) $("#amount").value = amount;
  $("#raise").textContent = amount === seats[you].bet + seats[you].stack ? `All-in ${fmt(amount)}`
    : hand.currentBet === 0 ? `Cược ${fmt(amount)}` : `Tố lên ${fmt(amount)}`;
}
function showExact(open) {
  $("#exact").hidden = !open;
  $("#presets").hidden = open;
}
$("#custom").onclick = () => {
  for (const b of document.querySelectorAll("[data-size]")) b.setAttribute("aria-pressed", false);
  showExact(true);
  $("#amount-range").focus();
};
$("#exact-done").onclick = () => { showExact(false); $("#raise").focus(); };
$("#amount-range").oninput = (e) => setAmount(+e.target.value);
$("#amount").oninput = (e) => setAmount(+e.target.value, true);
$("#amount").onchange = (e) => setAmount(+e.target.value);
for (const b of document.querySelectorAll("[data-size]"))
  b.onclick = () => {
    const { hand } = S;
    const pot = hand.pot + hand.legal.callAmount;
    const f = { min: 0, half: 0.5, pot: 1, max: Infinity }[b.dataset.size];
    setAmount(f === Infinity ? hand.legal.raise.max : f === 0 ? hand.legal.raise.min : hand.currentBet + pot * f);
    for (const x of document.querySelectorAll("[data-size]")) x.setAttribute("aria-pressed", x === b);
  };

function act(action) {
  for (const b of document.querySelectorAll("#buttons button")) b.disabled = true;
  send({ type: "action", turn: S.hand.turn, action });
}
$("#fold").onclick = () => act({ type: "fold" });
$("#call").onclick = () => act({ type: S.hand.legal.canCheck ? "check" : "call" });
$("#raise").onclick = () => act({ type: "raise", to: amount });
$("#notice button").onclick = () => noticeAction && send(noticeAction);
$("#sit").onclick = () => send({ type: "sitOut", value: true });
$("#leave").onclick = () => $("#leave-dialog").showModal();
$("#leave-dialog").onclose = (e) => {
  if (e.target.returnValue === "yes") send({ type: "leave" });
  e.target.returnValue = "";
};
$("#join").onsubmit = (e) => {
  e.preventDefault();
  const name = $("#name").value.trim();
  save("poker-name", name);
  send({ type: "join", name });
};
function toggleMenu(open) {
  $("#menu").hidden = !open;
  $("#menu-open").setAttribute("aria-expanded", open);
}
$("#menu-open").onclick = () => toggleMenu($("#menu").hidden);
document.addEventListener("click", (e) => { if (!e.target.closest("#menu-open")) toggleMenu(false); });
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("#menu").hidden) { toggleMenu(false); $("#menu-open").focus(); }
});
$("#invite").onclick = async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    toast("Đã sao chép link mời");
  } catch {
    toast(location.href);
  }
};

// ------------------------------------------------------------ lời/lỗ và lịch sử

const signed = (n) => (n > 0 ? "+" : n < 0 ? "−" : "") + fmt(Math.abs(n));
const tone = (n) => (n > 0 ? "up" : n < 0 ? "down" : "");
function renderLedger() {
  const rows = [...S.ledger].sort((a, b) => b.net - a.net).map((a) => {
    const tr = el("tr");
    const name = el("td", "", a.name + (a.you ? " (bạn)" : ""));
    name.append(el("small", "", `${a.hands} ván, thắng ${a.wins}${a.seated ? "" : ", đã rời bàn"}`));
    const bought = el("td", "", fmt(a.bought));
    if (a.returned) bought.append(el("small", "", `trả lại ${fmt(a.returned)}`));
    tr.append(name, bought, el("td", "", fmt(a.stack)), el("td", tone(a.net), signed(a.net)));
    return tr;
  });
  if (!rows.length) {
    const td = el("td", "", "Chưa có ai vào bàn.");
    td.colSpan = 4;
    rows.push(el("tr"));
    rows[0].append(td);
  }
  $("#ledger tbody").replaceChildren(...rows);
}

let history = [];
let historyDirty = true;
function onHistory({ reset, items }) {
  const nos = new Set(items.map((x) => x.no));
  history = reset ? items : [...history.filter((x) => !nos.has(x.no)), ...items].slice(-30);
  historyDirty = true;
  // Trạng thái bàn luôn đến ngay sau đó và sẽ vẽ lại danh sách.
}
function mini(cards) {
  const e = el("span", "mini");
  for (const c of cards) {
    const suit = c & 3;
    e.append(el("span", suit === 1 || suit === 2 ? "red" : "", RANKS[c >> 2] + SUITS[suit] + "\uFE0E"));
  }
  return e;
}
function renderHistory() {
  if (!historyDirty) return;
  historyDirty = false;
  const items = history.toReversed().map((h) => {
    const li = el("li");
    const top = el("p", "top");
    const at = new Date(h.at).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
    top.append(el("span", "", `Ván ${h.no}, ${at}`), h.board.length ? mini(h.board) : el("span", "", "Chưa mở bài chung"));
    const won = h.winners.length === 1
      ? `${h.winners[0].name} thắng pot ${fmt(h.pot)}`
      : h.winners.map((w) => `${w.name} nhận ${fmt(w.amount)}`).join(", ");
    li.append(top, el("p", "won", won));
    for (const p of [...h.players].sort((a, b) => b.net - a.net)) {
      const row = el("p");
      row.append(el("span", "who", p.name + (p.you ? " (bạn)" : "")));
      row.append(el("span", "what", p.category ? CATEGORY[p.category] : p.folded ? "Bỏ bài" : ""));
      const known = p.hole.filter((c) => c !== null);
      if (known.length) row.append(mini(known));
      row.append(el("span", "net " + tone(p.net), signed(p.net)));
      li.append(row);
    }
    return li;
  });
  $("#history").replaceChildren(...(items.length ? items : [el("li", "", "Chưa có ván nào kết thúc.")]));
}

// ------------------------------------------------------------ chat

const bubbles = new Map(); // id ghế -> tin nhắn vừa gửi, hiện cạnh người chơi
const bubbleTimers = new Map();
let unread = 0;
let lastChatId = 0;
const chatIsOpen = () => !$("#chat").hidden && !$("#talk").hidden;

function onChat({ reset, items }) {
  const list = $("#chat-list");
  const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  const isFirstLoad = lastChatId === 0;
  if (reset) list.replaceChildren();
  for (const m of items) {
    list.querySelector(".none")?.remove();
    const li = el("li");
    const time = el("time", "", new Date(m.at).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }));
    li.append(el("b", "", m.name), m.text, time);
    list.append(li);
    if (m.id > lastChatId) {
      lastChatId = m.id;
      const mine = S && S.you !== null && S.seats[S.you].id === m.seatId;
      if (!chatIsOpen() && !mine && !(reset && isFirstLoad)) unread++;
      if (!reset) showBubble(m);
    }
  }
  if (!list.children.length) list.append(el("li", "none", "Chưa có tin nhắn."));
  if (reset || atEnd) list.scrollTop = list.scrollHeight;
  showUnread();
}
function showBubble({ seatId, text }) {
  bubbles.set(seatId, text);
  clearTimeout(bubbleTimers.get(seatId));
  bubbleTimers.set(seatId, setTimeout(() => { bubbles.delete(seatId); if (S) render(); }, 5000));
  if (S) render();
}
function showUnread() {
  $("#unread").hidden = unread === 0;
  $("#unread").textContent = unread;
}
function showTab(tab) {
  for (const b of document.querySelectorAll("#tabs button")) {
    b.setAttribute("aria-selected", b.dataset.tab === tab);
    $("#" + b.dataset.tab).hidden = b.dataset.tab !== tab;
  }
  // Nút Chat hiện lại khi khung đang mở ở mục khác, để vẫn thấy số tin chưa đọc.
  toggleChat(true);
}
for (const b of document.querySelectorAll("#tabs button")) b.onclick = () => showTab(b.dataset.tab);
$("#results").onclick = () => showTab("ledger");
function toggleChat(open) {
  $("#chat").hidden = !open;
  $("#chat-open").hidden = open && !$("#talk").hidden;
  $("#chat-open").setAttribute("aria-expanded", open);
  document.body.classList.toggle("chat-open", open);
  if (chatIsOpen()) {
    unread = 0;
    showUnread();
    $("#chat-list").scrollTop = $("#chat-list").scrollHeight;
  }
}
$("#chat-open").onclick = () => { showTab("talk"); if (!$("#chat-form").hidden) $("#chat-text").focus(); };
$("#chat-close").onclick = () => { toggleChat(false); $("#chat-open").focus(); };
$("#chat-turn").onclick = () => { toggleChat(false); $("#call").focus(); };
$("#chat").onkeydown = (e) => { if (e.key === "Escape") $("#chat-close").click(); };
$("#chat-form").onsubmit = (e) => {
  e.preventDefault();
  const text = $("#chat-text").value.trim();
  if (!text || ws?.readyState !== 1) return;
  send({ type: "chat", text });
  $("#chat-text").value = "";
};
if (matchMedia("(min-width: 1100px)").matches) showTab("talk");

let toastTimer;
function toast(text) {
  $("#toast").textContent = text;
  $("#toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("#toast").hidden = true), 3500);
}

if (tableId) openTable();
else showHome();
