/**
 * Luật một ván No-Limit Texas Hold'em.
 * HandState là JSON thuần nên lưu thẳng được vào Durable Object storage.
 * Các hàm không sửa state truyền vào mà trả về state mới.
 */
import { type Card, shuffledDeck } from "./cards";
import { bestHand, categoryOf, type Category } from "./evaluate";

export type Street = "preflop" | "flop" | "turn" | "river" | "done";

export type Action =
  | { type: "fold" }
  | { type: "check" }
  | { type: "call" }
  /** `to` là tổng mức cược của người chơi trong vòng này (dùng cho cả bet và raise). */
  | { type: "raise"; to: number };

export interface PlayerState {
  id: string;
  stack: number;
  hole: Card[];
  folded: boolean;
  /** Đã hành động trong vòng cược hiện tại. */
  acted: boolean;
  streetBet: number;
  totalBet: number;
}

export interface Pot {
  amount: number;
  eligible: string[];
}

export interface HandResult {
  /** Phần cược không ai theo, trả lại trước khi chia pot. */
  refund: { id: string; amount: number } | null;
  pots: (Pot & { winners: { id: string; amount: number }[] })[];
  /** Bài lật khi so bài; rỗng nếu thắng do mọi người bỏ bài. */
  shown: { id: string; hole: Card[]; best: Card[]; category: Category }[];
}

export interface HandState {
  /** Theo thứ tự chỗ ngồi, chiều kim đồng hồ. */
  players: PlayerState[];
  button: number;
  smallBlind: number;
  bigBlind: number;
  /** BÍ MẬT: không bao giờ gửi cho client. Dùng viewFor(). */
  deck: Card[];
  board: Card[];
  street: Street;
  currentBet: number;
  minRaise: number;
  toAct: number | null;
  result: HandResult | null;
}

export interface LegalActions {
  canCheck: boolean;
  /** Số chip cần bỏ thêm để theo; 0 nếu không cần theo. */
  callAmount: number;
  /** null nếu không được raise. min = max khi chỉ còn đủ chip để all-in. */
  raise: { min: number; max: number } | null;
}

export class IllegalActionError extends Error {}

const canAct = (p: PlayerState): boolean => !p.folded && p.stack > 0;

function putChips(p: PlayerState, amount: number): void {
  const paid = Math.min(amount, p.stack);
  p.stack -= paid;
  p.streetBet += paid;
  p.totalBet += paid;
}

export function startHand(opts: {
  players: { id: string; stack: number }[];
  button: number;
  smallBlind: number;
  bigBlind: number;
  deck?: Card[];
}): HandState {
  const { players, button, smallBlind, bigBlind } = opts;
  const n = players.length;
  if (n < 2 || n > 10) throw new Error("Cần từ 2 đến 10 người chơi");
  if (new Set(players.map((p) => p.id)).size !== n) throw new Error("Trùng id người chơi");
  if (!players.every((p) => Number.isSafeInteger(p.stack) && p.stack > 0))
    throw new Error("Số chip phải là số nguyên dương");
  if (!Number.isInteger(button) || button < 0 || button >= n) throw new Error("Vị trí button sai");
  if (
    !Number.isSafeInteger(smallBlind) ||
    !Number.isSafeInteger(bigBlind) ||
    smallBlind <= 0 ||
    bigBlind < smallBlind
  )
    throw new Error("Mức blind sai");

  const s: HandState = {
    players: players.map((p) => ({
      id: p.id,
      stack: p.stack,
      hole: [],
      folded: false,
      acted: false,
      streetBet: 0,
      totalBet: 0,
    })),
    button,
    smallBlind,
    bigBlind,
    deck: opts.deck ? [...opts.deck] : shuffledDeck(),
    board: [],
    street: "preflop",
    currentBet: bigBlind,
    minRaise: bigBlind,
    toAct: null,
    result: null,
  };

  // Bàn 2 người: button đặt small blind và hành động trước ở preflop.
  const sb = n === 2 ? button : (button + 1) % n;
  const bb = (sb + 1) % n;
  for (let round = 0; round < 2; round++)
    for (let i = 0; i < n; i++) s.players[(sb + i) % n].hole.push(s.deck.shift()!);

  putChips(s.players[sb], smallBlind);
  putChips(s.players[bb], bigBlind);
  advance(s, bb);
  return s;
}

function needsAction(s: HandState, i: number): boolean {
  const p = s.players[i];
  if (!canAct(p)) return false;
  const others = s.players.filter((o) => o !== p && !o.folded);
  // Không còn ai có thể cược thêm: chỉ hỏi nếu còn thiếu so với mức cược thật.
  if (!others.some(canAct)) return Math.max(...others.map((o) => o.streetBet)) > p.streetBet;
  return !p.acted || p.streetBet < s.currentBet;
}

function advance(s: HandState, from: number): void {
  const n = s.players.length;
  for (;;) {
    if (s.players.filter((p) => !p.folded).length === 1) return finish(s);
    for (let k = 1; k <= n; k++) {
      const i = (from + k) % n;
      if (needsAction(s, i)) {
        s.toAct = i;
        return;
      }
    }
    if (s.street === "river") return finish(s);
    s.board.push(...s.deck.splice(0, s.street === "preflop" ? 3 : 1));
    s.street = s.street === "preflop" ? "flop" : s.street === "flop" ? "turn" : "river";
    s.currentBet = 0;
    s.minRaise = s.bigBlind;
    for (const p of s.players) {
      p.streetBet = 0;
      p.acted = false;
    }
    from = s.button;
  }
}

