// Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261206.
// My own implementation of Herbert Kociemba's two-phase algorithm, written from
// scratch in this session. The cube model (cubie numbering, facelet order and the
// six face turns) is the competition's own published subject model, which the
// generator and the checker share: a facelet string is Kociemba's order, faces
// U, R, F, D, L, B, nine facelets each, and a move is a face letter with 2 or '.
// The solver below is my own code: my own coordinates, move tables, pruning
// tables (built by BFS at start-up) and search.
//
// Input:  /input/<id>/cube.txt (or MAKEFUN_INPUT_DIR), ten instances i001..i010.
// Output: /output/<id>/solution.txt (or MAKEFUN_OUTPUT_DIR), moves separated by
//         white space, half-turn metric. Deterministic: the search is cut off by
//         a node budget, never by the clock, so two runs write the same bytes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR,
// DF, DL, DB, FR, FL, BL, BR. A cubie cube is cp/co (8 corners) and ep/eo
// (12 edges). The six face turns below are the subject model's definition of
// how the cube turns: cp[to] names the corner that moves to position `to`,
// co[to] the orientation it gains there, and likewise for the edges.
const BASIC: ReadonlyArray<{
  cp: number[]; co: number[]; ep: number[]; eo: number[];
}> = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

const FACES = 'URFDLB';
const MOVE_NAMES = ['U', 'U2', "U'", 'R', 'R2', "R'", 'F', 'F2', "F'", 'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'"];
// Phase-2 moves: U, U2, U', D, D2, D', R2, L2, F2, B2.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// The 18 moves as cubie deltas, composed from the six face turns.
function composeMove(face: number, times: number): { cp: number[]; co: number[]; ep: number[]; eo: number[] } {
  let cp = [0, 1, 2, 3, 4, 5, 6, 7];
  let co = [0, 0, 0, 0, 0, 0, 0, 0];
  let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  let eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const b = BASIC[face];
  for (let t = 0; t < times; t++) {
    const ncp = new Array<number>(8);
    const nco = new Array<number>(8);
    const nep = new Array<number>(12);
    const neo = new Array<number>(12);
    for (let to = 0; to < 8; to++) { const f = b.cp[to]; ncp[to] = cp[f]; nco[to] = (co[f] + b.co[to]) % 3; }
    for (let to = 0; to < 12; to++) { const f = b.ep[to]; nep[to] = ep[f]; neo[to] = (eo[f] + b.eo[to]) % 2; }
    cp = ncp; co = nco; ep = nep; eo = neo;
  }
  return { cp, co, ep, eo };
}
const MOVES: Array<{ cp: number[]; co: number[]; ep: number[]; eo: number[] }> = [];
for (let m = 0; m < 18; m++) MOVES.push(composeMove((m / 3) | 0, (m % 3) + 1));

interface Cubie { cp: number[]; co: number[]; ep: number[]; eo: number[]; }
function solvedCube(): Cubie {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cloneCube(c: Cubie): Cubie {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}
// Apply move m to cube c, in place.
function applyMove(c: Cubie, m: number): void {
  const d = MOVES[m];
  const ncp = new Array<number>(8);
  const nco = new Array<number>(8);
  const nep = new Array<number>(12);
  const neo = new Array<number>(12);
  for (let to = 0; to < 8; to++) { const f = d.cp[to]; ncp[to] = c.cp[f]; nco[to] = (c.co[f] + d.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const f = d.ep[to]; nep[to] = c.ep[f]; neo[to] = (c.eo[f] + d.eo[to]) % 2; }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}
function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Facelet tables: which facelet of the 54-string belongs to each corner/edge
// position, and the colour letters of each cubie.
const fIdx = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET: number[][] = [
  [fIdx('U', 9), fIdx('R', 1), fIdx('F', 3)], [fIdx('U', 7), fIdx('F', 1), fIdx('L', 3)],
  [fIdx('U', 1), fIdx('L', 1), fIdx('B', 3)], [fIdx('U', 3), fIdx('B', 1), fIdx('R', 3)],
  [fIdx('D', 3), fIdx('F', 9), fIdx('R', 7)], [fIdx('D', 1), fIdx('L', 9), fIdx('F', 7)],
  [fIdx('D', 7), fIdx('B', 9), fIdx('L', 7)], [fIdx('D', 9), fIdx('R', 9), fIdx('B', 7)],
];
const EDGE_FACELET: number[][] = [
  [fIdx('U', 6), fIdx('R', 2)], [fIdx('U', 8), fIdx('F', 2)], [fIdx('U', 4), fIdx('L', 2)], [fIdx('U', 2), fIdx('B', 2)],
  [fIdx('D', 6), fIdx('R', 8)], [fIdx('D', 2), fIdx('F', 8)], [fIdx('D', 4), fIdx('L', 8)], [fIdx('D', 8), fIdx('B', 8)],
  [fIdx('F', 6), fIdx('R', 4)], [fIdx('F', 4), fIdx('L', 6)], [fIdx('B', 6), fIdx('L', 4)], [fIdx('B', 4), fIdx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Parse a 54-letter facelet string into cubie form. The inverse of the
// facelet spelling: the facelet at a corner's first slot holds the cubie's
// first colour (its U/D colour) when the orientation is 0, so the orientation
// is the slot holding that colour; likewise for the edges.
function fromFacelets(s: string): Cubie | null {
  if (s.length !== 54) return null;
  const c = solvedCube();
  for (let i = 0; i < 8; i++) {
    const letters = [s[CORNER_FACELET[i][0]], s[CORNER_FACELET[i][1]], s[CORNER_FACELET[i][2]]];
    const key = letters.slice().sort().join('');
    let cubie = -1;
    for (let k = 0; k < 8; k++) if (CORNER_COLOR[k].split('').sort().join('') === key) { cubie = k; break; }
    if (cubie < 0) return null;
    c.cp[i] = cubie;
    c.co[i] = letters.indexOf(CORNER_COLOR[cubie][0]);
  }
  for (let i = 0; i < 12; i++) {
    const letters = [s[EDGE_FACELET[i][0]], s[EDGE_FACELET[i][1]]];
    const key = letters.slice().sort().join('');
    let edge = -1;
    for (let k = 0; k < 12; k++) if (EDGE_COLOR[k].split('').sort().join('') === key) { edge = k; break; }
    if (edge < 0) return null;
    c.ep[i] = edge;
    c.eo[i] = letters.indexOf(EDGE_COLOR[edge][0]);
  }
  return c;
}
// Spell a cubie cube back as a facelet string (for self-tests).
function toFacelets(c: Cubie): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// ---------------------------------------------------------------- coordinates
function cnk(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return Math.round(r);
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];

// Twist: base-3 number of co[0..6]; co[7] follows from the sum being 0 mod 3.
function twistOf(c: Cubie): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + c.co[i];
  return t;
}
function coFromTwist(t: number): number[] {
  const co = new Array<number>(8).fill(0);
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; t = (t / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
// Flip: base-2 number of eo[0..10]; eo[11] follows from the sum being 0 mod 2.
function flipOf(c: Cubie): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + c.eo[i];
  return f;
}
function eoFromFlip(f: number): number[] {
  const eo = new Array<number>(12).fill(0);
  let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; f = (f / 2) | 0; sum += eo[i]; }
  eo[11] = sum % 2;
  return eo;
}
// Slice: which 4 of the 12 edge slots hold the middle-slice edges (FR, FL,
// BL, BR, pieces 8..11). Ranked by combinadic, with the solved set {8,9,10,11}
// as index 0: idx = 494 - (C(p0,1)+C(p1,2)+C(p2,3)+C(p3,4)).
function sliceOf(c: Cubie): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  return 494 - (cnk(pos[0], 1) + cnk(pos[1], 2) + cnk(pos[2], 3) + cnk(pos[3], 4));
}
function slicePositions(idx: number): number[] {
  let r = 494 - idx;
  const pos: number[] = [];
  // Unrank: find the largest p3 with C(p3,4) <= r, then p2, p1, p0.
  let p3 = 11;
  while (cnk(p3, 4) > r) p3--;
  r -= cnk(p3, 4);
  let p2 = p3 - 1;
  while (cnk(p2, 3) > r) p2--;
  r -= cnk(p2, 3);
  let p1 = p2 - 1;
  while (cnk(p1, 2) > r) p1--;
  r -= cnk(p1, 2);
  const p0 = r; // C(p0,1) = p0
  pos.push(p0, p1, p2, p3);
  return pos;
}
// Corner permutation: Lehmer code over cp[0..7].
function cpOf(c: Cubie): number {
  let idx = 0;
  for (let i = 0; i < 8; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 8; j++) if (c.cp[j] < c.cp[i]) smaller++;
    idx += smaller * FACT[7 - i];
  }
  return idx;
}
function cpFromIndex(idx: number): number[] {
  const pool = [0, 1, 2, 3, 4, 5, 6, 7];
  const cp = new Array<number>(8);
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    cp[i] = pool.splice(q, 1)[0];
  }
  return cp;
}
// Edge permutation of the 8 U/D edges (slots 0..7, pieces 0..7): Lehmer code.
function epUDOf(c: Cubie): number {
  let idx = 0;
  for (let i = 0; i < 8; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 8; j++) if (c.ep[j] < c.ep[i]) smaller++;
    idx += smaller * FACT[7 - i];
  }
  return idx;
}
function epUDFromIndex(idx: number): number[] {
  const pool = [0, 1, 2, 3, 4, 5, 6, 7];
  const ep = new Array<number>(8);
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    ep[i] = pool.splice(q, 1)[0];
  }
  return ep;
}
// E-slice permutation: Lehmer code of (ep[8..11] - 8) over 0..3.
function esliceOf(c: Cubie): number {
  let idx = 0;
  for (let i = 0; i < 4; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 4; j++) if (c.ep[8 + j] < c.ep[8 + i]) smaller++;
    idx += smaller * FACT[3 - i];
  }
  return idx;
}
function esliceFromIndex(idx: number): number[] {
  const pool = [0, 1, 2, 3];
  const es = new Array<number>(4);
  for (let i = 0; i < 4; i++) {
    const f = FACT[3 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    es[i] = pool.splice(q, 1)[0];
  }
  return es;
}

// ---------------------------------------------------------------- move tables
// Each coordinate's move table is built the same way: take a cube that carries
// only that coordinate (everything else solved), apply the move, and read the
// coordinate back. That keeps every table consistent with the cube model by
// construction, instead of hand-writing a second set of numbers.
function cubeWithTwist(t: number): Cubie {
  const c = solvedCube();
  c.co = coFromTwist(t);
  return c;
}
function cubeWithFlip(f: number): Cubie {
  const c = solvedCube();
  c.eo = eoFromFlip(f);
  return c;
}
function cubeWithSlice(s: number): Cubie {
  const c = solvedCube();
  const pos = slicePositions(s); // sorted ascending slots holding pieces 8..11
  const rest: number[] = [];
  for (let i = 0; i < 12; i++) if (!pos.includes(i)) rest.push(i);
  for (let j = 0; j < 4; j++) c.ep[pos[j]] = 8 + j;
  for (let j = 0; j < 8; j++) c.ep[rest[j]] = j;
  return c;
}
function cubeWithCp(cpIdx: number): Cubie {
  const c = solvedCube();
  c.cp = cpFromIndex(cpIdx);
  return c;
}
function cubeWithEpUD(epIdx: number): Cubie {
  const c = solvedCube();
  const ud = epUDFromIndex(epIdx);
  for (let i = 0; i < 8; i++) c.ep[i] = ud[i];
  return c;
}
function cubeWithEslice(esIdx: number): Cubie {
  const c = solvedCube();
  const es = esliceFromIndex(esIdx);
  for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + es[i];
  return c;
}

let TWIST_MOVE: Int32Array; // [2187][18]
let FLIP_MOVE: Int32Array; // [2048][18]
let SLICE_MOVE: Int32Array; // [495][18]
let CP_MOVE: Int32Array; // [40320][10] over P2_MOVES
let EP_MOVE: Int32Array; // [40320][10] over P2_MOVES
let ESLICE_MOVE: Int32Array; // [24][10] over P2_MOVES

function buildMoveTables(): void {
  TWIST_MOVE = new Int32Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const base = cubeWithTwist(t);
    for (let m = 0; m < 18; m++) {
      const c = cloneCube(base);
      applyMove(c, m);
      TWIST_MOVE[t * 18 + m] = twistOf(c);
    }
  }
  FLIP_MOVE = new Int32Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const base = cubeWithFlip(f);
    for (let m = 0; m < 18; m++) {
      const c = cloneCube(base);
      applyMove(c, m);
      FLIP_MOVE[f * 18 + m] = flipOf(c);
    }
  }
  SLICE_MOVE = new Int32Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const base = cubeWithSlice(s);
    for (let m = 0; m < 18; m++) {
      const c = cloneCube(base);
      applyMove(c, m);
      SLICE_MOVE[s * 18 + m] = sliceOf(c);
    }
  }
  // The phase-2 coordinate tables are built by direct permutation math (no
  // cube objects): a phase-2 move keeps the U/D edges in their slots and the
  // slice edges in theirs, so the new permutation is a plain re-indexing.
  // The twist/flip/slice tables above keep the representative-cube method.
  CP_MOVE = new Int32Array(40320 * 10);
  EP_MOVE = new Int32Array(40320 * 10);
  ESLICE_MOVE = new Int32Array(24 * 10);
  const cpArrs: number[][] = [];
  for (let i = 0; i < 40320; i++) cpArrs.push(cpFromIndex(i));
  const epArrs: number[][] = [];
  for (let i = 0; i < 40320; i++) epArrs.push(epUDFromIndex(i));
  const esArrs: number[][] = [];
  for (let i = 0; i < 24; i++) esArrs.push(esliceFromIndex(i));
  for (let pi = 0; pi < 10; pi++) {
    const d = MOVES[P2_MOVES[pi]];
    for (let i = 0; i < 40320; i++) {
      const arr = cpArrs[i];
      let idx = 0;
      for (let a = 0; a < 8; a++) {
        const v = arr[d.cp[a]];
        let smaller = 0;
        for (let b = a + 1; b < 8; b++) if (arr[d.cp[b]] < v) smaller++;
        idx += smaller * FACT[7 - a];
      }
      CP_MOVE[i * 10 + pi] = idx;
    }
    for (let i = 0; i < 40320; i++) {
      const arr = epArrs[i];
      let idx = 0;
      for (let a = 0; a < 8; a++) {
        const v = arr[d.ep[a]];
        let smaller = 0;
        for (let b = a + 1; b < 8; b++) if (arr[d.ep[b]] < v) smaller++;
        idx += smaller * FACT[7 - a];
      }
      EP_MOVE[i * 10 + pi] = idx;
    }
    for (let i = 0; i < 24; i++) {
      const arr = esArrs[i];
      let idx = 0;
      for (let a = 0; a < 4; a++) {
        const v = arr[d.ep[8 + a] - 8];
        let smaller = 0;
        for (let b = a + 1; b < 4; b++) if (arr[d.ep[8 + b] - 8] < v) smaller++;
        idx += smaller * FACT[3 - a];
      }
      ESLICE_MOVE[i * 10 + pi] = idx;
    }
  }
}

