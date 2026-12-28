import { describe, expect, it } from "vitest";
import { parseCards, shuffledDeck } from "../src/engine/cards";
import { bestHand, categoryOf, score5 } from "../src/engine/evaluate";
import { handHint } from "../src/engine/hint";
import {
  type Action,
  type HandState,
  applyAction,
  legalActions,
  startHand,
  timeoutAction,
  viewFor,
} from "../src/engine/hand";

const deckOf = (s: string) => {
  const first = parseCards(s);
  return [...first, ...Array.from({ length: 52 }, (_, i) => i).filter((c) => !first.includes(c))];
};
const start = (stacks: number[], button = 0, deck?: string) =>
  startHand({
    players: stacks.map((stack, i) => ({ id: "p" + i, stack })),
    button,
    smallBlind: 5,
    bigBlind: 10,
    deck: deck ? deckOf(deck) : undefined,
  });
const act = (s: HandState, seat: number, a: Action | "fold" | "check" | "call" | number) =>
  applyAction(
    s,
    "p" + seat,
    typeof a === "number" ? { type: "raise", to: a } : typeof a === "string" ? { type: a } : a,
  );
const stacks = (s: HandState) => s.players.map((p) => p.stack);

describe("xếp hạng bài", () => {
  it("đúng số lượng từng loại trên toàn bộ 2.598.960 bộ 5 lá", () => {
    const n: Record<string, number> = {};
    for (let a = 0; a < 48; a++)
      for (let b = a + 1; b < 49; b++)
        for (let c = b + 1; c < 50; c++)
          for (let d = c + 1; d < 51; d++)
            for (let e = d + 1; e < 52; e++) {
              const k = categoryOf(score5([a, b, c, d, e]));
              n[k] = (n[k] ?? 0) + 1;
            }
    expect(n).toEqual({
      "straight-flush": 40,
      "four-of-a-kind": 624,
      "full-house": 3744,
      flush: 5108,
      straight: 10200,
      "three-of-a-kind": 54912,
      "two-pair": 123552,
      pair: 1098240,
      "high-card": 1302540,
    });
  }, 120_000);

  it("so kicker, sảnh A-5 và chọn 5 trong 7 lá", () => {
    const sc = (x: string) => bestHand(parseCards(x)).score;
    expect(sc("As Ad Kc 7h 2d")).toBeGreaterThan(sc("Ah Ac Qc 7s 2s"));
    expect(sc("As 2d 3c 4h 5d")).toBeLessThan(sc("2s 3d 4c 5h 6d"));
    expect(sc("As Ks Qs Js Ts 2d 2c")).toBe(sc("Ah Kh Qh Jh Th 9h 8h"));
    expect(sc("As Ad Kc Kh Qd Qc Jh")).toBe(sc("As Ad Kc Kh Qd"));
  });
});

it("gợi ý bài đang có và bài đang chờ", () => {
  const h = (hole: string, board = "") => handHint(parseCards(hole), board ? parseCards(board) : []);
  expect(h("As Ks")).toEqual({ category: "high-card", rank: 14, flushDraw: false, straightDraw: false });
  expect(h("7s 7d")).toMatchObject({ category: "pair", rank: 7 });
  expect(h("As Ks", "Ts 7s Kh")).toEqual({ category: "pair", rank: 13, flushDraw: true, straightDraw: false });
  expect(h("9s 8d", "7h 6c Kd")).toMatchObject({ straightDraw: true, flushDraw: false });
  expect(h("As 2d", "3h 4c Kd")).toMatchObject({ straightDraw: true });
  // Bài chờ nằm hết trên bàn thì không tính là của mình.
  expect(h("2s 2d", "9h Th Jh Qh")).toMatchObject({ straightDraw: false, flushDraw: false });
  expect(h("As Ks", "Qs Js 2s")).toMatchObject({ category: "flush", flushDraw: false, straightDraw: false });
  expect(h("As Ks", "Ts 7s Kh 2d 3c")).toMatchObject({ flushDraw: false });
  expect(h("9s 9d", "9h Kc Kd")).toMatchObject({ category: "full-house", rank: null });
});

it("bộ bài đủ 52 lá khác nhau", () => {
  expect(new Set(shuffledDeck()).size).toBe(52);
});

