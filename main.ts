// Rubik's Cube solver for make.fun: "Build the best Rubik's Cube solver, 6 December 2026".
//
// A from-scratch implementation of Kociemba's two-phase algorithm, written for this
// entry. No solver library is used and no existing solver code is copied: the search,
// the pruning tables and the coordinate code below are my own work.
//
// What the competition's published kit defines (and this file follows) is the data
// format: the 54-letter facelet string (Kociemba order, faces U, R, F, D, L, B) and
// the 18 face turns, as specified in the kit's generator/subject/cube.mjs header.
// The move tables (BASIC) and the facelet layout tables below are those published
// definitions; everything built on top of them -- the cubie model, the coordinates,
// the pruning tables and the two-phase search -- is implemented here.
//
// How it works, in brief:
//   * A cube is kept as cubies: corner permutation/orientation (cp/co) and edge
//     permutation/orientation (ep/eo).
//   * Phase 1 drives the cube into the subgroup G1 (all corners and edges oriented,
//     the four middle-slice edges inside the slice) with an IDA* search guided by
//     two pruning tables, (slice, flip) and (slice, twist).
//   * Phase 2 solves inside G1 with the ten moves that stay there (quarter/half
//     turns of U and D, half turns of R, L, F, B), again IDA*, guided by the
//     (corner permutation, slice permutation) and (edge permutation, slice
//     permutation) pruning tables.
//   * The solver first finds one complete solution, then improves it: it enumerates
//     further phase-1 solutions at the next depths and keeps the shortest total.
//     All search budgets are fixed node counts, so the program is deterministic:
//     the same input always produces the same solution bytes.
//   * A scramble of 16-18 moves has par 14-16, so a solution at or under par scores
//     the full 1,000 points for its cube.
//
// Input/output contract (the kit's RULES.txt): the program is run once per set as
// `node /bot/main.ts` with MAKEFUN_INPUT_DIR holding <id>/cube.txt for i001..i010
// and MAKEFUN_OUTPUT_DIR receiving <id>/solution.txt, a whitespace-separated move
// string (U, U2, U' and friends, half-turn metric). Defaults are /input and /output.

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// ---------------------------------------------------------------------------
// The six clockwise face turns, as cubie permutations and orientation changes
// (the kit's published move definitions: U R F D L B, in that order).
// For a turn, cp[to] names the cubie that moves into position `to`, and co[to]
// the twist it gains there; ep/eo are the same for the edges.
// ---------------------------------------------------------------------------
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR, DF,
// DL, DB, FR, FL, BL, BR. The facelet indices of each cubie in its home spot,
// and the colour letters each cubie carries, in the same order.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// A move number is face * 3 + power: power 0 a quarter turn, 1 a half turn,
// 2 a counter-clockwise quarter turn. 18 moves in all.
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// The ten moves that keep a cube inside G1 (phase 2): quarter and half turns of
// U and D, half turns of R, L, F and B.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ---------------------------------------------------------------------------
// Cubie model
// ---------------------------------------------------------------------------
function solvedCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Scratch space reused by the move-table builder so it allocates nothing.
const TMP_CP = new Array(8);
const TMP_CO = new Array(8);
const TMP_EP = new Array(12);
const TMP_EO = new Array(12);

// Multiply cube c by one clockwise face turn f, in place.
function applyBasicInPlace(c, f) {
  const b = BASIC[f];
  for (let i = 0; i < 8; i++) {
    const s = b.cp[i];
    TMP_CP[i] = c.cp[s];
    TMP_CO[i] = (c.co[s] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const s = b.ep[i];
    TMP_EP[i] = c.ep[s];
    TMP_EO[i] = (c.eo[s] + b.eo[i]) % 2;
  }
  for (let i = 0; i < 8; i++) { c.cp[i] = TMP_CP[i]; c.co[i] = TMP_CO[i]; }
  for (let i = 0; i < 12; i++) { c.ep[i] = TMP_EP[i]; c.eo[i] = TMP_EO[i]; }
}

function applyMove(c, m) {
  const f = (m / 3) | 0;
  const n = (m % 3) + 1;
  for (let k = 0; k < n; k++) applyBasicInPlace(c, f);
}

function applyMoves(c, moves) {
  for (const m of moves) applyMove(c, m);
}

function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
    }
  }
  return out.join('');
}

