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
if (tableId) openTable();
else $("#home").hidden = false;

// Chip ban đầu mặc định là 100 big blind, cho đến khi người dùng tự nhập số khác.
let stackEdited = false;
const smallBlind = () => +$("#create").elements.blind.value;
function updateStack() {
  const bb = smallBlind() * 2;
  $("#stack").min = bb * 10;
  if (!stackEdited) $("#stack").value = bb * 100;
  $("#stack-bb").textContent =
    `Bằng ${fmt(Math.floor(+$("#stack").value / bb))} big blind. Tối thiểu ${fmt(bb * 10)} chip.`;
}
for (const r of $("#create").elements.blind) r.onchange = updateStack;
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
      body: JSON.stringify({ token, smallBlind: smallBlind(), startingStack: +$("#stack").value }),
    });
    if (!r.ok) throw new Error();
    location.href = "/t/" + (await r.json()).id;
  } catch {
    $("#home-error").textContent = "Chưa tạo được bàn. Hãy kiểm tra mạng rồi thử lại.";
    button.disabled = false;
  }
};

async function openTable() {
  try {
    const r = await fetch("/api/tables/" + tableId);
    if (r.ok && !(await r.json()).exists) {
      $("#home").hidden = false;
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

function onState(s) {
  const sameHand = S?.hand && s.hand && S.hand.no === s.hand.no;
  const first = S === null;
  S = s;
  receivedAt = performance.now();
  const target = s.hand?.board.length ?? 0;
  if (!sameHand) {
    clearTimeout(revealTimer);
    revealTimer = null;
    shownBoard = 0;
  }
  if (first || !s.hand?.done) shownBoard = target;
  else if (!revealTimer && shownBoard < target) revealTimer = setTimeout(reveal, 700);
  render();
}
function reveal() {
  shownBoard = shownBoard === 0 ? 3 : shownBoard + 1;
  revealTimer = shownBoard < S.hand.board.length ? setTimeout(reveal, 1000) : null;
  render();
}
const left = (ms) => Math.max(0, ms - (performance.now() - receivedAt));

// ------------------------------------------------------------ vẽ bàn

function cardEl(card, small) {
  const suit = card & 3;
  const e = el("div", "card" + (small ? " small" : "") + (suit === 1 || suit === 2 ? " red" : ""));
  e.append(RANKS[card >> 2], el("i", "", SUITS[suit] + "\uFE0E"));
  e.setAttribute("role", "img");
  e.setAttribute("aria-label", `${RANKS[card >> 2]} ${SUIT_NAMES[suit]}`);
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

let drawnBoard = 0;
function render() {
  const { hand, seats, you } = S;
  const revealing = !!hand?.done && shownBoard < hand.board.length;
  const result = revealing ? null : hand?.result;
  const winnings = new Map();
  if (hand?.result) {
    const { pots, refund } = hand.result;
    for (const w of pots.flatMap((p) => p.winners)) winnings.set(w.id, (winnings.get(w.id) ?? 0) + w.amount);
    if (revealing && refund) winnings.set(refund.id, (winnings.get(refund.id) ?? 0) + refund.amount);
  }
  const bestCards = new Set(
    result?.shown.filter((x) => result.pots[0].winners.some((w) => w.id === x.id)).flatMap((x) => x.best),
  );
  const dim = (e, c) => { if (bestCards.size && !bestCards.has(c)) e.classList.add("dim"); return e; };

  $("#info").textContent = `Blind ${S.blinds.join("/")}`;
  $("#pot").textContent = hand ? `Pot ${fmt(hand.pot)}` : "";
  $("#board").replaceChildren(
    ...(hand?.board.slice(0, shownBoard) ?? []).map((c, i) => {
      const e = dim(cardEl(c), c);
      if (i >= drawnBoard) e.classList.add("new");
      return e;
    }),
  );
  drawnBoard = shownBoard;

  const nodes = [];
  seats.forEach((s, i) => {
    const pos = "p" + ((i - (you ?? 0) + 6) % 6);
    const box = el("div", `seat ${pos}`);
    const plate = el("div", "plate");
    if (!s) {
      box.classList.add("empty");
      plate.textContent = "Ghế trống";
      box.append(plate);
      nodes.push(box);
      return;
    }
    const me = i === you;
    const playing = s.inHand && !s.folded;
    if (me) box.classList.add("me");
    if (s.toAct) box.classList.add("turn");
    if (result && winnings.has(s.id)) box.classList.add("win");
    if (s.sittingOut || (s.inHand && s.folded)) box.classList.add("out");

    const hole = el("div", "hole");
    if (s.inHand && (playing || me || s.showing)) {
      const shown = hand.result?.shown.some((x) => x.id === s.id) ? 3 : s.showing;
      if (s.hole) hole.append(...s.hole.map((c, k) => {
        const isPublic = shown & (1 << k);
        if (c === null || (me && hideMine && !isPublic)) {
          const back = el("div", "card back" + (me ? "" : " small") + (playing ? "" : " dim"));
          back.setAttribute("role", "img");
          back.setAttribute("aria-label", "Bài úp");
          return back;
        }
        const e = playing ? dim(cardEl(c, !me), c) : cardEl(c, !me);
        if (!playing && !isPublic) e.classList.add("dim");
        return e;
      }));
      else if (!hand.done) hole.append(el("div", "card small back"), el("div", "card small back"));
    }
    const stack = s.stack - (revealing ? (winnings.get(s.id) ?? 0) : 0);
    plate.append(el("b", "", s.name), el("span", "", fmt(stack)));
    const best = result?.shown.find((x) => x.id === s.id);
    const status = s.leaving ? "Đang rời bàn"
      : best ? CATEGORY[best.category]
      : s.showing ? "Cho xem bài"
      : !s.online ? "Mất mạng"
      : s.sittingOut ? "Tạm nghỉ"
      : playing && stack === 0 ? "All-in"
      : s.inHand && s.folded ? "Bỏ bài"
      : s.stack === 0 ? "Hết chip"
      : !S.started && S.hostSeat === i ? "Chủ bàn" : "";
    if (status) plate.append(el("em", "", status));
    if (s.toAct) plate.append(el("div", "timer"));
    const wrap = el("div");
    wrap.style.cssText = "position:relative;width:100%";
    wrap.append(plate);
    const bubble = bubbles.get(s.id);
    if (bubble && !me) wrap.append(el("div", "bubble", bubble));
    if (hand && hand.buttonSeat === i) {
      const d = el("div", "dealer", "D");
      d.title = "Dealer";
      wrap.append(d);
    }
    box.append(hole, wrap);
    nodes.push(box);
    if (s.bet > 0 && !hand.done) nodes.push(el("div", `bet ${pos}`, fmt(s.bet)));
  });
  $("#seats").replaceChildren(...nodes);
  // Khi đang mở dần bài all-in, giữ nguyên bảng cũ để không lộ kết quả sớm.
  if (!revealing) { renderLedger(); renderHistory(); }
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
  const bar = $(".timer");
  if (bar) bar.style.width = (100 * left(S.deadlineIn ?? 0)) / S.turnMs + "%";
  const { hand } = S;
  const mine = S.you !== null && S.seats[S.you].toAct;
  let text = "";
  if (hand?.done && shownBoard < hand.board.length) text = "All-in, đang mở bài…";
  else if (hand?.done && hand.result && (S.nextHandIn === null || left(S.nextHandIn) > 1500)) text = resultText(hand.result);
  else if (hand && !hand.done) text = mine ? `Đến lượt bạn, còn ${Math.ceil(left(S.deadlineIn) / 1000)} giây` : "";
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
    shownBoard >= hand.board.length && !hand.result.shown.some((x) => x.id === seat.id));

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
    else if (seat.stack === 0 && !active && shownBoard >= (hand?.board.length ?? 0))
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
$("#amount-range").oninput = (e) => setAmount(+e.target.value);
$("#amount").oninput = (e) => setAmount(+e.target.value, true);
$("#amount").onchange = (e) => setAmount(+e.target.value);
for (const b of document.querySelectorAll("[data-size]"))
  b.onclick = () => {
    const { hand } = S;
    const pot = hand.pot + hand.legal.callAmount;
    const f = { half: 0.5, pot: 1, max: Infinity }[b.dataset.size];
    setAmount(f === Infinity ? hand.legal.raise.max : hand.currentBet + pot * f);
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
