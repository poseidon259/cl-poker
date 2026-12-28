import { type Card, rankOf, suitOf } from "./cards";

export const CATEGORIES = [
  "high-card",
  "pair",
  "two-pair",
  "three-of-a-kind",
  "straight",
  "flush",
  "full-house",
  "four-of-a-kind",
  "straight-flush",
] as const;
export type Category = (typeof CATEGORIES)[number];

const BASE = 15 ** 5;

/** Điểm của đúng 5 lá. Điểm cao hơn là bài mạnh hơn, bằng nhau là hòa. */
export function score5(cards: readonly Card[]): number {
  const counts = new Array<number>(15).fill(0);
  for (const c of cards) counts[rankOf(c)]++;

  // Xếp theo số lần xuất hiện, rồi theo rank.
  const groups: number[] = [];
  for (let n = 4; n >= 1; n--)
    for (let r = 14; r >= 2; r--) if (counts[r] === n) groups.push(r);

  const flush = cards.every((c) => suitOf(c) === suitOf(cards[0]));
  let straightHigh = 0;
  if (groups.length === 5) {
    if (groups[0] - groups[4] === 4) straightHigh = groups[0];
    else if (groups[0] === 14 && groups[1] === 5) straightHigh = 5; // A-2-3-4-5
  }

  const top = counts[groups[0]];
  let category: number;
  if (straightHigh && flush) category = 8;
  else if (top === 4) category = 7;
  else if (top === 3 && groups.length === 2) category = 6;
  else if (flush) category = 5;
  else if (straightHigh) category = 4;
  else if (top === 3) category = 3;
  else if (top === 2 && groups.length === 3) category = 2;
  else if (top === 2) category = 1;
  else category = 0;

  const kickers = straightHigh ? [straightHigh] : groups;
  let value = 0;
  for (let i = 0; i < 5; i++) value = value * 15 + (kickers[i] ?? 0);
  return category * BASE + value;
}

export const categoryOf = (score: number): Category => CATEGORIES[Math.floor(score / BASE)];

/** Chọn bộ 5 lá mạnh nhất từ 5 đến 7 lá. */
export function bestHand(cards: readonly Card[]): { score: number; cards: Card[] } {
  if (cards.length < 5) throw new Error("Cần ít nhất 5 lá");
  let best = { score: -1, cards: [] as Card[] };
  const pick: Card[] = [];
  const walk = (start: number): void => {
    if (pick.length === 5) {
      const score = score5(pick);
      if (score > best.score) best = { score, cards: [...pick] };
      return;
    }
    for (let i = start; i <= cards.length - (5 - pick.length); i++) {
      pick.push(cards[i]);
      walk(i + 1);
      pick.pop();
    }
  };
  walk(0);
  return best;
}