// Parse a 54-letter facelet string into cubies, or null when it names no cube.
// With loose set, the centre check and the round-trip check are skipped: that
// parses the facelet string of a whole-cube rotation, whose centres sit on
// other faces (see rotateCube below).
function cubeFromFacelets(s, loose) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  if (!loose) for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (!loose && toFacelets(c) !== s) return null;
  return c;
}

// ---------------------------------------------------------------------------
// Whole-cube rotations, for trying the other two UD axes. A rotation is a
// 3D rotation of the facelets: each facelet has coordinates (x right, y up,
// z toward F) from the kit's net, and a rotation maps those coordinates to
// another facelet's. Rotating the cube and solving it is the same problem
// with a different UD axis, and a solution for the rotated cube maps back
// through the inverse face map (powers are preserved: a rotation keeps a
// turn clockwise as seen from outside its face).
// ---------------------------------------------------------------------------
const FACELET_XYZ = (() => {
  const a = new Array(54);
  for (let i = 0; i < 54; i++) {
    const face = (i / 9) | 0;
    const r = ((i % 9) / 3) | 0;
    const c = i % 3;
    let x;
    let y;
    let z;
    if (face === 0) { x = c - 1; y = 1; z = r - 1; }
    else if (face === 1) { x = 1; y = 1 - r; z = 1 - c; }
    else if (face === 2) { x = c - 1; y = 1 - r; z = 1; }
    else if (face === 3) { x = c - 1; y = -1; z = 1 - r; }
    else if (face === 4) { x = -1; y = 1 - r; z = c - 1; }
    else { x = 1 - c; y = 1 - r; z = -1; }
    a[i] = [x, y, z];
  }
  return a;
})();
const FACE_NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const XYZ_INDEX = new Map();
for (let i = 0; i < 54; i++) {
  XYZ_INDEX.set(FACELET_XYZ[i].join(',') + '|' + FACE_NORMALS[(i / 9) | 0].join(','), i);
}

// Build a rotation from a map on (x, y, z). Returns the facelet permutation
// P (the sticker at i moves to P[i]), faceMap (the face whose stickers move
// to a face) and invFace (a move on face g of the rotated cube is a move on
// face invFace[g] of the original). A facelet is keyed by its cubie position
// and its face normal together: the three facelets of one corner share a
// position, so the position alone does not identify a facelet.
function makeRotation(rot) {
  const P = new Array(54);
  for (let i = 0; i < 54; i++) {
    const p = FACELET_XYZ[i];
    const n = FACE_NORMALS[(i / 9) | 0];
    const q = rot(p[0], p[1], p[2]);
    const m = rot(n[0], n[1], n[2]);
    P[i] = XYZ_INDEX.get(q.join(',') + '|' + m.join(','));
  }
  const faceMap = new Array(6);
  for (let f = 0; f < 6; f++) {
    const q = rot(FACE_NORMALS[f][0], FACE_NORMALS[f][1], FACE_NORMALS[f][2]);
    faceMap[f] = FACE_NORMALS.findIndex((n) => n[0] === q[0] && n[1] === q[1] && n[2] === q[2]);
  }
  const invFace = new Array(6);
  for (let f = 0; f < 6; f++) invFace[faceMap[f]] = f;
  return { P, faceMap, invFace };
}

// The three UD axes: identity (U/D), Rx (U->F: F/B axis), Rz (U->L: L/R axis).
const ROTATIONS = [
  null,
  makeRotation((x, y, z) => [x, -z, y]),
  makeRotation((x, y, z) => [-y, x, z]),
];

