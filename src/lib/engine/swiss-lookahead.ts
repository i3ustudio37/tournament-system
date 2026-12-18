export const SWISS_LOOKAHEAD_NODE_BUDGET = 20_000;

export interface SwissLookaheadStats {
  usedNodes: number;
  exhausted: boolean;
}

type Pair = [string, string];

export class SwissLookahead {
  usedNodes = 0;
  completions = 0;
  first: { pairs: Pair[]; byeTeamId: string | null } | undefined;

  private readonly index: Map<string, number>;
  private readonly allowed: Uint8Array[];
  private readonly degrees: Int32Array;
  private readonly byes: number[];

  constructor(
    order: readonly string[],
    byeCount: ReadonlyMap<string, number>,
    hasPlayed: (a: string, b: string) => boolean,
    private readonly futureRounds: number,
  ) {
    this.index = new Map(order.map((id, index) => [id, index]));
    this.byes = order.map((id) => byeCount.get(id) ?? 0);
    this.allowed = order.map(() => new Uint8Array(order.length));
    this.degrees = new Int32Array(order.length);
    for (let a = 0; a < order.length; a += 1) {
      for (let b = a + 1; b < order.length; b += 1) {
        if (!hasPlayed(order[a], order[b])) this.setGame(a, b, 1);
      }
    }
  }

  get exhausted(): boolean {
    return this.usedNodes === SWISS_LOOKAHEAD_NODE_BUDGET;
  }

  visitNode(): boolean {
    if (this.exhausted) return false;
    this.usedNodes += 1;
    return !this.exhausted;
  }

  accept(pairs: Pair[], byeTeamId: string | null): boolean {
    this.completions += 1;
    this.first ??= { pairs: [...pairs], byeTeamId };
    const games = pairs.map(([a, b]) => [this.index.get(a)!, this.index.get(b)!]);
    const bye = byeTeamId === null ? null : this.index.get(byeTeamId)!;
    for (const [a, b] of games) this.setGame(a, b, 0);
    if (bye !== null) this.byes[bye] += 1;
    const found = this.canFinish(this.futureRounds);
    if (bye !== null) this.byes[bye] -= 1;
    for (const [a, b] of games) this.setGame(a, b, 1);
    return found;
  }

  private setGame(a: number, b: number, allowed: 0 | 1): void {
    this.allowed[a][b] = allowed;
    this.allowed[b][a] = allowed;
    this.degrees[a] += allowed === 1 ? 1 : -1;
    this.degrees[b] += allowed === 1 ? 1 : -1;
  }

  private canFinish(rounds: number): boolean {
    if (rounds === 0) return true;
    if (!this.visitNode()) return false;
    const size = this.degrees.length;
    const odd = size % 2 !== 0;
    const minDegree = Math.min(...this.degrees);

    // On an even field, minimum degree >= size / 2 guarantees a perfect
    // matching (Dirac's theorem). Account for the edges consumed by earlier
    // rounds and, on an odd field, the vertex removed for any eligible bye.
    if (minDegree >= Math.ceil(size / 2) + rounds - 1) return true;

    if (!odd) return minDegree >= rounds && this.matchRound(rounds, null);

    const minByes = Math.min(...this.byes);
    let maxByes = minByes;
    let cost = 0;
    // A team can receive a bye at level L only after every team has at least
    // L byes. Count the rounds needed to reach each level.
    while (cost < rounds) {
      maxByes += 1;
      cost = this.byes.reduce((sum, count) => sum + Math.max(0, maxByes - count), 0);
    }
    let requiredByes = 0;
    for (let team = 0; team < size; team += 1) {
      const needed = Math.max(0, rounds - this.degrees[team]);
      if (needed > Math.max(0, maxByes - this.byes[team])) return false;
      requiredByes += needed;
    }
    if (requiredByes > rounds) return false;

    for (let bye = 0; bye < size; bye += 1) {
      if (this.byes[bye] !== minByes) continue;
      this.byes[bye] += 1;
      const found = this.matchRound(rounds, bye);
      this.byes[bye] -= 1;
      if (found || this.exhausted) return found;
    }
    return false;
  }

  private matchRound(rounds: number, bye: number | null): boolean {
    const size = this.degrees.length;
    const unpaired = new Uint8Array(size).fill(1);
    const opponents = this.degrees.slice();
    if (bye !== null) {
      unpaired[bye] = 0;
      for (let team = 0; team < size; team += 1) opponents[team] -= this.allowed[bye][team];
    }
    const playing = bye === null ? size : size - 1;

    const search = (remaining: number): boolean => {
      if (!this.visitNode()) return false;
      if (remaining === 0) return this.canFinish(rounds - 1);

      let head = -1;
      let fewest = size;
      for (let team = 0; team < size; team += 1) {
        if (unpaired[team] && opponents[team] < fewest) {
          head = team;
          fewest = opponents[team];
        }
      }
      if (fewest === 0) return false;

      // Without byes, future rounds are interchangeable. A team with exactly
      // enough opponents must play all of them, so fix its first edge.
      const forceFirst = bye === null && playing === remaining && fewest === rounds;
      unpaired[head] = 0;
      const headEdges = this.allowed[head];
      for (let other = 0; other < size; other += 1) {
        if (!unpaired[other] || !headEdges[other]) continue;

        const otherEdges = this.allowed[other];
        unpaired[other] = 0;
        for (let team = 0; team < size; team += 1) {
          opponents[team] -= headEdges[team] + otherEdges[team];
        }
        this.setGame(head, other, 0);
        const found = search(remaining - 2);
        this.setGame(head, other, 1);
        for (let team = 0; team < size; team += 1) {
          opponents[team] += headEdges[team] + otherEdges[team];
        }
        unpaired[other] = 1;
        if (found || this.exhausted || forceFirst) {
          unpaired[head] = 1;
          return found;
        }
      }
      unpaired[head] = 1;
      return false;
    };

    return search(playing);
  }
}
