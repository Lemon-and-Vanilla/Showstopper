# Speed results

`cargo run --release --example bench` (pretend lights; it looks at the real screen for a moment, and keeps nothing).
`... --example bench -- soak 180` runs everything for 180 minutes instead and prints the memory as it goes.
Compare only runs made while the PC is not busy.

## 2026-12-22 (PC quiet for the second half: about 7% busy; middle of 7 runs)

| What | Middle |
|---|---|
| One picture: a design | 0.012 ms |
| One picture: a moving design | 0.017 ms |
| One picture: a show effect on each light | 0.013 ms |
| One picture: one effect across the desk | 0.016 ms |
| One picture: a design with typing light | 0.087 ms |
| Running with lights moving, pretend OpenRGB included | about 1% of one core |
| Immersive mode, watching the screen | 3 to 4% of one core |
| The pages' questions (devices, setup, settings, live) | under 0.1 ms |
| The shelf with 60 designs and 20 looks | 1.2 ms |
| The moving pictures, first time / later | 6 to 9 ms / 0.4 ms |
| Saving the settings | 1.8 ms |
| Asking Windows whether there is sound | 1.7 ms |
| Memory of the engine | about 20 MB |
| Pages, from opening to loaded | 29 ms My setup, 49 ms Modes, 64 ms Devices |
| Drawing the pages' moving pictures once | under 0.5 ms |
| Devices, opening the Effects tab | 26 ms |

There are 33 ms for each picture, so the engine is idle more than 99% of the time.

Tried, no gain worth it: `lto`, one codegen unit and `strip` make the program 14.6 instead of 15.9 MB and a picture
0.002 ms faster, and every build and test run four times slower.