function rotateCube(cube, rot) {
  const s = toFacelets(cube);
  const t = new Array(54);
  for (let i = 0; i < 54; i++) t[rot.P[i]] = s[i];
  // Rename the colours back so the centres are canonical: permuting the
  // positions alone would leave the centres moved, which the cubie model
  // cannot express. Positions permuted and colours renamed is the conjugate
  // of the original cube by the rotation -- a genuine reachable state, with
  // the same parity and orientation invariants.
  const u = t.map((ch) => FACES[rot.faceMap[FACES.indexOf(ch)]]);
  return cubeFromFacelets(u.join(''));
}

// ---------------------------------------------------------------------------
// Combinatorics and coordinates
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  for (let k = 0; k <= 12; k++) {
    if (k === 0 || k === n) CNK[n][k] = 1;
    else if (k < n) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
  }
}

// Corner twist: base-3 number over the first seven corners, 0..2186.
function twistOf(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function coFromTwist(t) {
  const co = new Array(8).fill(0);
  let s = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = t % 3;
    t = (t / 3) | 0;
    s += co[i];
  }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}

// Edge flip: base-2 number over the first eleven edges, 0..2047.
function flipOf(eo) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function eoFromFlip(f) {
  const eo = new Array(12).fill(0);
  let s = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = f % 2;
    f = (f / 2) | 0;
    s += eo[i];
  }
  eo[11] = s % 2;
  return eo;
}

// UD-slice coordinate: where the four middle-slice edges (FR, FL, BL, BR)
// sit among the twelve edge slots, as a combination rank, 0..494. Solved = 494.
function sliceOf(ep) {
  const p = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) p.push(i);
  return CNK[p[0]][1] + CNK[p[1]][2] + CNK[p[2]][3] + CNK[p[3]][4];
}
function epFromSlice(s) {
  const pos = new Array(4);
  let rem = s;
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (CNK[p + 1][k + 1] <= rem) p++;
    pos[k] = p;
    rem -= CNK[p][k + 1];
  }
  const ep = new Array(12);
  let u = 0;
  for (let i = 0; i < 12; i++) {
    const r = pos.indexOf(i);
    ep[i] = r >= 0 ? 8 + r : u++;
  }
  return ep;
}

// Lehmer code of a permutation, and back.
function permIndexOf(a) {
  let idx = 0;
  const n = a.length;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function permFromIndex(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const a = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    a[i] = avail.splice(q, 1)[0];
  }
  return a;
}

// Corner permutation, 0..40319; solved = 0.
function cpOf(cp) { return permIndexOf(cp); }
function cpFromIndex(c) { return permFromIndex(c, 8); }

// Permutation of the eight U/D edges (slots 0..7), 0..40319; solved = 0.
function ep8Of(ep) { return permIndexOf(ep.slice(0, 8)); }
function epFromIndex8(e) { return permFromIndex(e, 8).concat([8, 9, 10, 11]); }

// Permutation of the four slice edges (slots 8..11), 0..23; solved = 0.
function spOf(ep) {
  return permIndexOf([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8]);
}
function epFromSlicePerm(sp) {
  const a = permFromIndex(sp, 4);
  return [0, 1, 2, 3, 4, 5, 6, 7, a[0] + 8, a[1] + 8, a[2] + 8, a[3] + 8];
}

// ---------------------------------------------------------------------------
// Coordinate move tables, derived once at startup by applying each move to a
// cube built from the coordinate and reading the coordinate back.
// ---------------------------------------------------------------------------
function buildMoveTables() {
  const twist = [];
  const flip = [];
  const slice = [];
  const cp = [];
  const ep = [];
  const sp = [];
  for (let m = 0; m < 18; m++) {
    twist.push(new Uint16Array(2187));
    flip.push(new Uint16Array(2048));
    slice.push(new Uint16Array(495));
    cp.push(new Uint16Array(40320));
    ep.push(new Uint16Array(40320));
    sp.push(new Uint16Array(24));
    for (let t = 0; t < 2187; t++) {
      const c = solvedCube();
      c.co = coFromTwist(t);
      applyMove(c, m);
      twist[m][t] = twistOf(c.co);
    }
    for (let f = 0; f < 2048; f++) {
      const c = solvedCube();
      c.eo = eoFromFlip(f);
      applyMove(c, m);
      flip[m][f] = flipOf(c.eo);
    }
    for (let s = 0; s < 495; s++) {
      const c = solvedCube();
      c.ep = epFromSlice(s);
      applyMove(c, m);
      slice[m][s] = sliceOf(c.ep);
    }
    for (let i = 0; i < 40320; i++) {
      const c = solvedCube();
      c.cp = cpFromIndex(i);
      applyMove(c, m);
      cp[m][i] = cpOf(c.cp);
    }
    for (let i = 0; i < 40320; i++) {
      const c = solvedCube();
      c.ep = epFromIndex8(i);
      applyMove(c, m);
      ep[m][i] = ep8Of(c.ep);
    }
    for (let i = 0; i < 24; i++) {
      const c = solvedCube();
      c.ep = epFromSlicePerm(i);
      applyMove(c, m);
      sp[m][i] = spOf(c.ep);
    }
  }
  return { twist, flip, slice, cp, ep, sp };
}