describe("thứ tự và vòng cược", () => {
  it("2 người: button là small blind, đi trước preflop và đi sau ở flop", () => {
    let s = start([100, 100]);
    expect(stacks(s)).toEqual([95, 90]);
    expect(s.toAct).toBe(0);
    s = act(s, 0, "call");
    expect(s.toAct).toBe(1);
    s = act(s, 1, "check");
    expect(s.street).toBe("flop");
    expect(s.toAct).toBe(1);
  });

  it("big blind vẫn được raise khi mọi người chỉ call", () => {
    let s = start([100, 100, 100]);
    s = act(act(s, 0, "call"), 1, "call");
    expect(s.toAct).toBe(2);
    expect(legalActions(s)).toEqual({ canCheck: true, callAmount: 0, raise: { min: 20, max: 100 } });
  });

  it("mức raise tối thiểu bằng lần raise trước", () => {
    const s = act(start([500, 500, 500]), 0, 40);
    expect(legalActions(s)!.raise!.min).toBe(70);
    expect(() => act(s, 1, 69)).toThrow();
  });

  it("all-in thiếu mức raise không mở lại quyền raise", () => {
    let s = start([1000, 1000, 150]);
    s = act(act(s, 0, 100), 1, "call");
    s = act(s, 2, 150);
    expect(s.toAct).toBe(0);
    expect(legalActions(s)).toEqual({ canCheck: false, callAmount: 50, raise: null });
  });

  it("nhiều all-in thiếu cộng lại đủ một raise thì mở lại", () => {
    // UTG (3) raise 100; button (0) all-in 150; sb (1) all-in 200; bb fold.
    let s = start([150, 200, 1000, 1000]);
    s = act(s, 3, 100);
    s = act(s, 0, 150);
    s = act(s, 1, 200);
    expect(legalActions(act(s, 2, "call"))!.raise).not.toBeNull();
  });

  it("từ chối hành động sai lượt hoặc sai luật", () => {
    const s = start([100, 100, 100]);
    expect(() => act(s, 1, "call")).toThrow("Chưa đến lượt");
    expect(() => act(s, 0, "check")).toThrow();
    for (const bad of [NaN, 25.5, -10, 101]) expect(() => act(s, 0, bad)).toThrow();
    expect(timeoutAction(s)).toEqual({ type: "fold" });
  });
});

describe("chia pot", () => {
  it("thắng khi mọi người bỏ bài, không lộ bài", () => {
    const s = act(act(start([100, 100, 100]), 0, "fold"), 1, "fold");
    expect(stacks(s)).toEqual([100, 95, 105]);
    expect(s.result!.shown).toEqual([]);
  });

  // Chia từ sb = p1, p2, p0, lặp lại 2 lượt.
  it("side pot 3 người all-in lệch chip", () => {
    // p0 AA (50 chip), p1 KK (100), p2 QQ (200)
    let s = start([50, 100, 200], 0, "Ks Qs As Kd Qd Ad 2c 3h 7c 8h 9s");
    s = act(act(s, 0, 50), 1, 100);
    s = act(s, 2, "call");
    expect(s.result!.pots.map((p) => p.amount)).toEqual([150, 100]);
    expect(stacks(s)).toEqual([150, 100, 100]);
  });

  it("trả lại phần cược không ai theo", () => {
    let s = start([1000, 100], 0, "As Ks Ad Kd 2c 3h 7c 8h 9s");
    s = act(act(s, 0, 1000), 1, "call");
    expect(s.result!.refund).toEqual({ id: "p0", amount: 900 });
    expect(stacks(s)).toEqual([1100, 0]);
  });

  it("hòa: chip lẻ cho người gần bên trái button", () => {
    // Bàn có sảnh rồng; sb bỏ 5 chip, pot = 25.
    let s = start([100, 100, 100], 0, "2c 2d 2h 3c 3d 3h As Ks Qs Js Ts");
    s = act(act(s, 0, "call"), 1, "fold");
    s = act(s, 2, "check");
    while (s.toAct !== null) s = act(s, s.toAct, "check");
    expect(stacks(s)).toEqual([102, 95, 103]);
  });

  it("big blind thiếu chip vẫn chia đúng", () => {
    const s = start([100, 3], 0, "As Ks Ad Kd 2c 3h 7c 8h 9s");
    expect(s.street).toBe("done");
    expect(stacks(s)).toEqual([103, 0]);
  });
});

it("viewFor không lộ bộ bài và bài người khác", () => {
  const v = viewFor(start([100, 100, 100]), "p1");
  expect(v).not.toHaveProperty("deck");
  expect(v.players.map((p) => p.hole?.length ?? null)).toEqual([null, 2, null]);
});

it("20.000 ván ngẫu nhiên: tổng chip không đổi, ván luôn kết thúc", () => {
  let seed = 12345;
  const rnd = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  for (let g = 0; g < 20_000; g++) {
    const n = 2 + rnd(5);
    const init = Array.from({ length: n }, () => 1 + rnd(rnd(2) ? 40 : 1000));
    const total = init.reduce((a, b) => a + b);
    let s = startHand({
      players: init.map((stack, i) => ({ id: "p" + i, stack })),
      button: rnd(n),
      smallBlind: 5,
      bigBlind: 10,
      deck: shuffledDeck(rnd),
    });
    let steps = 0;
    while (s.toAct !== null) {
      if (++steps > 500) throw new Error("Ván không kết thúc");
      const l = legalActions(s)!;
      const r = rnd(10);
      let a: Action = l.canCheck ? { type: "check" } : { type: "call" };
      if (r < 2 && !l.canCheck) a = { type: "fold" };
      else if (r < 5 && l.raise)
        a = { type: "raise", to: l.raise.min + rnd(l.raise.max - l.raise.min + 1) };
      s = applyAction(s, s.players[s.toAct].id, a);
      const inPot = s.result ? 0 : s.players.reduce((x, p) => x + p.totalBet, 0);
      const sum = s.players.reduce((x, p) => x + p.stack, 0) + inPot;
      if (sum !== total || s.players.some((p) => p.stack < 0)) throw new Error("Sai chip, ván " + g);
    }
    if (!s.result) throw new Error("Thiếu kết quả");
    if (s.players.reduce((x, p) => x + p.stack, 0) !== total) throw new Error("Sai chip cuối ván " + g);
  }
}, 120_000);