export function legalActions(s: HandState): LegalActions | null {
  if (s.toAct === null) return null;
  const p = s.players[s.toAct];
  const owed = s.currentBet - p.streetBet;
  const max = p.streetBet + p.stack;
  // All-in thiếu mức raise tối thiểu không mở lại quyền raise cho người đã hành động,
  // trừ khi tổng phần tăng thêm họ phải theo đã đủ một mức raise.
  const reopened = !p.acted || owed >= s.minRaise;
  const someoneCanRespond = s.players.some((o) => o !== p && canAct(o));
  return {
    canCheck: owed === 0,
    callAmount: Math.min(owed, p.stack),
    raise:
      reopened && someoneCanRespond && max > s.currentBet
        ? { min: Math.min(s.currentBet + s.minRaise, max), max }
        : null,
  };
}

export function applyAction(state: HandState, playerId: string, action: Action): HandState {
  const legal = legalActions(state);
  if (!legal || state.toAct === null) throw new IllegalActionError("Ván đã kết thúc");
  if (state.players[state.toAct].id !== playerId) throw new IllegalActionError("Chưa đến lượt");

  const s = structuredClone(state);
  const seat = s.toAct!;
  const p = s.players[seat];
  s.toAct = null;

  switch (action.type) {
    case "fold":
      p.folded = true;
      break;
    case "check":
      if (!legal.canCheck) throw new IllegalActionError("Không thể check khi đang có cược");
      break;
    case "call":
      if (legal.callAmount === 0) throw new IllegalActionError("Không có cược để theo");
      putChips(p, legal.callAmount);
      break;
    case "raise": {
      if (!legal.raise) throw new IllegalActionError("Không được raise");
      const { min, max } = legal.raise;
      if (!Number.isSafeInteger(action.to) || action.to < min || action.to > max)
        throw new IllegalActionError(`Mức raise phải từ ${min} đến ${max}`);
      putChips(p, action.to - p.streetBet);
      s.minRaise = Math.max(s.minRaise, action.to - s.currentBet);
      s.currentBet = action.to;
      break;
    }
    default:
      throw new IllegalActionError("Hành động không hợp lệ");
  }
  p.acted = true;
  advance(s, seat);
  return s;
}

/** Hành động khi hết giờ: check nếu được, không thì fold. */
export const timeoutAction = (s: HandState): Action =>
  legalActions(s)?.canCheck ? { type: "check" } : { type: "fold" };

/** Chia pot chính và side pot theo mức đóng góp của những người chưa bỏ bài. */
export function buildPots(players: readonly PlayerState[]): Pot[] {
  const live = players.filter((p) => !p.folded);
  const levels = [...new Set(live.map((p) => p.totalBet))].filter((x) => x > 0).sort((a, b) => a - b);
  let prev = 0;
  return levels.map((level, i) => {
    const cap = i === levels.length - 1 ? Infinity : level;
    const amount = players.reduce(
      (sum, p) => sum + Math.max(0, Math.min(p.totalBet, cap) - prev),
      0,
    );
    prev = level;
    return { amount, eligible: live.filter((p) => p.totalBet >= level).map((p) => p.id) };
  });
}

function finish(s: HandState): void {
  const n = s.players.length;
  const live = s.players.filter((p) => !p.folded);

  let refund: HandResult["refund"] = null;
  const [top, second] = [...s.players].sort((a, b) => b.totalBet - a.totalBet);
  const excess = top.totalBet - second.totalBet;
  if (excess > 0 && !top.folded) {
    top.totalBet -= excess;
    top.stack += excess;
    refund = { id: top.id, amount: excess };
  }

  const showdown = live.length > 1;
  const best = new Map(
    showdown ? live.map((p) => [p.id, bestHand([...p.hole, ...s.board])] as const) : [],
  );
  // Chip lẻ trả lần lượt từ người đầu tiên bên trái button.
  const order = Array.from({ length: n }, (_, k) => s.players[(s.button + 1 + k) % n]);

  const pots = buildPots(s.players).map((pot) => {
    const contenders = order.filter((p) => pot.eligible.includes(p.id));
    const high = Math.max(...contenders.map((p) => best.get(p.id)?.score ?? 0));
    const winners = contenders.filter((p) => (best.get(p.id)?.score ?? 0) === high);
    const share = Math.floor(pot.amount / winners.length);
    const odd = pot.amount % winners.length;
    return {
      ...pot,
      winners: winners.map((p, i) => {
        const amount = share + (i < odd ? 1 : 0);
        p.stack += amount;
        return { id: p.id, amount };
      }),
    };
  });

  s.result = {
    refund,
    pots,
    shown: showdown
      ? live.map((p) => {
          const b = best.get(p.id)!;
          return { id: p.id, hole: p.hole, best: b.cards, category: categoryOf(b.score) };
        })
      : [],
  };
  s.street = "done";
  s.toAct = null;
}

/** Bản state an toàn để gửi cho một người chơi (hoặc khán giả, viewerId = null). */
export function viewFor(s: HandState, viewerId: string | null) {
  const shown = new Set(s.result?.shown.map((x) => x.id));
  const { deck: _secret, players, ...rest } = s;
  return structuredClone({
    ...rest,
    players: players.map(({ hole, ...p }) => ({
      ...p,
      hole: p.id === viewerId || shown.has(p.id) ? hole : null,
    })),
    legal: s.toAct !== null && s.players[s.toAct].id === viewerId ? legalActions(s) : null,
  });
}