// ---------------------------------------------------------------------------
// Pruning tables: breadth-first distances from the goal, over the combined
// coordinates. Each is an admissible heuristic for its phase.
// ---------------------------------------------------------------------------
function buildPrune1A(M) {
  const N = 495 * 2048;
  const dist = new Int8Array(N).fill(-1);
  const q = new Int32Array(N);
  let head = 0;
  let tail = 0;
  const goal = 494 * 2048;
  dist[goal] = 0;
  q[tail++] = goal;
  while (head < tail) {
    const cur = q[head++];
    const d = dist[cur];
    const sl = (cur / 2048) | 0;
    const fl = cur - 2048 * sl;
    for (let m = 0; m < 18; m++) {
      const n = M.slice[m][sl] * 2048 + M.flip[m][fl];
      if (dist[n] < 0) {
        dist[n] = d + 1;
        q[tail++] = n;
      }
    }
  }
  return dist;
}

function buildPrune1B(M) {
  const N = 495 * 2187;
  const dist = new Int8Array(N).fill(-1);
  const q = new Int32Array(N);
  let head = 0;
  let tail = 0;
  const goal = 494 * 2187;
  dist[goal] = 0;
  q[tail++] = goal;
  while (head < tail) {
    const cur = q[head++];
    const d = dist[cur];
    const sl = (cur / 2187) | 0;
    const tw = cur - 2187 * sl;
    for (let m = 0; m < 18; m++) {
      const n = M.slice[m][sl] * 2187 + M.twist[m][tw];
      if (dist[n] < 0) {
        dist[n] = d + 1;
        q[tail++] = n;
      }
    }
  }
  return dist;
}

function buildPrune2A(M) {
  const N = 40320 * 24;
  const dist = new Int8Array(N).fill(-1);
  const q = new Int32Array(N);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  q[tail++] = 0;
  while (head < tail) {
    const cur = q[head++];
    const d = dist[cur];
    const cp = (cur / 24) | 0;
    const sp = cur - 24 * cp;
    for (let i = 0; i < 10; i++) {
      const m = P2_MOVES[i];
      const n = M.cp[m][cp] * 24 + M.sp[m][sp];
      if (dist[n] < 0) {
        dist[n] = d + 1;
        q[tail++] = n;
      }
    }
  }
  return dist;
}

function buildPrune2B(M) {
  const N = 40320 * 24;
  const dist = new Int8Array(N).fill(-1);
  const q = new Int32Array(N);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  q[tail++] = 0;
  while (head < tail) {
    const cur = q[head++];
    const d = dist[cur];
    const ep = (cur / 24) | 0;
    const sp = cur - 24 * ep;
    for (let i = 0; i < 10; i++) {
      const m = P2_MOVES[i];
      const n = M.ep[m][ep] * 24 + M.sp[m][sp];
      if (dist[n] < 0) {
        dist[n] = d + 1;
        q[tail++] = n;
      }
    }
  }
  return dist;
}

// ---------------------------------------------------------------------------
// Search. All budgets are fixed node counts, so results are deterministic.
// ---------------------------------------------------------------------------
const P1A = { d: null };
const P1B = { d: null };
const P2A = { d: null };
const P2B = { d: null };
let MT = null;

