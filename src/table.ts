import { DurableObject } from "cloudflare:workers";
import { type TableConfig, isToken } from "./config";
import { handHint } from "./engine/hint";
import {
  type Action,
  type HandState,
  IllegalActionError,
  applyAction,
  legalActions,
  startHand,
  timeoutAction,
  viewFor,
} from "./engine/hand";

const SEATS = 6;
const MAX_SOCKETS = 60;
const MISSED_LIMIT = 2;
const CHAT_KEEP = 50;
const CHAT_LENGTH = 200;
const CHAT_GAP_MS = 500;
const HISTORY_KEEP = 30;
const ACCOUNTS_KEEP = 60;
const SHOW_MS = 3000;
const EXPIRE_MS = 24 * 60 * 60 * 1000;

interface Seat {
  id: string;
  /** BÍ MẬT: chứng minh ai sở hữu ghế này, không gửi cho client. */
  token: string;
  name: string;
  stack: number;
  sittingOut: boolean;
  leaving: boolean;
  /** Số ván liên tiếp bị hết giờ. */
  missed: number;
  missedHandNo: number;
}

interface ChatItem {
  id: number;
  seatId: string;
  name: string;
  text: string;
  at: number;
}

/** Sổ chip của từng người, giữ lại cả khi họ đã rời bàn. */
interface Account {
  /** BÍ MẬT, như Seat.token. */
  token: string;
  seatId: string;
  name: string;
  /** Tổng số chip đã nhận từ đầu buổi. */
  bought: number;
  /** Chỉ có ở bàn từ một phiên bản cũ, khi vào lại bàn là đổi sang chip mới. */
  returned?: number;
  stack: number;
  hands: number;
  wins: number;
}

interface HistoryItem {
  no: number;
  at: number;
  board: number[];
  pot: number;
  winners: { name: string; amount: number }[];
  players: {
    id: string;
    name: string;
    /** BÍ MẬT: lá không nằm trong shown chỉ gửi cho chính người đó. */
    hole: number[];
    /** Lá đã lật, theo bit: 1 = lá đầu, 2 = lá sau, 3 = cả hai. */
    shown: number;
    folded: boolean;
    category: string | null;
    net: number;
  }[];
}

/** Hành động gần nhất, để giao diện diễn lại. */
interface LastAction {
  turn: number;
  id: string;
  kind: "fold" | "check" | "call" | "bet" | "raise";
  /** Số chip vừa bỏ thêm. */
  put: number;
  /** Tổng cược trong vòng sau hành động. */
  to: number;
  allIn: boolean;
}

interface TableState {
  last: LastAction | null;
  accounts: Account[];
  /** BÍ MẬT: token của chủ bàn, người được bấm bắt đầu. */
  hostToken: string | null;
  /** Chủ bàn đã bấm bắt đầu. */
  started: boolean;
  chat: ChatItem[];
  /** Những người tự lật bài cho cả bàn xem sau khi ván kết thúc. */
  showCards: Record<string, number>;
  config: TableConfig;
  seats: (Seat | null)[];
  hand: HandState | null;
  handNames: Record<string, string>;
  handNo: number;
  /** Tăng sau mỗi hành động, để bỏ qua cú bấm đến trễ. */
  turn: number;
  buttonSeat: number;
  deadline: number | null;
  nextHandAt: number | null;
  expireAt: number;
}

type ClientMessage =
  | { type: "hello"; token: string }
  | { type: "join"; name: string }
  | { type: "action"; turn: number; action: Action }
  | { type: "sitOut"; value: boolean }
  | { type: "start" }
  | { type: "chat"; text: string }
  | { type: "show"; cards: number }
  | { type: "rebuy" }
  | { type: "leave" };

class UserError extends Error {}

/** Thay lá chưa lật bằng null. */
const maskHole = (hole: number[], shown: number): (number | null)[] =>
  hole.map((c, i) => (shown & (1 << i) ? c : null));