// ---------------------------------------------------------------- pruning tables
// Breadth-first distances over coordinate pairs. Phase 1 uses (slice, twist)
// and (slice, flip); phase 2 uses (e-slice, corner permutation) and
// (e-slice, edge permutation). Every pair is reachable (any combination of the
// two coordinates occurs on some cube), so each table fills completely.
function bfsTable(sizeA: number, sizeB: number, moves: number[], moveA: Int32Array, moveB: Int32Array, strideB: number): Int8Array {
  const table = new Int8Array(sizeA * sizeB).fill(-1);
  const queue = new Int32Array(sizeA * sizeB);
  let head = 0;
  let tail = 0;
  table[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0;
    const b = cur - a * sizeB;
    const d = table[cur] + 1;
    for (let mi = 0; mi < moves.length; mi++) {
      const na = moveA[a * strideB + moves[mi]];
      const nb = moveB[b * strideB + moves[mi]];
      const nidx = na * sizeB + nb;
      if (table[nidx] < 0) {
        table[nidx] = d;
        queue[tail++] = nidx;
      }
    }
  }
  return table;
}

let P1_TWIST: Int8Array; // [slice][twist]
let P1_FLIP: Int8Array; // [slice][flip]
let P2_CP: Int8Array; // [eslice][cp]
let P2_EP: Int8Array; // [eslice][ep]