function h1(tw, fl, sl) {
  const a = P1A.d[sl * 2048 + fl];
  const b = P1B.d[sl * 2187 + tw];
  return a > b ? a : b;
}
function h2(cp, ep, sp) {
  const a = P2A.d[cp * 24 + sp];
  const b = P2B.d[ep * 24 + sp];
  return a > b ? a : b;
}

// Two faces are opposite when their turns commute: U/D, R/L, F/B. A sequence
// A B A (or A B A') with A and B on opposite faces always collapses to a
// shorter equal sequence (A A B, or B), so no shortest solution contains one:
// after two moves on opposite faces, the next move cannot be on either face.
function opposite(a, b) {
  return (a === 0 && b === 3) || (a === 3 && b === 0) ||
         (a === 1 && b === 4) || (a === 4 && b === 1) ||
         (a === 2 && b === 5) || (a === 5 && b === 2);
}

// Collect up to maxSols phase-1 solutions of length at most maxDepth, in
// depth-first order. Returns { sols, nodes, aborted }.
function collectPhase1(tw, fl, sl, maxDepth, maxSols, nodeLimit) {
  const out = [];
  const path = [];
  let nodes = 0;
  let aborted = false;
  function dfs(t, f, s, depth, prevFace, prevPrevFace) {
    if (out.length >= maxSols || aborted) return;
    if (t === 0 && f === 0 && s === 494) {
      out.push(path.slice());
      return;
    }
    if (depth === 0) return;
    if (h1(t, f, s) > depth) return;
    for (let m = 0; m < 18; m++) {
      if (out.length >= maxSols || aborted) return;
      const face = (m / 3) | 0;
      if (face === prevFace) continue;
      if (face === prevPrevFace && opposite(face, prevFace)) continue;
      if (++nodes > nodeLimit) {
        aborted = true;
        return;
      }
      path.push(m);
      dfs(MT.twist[m][t], MT.flip[m][f], MT.slice[m][s], depth - 1, face, prevFace);
      path.pop();
    }
  }
  dfs(tw, fl, sl, maxDepth, -1, -1);
  return { sols: out, nodes, aborted };
}

// Find a shortest phase-2 completion (length at most cap) for the cube, or
// null. Returns { sol, nodes, aborted }. nodeLimit bounds the whole call.
function searchPhase2(cube, cap, nodeLimit) {
  const cp0 = cpOf(cube.cp);
  const ep0 = ep8Of(cube.ep);
  const sp0 = spOf(cube.ep);
  const h0 = h2(cp0, ep0, sp0);
  let nodes = 0;
  let aborted = false;
  for (let d = h0; d <= cap; d++) {
    const path = [];
    let found = null;
    (function dfs(cp, ep, sp, depth, prevFace, prevPrevFace) {
      if (found || aborted) return;
      if (cp === 0 && ep === 0 && sp === 0) {
        found = path.slice();
        return;
      }
      if (depth === 0) return;
      if (h2(cp, ep, sp) > depth) return;
      for (let i = 0; i < 10; i++) {
        if (found || aborted) return;
        const m = P2_MOVES[i];
        const face = (m / 3) | 0;
        if (face === prevFace) continue;
        if (face === prevPrevFace && opposite(face, prevFace)) continue;
        if (++nodes > nodeLimit) {
          aborted = true;
          return;
        }
        path.push(m);
        dfs(MT.cp[m][cp], MT.ep[m][ep], MT.sp[m][sp], depth - 1, face, prevFace);
        path.pop();
      }
    })(cp0, ep0, sp0, d, -1, -1);
    if (found) return { sol: found, nodes, aborted: false };
    if (aborted) return { sol: null, nodes, aborted: true };
  }
  return { sol: null, nodes, aborted: false };
}

