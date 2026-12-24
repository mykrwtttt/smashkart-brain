// Hunter perception: finds loot boxes, enemy karts, and walls ahead from
// raw pixels. Pure function so it can be unit-tested in Node.
//
// What we know about Smash Karts visuals:
//  - loot boxes are red cubes with a yellow "?" -> red+yellow cluster
//  - enemy karts are saturated colours that MOVE -> colour + motion cluster
//  - a wall filling the centre ahead is a big uniform colour patch
//  - your own kart sits bottom-centre, so that region is ignored
//
// v0.7: positions are pixel centroids, not 16x9 cell centres. Cell
// quantisation was ±0.03 screen-x, which at firing range is wider than a
// kart — the bot literally could not aim finer than that. Also returns up
// to 4 enemy candidates so the tracker can stick to one target instead of
// flip-flopping to whichever kart scored highest this frame.
(function (root) {
  'use strict';

  function analyzeFrame(px, width, height, prevPx) {
    const COLS = 16, ROWS = 9;
    const cellW = width / COLS, cellH = height / ROWS;
    const cells = [];
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        let redPx = 0, yellowPx = 0, wallPx = 0, enemyPx = 0, n = 0, sum = 0, sumSq = 0, chromaSum = 0;
        let eSumX = 0, eSumY = 0, lSumX = 0, lSumY = 0, lPx = 0;
        const x0 = Math.floor(c * cellW), x1 = Math.floor((c + 1) * cellW);
        const y0 = Math.floor(r * cellH), y1 = Math.floor((r + 1) * cellH);
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const i = (y * width + x) * 4;
            const R = px[i], G = px[i + 1], B = px[i + 2];
            const chroma = Math.max(R, G, B) - Math.min(R, G, B);
            const isRed = R > 165 && R - G > 75 && R - B > 60;
            const isYellow = R > 195 && G > 160 && B < 135 && R - B > 90;
            if (isRed) redPx++;
            if (isYellow) yellowPx++;
            if (isRed || isYellow) { lSumX += x; lSumY += y; lPx++; }
            const isPurpleWall = B > 115 && R > 75 && G < 135 && B > R;
            if (isPurpleWall) wallPx++;
            let motion = 0;
            if (prevPx) {
              motion = Math.abs(R - prevPx[i]) + Math.abs(G - prevPx[i + 1]) + Math.abs(B - prevPx[i + 2]);
            }
            if (chroma > 95 && motion > 90 && !isPurpleWall) {
              enemyPx++; eSumX += x; eSumY += y;
            }
            chromaSum += chroma;
            const gray = (R + G + B) / 3;
            sum += gray; sumSq += gray * gray; n++;
          }
        }
        const mean = sum / n;
        const std = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
        // Loot = red AND yellow together (orange karts are red-ish only).
        const lootScore = Math.sqrt((redPx / n) * (yellowPx / n));
        cells.push({
          c, r, loot: lootScore, enemy: enemyPx / n, std, chroma: chromaSum / n,
          wall: wallPx / n, enemyPx, eSumX, eSumY, lPx, lSumX, lSumY,
        });
      }
    }
    const usable = (cell) =>
      cell.r >= 1 && cell.r <= 7 && !(cell.r >= 6 && cell.c >= 6 && cell.c <= 9);
    const cellAt = (c, r) => (c >= 0 && c < COLS && r >= 0 && r < ROWS) ? cells[r * COLS + c] : null;

    // Centroid of a cluster: seed cell + neighbours that also carry the
    // signal, weighted by matching pixels. Continuous position + size
    // (size is a range proxy: bigger = closer).
    function cluster(seed, kind) {
      let pxCount = 0, sx = 0, sy = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const cell = cellAt(seed.c + dc, seed.r + dr);
          if (!cell || !usable(cell)) continue;
          if (kind === 'enemy') {
            if (cell.enemy < 0.03) continue;
            pxCount += cell.enemyPx; sx += cell.eSumX; sy += cell.eSumY;
          } else {
            if (cell.loot < 0.015) continue;
            pxCount += cell.lPx; sx += cell.lSumX; sy += cell.lSumY;
          }
        }
      }
      if (!pxCount) return null;
      return {
        x: (sx / pxCount + 0.5) / width,
        y: (sy / pxCount + 0.5) / height,
        score: seed[kind],
        size: pxCount / (width * height),
      };
    }

    function candidates(kind, minScore, maxCount, excludeNear) {
      // Real-frame hotspots that are not enemies: row 1 = sky/HUD/horizon,
      // centre rows 5+ = your own kart, bottom-right = weapon button.
      // (HUD/own-kart hotspot exclusions were tried on real frames and
      // tanked sim kills 0.25 -> 0.04: close-centre enemies live in those
      // cells. Reverted; hotspot false positives remain a known limit.)
      const seedOk = (cell) => usable(cell);
      const seeds = cells
        .filter((cell) => seedOk(cell) && cell[kind] >= minScore)
        .sort((a, b) => b[kind] - a[kind]);
      const out = [];
      for (const seed of seeds) {
        if (out.length >= maxCount) break;
        const cx = (seed.c + 0.5) / COLS, cy = (seed.r + 0.5) / ROWS;
        // Non-max suppression: one candidate per kart/box, not per cell.
        if (out.some((o) => Math.abs(o.x - cx) < 0.13 && Math.abs(o.y - cy) < 0.20)) continue;
        if (excludeNear && Math.abs(cx - excludeNear.x) < 0.12 && Math.abs(cy - excludeNear.y) < 0.18) continue;
        const found = cluster(seed, kind);
        if (!found) continue;
        // Real-game calibration (internet gameplay frames): saturated
        // scenery (green/pink/orange arena blocks) + ego-motion makes huge
        // "enemy"/"loot" clusters covering whole cells. A kart/box is a
        // compact cluster. Reject scenery-sized blobs and keep looking —
        // a real kart may be the next seed. (Sim clusters: size <0.007.)
        if (kind === 'enemy' && (found.size > 0.016 || found.score > 0.85)) continue;
        if (kind === 'loot' && found.size > 0.014) continue;
        // Edge of a scenery blob can look compact; if the signal continues
        // strongly in the ring around the cluster, it is scenery, not a kart.
        let continues = false;
        for (let dr = -2; dr <= 2 && !continues; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            if (Math.max(Math.abs(dr), Math.abs(dc)) !== 2) continue;
            const cell = cellAt(seed.c + dc, seed.r + dr);
            if (cell && cell[kind] > (kind === 'enemy' ? 0.5 : 0.25)) { continues = true; break; }
          }
        }
        if (continues) continue;
        out.push(found);
      }
      return out;
    }

    const lootCandidates = candidates('loot', 0.035, 3, null);
    const loot = lootCandidates[0] || null;
    // A loot box also moves on screen as you drive; don't hunt the box.
    const enemyCandidates = candidates('enemy', 0.06, 4, loot);
    const enemy = enemyCandidates[0] || null;

    // Wall ahead: purple-wall fraction in the centre, nearer rows weighted
    // more. Open side = side with less wall (std cannot tell wall from floor).
    const centre = cells.filter((cell) => cell.c >= 7 && cell.c <= 8 && cell.r >= 2 && cell.r <= 6);
    let wSum = 0, wallSum = 0;
    for (const cell of centre) { const w = cell.r; wSum += w; wallSum += cell.wall * w; }
    const wallAhead = Math.min(1, (wallSum / wSum) * 1.6);
    const sideWall = (c0, c1) => {
      const side = cells.filter((cell) => cell.c >= c0 && cell.c <= c1 && cell.r >= 3 && cell.r <= 7);
      return side.reduce((sum, cell) => sum + cell.wall, 0) / side.length;
    };
    const openLeft = 1 - sideWall(0, 4), openRight = 1 - sideWall(11, 15);
    // Navigation sectors (v0.8.5 pro driving): wall fraction in
    // left/centre/right, far rows (lookahead, plan early) and near rows
    // (immediate obstacle). The navigator scores candidate routes
    // against these instead of only reacting to centre wallAhead.
    const sector = (c0, c1, r0, r1) => {
      const part = cells.filter((cell) => cell.c >= c0 && cell.c <= c1 && cell.r >= r0 && cell.r <= r1);
      return Math.min(1, (part.reduce((sum, cell) => sum + cell.wall, 0) / part.length) * 1.6);
    };
    const wallSectors = {
      farL: sector(0, 5, 2, 4), farC: sector(6, 9, 2, 4), farR: sector(10, 15, 2, 4),
      nearL: sector(0, 5, 5, 7), nearC: sector(6, 9, 5, 7), nearR: sector(10, 15, 5, 7),
    };
    return { loot, enemy, lootCandidates, enemyCandidates, wallAhead, openLeft, openRight, wallSectors };
  }

  root.SmashPerception = { analyzeFrame };
  if (typeof module !== 'undefined' && module.exports) module.exports = { analyzeFrame };
})(typeof window !== 'undefined' ? window : globalThis);