function buildPruningTables(): void {
  // Note: bfsTable indexes move tables by [coord][move]; for the phase-1
  // tables the move index is the raw move number (0..17), for phase 2 it is
  // the index into P2_MOVES (0..9), so the caller passes the right list.
  const all18: number[] = [];
  for (let m = 0; m < 18; m++) all18.push(m);
  const p2idx: number[] = [];
  for (let pi = 0; pi < 10; pi++) p2idx.push(pi);
  P1_TWIST = bfsTable(495, 2187, all18, SLICE_MOVE, TWIST_MOVE, 18);
  P1_FLIP = bfsTable(495, 2048, all18, SLICE_MOVE, FLIP_MOVE, 18);
  P2_CP = bfsTable(24, 40320, p2idx, ESLICE_MOVE, CP_MOVE, 10);
  P2_EP = bfsTable(24, 40320, p2idx, ESLICE_MOVE, EP_MOVE, 10);
}

// ---------------------------------------------------------------- search
// Opposite faces, by face index U=0, R=1, F=2, D=3, L=4, B=5.
const OPPOSITE = [3, 4, 5, 0, 1, 2];
// Nodes spent so far in this cube, the budget, and whether it ran out.
let nodeCount = 0;
let nodeLimit = 0;
let aborted = false;
let bestMoves: number[] | null = null;
let bestLen = 0;

