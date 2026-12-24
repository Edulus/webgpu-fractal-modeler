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
export function createDeck(items, first, random = Math.random) {
  const order = [first, ...shuffled(items.filter((item) => item !== first), random)];
  let at = 0;
  const deal = () => {
    if (at + 1 < order.length) return;
    const last = order[order.length - 1];
    const round = shuffled(items, random);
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
  };
}
