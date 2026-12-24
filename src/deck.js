// deck.js — the order in which Discover shows the shapes: shuffled, every one once
// before any comes round again, and with a memory, so that going back returns to what
// was actually seen. Pure: no DOM.

// Fisher-Yates.
function shuffled(items, random) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// items: every value once. first: the one already showing, which opens the deck.
// makeRound: the order of one round, if not simply all of them shuffled.
export function createDeck(items, first, random = Math.random, makeRound = () => shuffled(items, random)) {
  const order = [first, ...makeRound().filter((item) => item !== first)];
  let at = 0;
  const deal = () => {
    if (at + 1 < order.length) return;
    const last = order[order.length - 1];
    const round = makeRound();
    // Never the same one twice running, across the join.
    if (round.length > 1 && round[0] === last) round.push(round.shift());
    order.push(...round);
  };
  return {
    get current() { return order[at]; },
    // What next() would give, so that it can be got ready.
    get upcoming() { deal(); return order[at + 1]; },
    get hasPrevious() { return at > 0; },
    // Position within the current round, from 1.
    get position() { return (at % items.length) + 1; },
    get size() { return items.length; },
    next() { deal(); at++; return order[at]; },
    previous() { if (at > 0) at--; return order[at]; },
    // Swap the current one for the next, as if it had never come up.
    swap() { deal(); order.splice(at, 1); return order[at]; },
  };
}

// Two favoured ones, then one of the others, and so on: every favoured one once a
// round, with a different few of the others each time.
export function createFavouringDeck(favoured, others, first, random = Math.random) {
  return createDeck([...favoured, ...others], first, random, () => {
    const rest = shuffled(others, random);
    return shuffled(favoured, random).flatMap((item, i) => (i % 2 && rest.length ? [item, rest.pop()] : [item]));
  });
}