function countNode(): boolean {
  nodeCount++;
  if (nodeCount > nodeLimit) { aborted = true; return false; }
  return true;
}

// Phase 2: depth-first search inside the subgroup G1, from the coordinates of
// a cube that is already in G1, with `limit` moves left. Returns the move list
// (as indices into P2_MOVES) or null.
function phase2DFS(cp: number, ep: number, es: number, depth: number, limit: number, path: number[], prevFace: number): number[] | null {
  if (cp === 0 && ep === 0 && es === 0) return path.slice();
  if (depth === limit || aborted) return null;
  const h = Math.max(P2_CP[es * 40320 + cp], P2_EP[es * 40320 + ep]);
  if (depth + h > limit) return null;
  for (let pi = 0; pi < 10; pi++) {
    const m = P2_MOVES[pi];
    const face = (m / 3) | 0;
    if (prevFace >= 0) {
      if (face === prevFace) continue;
      if (OPPOSITE[prevFace] === face && face < prevFace) continue;
    }
    if (!countNode()) return null;
    path.push(pi);
    const found = phase2DFS(CP_MOVE[cp * 10 + pi], EP_MOVE[ep * 10 + pi], ESLICE_MOVE[es * 10 + pi], depth + 1, limit, path, face);
    if (found !== null) return found;
    path.pop();
    if (aborted) return null;
  }
  return null;
}

