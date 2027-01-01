/** Every number of the island's growth in one place, so scripts/island-sim.ts can compare sets of them. */
export interface Tuning {
  /** Coins on the first day, and at most this much more for what two of them did before there was an island. */
  welcome: number;
  welcomeHistory: number;
  /** The basket: coins an hour, whether the app is open or not, and after how many hours it is full. */
  basketPerHour: number;
  basketHours: number;
  /** Coins a day for each grown plant, and for how many of them. */
  plantCoins: number;
  plantMost: number;
  /** Time together: minutes for a coin, and how many minutes count in a day. */
  minutesPerCoin: number;
  minutesPerDay: number;
  /** One typed line counts as a minute, up to this many in a day. */
  chatMinutes: number;
  /** Days of play on the classic home that still bring coins when the island is opened again. */
  catchUpDays: number;
  /** Finds that can be brought home in a day. */
  findsPerDay: number;
  /** Coins for the three places on the guild's board, and for trying something new. */
  pay: readonly [number, number, number];
  payTry: number;
  /** Every how many long quests a trophy comes instead of finds. */
  trophyEvery: number;
  priceScale: number;
  /** Things to choose from at the workshop at the same time. */
  shelf: number;
  /** To make a known part of something you brought home. */
  makeCoins: number;
  makeFinds: number;
  /** A find bought at the workshop, for who does not play what it comes from. */
  findPrice: number;
  plantPrice: number;
  /** First stage of the first land, and how much more each next stage costs, up to the last. */
  landFirst: number;
  landStep: number;
  landMost: number;
  /** Free places on the ground at the start. */
  spots: number;
  /** Days a companion waits before the next change: the first ones, later, and much later. */
  turnEarly: number;
  /** The only companion here: nobody next door changes something in between. */
  turnAlone: number;
  turn: number;
  turnLate: number;
  /** Changes one companion makes at once after a long time away. */
  turnsAtOnce: number;
  /** How much a companion likes what the player made, avoids what stands next door, and tires of a thing per day. */
  likesMade: number;
  avoidsTwin: number;
  tires: number;
  /** Days with somebody after which they bring a present; after the last one, one more every `giftEvery`. */
  giftDays: readonly number[];
  giftEvery: number;
  /** Companions make things of finds, and use the ground by their house. */
  remakes: boolean;
  /** The player has a page to make, plant and give things. Without one the guild never asks for it. */
  hands: boolean;
  yard: number;
}

export const TUNING: Tuning = {
  welcome: 40,
  welcomeHistory: 60,
  basketPerHour: 0.5,
  basketHours: 72,
  plantCoins: 1,
  plantMost: 12,
  minutesPerCoin: 3,
  minutesPerDay: 90,
  chatMinutes: 15,
  catchUpDays: 7,
  findsPerDay: 4,
  pay: [12, 25, 45],
  payTry: 40,
  trophyEvery: 2,
  priceScale: 1,
  shelf: 6,
  makeCoins: 35,
  makeFinds: 2,
  findPrice: 20,
  plantPrice: 15,
  landFirst: 60,
  landStep: 1.06,
  landMost: 240,
  spots: 10,
  turnEarly: 2,
  turnAlone: 2,
  turn: 3,
  turnLate: 4,
  turnsAtOnce: 2,
  likesMade: 0.2,
  avoidsTwin: 1.2,
  tires: 0.012,
  giftDays: [2, 6, 11, 17, 24, 32, 41, 51, 62, 74],
  giftEvery: 12,
  remakes: true,
  hands: true,
  yard: 3,
};
