/** Lá bài là số 0..51: rank = 2..14 (14 = Át), suit = 0..3. */
export type Card = number;

export const rankOf = (c: Card): number => (c >> 2) + 2;
export const suitOf = (c: Card): number => c & 3;

const RANKS = "23456789TJQKA";
const SUITS = "cdhs";

export const cardToString = (c: Card): string => RANKS[c >> 2] + SUITS[c & 3];

export function parseCard(s: string): Card {
  const r = RANKS.indexOf(s[0]);
  const u = SUITS.indexOf(s[1]);
  if (s.length !== 2 || r < 0 || u < 0) throw new Error(`Lá bài không hợp lệ: ${s}`);
  return r * 4 + u;
}

export const parseCards = (s: string): Card[] => s.trim().split(/\s+/).map(parseCard);

/** Số nguyên ngẫu nhiên đều trong [0, n), dùng CSPRNG và loại bỏ phần dư gây lệch. */
function secureRandomInt(n: number): number {
  const limit = Math.floor(2 ** 32 / n) * n;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf);
  while (buf[0] >= limit);
  return buf[0] % n;
}

/** Bộ bài 52 lá đã xáo bằng Fisher-Yates. */
export function shuffledDeck(randomInt: (n: number) => number = secureRandomInt): Card[] {
  const deck = Array.from({ length: 52 }, (_, i) => i);
  for (let i = 51; i > 0; i--) {
    const j = randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
