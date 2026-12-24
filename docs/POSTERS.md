# Posters

Five shapes, chosen for range as well as looks: `src/shop.js` lists them, each with the palette and the camera it was taken with.

**To open the shop**, paste addresses into `src/shop.js`: `TIP_URL` for the tip page, and `url` for each poster in the print shop. Whatever has no address yet does not show. `?shop=preview` shows everything beforehand.

**A picture taken with the camera button is as large as the screen**, which is not enough for paper. A poster is drawn afresh:

```js
handle.setFractal('hopf');
await handle.whenReady();
handle.setPalette('neon-hyperspace');
handle.setOrbit({ yaw: 0.6, pitch: 0.35, zoom: 1.2 });
const png = await handle.picture(null, { size: [3600, 4800], samples: 8 });
```

3600 × 4800 is 18 × 24 inches at 200 dots an inch, or 12 × 16 at 300. The limit is the GPU's largest texture, 8192 on most. The whole poster is drawn in one go, which is a lot to ask of a modest GPU: letting visitors print a view of their own would need it drawn in tiles.

The full-size files are not in this repository. `posters/` holds the small ones the page shows.