/** Bỏ ký tự điều khiển, gộp khoảng trắng và cắt theo số ký tự. */
const cleanText = (x: unknown, max: number): string =>
  typeof x === "string"
    ? [...x.replace(/[\p{Cc}\s]+/gu, " ").trim()].slice(0, max).join("").trim()
    : "";

/** Mỗi bàn là một Durable Object: nơi duy nhất giữ bài và quyết định kết quả. */
export class PokerTable extends DurableObject<Env> {
  private state: TableState | null = null;
  private history: HistoryItem[] = [];
  private lastChatAt = new Map<string, number>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.state = (await ctx.storage.get<TableState>("state")) ?? null;
      this.history = (await ctx.storage.get<HistoryItem[]>("history")) ?? [];
      if (this.state) {
        // Bàn được lưu từ phiên bản chưa có chat và chủ bàn.
        this.state.chat ??= [];
        this.state.showCards ??= {};
        this.state.last ??= null;
        this.state.accounts ??= this.state.seats.flatMap((s) =>
          s
            ? [{ token: s.token, seatId: s.id, name: s.name, bought: this.state!.config.startingStack, stack: s.stack, hands: 0, wins: 0 }]
            : [],
        );
        this.state.started ??= this.state.handNo > 0;
        this.state.hostToken ??= null;
      }
    });
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async create(config: TableConfig, hostToken: string | null): Promise<void> {
    if (this.state) return;
    this.state = {
      config,
      hostToken,
      started: false,
      chat: [],
      showCards: {},
      last: null,
      accounts: [],
      seats: Array<Seat | null>(SEATS).fill(null),
      hand: null,
      handNames: {},
      handNo: 0,
      turn: 0,
      buttonSeat: -1,
      deadline: null,
      nextHandAt: null,
      expireAt: Date.now() + EXPIRE_MS,
    };
    this.commit();
  }

  exists(): boolean {
    return this.state !== null;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket")
      return new Response("Cần WebSocket", { status: 426 });
    if (!this.state) return new Response("Bàn không tồn tại", { status: 404 });
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS)
      return new Response("Bàn quá đông", { status: 503 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (!this.state || typeof raw !== "string" || raw.length > 1000) return;
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof msg !== "object" || msg === null) return;
    try {
      this.handle(this.state, ws, msg);
    } catch (e) {
      if (!(e instanceof UserError || e instanceof IllegalActionError)) throw e;
      this.send(ws, { type: "error", message: e.message });
      this.send(ws, this.view(this.state, this.tokenOf(ws), this.onlineTokens()));
      return;
    }
    this.commit();
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.commit(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.commit(ws);
  }

  async alarm(): Promise<void> {
    const t = this.state;
    if (!t) return;
    const now = Date.now();
    if (t.deadline !== null && t.deadline <= now) this.timeout(t);
    else if (t.nextHandAt !== null && t.nextHandAt <= now) this.startNext(t);
    else if (t.deadline === null && t.nextHandAt === null && t.expireAt <= now) {
      if (this.sockets().length === 0) {
        this.state = null;
        await this.ctx.storage.deleteAll();
        return;
      }
    }
    this.commit();
  }

  // ---------------------------------------------------------------- tin nhắn

  private handle(t: TableState, ws: WebSocket, msg: ClientMessage): void {
    if (msg.type === "hello") {
      if (!isToken(msg.token)) throw new UserError("Phiên không hợp lệ");
      ws.serializeAttachment({ token: msg.token });
      this.send(ws, { type: "chat", reset: true, items: t.chat });
      this.sendHistory(ws, t, this.history, true);
      return;
    }
    const token = this.tokenOf(ws);
    if (!token) throw new UserError("Chưa bắt đầu phiên");
    const index = t.seats.findIndex((s) => s?.token === token);
    const seat = t.seats[index] ?? null;

    if (msg.type === "join") return this.join(t, token, seat, msg.name);
    if (!seat) throw new UserError("Bạn chưa ngồi vào bàn");

    switch (msg.type) {
      case "action": {
        const h = t.hand;
        if (!h || h.toAct === null || msg.turn !== t.turn)
          throw new UserError("Lượt này đã qua");
        if (typeof msg.action !== "object" || msg.action === null)
          throw new UserError("Hành động không hợp lệ");
        this.act(t, seat.id, msg.action);
        seat.missed = 0;
        break;
      }
      case "sitOut":
        seat.sittingOut = msg.value === true;
        if (!seat.sittingOut) seat.missed = 0;
        break;
      case "start":
        if (t.started) return;
        if (!this.canStart(t, token, this.onlineTokens()))
          throw new UserError("Chỉ chủ bàn được bấm bắt đầu");
        if (this.eligible(t).length < 2) throw new UserError("Cần ít nhất 2 người để bắt đầu");
        t.started = true;
        this.startNext(t);
        break;
      case "chat": {
        const text = cleanText(msg.text, CHAT_LENGTH);
        if (!text) return;
        const now = Date.now();
        if (now - (this.lastChatAt.get(seat.id) ?? 0) < CHAT_GAP_MS)
          throw new UserError("Bạn nhắn hơi nhanh, chờ một chút");
        this.lastChatAt.set(seat.id, now);
        const item = { id: (t.chat.at(-1)?.id ?? 0) + 1, seatId: seat.id, name: seat.name, text, at: now };
        t.chat = [...t.chat, item].slice(-CHAT_KEEP);
        for (const w of this.sockets()) this.send(w, { type: "chat", reset: false, items: [item] });
        break;
      }
      case "show":
        if (!t.hand || t.hand.toAct !== null || !t.hand.players.some((p) => p.id === seat.id))
          throw new UserError("Chỉ cho xem bài được khi ván vừa kết thúc");
        if (![1, 2, 3].includes(msg.cards)) throw new UserError("Yêu cầu không hợp lệ");
        t.showCards[seat.id] = (t.showCards[seat.id] ?? 0) | msg.cards;
        this.history = this.history.map((x) =>
          x.no !== t.handNo
            ? x
            : { ...x, players: x.players.map((p) => (p.id === seat.id ? { ...p, shown: p.shown | msg.cards } : p)) },
        );
        this.publishHistory(t);
        // Chừa thời gian cho cả bàn kịp xem.
        if (t.nextHandAt !== null) t.nextHandAt = Math.max(t.nextHandAt, Date.now() + SHOW_MS);
        break;
      case "rebuy":
        if (seat.stack > 0 || this.inActiveHand(t, seat.id))
          throw new UserError("Chỉ nhận thêm chip khi đã hết chip");
        seat.stack = t.config.startingStack;
        {
          const account = t.accounts.find((a) => a.token === token)!;
          account.bought += seat.stack;
          account.stack = seat.stack;
        }
        seat.sittingOut = false;
        seat.missed = 0;
        break;
      case "leave":
        if (token === t.hostToken) {
          // Chuyển quyền chủ bàn, ưu tiên người đang kết nối.
          const online = this.onlineTokens();
          const rest = t.seats.filter((s) => s && s !== seat && !s.leaving);
          t.hostToken = (rest.find((s) => online.has(s!.token)) ?? rest[0])?.token ?? null;
        }
        if (this.inActiveHand(t, seat.id)) seat.leaving = true;
        else t.seats[index] = null;
        break;
      default:
        throw new UserError("Yêu cầu không hợp lệ");
    }
  }

  private join(t: TableState, token: string, seat: Seat | null, rawName: unknown): void {
    if (seat) {
      seat.leaving = false;
      seat.sittingOut = false;
      seat.missed = 0;
      return;
    }
    const name = cleanText(rawName, 16);
    if (!name) throw new UserError("Hãy nhập tên");
    if (t.seats.some((s) => s?.name.toLowerCase() === name.toLowerCase()))
      throw new UserError("Tên này đã có người dùng");

    let free = t.seats.indexOf(null);
    if (free < 0) {
      // Bàn đầy: lấy ghế của người đang tạm nghỉ và đã mất kết nối.
      const online = this.onlineTokens();
      free = t.seats.findIndex(
        (s) => s && s.sittingOut && !online.has(s.token) && !this.inActiveHand(t, s.id),
      );
    }
    if (free < 0) throw new UserError("Bàn đã đủ 6 người, bạn có thể xem");
    // Người từng chơi ở bàn này nhận lại đúng số chip lúc rời đi; người mới nhận chip ban đầu.
    let account = t.accounts.find((a) => a.token === token);
    if (account) account.name = name;
    else {
      const stack = t.config.startingStack;
      account = { token, seatId: crypto.randomUUID(), name, bought: stack, stack, hands: 0, wins: 0 };
      t.accounts.push(account);
      if (t.accounts.length > ACCOUNTS_KEEP) {
        const old = t.accounts.findIndex((a) => a !== account && !t.seats.some((s) => s?.token === a.token));
        if (old >= 0) t.accounts.splice(old, 1);
      }
    }
    t.seats[free] = {
      id: account.seatId,
      token,
      name,
      stack: account.stack,
      sittingOut: false,
      leaving: false,
      missed: 0,
      missedHandNo: 0,
    };
  }

  // ---------------------------------------------------------------- ván bài

  private inActiveHand(t: TableState, id: string): boolean {
    return !!t.hand && t.hand.toAct !== null && t.hand.players.some((p) => p.id === id);
  }

  private act(t: TableState, id: string, action: Action): void {
    const h = t.hand!;
    const next = applyAction(h, id, action);
    const p = h.players.find((x) => x.id === id)!;
    const to =
      action.type === "raise"
        ? action.to
        : action.type === "call"
          ? p.streetBet + legalActions(h)!.callAmount
          : p.streetBet;
    const put = to - p.streetBet;
    t.last = {
      turn: t.turn + 1,
      id,
      kind: action.type === "raise" && h.currentBet === 0 ? "bet" : action.type,
      put,
      to,
      allIn: put > 0 && put === p.stack,
    };
    t.hand = next;
    this.afterHandChange(t, h.board.length);
  }

  private timeout(t: TableState): void {
    const h = t.hand!;
    const id = h.players[h.toAct!].id;
    const seat = t.seats.find((s) => s?.id === id);
    if (seat && seat.missedHandNo !== t.handNo) {
      seat.missedHandNo = t.handNo;
      if (++seat.missed >= MISSED_LIMIT) seat.sittingOut = true;
    }
    this.act(t, id, timeoutAction(h));
  }

  private eligible(t: TableState): number[] {
    return t.seats.flatMap((s, i) => (s && s.stack > 0 && !s.sittingOut && !s.leaving ? [i] : []));
  }

  /** Chủ bàn được bắt đầu; nếu chủ bàn không kết nối thì ai đang ngồi cũng được. */
  private canStart(t: TableState, token: string, online: Set<string>): boolean {
    return token === t.hostToken || t.hostToken === null || !online.has(t.hostToken);
  }

  private startNext(t: TableState): void {
    t.nextHandAt = null;
    const seats = this.eligible(t);
    if (seats.length < 2) return;
    t.buttonSeat = seats.find((i) => i > t.buttonSeat) ?? seats[0];
    t.handNo++;
    t.showCards = {};
    t.last = null;
    t.handNames = Object.fromEntries(seats.map((i) => [t.seats[i]!.id, t.seats[i]!.name]));
    t.hand = startHand({
      players: seats.map((i) => ({ id: t.seats[i]!.id, stack: t.seats[i]!.stack })),
      button: seats.indexOf(t.buttonSeat),
      smallBlind: t.config.smallBlind,
      bigBlind: t.config.bigBlind,
    });
    this.afterHandChange(t, 0);
  }

  private afterHandChange(t: TableState, boardBefore: number): void {
    const h = t.hand!;
    const now = Date.now();
    t.turn++;
    for (const p of h.players) {
      const seat = t.seats.find((s) => s?.id === p.id);
      if (seat) seat.stack = p.stack;
      const account = t.accounts.find((a) => a.seatId === p.id);
      if (account) account.stack = p.stack;
    }
    if (h.toAct !== null) {
      t.deadline = now + Number(this.env.TURN_MS);
      return;
    }
    t.deadline = null;
    this.record(t, h);
    t.seats = t.seats.map((s) => (s?.leaving ? null : s));
    // Thêm thời gian để giao diện mở dần các lá còn lại khi all-in.
    const dealt = h.board.length - boardBefore;
    const streets = dealt >= 3 ? dealt - 2 : dealt;
    const reading = h.result!.shown.length ? 2000 : 0;
    t.nextHandAt = now + Number(this.env.BETWEEN_HANDS_MS) + reading + streets * 1000;
  }

  private record(t: TableState, h: HandState): void {
    const { pots, shown } = h.result!;
    const won = new Map<string, number>();
    for (const w of pots.flatMap((p) => p.winners)) won.set(w.id, (won.get(w.id) ?? 0) + w.amount);
    const item: HistoryItem = {
      no: t.handNo,
      at: Date.now(),
      board: h.board,
      pot: pots.reduce((sum, p) => sum + p.amount, 0),
      winners: [...won].map(([id, amount]) => ({ name: t.handNames[id], amount })),
      players: h.players.map((p) => {
        const s = shown.find((x) => x.id === p.id);
        return {
          id: p.id,
          name: t.handNames[p.id],
          hole: p.hole,
          shown: s ? 3 : 0,
          folded: p.folded,
          category: s?.category ?? null,
          net: (won.get(p.id) ?? 0) - p.totalBet,
        };
      }),
    };
    for (const p of h.players) {
      const account = t.accounts.find((a) => a.seatId === p.id);
      if (!account) continue;
      account.hands++;
      if (won.has(p.id)) account.wins++;
    }
    this.history = [...this.history, item].slice(-HISTORY_KEEP);
    this.publishHistory(t);
  }

  /** Lưu lịch sử và gửi ván mới nhất cho cả bàn. */
  private publishHistory(t: TableState): void {
    void this.ctx.storage.put("history", this.history);
    for (const ws of this.sockets()) this.sendHistory(ws, t, this.history.slice(-1), false);
  }

  private sendHistory(ws: WebSocket, t: TableState, items: HistoryItem[], reset: boolean): void {
    const token = this.tokenOf(ws);
    const you = t.accounts.find((a) => a.token === token)?.seatId;
    this.send(ws, {
      type: "history",
      reset,
      items: items.map((x) => ({
        ...x,
        players: x.players.map(({ id, hole, ...p }) => ({
          ...p,
          you: id === you,
          hole: maskHole(hole, id === you ? 3 : p.shown),
        })),
      })),
    });
  }

  /** Tự xử lý lượt của người đã rời bàn hoặc vắng mặt, và hẹn ván mới. */
  private settle(t: TableState): void {
    while (t.hand && t.hand.toAct !== null) {
      const id = t.hand.players[t.hand.toAct].id;
      const seat = t.seats.find((s) => s?.id === id);
      if (!seat || seat.leaving) this.act(t, id, { type: "fold" });
      else if (seat.missed >= MISSED_LIMIT) this.act(t, id, timeoutAction(t.hand));
      else return;
    }
    if (t.seats.every((s) => s === null)) t.started = false;
    if (!t.started || this.eligible(t).length < 2) t.nextHandAt = null;
    else t.nextHandAt ??= Date.now() + Number(this.env.BETWEEN_HANDS_MS);
  }

  // ---------------------------------------------------------------- lưu và gửi

  private commit(closing?: WebSocket): void {
    const t = this.state;
    if (!t) return;
    this.settle(t);
    const sockets = this.sockets(closing);
    if (sockets.length === 0) t.expireAt = Date.now() + EXPIRE_MS;

    // Durable Object giữ tin nhắn gửi đi cho đến khi ghi xong, nên client
    // không bao giờ thấy một trạng thái chưa được lưu.
    void this.ctx.storage.put("state", t);
    const next = t.deadline ?? t.nextHandAt ?? (sockets.length === 0 ? t.expireAt : null);
    if (next === null) void this.ctx.storage.deleteAlarm();
    else void this.ctx.storage.setAlarm(next);

    const online = this.onlineTokens(closing);
    for (const ws of sockets) this.send(ws, this.view(t, this.tokenOf(ws), online));
  }

  private sockets(except?: WebSocket): WebSocket[] {
    return this.ctx.getWebSockets().filter((w) => w !== except && w.readyState === 1);
  }

  private tokenOf(ws: WebSocket): string | null {
    return (ws.deserializeAttachment() as { token: string } | null)?.token ?? null;
  }

  private onlineTokens(except?: WebSocket): Set<string> {
    return new Set(this.sockets(except).flatMap((w) => this.tokenOf(w) ?? []));
  }

  private send(ws: WebSocket, data: unknown): void {
    try {
      ws.send(JSON.stringify(data));
    } catch {
      // Socket vừa đóng; webSocketClose sẽ cập nhật bàn.
    }
  }

  private view(t: TableState, token: string | null, online: Set<string>) {
    const now = Date.now();
    const you = token ? t.seats.findIndex((s) => s?.token === token) : -1;
    const h = t.hand ? viewFor(t.hand, t.seats[you]?.id ?? null) : null;
    const mine = t.hand?.players.find((p) => p.id === t.seats[you]?.id);
    const name = (id: string) => t.handNames[id] ?? "?";
    return {
      type: "state",
      you: you < 0 ? null : you,
      blinds: [t.config.smallBlind, t.config.bigBlind],
      startingStack: t.config.startingStack,
      started: t.started,
      hostSeat: t.hostToken === null ? -1 : t.seats.findIndex((s) => s?.token === t.hostToken),
      canStart: !t.started && you >= 0 && this.canStart(t, token!, online),
      readyCount: this.eligible(t).length,
      turnMs: Number(this.env.TURN_MS),
      deadlineIn: t.deadline === null ? null : Math.max(0, t.deadline - now),
      nextHandIn: t.nextHandAt === null ? null : Math.max(0, t.nextHandAt - now),
      ledger: t.accounts.map((a) => {
        // Chip đang cược trong ván chưa xong vẫn tính là của người đó.
        const inPot = h && h.toAct !== null ? (h.players.find((p) => p.id === a.seatId)?.totalBet ?? 0) : 0;
        const stack = a.stack + inPot;
        return {
          name: a.name,
          bought: a.bought,
          stack,
          returned: a.returned ?? 0,
          hands: a.hands,
          wins: a.wins,
          net: stack + (a.returned ?? 0) - a.bought,
          you: a.token === token,
          seated: t.seats.some((s) => s?.token === a.token),
        };
      }),
      seats: t.seats.map((s) => {
        if (!s) return null;
        const p = h?.players.find((x) => x.id === s.id);
        const showing = p ? (t.showCards[s.id] ?? 0) : 0;
        return {
          id: s.id,
          name: s.name,
          stack: s.stack,
          online: online.has(s.token),
          sittingOut: s.sittingOut,
          leaving: s.leaving,
          inHand: !!p,
          folded: p?.folded ?? false,
          bet: p?.streetBet ?? 0,
          showing,
          hole:
            p?.hole ??
            (showing ? maskHole(t.hand!.players.find((x) => x.id === s.id)!.hole, showing) : null),
          toAct: !!h && h.toAct !== null && h.players[h.toAct].id === s.id,
        };
      }),
      hand: h && {
        no: t.handNo,
        turn: t.turn,
        last: t.last,
        buttonSeat: t.buttonSeat,
        board: h.board,
        done: h.street === "done",
        pot: h.players.reduce((sum, p) => sum + p.totalBet, 0),
        currentBet: h.currentBet,
        legal: h.legal,
        hint: mine && !mine.folded ? handHint(mine.hole, h.board) : null,
        result: h.result && {
          refund: h.result.refund,
          pots: h.result.pots.map((p) => ({
            amount: p.amount,
            winners: p.winners.map((w) => ({ ...w, name: name(w.id) })),
          })),
          shown: h.result.shown.map(({ id, best, category }) => ({ id, best, category })),
        },
      },
    };
  }
}
