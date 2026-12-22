# Windows chat CPU, 2026-12-21

**The five-round baseline below is withdrawn.** A check against the coordinator's job history found that two PowerShell connection diagnostics overlapped 10 of 30 release samples. The original process guard did not detect those scripts. The numbers below and [raw samples](samples.csv) document the original run. They are not an isolated five-round comparison.

All times below are local, UTC-05:00.

| Original release samples | Other work | Disposition |
|---|---|---|
| Round 1, 15:55:31 to 15:58:12 | `diagE`, 15:54:31 to 15:58:12 | Exclude all six samples. |
| Round 2, 16:01:58 to 16:03:44 | `diagF`, 15:58:22 to 16:03:55 | Exclude all four current samples. |
| Round 2, 16:12:34 to 16:13:22 | No identified overlap | Exclude the unmatched classic pair. |
| Rounds 3 to 5, 16:13:31 to 16:21:53 | No identified overlap | Three complete rounds, not five. |

The last three rounds had median window CPU of 6.14 ms/s for one idle chat, 4.61 for five idle chats and 26.16 during output. The classic and current active badges used 36.04 and 13.10 ms/s respectively. All 18 samples passed a 10% mean and 14% peak host CPU filter. A 10% peak filter leaves only one of the original 30 samples and no valid comparison.

Before any accepted release samples, the trial changed the initial 10% host cap to 12% before sampling, 12% mean and 15% peak. That change followed the idle host check described below. The separate 16:22:10 to 16:25:59 profile did not overlap the diagnostics. It is not a second-monitor profile.

## Original run, including the overlapping samples

The window used 6.14 ms of CPU per wall second with one idle chat and 4.62 with five. The ranges overlap. This trial does not show that adding four idle chats raised window CPU. With one chat reporting `working` and printing ten lines a second, the window used 25.30 ms/s. This includes its working badge. The emitter and console hosts used another 16.95 ms/s.

These are the medians and ranges of five release samples per case, in CPU ms/s. Each sample lasted 20.28 to 20.41 seconds. [Raw CPU deltas](samples.csv) are in milliseconds before division by wall time.

| Case | Window | Core | Child jobs |
|---|---:|---:|---:|
| One idle | 6.14 (5.37 to 6.92) | 0.77 (0 to 5.37) | 0 (0 to 0) |
| One stream | 25.30 (19.14 to 26.89) | 0.77 (0 to 3.06) | 16.95 (12.31 to 19.20) |
| Five idle, current | 4.62 (3.84 to 6.14) | 1.54 (0 to 4.60) | 0 (0 to 0.77) |
| Five active, current | 13.82 (12.31 to 16.12) | 2.30 (1.54 to 5.38) | 0 (0 to 0) |
| Five idle, classic | 6.15 (3.84 to 6.91) | 3.08 (0.77 to 5.37) | 0.77 (0 to 15.41) |
| Five active, classic | 37.56 (33.84 to 39.89) | 1.53 (0 to 2.30) | 0 (0 to 0) |

The observed CPU tick was 15.625 ms, about 0.77 ms/s per process here. Small changes in the core and job columns are inconclusive. The largest idle job reading included 296.875 ms in four PowerShell processes and 15.625 ms in OpenConsole. Those were trial processes, so the sample stays in the table.

## Badge control

Four chats reported `working` and one reported `blocked`, without new terminal text. In each window, subtract the five-idle result from the active result. The median extra window CPU was 32.20 ms/s with classic badges and 9.19 with current badges. Classic ran first in rounds 1, 3 and 5. Current ran first in rounds 2 and 4. Host load interrupted round 2 between versions. The trial resumed at the missing pair, without keeping rejected samples.

## What repainted

One separate instrumented run counted the native calls below. The hooks do not measure the compositor or assign CPU costs to individual functions.

| Case | Root renders | Output clock flushes | Grid paints | Timed view wakes | Cached script views | Dirty script views |
|---|---:|---:|---:|---:|---:|---:|
| Each idle control | 1 | 0 | 0 | 0 | 0 | 0 |
| Stream | 190 | 190 | 190 | 0 | 0 | 0 |
| Classic badges | 406 | 0 | 0 | 812 | 812 | 0 |
| Current badges | 0 | 0 | 0 | 0 | 0 | 0 |

The stream delivered 190 lines. `TerminalView::redraw_soon` in `src/terminal.rs` schedules visible output on a 33 ms clock. Here the producer sent a line every 100 ms. Each line corresponded to one flush and one grid paint. The classic badge loops woke views through `wake_view_after` in `crates/herdr-shell/src/materialize.rs`. The current `svg_animation` moves opacity changes into the scene. Badge pixels still changed without a root render or script rebuild. These counters cannot attribute the remaining window CPU to a specific function.

All 18 accepted windows used `erik-conversations` at 1280 by 820. The idle frame pairs were pixel-identical. All 12 badge frame pairs changed only within the rail and sidebar. All six streams returned every numbered line in order through `terminalRows`. The window reported idle, working, then idle. Setup and teardown emitted script task reload warnings. No accepted window reported a mod error. No agent ran.

## Reproduction

Follow [the trial instructions](README.md) with `-Seconds 20` in both `Measure` and `Profile`. The host ran Windows 11 Pro build 26300 on a Ryzen 7 9800X3D with 16 logical processors. The release build used `4fe6157267bae303fe98e44d588498b0c04bab28`. Both badge sides used the same binary. The classic side took only `signal()` from `1de72cade985bb4652f151de820dd7c911244a99`.

With no trial running, a 24-second host check averaged 9.97% CPU and peaked at 13.73%. The processor queue stayed empty. The highest one-second load in the 30 accepted samples was 14.41%. The highest sample average was 10.07%. The load guards discarded attempts before and during sampling. These are measurements of local jobs and a visible window, not of real agent workloads.

| Artifact | SHA-256 |
|---|---|
| Release executable | `D766004B2633D3293F1A50E26D7D94BCC4CFB9E84402909A62606650DD2B24A3` |
| Profile executable | `9E54D64DC51176CF7BD77DB0405436CDE031994E5A2EE2107B73CC0BE6EC396C` |
| hc 0.1.23 | `8694237AE5E205E4C625AA1DBB8D3EB232F4D14E8B718EF7015F276C53D0A50A` |
| Shipped Conversations `main.js` | `F345A54CB8CF93C42F0002AF52CFBD6096B32048F3DA167EA42AAA8F51ABAEBA` |
| Current `main.js` with reader | `620FD4B7AF0F0B491FDCD6E3813DB0DEE3FDB9B0725720F2BAB24D32D40CB57C` |
| Classic `main.js` with reader | `B3F2AAED13075F231D0B1FB6CD4909BB34B56BCBEC7249620687F438409D2B7E` |