// Solve one cube on one UD axis. Budgets are fixed node counts (deterministic).
// Pass A finds one complete solution: it enumerates phase-1 solutions, ranks
// them by their phase-2 lower bound (d1 + h2) and tries the most promising
// first. Pass B improves it by trying further phase-1 solutions at the next
// depths and keeping the shortest total.
function solveOne(cube, nodeBudget) {
  if (isSolved(cube)) return [];
  const tw0 = twistOf(cube.co);
  const fl0 = flipOf(cube.eo);
  const sl0 = sliceOf(cube.ep);
  const h1min = h1(tw0, fl0, sl0);

  let best = null;
  let bestLen = Infinity;
  let d1min = -1;
  let spent = 0;
  const TOTAL_NODES = nodeBudget;

  // Try phase-1 candidates in order of increasing lower bound on the total
  // length, keeping the best complete solution found. totalCap is the longest
  // total solution worth finding; attempts bounds how many candidates to try.
  function tryCandidates(p1sols, totalCap, attempts) {
    const scored = [];
    for (const p1 of p1sols) {
      const c2 = cloneCube(cube);
      applyMoves(c2, p1);
      const lb = p1.length + h2(cpOf(c2.cp), ep8Of(c2.ep), spOf(c2.ep));
      if (lb < bestLen && lb <= totalCap) scored.push({ p1, c2, lb });
    }
    scored.sort((a, b) => a.lb - b.lb);
    let tried = 0;
    for (const cand of scored) {
      if (tried >= attempts || spent > TOTAL_NODES || bestLen <= 15) break;
      tried++;
      const r2 = searchPhase2(cand.c2, totalCap - cand.p1.length, 2000000);
      spent += r2.nodes;
      if (r2.sol) {
        const tot = cand.p1.concat(r2.sol);
        if (tot.length < bestLen) {
          best = tot;
          bestLen = tot.length;
        }
      }
    }
  }

  for (let d1 = h1min; d1 <= 12 && !best; d1++) {
    const r = collectPhase1(tw0, fl0, sl0, d1, 100, 1000000);
    spent += r.nodes;
    if (r.sols.length) {
      tryCandidates(r.sols, d1 + 24, 10);
      if (best) d1min = d1;
    }
    if (spent > TOTAL_NODES) break;
  }
  if (!best) return null;

  for (let d1 = d1min; d1 <= Math.min(12, d1min + 3); d1++) {
    if (bestLen <= 15 || spent > TOTAL_NODES) break;
    const r = collectPhase1(tw0, fl0, sl0, d1, 1000, 3000000);
    spent += r.nodes;
    if (r.sols.length) tryCandidates(r.sols, bestLen - 1, 50);
  }
  return best;
}

// Solve one cube, trying the three UD axes in turn and keeping the shortest
// solution. Each axis gets its own fixed node budget; the search stops early
// once a solution at or under 15 moves is found (par is at most 16).
function solveCube(cube) {
  if (isSolved(cube)) return [];
  let best = null;
  let bestLen = Infinity;
  for (let a = 0; a < ROTATIONS.length; a++) {
    if (bestLen <= 15) break;
    const rot = ROTATIONS[a];
    const target = rot ? rotateCube(cube, rot) : cube;
    const sol = solveOne(target, 25000000);
    if (!sol) continue;
    const mapped = rot ? sol.map((m) => rot.invFace[(m / 3) | 0] * 3 + (m % 3)) : sol;
    if (mapped.length < bestLen) {
      best = mapped;
      bestLen = mapped.length;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Entry point: solve every cube under the input dir, write solution.txt per id.
// ---------------------------------------------------------------------------
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

MT = buildMoveTables();
P1A.d = buildPrune1A(MT);
P1B.d = buildPrune1B(MT);
P2A.d = buildPrune2A(MT);
P2B.d = buildPrune2B(MT);

for (const id of readdirSync(INPUT_DIR).sort()) {
  const dir = join(INPUT_DIR, id);
  if (!statSync(dir).isDirectory()) continue;
  const raw = readFileSync(join(dir, 'cube.txt'), 'utf8').trim();
  const cube = cubeFromFacelets(raw);
  let text = '';
  if (cube) {
    const moves = solveCube(cube);
    if (moves) text = moves.map(moveName).join(' ');
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), text + '\n');
}
