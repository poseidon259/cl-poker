import { type Card, rankOf, suitOf } from "./cards";
import { bestHand, categoryOf, type Category } from "./evaluate";

export interface HandHint {
  category: Category;
  /** Rank của đôi, ba lá hoặc lá cao nhất; null với các loại khác. */
  rank: number | null;
  flushDraw: boolean;
  straightDraw: boolean;
}

const hasStraight = (ranks: Set<number>): boolean => {
  for (let high = 5; high <= 14; high++) {
    let ok = true;
    for (let k = 0; k < 5 && ok; k++) ok = ranks.has(high - k === 1 ? 14 : high - k);
    if (ok) return true;
  }
  return false;
};

/** Bài hiện có của một người và những gì còn chờ, chỉ dựa trên bài họ thấy được. */
export function handHint(hole: readonly Card[], board: readonly Card[]): HandHint {
  const cards = [...hole, ...board];
  const counts = new Map<number, number>();
  for (const c of cards) counts.set(rankOf(c), (counts.get(rankOf(c)) ?? 0) + 1);

  let category: Category;
  if (cards.length >= 5) category = categoryOf(bestHand(cards).score);
  else category = counts.size < cards.length ? "pair" : "high-card";

  const want = { "high-card": 1, pair: 2, "three-of-a-kind": 3 }[category as string];
  const rank = want
    ? Math.max(...[...counts].filter(([, n]) => n === want).map(([r]) => r))
    : null;

  let flushDraw = false;
  let straightDraw = false;
  if (board.length === 3 || board.length === 4) {
    const below = (x: Category) =>
      ["high-card", "pair", "two-pair", "three-of-a-kind", "straight", "flush"].indexOf(category) <
        ["high-card", "pair", "two-pair", "three-of-a-kind", "straight", "flush"].indexOf(x) &&
      !["full-house", "four-of-a-kind", "straight-flush"].includes(category);
    flushDraw =
      below("flush") &&
      hole.some((h) => cards.filter((c) => suitOf(c) === suitOf(h)).length === 4);
    if (below("straight")) {
      const all = new Set(cards.map(rankOf));
      const shared = new Set(board.map(rankOf));
      for (let r = 2; r <= 14 && !straightDraw; r++)
        straightDraw =
          !all.has(r) && hasStraight(new Set([...all, r])) && !hasStraight(new Set([...shared, r]));
    }
  }
  return { category, rank, flushDraw, straightDraw };
}
