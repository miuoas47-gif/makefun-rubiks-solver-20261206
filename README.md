# Rubik's Cube Solver

[![make.fun bounty](https://img.shields.io/badge/make.fun-bounty-blue)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Prize $150 USDC](https://img.shields.io/badge/prize-%24150%20USDC-green)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A from-scratch two-phase 3x3 Rubik's Cube solver in TypeScript, built for
[make.fun's "Build the best Rubik's Cube solver, 6 December 2026" bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206) ($150 in USDC).

## What it does

One program, `main.ts`, answers a whole set of 10 scrambled cubes. Each cube
arrives as `cube.txt` (a 54-letter facelet string, Kociemba order, faces
U, R, F, D, L, B) under `$MAKEFUN_INPUT_DIR/<id>/`, and the solver writes a
move string to `$MAKEFUN_OUTPUT_DIR/<id>/solution.txt` — whitespace-separated
moves in the half-turn metric (`U`, `U2`, `U'`, ...). It runs with no
arguments under Node 22, needs no dependencies and no network, and is fully
deterministic: the same input always produces the same solution bytes.

## How it solves

A from-scratch implementation of Kociemba's two-phase algorithm, written for
this entry — no solver library, no copied solver code. The move definitions
and facelet layout follow the competition kit's published cube model.

- **Cubie model** — corners and edges as permutation + orientation.
- **Phase 1** — IDA* into the subgroup G1 (all corners and edges oriented,
  the four middle-slice edges inside the slice), guided by two pruning
  tables, (slice, flip) and (slice, twist), computed by breadth-first
  search at startup.
- **Phase 2** — IDA* inside G1 with the ten moves that stay there (turns of
  U and D, half turns of R, L, F, B), guided by (corner permutation, slice
  permutation) and (edge permutation, slice permutation) pruning tables.
- **Three axes** — the search is run with each of the three UD axes in turn
  (the cube is conjugated by a whole-cube rotation) and the shortest
  solution wins.
- **Improvement pass** — after a first complete solution, further phase-1
  solutions are enumerated, ranked by their phase-2 lower bound, and the
  shortest total is kept. All budgets are fixed node counts, so the output
  is deterministic.

Typical results on the practice set: every cube solved in 16–21 moves in
about 15 seconds for the whole set of 10, scoring about 645,000 of 1,000,000
against the house baseline's 565,000.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`MAKEFUN_INPUT_DIR` defaults to `/input` and `MAKEFUN_OUTPUT_DIR` to
`/output`, as the grader provides them.

## License

MIT — see [LICENSE](LICENSE).
