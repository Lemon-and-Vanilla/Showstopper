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

Long runs with pretend lights: OpenRGB's list changed every 9 s and OpenRGB restarted every minute.

| Run | Memory | Processor time | Keyboard | Stray colors on the mouse's number |
|---|---|---|---|---|
| 330 minutes, `5667b4e` | 23 to 25 MB after 12 minutes, no growth; 8 MB for the last 75 | 0.8% of one core | not counted (the counter only looked right after a restart) | 30 in 2,085 changes |
| 45 minutes, `9a5ad98` | 24 to 25 MB, no growth | about 1% of one core | pictures all the time, except for the 3 s after each restart | 4 in 285 changes |

Tried, no gain: checking the list once and sending all devices' colors in one burst (18 strays in 1,115 changes, 9 in 846 without).

Tried, no gain worth it: `lto`, one codegen unit and `strip` make the program 14.6 instead of 15.9 MB and a picture
0.002 ms faster, and every build and test run four times slower.
