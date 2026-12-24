// favourites.js — the shapes marked with a heart, kept in this browser. No DOM. Like
// saved palettes, works for the visit when storage is refused.

const KEY = 'fractal-favourites';

// known: the shapes that exist, so that one since removed is dropped.
export function createFavourites(known, storage = () => globalThis.localStorage) {
  let list = [];
  try {
    const kept = JSON.parse(storage().getItem(KEY));
    if (Array.isArray(kept)) list = [...new Set(kept)].filter((name) => known.includes(name));
  } catch (_) { /* none kept, or no storage */ }
  return {
    get all() { return [...list]; },
    has: (name) => list.includes(name),
    toggle(name) {
      list = list.includes(name) ? list.filter((other) => other !== name) : [...list, name];
      try { storage().setItem(KEY, JSON.stringify(list)); } catch (_) { /* this visit only */ }
      return list.includes(name);
    },
  };
}
