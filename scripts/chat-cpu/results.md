# Windows chat CPU, 2026-12-21

**The five-round baseline is withdrawn.** Only three historical rounds had no identified competing job. In those rounds the window used a median 6.14 ms of CPU per wall second with one idle chat, 4.61 with five idle chats and 26.16 with one chat streaming output. These observations predate the second-monitor request. No Display 2 measurement is included.

## Which samples count

Two PowerShell connection diagnostics overlapped 10 of 30 release samples. The original process guard did not detect those scripts. The coordinator's job history shows no other build, test or diagnostic during rounds 3 to 5. It cannot rule out all background work. Times are local, UTC-05:00.

| Original release samples | Other work | Disposition |
|---|---|---|
| Round 1, 15:55:31 to 15:58:12 | `diagE`, 15:54:31 to 15:58:12 | Exclude all six samples. |
| Round 2, 16:01:58 to 16:03:44 | `diagF`, 15:58:22 to 16:03:55 | Exclude all four current samples. |
| Round 2, 16:12:34 to 16:13:22 | No identified overlap | Exclude the unmatched classic pair. |
| Round 3, 16:13:31 to 16:16:12 | No identified overlap | Classic badges first. |
| Round 4, 16:16:21 to 16:19:03 | No identified overlap | Current badges first. |
| Round 5, 16:19:12 to 16:21:53 | No identified overlap | Classic badges first. |

The tables use only the 18 rows marked `historical` in [samples.csv](samples.csv). Each matches the raw start time, duration and CPU deltas summed by process role. Samples lasted 20.28 to 20.37 seconds. Divide each CPU delta in milliseconds by that sample's wall seconds before computing medians.

## Three historical rounds

Each cell gives the median and range in CPU ms/s for three samples. Core includes the server and `hc` helpers. Child jobs include shells and console hosts. One fully occupied logical processor is 1,000 ms/s.

| Case | Window | Core | Child jobs |
|---|---:|---:|---:|
| One idle | 6.14 (5.37 to 6.92) | 1.54 (0 to 5.37) | 0 (0 to 0) |
| One stream | 26.16 (23.89 to 26.89) | 0.77 (0 to 0.77) | 16.95 (12.31 to 19.20) |
| Five idle, current | 4.61 (3.84 to 4.62) | 1.53 (0 to 1.54) | 0.77 (0 to 0.77) |
| Five active, current | 13.10 (12.31 to 13.82) | 2.31 (1.54 to 5.38) | 0 (0 to 0) |
| Five idle, classic | 6.15 (3.84 to 6.91) | 3.07 (0.77 to 4.61) | 0 (0 to 0.77) |
| Five active, classic | 36.04 (33.84 to 39.89) | 1.54 (0.77 to 2.30) | 0 (0 to 0) |

## Paired controls

Each window ran its idle control first. Subtract the idle rate from the active rate in the same window, then take the median and range of the three differences. The stream includes a working badge. In the badge-only cases four chats reported `working` and one reported `blocked`, without new terminal text.

| Active minus idle, CPU ms/s | Window | Core | Child jobs |
|---|---:|---:|---:|
| One stream minus one idle | 20.02 (16.96 to 21.51) | -0.77 (-5.37 to 0.77) | 16.95 (12.31 to 19.20) |
| Current badges minus five idle | 8.48 (7.70 to 9.99) | 1.54 (0.77 to 3.84) | -0.77 (-0.77 to 0) |
| Classic badges minus five idle | 32.20 (27.69 to 32.98) | -1.53 (-3.84 to 1.53) | 0 (-0.77 to 0) |

The current badges added less window CPU in all three rounds. Subtracting the current increase from the classic increase within each round gives a median difference of 22.99 ms/s (19.21 to 24.51).

The CPU counter advanced in 15.625 ms ticks, about 0.77 ms/s per process. Zero does not prove a process did no work. The small core and idle job differences are inconclusive. Three rounds with a fixed idle-first order cannot establish that adding idle chats reduces CPU or predict what real agents would use.

## Load and verification limits

Before collecting the release data, the trial changed the original 10% host CPU cap after a 24-second idle host check averaged 9.97% and peaked at 13.73% with an empty processor queue. The release guard allowed 12% before sampling, 12% mean and 15% peak. It checked for known build processes roughly once a second. The queue had to be empty at entry and no longer than one during sampling.

Across the 18 historical samples the highest precheck was 10.45%, the highest mean was 9.61% and the highest reading was 13.87%. All 18 pass a retrospective 10% mean and 14% peak filter. The original 10% peak cap leaves just one sample and no comparison. The raw files retain host readings but not a continuous log of other jobs.

The nine release windows used `erik-conversations` at 1280 by 820. All 39 snapshots had the expected tab states, selection and terminal rows. The nine idle frame pairs were pixel-identical. All six badge frame pairs changed only within the rail and sidebar. All three streams returned every numbered line in order through `terminalRows`. The window reported idle, working, then idle. Setup and teardown emitted script task reload warnings. No snapshot reported a mod error. No agent ran.

## What repainted

One separate historical profile ran from 16:22:10 to 16:25:59, after the diagnostics. Its six intervals are not part of the CPU tables. The hooks do not measure the compositor or assign CPU costs to individual functions.

| Case | Root renders | Output clock flushes | Grid paints | Timed view wakes | Cached script views | Dirty script views |
|---|---:|---:|---:|---:|---:|---:|
| Each idle control | 1 | 0 | 0 | 0 | 0 | 0 |
| Stream | 190 | 190 | 190 | 0 | 0 | 0 |
| Classic badges | 406 | 0 | 0 | 812 | 812 | 0 |
| Current badges | 0 | 0 | 0 | 0 | 0 | 0 |

The stream delivered 190 lines. `TerminalView::redraw_soon` in `src/terminal.rs` schedules visible output on a 33 ms clock. Here the producer sent a line every 100 ms. Each line corresponded to one flush and one grid paint. The classic badge loops woke views through `wake_view_after` in `crates/herdr-shell/src/materialize.rs`. The current `svg_animation` moves opacity changes into the scene. Badge pixels still changed without a root render or script rebuild. These counters cannot attribute the remaining window CPU to a specific function.

## Reproduction

Follow [the trial instructions](README.md) with `-Seconds 20` in both `Measure` and `Profile`. The host ran Windows 11 Pro build 26300 on a Ryzen 7 9800X3D with 16 logical processors. The release build used `4fe6157267bae303fe98e44d588498b0c04bab28`. Both badge sides used the same binary. The classic side took only `signal()` from `1de72cade985bb4652f151de820dd7c911244a99`.

| Artifact | SHA-256 |
|---|---|
| Release executable | `D766004B2633D3293F1A50E26D7D94BCC4CFB9E84402909A62606650DD2B24A3` |
| Profile executable | `9E54D64DC51176CF7BD77DB0405436CDE031994E5A2EE2107B73CC0BE6EC396C` |
| hc 0.1.23 | `8694237AE5E205E4C625AA1DBB8D3EB232F4D14E8B718EF7015F276C53D0A50A` |
| Shipped Conversations `main.js` | `F345A54CB8CF93C42F0002AF52CFBD6096B32048F3DA167EA42AAA8F51ABAEBA` |
| Current `main.js` with reader | `620FD4B7AF0F0B491FDCD6E3813DB0DEE3FDB9B0725720F2BAB24D32D40CB57C` |
| Classic `main.js` with reader | `B3F2AAED13075F231D0B1FB6CD4909BB34B56BCBEC7249620687F438409D2B7E` |