// Phase 1: depth-first search for the subgroup G1, from the scrambled cube's
// coordinates, to exactly `d1` moves deep. G1 is checked only at depth d1:
// a shorter prefix that already sits in G1 was covered when the outer loop
// ran with that smaller depth. Trying the depths in increasing order finds
// solutions with a short first phase first, which is what makes the total
// short. At a G1 node, phase 2 is tried with the moves that are left.
// Returns true once a solution of at most maxLen moves is recorded.
function phase1DFS(
  tw: number, fl: number, sl: number, depth: number, d1: number, maxLen: number,
  path: number[], prevFace: number, start: Cubie,
): boolean {
  if (aborted) return false;
  if (depth === d1) {
    if (tw === 0 && fl === 0 && sl === 0) {
      const c = cloneCube(start);
      for (const m of path) applyMove(c, m);
      const p2 = phase2DFS(cpOf(c), epUDOf(c), esliceOf(c), 0, maxLen - depth, [], -1);
      if (p2 !== null) {
        bestMoves = [...path, ...p2.map((pi) => P2_MOVES[pi])];
        bestLen = bestMoves.length;
        return true;
      }
    }
    return false;
  }
  const h = Math.max(P1_TWIST[sl * 2187 + tw], P1_FLIP[sl * 2048 + fl]);
  if (depth + h > d1) return false;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (prevFace >= 0) {
      if (face === prevFace) continue;
      if (OPPOSITE[prevFace] === face && face < prevFace) continue;
    }
    if (!countNode()) return false;
    path.push(m);
    const found = phase1DFS(TWIST_MOVE[tw * 18 + m], FLIP_MOVE[fl * 18 + m], SLICE_MOVE[sl * 18 + m], depth + 1, d1, maxLen, path, face, start);
    if (found) return true;
    path.pop();
    if (aborted) return false;
  }
  return false;
}

