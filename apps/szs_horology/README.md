# Horology Cluster (`szs_horology`) 0.2.3

A watchmaker's cover over the instrument cluster, drawn by the cluster-render service on its `panel` target
(1920 x 720): steel cases, guilloche dials, exposed gear wheels and hands with their shadows. Two centre dials side by
side: the speed on the left (0 to 260 km/h, the speed and gear in figures) and the revs on the right (0 to 8,000 rpm,
the revs to the nearest 10 and the drive mode in figures); in the right corner the engine's power (0 to 300 kW) with
the e-motor ring (0 to 80 drive, to -30 recuperation); in the left corner three small dials: oil and coolant (50 to
130 C), the HV charge and the fuel (0 to 100 %). The M logo sits at the bottom between the centre dials. Built for an
X5 xDrive45e (G05, PHEV).
**Off when installed.** It covers the real speedometer, so it only shows while every guard holds, and drops at once
when one fails.

**Not run on a car yet.** Everything below is tested on a computer only: the unit and flow tests and the shader in
headless WebGL1 (GLSL ES 1.00). The SoC scaling (raw / 2, as Eco Quest) and the fuel (litres / 69 L) are not verified
on the X5 45e. The wheels stand still in this version. Metric scales only.

## How it draws

One opaque effect layer over the whole panel (content z 90, never exclusive), four assets (art.json holds fifteen: three styles x two backgrounds, two sets of hands), 4,745,120 bytes of renderer
memory as cluster-render counts it (budget 5 MiB of its 16 MiB):

| Asset | Format | What |
|---|---|---|
| bgY | r8 1920 x 720 | the static background's luma (BT.601) |
| bgC | r8 960 x 720 | its chroma at half resolution, Cb over Cr, sampled bilinear |
| bgYk, bgCk | as bgY, bgC | the black background (Look > Background: Black); the cover loads one pair, never both |
| bgYb, bgCb, bgYbk, bgCbk | as bgY, bgC | the BMW style's plate and black backgrounds |
| bgYd, bgCd, bgYdk, bgCdk | as bgY, bgC | the Dark style's plate and black backgrounds |
| handsB | rgba8 | the BMW and Dark styles' needles (their luma, tinted by the shader's TINT: orange-red, or red for Dark) |
| hands | rgba8 | the hands drawn flat at angle 0 at their scale on the panel: luma x coverage, coverage, the blurred shadow |
| glyphs | r8 | the digits, the gear labels and the drive-mode words, each class in slots of one size |