// One attempt: any solution of at most maxLen moves, shortest first phase
// first. Returns true when one was recorded in bestMoves.
function attempt(cube: Cubie, tw: number, fl: number, sl: number, maxLen: number): boolean {
  const maxD1 = Math.min(12, maxLen);
  for (let d1 = 0; d1 <= maxD1; d1++) {
    if (phase1DFS(tw, fl, sl, 0, d1, maxLen, [], -1, cube)) return true;
    if (aborted) return false;
  }
  return false;
}

// Solve one cube: first find any solution of at most 22 moves, then keep
// re-searching with a shorter cap while the node budget lasts, so the answer
// keeps improving. The floor of 17 keeps the last (proving) search bounded;
// a scramble of 16 moves can in principle be solved shorter, but the score
// difference below par is nil (1000 points at or under par, par >= 14).
function solveCube(cube: Cubie, nodesPerCube: number): number[] {
  if (isSolved(cube)) return [];
  nodeCount = 0;
  nodeLimit = nodesPerCube;
  aborted = false;
  bestMoves = null;
  bestLen = 23;
  const tw = twistOf(cube);
  const fl = flipOf(cube);
  const sl = sliceOf(cube);
  let cap = 22;
  while (cap >= 17 && !aborted) {
    const found = attempt(cube, tw, fl, sl, cap);
    if (!found || aborted) break;
    // A solution of bestLen moves is in hand; look for one shorter still.
    cap = bestLen - 1;
  }
  if (bestMoves === null) {
    // The budget ran out before any solution: fall back to a plain search
    // with a fresh, larger allowance so the instance is still answered.
    nodeCount = 0;
    nodeLimit = nodesPerCube * 4;
    aborted = false;
    phase1DFS(tw, fl, sl, 0, 12, 22, [], -1, cube);
  }
  return bestMoves ?? [];
}

// ---------------------------------------------------------------- driver
const NODES_PER_CUBE = 6000000;

function main(): void {
  buildMoveTables();
  buildPruningTables();
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(inputDir).sort();
  for (const id of ids) {
    const facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(facelets);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(cube, NODES_PER_CUBE);
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
    process.stderr.write(`${id}: ${moves.length} moves, ${nodeCount} nodes\n`);
  }
}

if (process.argv[1] != null && process.argv[1].endsWith('main.ts')) {
  main();
}

export { fromFacelets, toFacelets, solvedCube, cloneCube, applyMove, twistOf, flipOf, sliceOf, cpOf, epUDOf, esliceOf, coFromTwist, eoFromFlip, slicePositions, cpFromIndex, epUDFromIndex, esliceFromIndex, buildMoveTables, buildPruningTables, solveCube, MOVES, MOVE_NAMES, P2_MOVES };
export function getTables(): { TWIST_MOVE: Int32Array; FLIP_MOVE: Int32Array; SLICE_MOVE: Int32Array; CP_MOVE: Int32Array; EP_MOVE: Int32Array; ESLICE_MOVE: Int32Array; P1_TWIST: Int8Array; P1_FLIP: Int8Array; P2_CP: Int8Array; P2_EP: Int8Array } {
  return { TWIST_MOVE, FLIP_MOVE, SLICE_MOVE, CP_MOVE, EP_MOVE, ESLICE_MOVE, P1_TWIST, P1_FLIP, P2_CP, P2_EP };
}