The shader (`shader.js`, `dialsFs`) turns the background back into RGB, turns each pixel into each hand's frame to
sample its sprite (its shadow offset on screen), draws the hub caps analytically and the live text as nine glyph quads
(three speed digits, four revs digits, the gear, the drive mode). The layout comes from art.json (`dials.lay`: the
centre dials at scale 0.78, close together, centred on the panel at y 395, the corner dials at 0.88 and y 510, all clear
of BMW's notch, P box and parking-brake light). The shader leaves BMW's gear window clear (alpha 0, `GEAR_WIN` x
1374..1480, y 636..720): any app pixel over it makes the KOMBI latch its safety black box over the revs dial (found by
Cockpit+, Hyperionism/idrive7-cockpit-plus `shared/visible.js`), so the gear indicator shows through. Uniforms: `u_a0` (speed, revs, power, e-motor), `u_a1` (oil,
coolant, charge, fuel) as angles in radians, `u_q[9]` (each quad's spot on the panel and its slot in the atlas; x under
0: unused), `u_misc` (brightness), `u_alive`: 13 vectors, 4 samplers. An angle under -50 draws no hand. The
output is never under 15 (the LCD shows 0 as its lit backlight).

The art comes from `tools/horology-art/art.html` through `tools/horology-art/make-art.mjs` (headless Chromium, needs
the network for Barlow Semi Condensed from Google Fonts; seeded, so the same source gives the same file).

## Settings (on the centre screen)

| Page | What |
|---|---|
| Home | **Cover the cluster** On/Off (default Off); **When to show**: Sport and above (default), Sport+ only, Sport Individual only, Always; why the cover is off right now and the signals it reads |
| Look | **Style**: Watch (default) or BMW (orange-red needles tinted in the shader, a red zone, brushed aluminium, steel caps, lit scale lines; no BMW marks) or Dark (the same pieces in dark gunmetal, red needles and zone, blue lit lines and caps); **Background**: Steel collars (default: each dial set in a polished collar with its shadow) or Black (the round dials alone on the panel's dark 15; changing it rebuilds the cover on a new connection); Brightness; Night dim |
| Safety | **BMW popups**: Use if sent (default), Require, Ignore; **Drop the cover if the drive-mode signal is missing** (default Off); **Speed timeout** 0.5 to 3 s (default 1 s, the guard itself is always on); **Test pattern (parked)**; the guards' state, the signals and what cluster-render says |
| About | Version, what is unproven on the car, how to remove it safely |

Settings apply live and are saved; a bad saved value falls back to its default, a bad Safety value to its strict side.

## Safety

The guards, the dead-man and the test pattern come from M Track Cluster (pinguinooo/idrive7-apps); the version
numbers in this section and the next ones (0.1.0 to 0.1.4) are M Track's, and the car results quoted are from its cars.

The cover shows only when every guard has held for 1 s (`logic.decide`); any one failing drops every layer (`drop`,
not hidden) within one 100 ms tick. Home and the Safety tab say which guard holds it off and its signal's status
("Why the cover is off right now: Speed timeout: speed signal stale (none for 1 s)"); the log has the same line
(`why off: ...`, once a reason per 10 s) and the popup signal's state (`BMW popup signal (CheckControlMaster): ...`).

| Guard (reason) | Protects | Switch |
|---|---|---|
| Cover the cluster (`off`) | the master switch | Home |
| Kill switch (`kill`): a file named `DISABLE` in the app's data folder; a failed check counts as found | an off switch that needs no screen | none |
| Error guard (`error`, `tripped`): any error drops it for 1 s; 5 in 10 s disarm it until Cover the cluster goes off and on | a broken app over the speedometer | none |
| Live data only (`demo`) | invented numbers over the real gauges | none |
| Art check (`noart`): art missing or damaged, never arms | a half-drawn cover | none |
| Cluster renderer (`renderer`), another app (`busy`): Shift Lights' HUD or cluster (any other client) wants the panel or the HUD, which share one scene; BMW's panel (`held`): BMW's popup or speech dialog holds slot 0x203, then the cover waits 10 s before asking again | the renderer's own arbitration; no map / unmap churn | none |
| **BMW popups** (`nocc`, `ccwait`, `cc`): CheckControlMaster `basicList` (an active message) and KombiInterface_2 `newCCMessage` (a new one, 1 s) | BMW warnings stay visible | Safety: Use if sent / Require / Ignore |
| **Speed timeout** (`nospeed`): a valid `Vehicle2.statusCarSpeed2` (not 65535) within the timeout, notified or polled every 250 ms; a speed stamped in the future (a clock jump) counts as stale | a frozen speed over the real speedometer | always on; only the time, 0.5 to 3 s |
| **Drop if no drive mode** (`nomode`) | no cover while the drive mode is unknown | Safety: On / Off (default Off) |
| When to show (`mode`): FES `statusFESVehicleDynamicSwitchHMI`, Shift Lights' decoding | the owner's choice of modes | Home |
| Show delay 1 s, clock-jump guard (a backward jump restarts the delay and the heartbeat, a future speed is stale) | flicker; an old speed kept alive | none |
| Heartbeat (dead-man), exit and crash cleanup | a hung or dead app's cover | none |
| Staged build (0.1.3): each layer made hidden, confirmed by the renderer's status, written, before the next; a refusal, the renderer's pixel memory full, or a stage not done in 10 s stops it (an error: the stage and why on Home and Safety) | a half-built cover; the 0.1.1 blind spot | none |
| Hand-over (0.1.3): 3.5 s after another app's HUD lets go of the shared scene id before asking for the panel | the KOMBI's "mapped and never drawn" scene swap | none |

There is no engine-running guard (the cover can show with the engine off when the speed is fresh), so none was added.

**BMW popups.** *Use if sent* (default): when the car sends the Check Control signal, a popup drops the cover; a car
that never answers it does not block (the signal is "missing", not "present and idle": an empty list that arrived,
or a provider that answered, is present). For the first 10 s after start, before its watch has settled, the signal is
"waiting" and the cover waits for it. *Require* is 0.1.0's rule: no popup signal, no cover. *Ignore* is risky: a BMW
warning can be hidden under the cover (whether popups draw above it is unknown until the car); BMW holding the panel
still drops it. **0.1.0 blocked here on Adam's car**: CheckControlMaster never answered (parked, diagnostic mode),
and `requireCheckControl: true` (a config switch, no setting) kept the cover off for good.

Any error inside a callback drops it at once; five errors in 10 s stop it until Cover the cluster is turned off and
on. Turning the cover off disarms in the settings callback itself and closes the connection.

**Dead-man switch (0.1.3, G's Dash's recipe).** Every layer's shader multiplies its output by `u_alive`. While shown its
own value is **1**, and every 60 ms the app starts a **new** renderer animation that holds it at 1 for 200 ms and fades it
to 0 in 40 ms, then stops the previous one (never a moment with none). If the app hangs and the KOMBI plays renderer
animations, the cover fades by itself about 0.24 s after the last re-arm. If the KOMBI does not play them (Test pattern
step 2: the blue bar missing), a hung app's cover stays as it was until the app resumes or ends: then only the exit and
crash cleanup protect (a crash or exit closes the connection and the service drops its layers at once). 0.1.1 had 0 as
its own value, which on such a KOMBI drew nothing at all. If the service itself dies, the KOMBI drops the content within
about 10 s.

**Kill switches**, fastest first: Home > Cover the cluster Off; a file named `DISABLE` in the app's data folder (its path
is the first log line); Store > Horology Cluster > Remove. Never kill or restart the app or MainApp by hand: three
crashes in about 30 s wipe every app. No saved setting can switch an always-on guard off: the speed timeout is held to
0.5 to 3 s in the decision itself, and the kill file name, the error limit and the heartbeat live in `config.js` only.

## With Shift Lights

The `hud` and `panel` targets share one scene id (0x01000400) and are never up at once (cluster-render.conf). Since
0.1.2 the cover refuses to start while any other app wants the HUD or the panel, and Home and Safety say "Another app
is using the cluster: turn off Shift Lights cluster/HUD" (Safety names the app from the renderer's status). Turn
Shift Lights' HUD and cluster off to use the cover. 0.1.1 read that state as "BMW holds the cluster panel". 0.1.3 also
waits 3.5 s after the HUD lets go before it asks for the panel (G's Dash's `HANDOVER_MS`, past the 3 s linger).

## Cleanup and what cluster-render said

- **Every release is checked.** A guard drop keeps the connection: the panel must report idle again (after the
  service's 3 s linger) and the renderer's status must list none of our layers, else `release NOT confirmed (...)` is
  logged with whoever still holds the panel. Cover off, the kill file and the error trip close the connection at once
  (the service drops a client's layers with it) and a watcher client, which never makes a layer or asset, checks the
  same. The Safety page shows the last verdict.
- **The renderer's replies are surfaced:** target events (state, holder, reason, rendering) for the panel and the HUD,
  layer states, error events and the upload cap, on Safety and in the log; the status text when it matters.
- **Diagnostic log** `horology-diag.log` in the app's data folder (its path is logged at start; 256 KB, then `.1`):
  every op sent (shaders as their length, asset bytes; uniforms, dead-man re-arms and stops counted every 10 s), every
  build stage (made hidden, confirmed and written, stopped and why), every event that came back, the status texts (a
  repeated one counted), each test step and release check.
- **Collect the evidence** from the car, read-only, with the repo's `tools/car-logs.sh` (its comments say how).

## Test pattern (Safety page, parked)

Each step draws on its own cluster-render client (`szs_horology-test`), only with the cover off and the car parked (in
P or under 3 km/h; it stops at once if the car moves), refuses while another app holds the cluster scene, shows for
10 s once drawn and removes itself; the page shows what cluster-render said (for a built step, the stage it reached
and, if it stopped, why) and then the release check. Run them in order and note what each one shows:

| Step | Draws | Proves |
|---|---|---|
| 1 KNOWN | G's Dash's full-screen cluster test shape in this app's own code: one effect layer over the whole panel (content z 90, never exclusive), one r8 1024 x 576 bilinear asset (1.1 MiB), made hidden, confirmed, lifted, written, shown with the dead-man held at 1: two dials with live needles (ours, not BMW's), a "KNOWN-GOOD TEST" card and (0.1.4) a 2 px frame with an edge ruler on the panel's exact edges | our client and G's call sequence draw on this car (G's Dash's own test did; ours did on 2026-11-05); where the glass clips the panel |
| 2 BAR | three 240 x 44 bars, no asset: **amber** u_alive 1, no animation; **green** 0.1.3's dead-man; **blue** exactly 0.1.1's (own value 0, the same animation number sent again every 250 ms) | the panel path; whether the KOMBI plays renderer animations (blue missing = the 0.1.1 cause, and no hang fade on this car) |
| 3 TINT | a translucent blue over the whole 1920 x 720 panel | a whole-panel layer |
| 4 IMAGE | a 256 x 128 test card as an image layer (left, blue) and as an asset sampled by an effect (right, orange), 131 KB each | uploads |
| 5 DIALS | the cover's one opaque layer with no values (the background, no hands), 4 assets, 4.7 MiB, built as the cover builds it | the big shader and its art |
| 6 COVER | the whole cover with the live values (hands, speed, gear) | everything |

## Files

| File | What |
|---|---|
| `main.js` | the app: signals, the guards' inputs, the cover loop, the pages |
| `stages.js` | the layer, its assets and uniforms, the scales (`SCALE`), the text quads |
| `shader.js` | the dials shader, the KNOWN test card's shader |
| `output.js` | the staged build, the dead-man, drops and release checks |
| `logic.js` | the guards' decision, drive modes, gear labels, settings migration |
| `hybrid.js` | the PHEV decoders, engine power, the e-motor ring's value |
| `ladder.js` | the Safety page's test pattern |
| `art/art.json` | the generated art |
