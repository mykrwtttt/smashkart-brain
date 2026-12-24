# 🧠 SmashKart Brain v0.8

A Chrome extension with a tiny neural net (32×18 frame → 64 hidden → WASD/Space/Shift)
that plays Smash Karts by itself, fails, learns from the failure, saves its brain,
and gets a bit better every match. No servers, no libraries — the brain lives in
your browser storage.

## Install (1 minute)

1. Unzip `smashkart-brain.zip`.
2. Open `chrome://extensions`, turn on **Developer mode** (top right).
3. **Load unpacked** → select the unzipped `smashkarts-brain` folder.
4. Open https://smashkarts.io/, then click the extension icon — the side panel opens (no overlay on the game anymore).
5. Join a **private room** (bots in public matches can get accounts banned),
   then hit **▶ Autopilot** (or `F9`). Or turn on **∞ Auto-loop** once and it
   starts playing by itself every time you open the site.

## The loop

- **It drives** from raw pixels, with a little random exploration early on.
- **It fails** — stuck on a wall, or smashed (screen flash). The last ~2 seconds
  of its decisions get trained toward "reverse out, steer the other way".
- **It survives + moves well** for a stretch → that driving gets reinforced.
- **It saves** after every lesson, so closing the tab loses nothing.
  Watch **gen** (generations of lessons), the fitness curve, and what the brain sees, live in the side panel.
- **You can teach it**: grab WASD anytime while it drives — your correction is
  the best training data there is. `● Learn from me` (`F8`) records your own
  driving as lessons; **Train on replay** does extra study epochs on everything
  recorded.

Honest expectation: v0 learns to *drive* — keep moving, unstick itself, turn
toward open space, shoot sometimes. Aiming like a pro needs a bigger brain and
a real score signal; that's v1 territory (see below).

## 💾 Shareable save file

**⬇ Save file** downloads one `.json` with everything: brain weights, generation,
stats, settings, and the replay buffer. On any other PC: install the extension,
open the game, **⬆ Load save**, pick the file — same brain, same progress,
continues learning from there. Send it to a friend and they start from your
brain instead of zero.

## Keys

`F8` learn from me · `F9` autopilot · `` ` `` stop everything

## If it doesn't drive

Check the panel's frame line: `frame ✓ live` means it can see the game.
`frame ⚠ blank` means canvas capture failed on your setup — tell Brew, that's
the first thing to fix in v0.3. If frames are live but the kart doesn't move,
the game ignored synthetic keys — also tell Brew (next route is a virtual
gamepad, which Smash Karts also accepts).

## v1 ideas

- Read the score/kill feed (OCR on the HUD) for a real reward signal.
- Bigger brain (colour + frame-diff channels, convolution).
- Evolution mode: race mutated copies of the brain, keep the fittest.
- Train overnight in a private room, wake up to a better driver.

## Test

`node test/nn.test.cjs` — proves the brain learns a synthetic task and the
save file round-trips.


## v0.3 — learns faster, side panel UI

- Real Chrome **side panel** (click the extension icon): generation, fitness
  curve, live 32×18 "what it sees" view, key lights, stats, event log.
- **Momentum SGD** + failures studied **6 passes** immediately, not one.
- **Background study**: every 0.8s it re-studies old failures (prioritised)
  and good driving — learning no longer waits for the next death.
- **Instincts**: a newborn mostly drives forward and steers toward open
  space; instincts fade out by gen 40 as learned driving takes over.
- **Steering smoothing** (no A/D flicker), **structured exploration**
  (commits to a random move for 400ms), 14fps vision, faster wall detection.
- Save file is now v3 and also carries the failure buffer.


## v0.3 — anti-spin + road to pro

Live test verdict on v0.2: gen 71 but spinning in place. Root cause: the
reward was "screen moving" and spinning moves the screen, while failure
training taught "reverse + turn" six times per wall. v0.3 fixes incentives:

- Anti-spin guardrails: steering capped at 750ms, then forced straight;
  W always on, S banned outside the scripted unstick move; spinning is
  penalised, clean forward driving is rewarded.
- Failure lessons now teach "forward + turn the other way", gently.
- Real game signals (HUD heuristics, logged in the panel): SMASH popup =
  big reward, health drop = penalty, weapon pickup = small reward.
- Vision upgraded to brightness + colour + motion channels; the old brain
  auto-expands and keeps everything it learned.
- **Road to pro** card in the panel: teach it 2–3 matches (2500 lessons),
  deep-train 10 epochs, then autopilot while correcting it live. Pure
  self-play from random pixels will not reach pro; copying a good human
  and refining with corrections is the realistic path.


## v0.4 — compact side panel

No scrolling, no "what it sees" view, no explanatory text. Three category
tabs — Play / Train / Brain — everything fits one screen. A small dot in
the header still shows frame health (green = live, red = blank).


## v0.5 — hunter instincts (smart by default)

The ML brain alone was dumb: wall-hitting, no kills, no loot, no escape.
v0.5 adds a perception + behaviour layer on top (toggle: 🎯 Hunter):

- **Loot**: red+yellow question-box clusters are detected and steered to.
- **Kill**: saturated moving clusters = enemy karts. Armed + enemy centred
  = fire. Weapon state is tracked from the HUD pickup signal.
- **Escape**: health drop triggers 2.5s of drift-boost fleeing toward the
  more open side, away from the enemy.
- **Walls**: a uniform centre patch = wall ahead; it turns early toward
  the more open side instead of hitting and unsticking.
- Priority: flee > wall > enemy (armed) > loot > enemy > ML brain.
  The ML brain still learns underneath — hunter actions become its lessons.
- Panel log shows 📦/🎯/🏃/🧱 triggers so detection can be verified live.

Honest target: this should get kills in private/bot lobbies when detection
fires correctly. 2–3 kills every match is not guaranteed — if the log
shows wrong triggers, that's the next fix, with evidence.


## v0.6 — sim-trained default pro brain + fast adaptation

Trained offline in `sim/` (egocentric arena, same perception/hunter code as
the extension): 4 parallel workers x 28 matches x 90s imitating the hunter
with smash reinforcement and wall-escape lessons, then every candidate and
a weight-averaged brain were evaluated on held-out seeds. Winner:
**worker-2**. A DAgger fine-tune was tried and rejected — it
scored worse on held-out seeds, so the original winner ships.

Held-out simulator metrics (8 matches x 90s, per match):

| policy | kills | deaths | loot | wall hits | hits |
|---|---|---|---|---|---|
| random | 0 | 0.75 | 1.25 | 59.5 | 0.13 |
| hunter only | 0 | 1.5 | 4.63 | 32.88 | 0.5 |
| brain only | 0 | 0.88 | 1.25 | 17.38 | 0 |
| hybrid (as shipped) | 0.25 | 2 | 4.5 | 27 | 1.63 |

Honest gap: the target was 1-2 kills/match; measured hybrid is
0.25 kills/match on held-out sim seeds (0.31 over a wider
16-seed set). Blockers: ~16% shot accuracy from 16x9-cell perception, no
target leading, target switching between enemies, and 3-hit enemy health.
The sim was not rigged to inflate this (enemies fight each other in FFA,
spawns are kept out of walls — both documented fairness fixes).

On first load the extension adopts `default-brain.json` automatically;
**⭐ Load default pro** in the Brain tab re-adopts it on demand. For ~3
minutes (~1-2 matches) after adopting, ⚡ fast-adaptation is on: corrections
train 10 passes at higher learning rate, failures 5 passes, background
replay more than doubles — then it decays to normal. In-sim adaptation
test (2 boosted DAgger matches): brain-only score
-1.13 -> -1.01,
loot 1.25 -> 1.5/match.

Transfer caveat: this brain is simulator-trained. Real-game colours,
physics and HUD differ, so real kills are unverified until da tests in a
private room. Private rooms only — public-match bots can get accounts banned.


## v0.7 — combat upgrade + real gameplay training

Combat (shared extension/sim code): pixel-centroid perception (was 16x9
cell centres — aim quantisation wider than a kart), sticky enemy tracker
with screen-space velocity (`src/tracker.js`), target leading (fire when
the predicted position at projectile-arrival crosses centre), fire
discipline (range/alignment windows that widen up close; charges are 1-3
per box), close-distance-before-firing, unarmed enemies are avoided not
chased, flee at 1 HP, loot routing arcs around camping enemies, and the
extension no longer forgets it has a weapon after one shot. Perception
also rejects scenery-sized saturated blobs (calibrated on real frames:
green/pink/orange arena blocks + ego-motion), with a ring-continuation
check. HUD/own-kart hotspot exclusions were tried and reverted — they
tanked sim kills 0.25 -> 0.04 because close-centre enemies live there.

Bulk training: 6 parallel workers x 24 sim matches (hunter imitation +
smash/hit reinforcement + wall-escape + fire oversampling — brain-only
shots went 0 -> 1.63/match), then each candidate fine-tuned 3 epochs on a
shard of real internet gameplay: 5 videos, 32.2 minutes, 19,296 frames
@10fps, 14,513 usable after menu/facecam filtering, pseudo-labelled by
tracker+hunter (14,264 labels, 749 fire). Frames are personal training
data and are NOT in this zip. Real-frame detection rates: loot 60.7%,
enemy 94.8% (hotspot false positives: sky/HUD/own kart/weapon button),
wall 22.7%.

Selection: all 14 candidates (sim-only, gameplay-tuned, averaged) on
held-out seeds, kills weighted x5, hybrid x1.5 + brain-only. Gameplay
fine-tuning improved hybrid kills/deaths for several workers (best
hybrid: worker-1-gameplay, 0.38 kills / 0.75 deaths) but wrecked
brain-only driving (wall hits 63-69 vs ~21), so the predeclared
selection shipped **worker-0-sim**. No regression shipped; the gameplay
effect is reported, not hidden.

Held-out simulator metrics (8 matches x 90s, per match):

| policy | kills | deaths | loot | wall hits | shots | hits |
|---|---|---|---|---|---|---|
| random | 0 | 0.75 | 1.25 | 59.5 | 2.25 | 0.13 |
| hunter only | 0.13 | 1.38 | 4.0 | 27 | 6 | 1.5 |
| brain only | 0 | 1.25 | 1.88 | 20.88 | 1.63 | 0 |
| hybrid (as shipped) | 0.25 | 1.5 | 4.0 | 27.75 | 6.25 | 1.63 |

vs v0.6 hybrid (0.25 kills, 2.0 deaths, 4.5 loot, 27 wall, 1.63 hits):
kills flat, deaths down. The 1-2 kills/match target is still NOT reached
in sim — shot accuracy ~26% and 3-hit enemy health are the wall. Sim not
rigged (only change: a 'hit' training event was added; dynamics untouched).
Real-game transfer remains unverified; private rooms only.

## v0.8 — smart predator decision layer + evolution + bulk gameplay

Da's brief: genuinely smart, not fixed actions — survive/recover, loot,
attack the moment a chance appears, finish targets, repeat relentlessly,
no useless movement. v0.8 adds a utility decision layer in
`src/hunter.js`: every tick it scores hunt/finish vs loot vs flee/recover
vs avoid vs reposition from own HP/weapon/charges, enemy
distance/alignment/tracked-time, loot distance/camping, nearby enemy
count and recent damage, then executes the winner. The utility weights
and combat parameters were evolved in the simulator
(`sim/evolve.cjs`, fitness = kills dominant + hits + win + survival
- deaths - wall/spin useless movement): round 1 (32 pop x 48 gens =
1536 candidate-generations) best genome failed validation and was
rejected; round 2 (24 x 40 = 960, 6 matches x 45s) winner baked into
hunter defaults after a fresh 32-seed tournament (kills 0.25 vs default
0.125). Total evolution: 2496 candidate-generations, 10,368 matches.
Learned judgement: rarely flee (wFlee -1), finish bias 2.0, hunt weight
3.72, strafe-flee and brake-close on, fire earlier, less lead.
Win metric added to sim (player kills vs best enemy bot, rank, win/top2
rate) plus survival time and spin/useless-movement counts.
Simulator render optimised ~1.9x matches/sec, pixel-identical output.

Bulk training: 6 workers x 36 sim matches, then anti-forgetting gameplay
fine-tune (gameplay frames mixed 1:1 with sim replay, low LR, 1- and
2-epoch variants): 18 videos, 117.9 minutes, 70,766 frames @10fps,
41,688 usable (v0.7: 5 videos, 14,513 usable). Winner worker-1-mix2.

Held-out simulator metrics (8 matches x 90s, per match):

| policy | kills | deaths | loot | wall hits | shots | hits | win | top2 | survival |
|---|---|---|---|---|---|---|---|---|---|
| random | 0 | 0.75 | 1.25 | 59.5 | 2.25 | 0.13 | 0% | 38% | 87.8s |
| hunter only | 0.25 | 1.75 | 2.88 | 23.88 | 4.63 | 1.38 | 0% | 13% | 84.8s |
| brain only | 0 | 0.88 | 0.38 | 79 | 0.38 | 0 | 0% | 38% | 87.4s |
| hybrid (as shipped) | 0.5 | 1.88 | 3.75 | 24.38 | 6.5 | 2.13 | 0% | 38% | 84.4s |

Honest check: on a fresh 32-seed set the shipped hybrid measured kills
0.19, deaths 1.19, loot 4.16, hits 0.81, win 0%, top2 22% (hunter alone
kills 0.25, win 3%) — the 8-seed 0.5 was partly luck; combined ~0.25
kills/match, still below the 1-2 target, win rate near zero because
enemy bots average ~2 kills/match. Brain-only driving still regresses
after gameplay fine-tune (wall hits 68-79); hybrid carries it. Sim not
rigged. Real-game transfer unverified; private rooms / friends / bots
only. Overnight training continues from sim/progress.md.

## v0.8.1 (2026-12-24 overnight, evolution rounds 3-4b)

Round 3 (32 pop x 50 gens x 8 matches x 90s = 1600 candidate-generations)
best genome improved hits/win but wall hits +38%; not shipped. Fitness
then penalised walls harder (0.03 -> 0.08) and loot less (0.3 -> 0.15).
Round 4 (24 x 20 done of 30 planned, 12 x 90s) was interrupted; round 4b
resumed seeded from its best + baked defaults (24 x 20 x 12 x 90s = 480).
Cumulative evolution: 5056 candidate-generations. Gameplay unchanged:
18 videos, 117.9 min, 70,766 frames.

Winner baked into hunter defaults after validation on 256 fresh seeds
(2 x 128 x 90s, hunter only, per match):

| policy | kills | deaths | loot | wall hits | hits | win | top2 |
|---|---|---|---|---|---|---|---|
| v0.8 baked | 0.125 | 1.23 | 3.54 | 25.3 | 0.88 | 0.4% | 19% |
| v0.8.1 baked | 0.375 | 1.37 | 4.66 | 34.5 | 1.70 | 1.6% | 32% |
| v0.8.1 hybrid | 0.313 | 1.37 | 4.76 | 34.3 | 1.56 | 0.8% | 32% |

Learned judgement: hunt weight maxed (5), finishBias 0, avoid weight
halved, flee only when hurt/fleeing (fleeHp ~0), drift-hunt on,
brake-close off, tighter fire window, closer fire range, later wall
turn. Kills tripled in sim but still below the 1-2/match target; wall
hits rose. A validate.cjs bug that forced fleeHp=1 on the baked policy
was found and fixed; baked re-check then matched the candidate exactly.
Sim not rigged; real-game transfer unverified; private rooms/friends/
bots only.

## v0.8.2 (2026-12-24 overnight, evolution rounds 5-6b)

Round 5 (24 x 20 x 12 x 90s = 480 candidate-generations) best sample
looked great (kills 0.833) but failed 256-seed validation (0.262 vs
baked 0.297) — winner's curse. Fix: tournament of champions in
evolve.cjs (per-gen bests re-evaluated on 48 common fresh seeds).
Round 6 was interrupted at gen 2; round 6b restarted seeded from it
(20 x 24 x 16 x 90s = 480, seed base 1750000, 7680 matches).
Cumulative evolution: 6056 candidate-generations. Gameplay unchanged:
18 videos, 117.9 min, 70,766 frames.

Tournament winner (gen 6: kills 0.417, hits 1.938 on 48 seeds) baked
into hunter defaults after validation on 256 fresh seeds
(1900000 + 2000000, 128 each, 90s, per match):

| policy | kills | deaths | loot | wall hits | hits | win | top2 |
|---|---|---|---|---|---|---|---|
| v0.8.1 hunter | 0.270 | 1.30 | 4.61 | 36.1 | 1.64 | 1.6% | 28% |
| v0.8.2 hunter | 0.301 | 1.22 | 4.18 | 33.1 | 1.75 | 2.3% | 25% |
| v0.8.1 hybrid | 0.258 | 1.28 | 4.57 | 36.7 | 1.50 | 1.6% | 26% |
| v0.8.2 hybrid | 0.368 | 1.20 | 4.29 | 33.5 | 1.79 | 3.1% | 30% |

Learned judgement: hunt weight down 5 -> 3.1 but finishBias 0 -> 1.62
(commit to finishes), avoid weight up (0.42 -> 0.98, avoid 14% of
ticks), soft wall turn on (wallSoft 0.85 — wall hits finally down),
tighter fire window (0.02), almost no lead (leadK 0.05), far-enemy
hunt penalty on. Baked defaults verified identical to candidate on
32 seeds; tests pass. Still honest: ~0.30-0.37 kills/match, below the
1-2 target, win ~3%. Sim not rigged; real-game transfer unverified;
private rooms / friends / bots only.

## v0.8.3 (2026-12-24 overnight, evolution round 7)

Round 7 seeded from v0.8.2: pop20 x 20 gens x 16 matches x 90s, seed
base 2200000 = 400 candidate-generations, 6400 matches, 1776s wall.
Cumulative evolution: 6456 candidate-generations. Gameplay unchanged:
18 videos, 117.9 min, 70,766 frames. Tournament winner gen 12
(48 seeds: kills 0.5, hits 2.333, deaths 1.625, wallHits 34.5, win 4.2%)
validated on 256 fresh seeds (2400000 + 2500000, 128 each, 90s):

| policy | kills | deaths | loot | wall hits | hits | win | top2 |
|---|---|---|---|---|---|---|---|
| v0.8.2 hunter | 0.285 | 1.35 | 3.98 | 32.7 | 1.65 | 1.6% | 20% |
| v0.8.3 hunter | 0.481 | 1.44 | 5.14 | 37.3 | 2.07 | 3.1% | 35% |
| v0.8.2 hybrid | 0.309 | 1.35 | 4.22 | 32.3 | 1.58 | 1.6% | 21% |
| v0.8.3 hybrid | 0.422 | 1.43 | 5.26 | 37.2 | 2.02 | 2.3% | 32% |

Kills +69% hunter / +37% hybrid, confirmed in both seed sets
separately. Learned: wHunt 3.1 -> 4.5, wDanger 1.48 -> 0.17 (much
less scared), finishBias 1.62 -> 0.23, fireSettled on (only shoot
when steering settled), strafeFlee off, fireYMin 0.088 -> 0.238
(no far pot-shots), wallThreshold 0.92 -> 0.815. Trade-off accepted:
wallHits 32.7 -> 37.3, deaths slightly up. Baked defaults verified
identical to candidate on 32 seeds (2600000); tests pass. Still
honest: ~0.42-0.48 kills/match, below the 1-2 target, win ~3%.
Sim not rigged; real-game transfer unverified; private rooms /
friends / bots only.

## v0.8.4 — anti-rotate watchdog (live bug fix)
Da live-tested v0.8.3: bot rotating in place in the real game. Root
cause: the anti-spin cap only tracked ML-brain steering; the hunter
layer overrode it (combat reasons bypassed the forced-straight period),
so a persistent hunter steer (wall/wander/false-positive target) held
A/D + drift indefinitely. Fix: `src/watchdog.js` is now the final gate
on every bot key set — same-direction steer >700ms continuous (or
>1500ms cumulative in 2.4s) triggers 450ms W-only + 200ms opposite
steer + 800ms ban on that direction, W re-asserted, keys released and
watchdog reset on mode switch/blur. Panel log shows
`🔄 anti-rotate: ...` when it fires. Test: `node test/watchdog.test.cjs`.

## Private-lobby evolution (da's idea, 2026-12-24)

Many bots, one private room, each bot = one individual of a generation.
They fight each other; winners breed the next generation. Private room /
friends / bots only — never public lobbies.

### How many bots can run?
- One bot per tab, genome held in tab memory, so several tabs in ONE
  Chrome profile can run different genomes (bot mode stops storage writes
  so tabs don't clobber each other; each brain learns in memory only).
- Cleanest: one Chrome **window** per bot (side panel controls its own
  window's game tab), or separate Chrome profiles for full isolation.
- Real limit is the PC + the room: private rooms cap at 8 players, and
  each tab is a full WebGL game. Realistically **4 bots** on a normal PC,
  maybe 6-8 on a strong one. Background tabs may throttle — keep windows
  visible/tiled, don't minimise.

### Step by step
1. Make generation 0 genomes:
   `node sim/select-generation.cjs --init 4 --out lobby/gen0`
   (bot-1 = baked v0.8.3 genome, the rest are mutations of it.)
2. In one tab create the private room: game menu **Create** → settings →
   **Play** → **Copy Link** (Share Room Name panel). Private games give
   no XP. Same regional server for everyone.
3. Open one window/tab per bot. In each: side panel **🏟 Lobby** tab →
   paste the room link → **↗ Open room** (or open the game and **Join**
   with the room name) → **⬆ Import bot-*.json** (a different file per
   bot; bot id fills itself) → join the room → **▶ Autopilot**.
   Shortcut: open `smashkarts.io/#bot=3` to preset the bot id.
4. Host starts the round (Space in the waiting room). Bots fight.
   Lobby tab shows live kills/deaths/loot/wall/rotations/shots per bot.
   Note: kills/loot/deaths come from HUD heuristics (SMASH popup, weapon
   pickup, respawn flash) — good for ranking, not exact scoreboard truth.
5. After the match, in EACH bot's panel: **⬇ Match result**, then
   **↺ Reset match**. Collect the `bot-*-result.json` files in one folder.
6. Breed the next generation:
   `node sim/select-generation.cjs lobby/results-gen0/ --out lobby/gen1`
   Fitness = kills (dominant) + survival + loot − deaths − wall events −
   rotations, length-normalised, same spirit as the simulator. Top 2 pass
   unchanged (elites), the rest are crossover+mutation of the top half.
   `report.md` in the output folder shows the ranking.
7. Repeat from step 3 with `lobby/gen1/bot-*.json`. Each generation is
   one real private-room match; selection is honest, no sim rigging.

Manual vs automatic: room creation/join, genome import, autopilot start
and result export are manual per bot (a few clicks each); ranking and
breeding are automatic. There is no auto-queue and no public-lobby mode.

## Parallel evolution: local shards + GitHub Actions

Da's idea: run MANY models at once, keep only the best, breed the next
generation from it, discard the rest — bad traits die with discarded genomes.

- `sim/shard.cjs` — one evolution ISLAND. Islands get different styles
  (kills-heavy / survival / clean-movement / fire-heavy / loot-hunter,
  cycling by id): different fitness emphasis, mutation rate, starting
  bias and seed base, plus a novelty bonus — so 20 islands explore
  different bot styles instead of making same-level clones.
  `node sim/shard.cjs <id> <seedBase> [pop] [gens] [matches] [seconds] [workers] [out] [seedGenome] [profile] [migrantsJson]`
- `sim/champion.cjs` — two modes. `--migrate`: evaluates every island's
  top-3 elites on fresh seeds, picks a DIVERSE top set (fitness + genome
  distance) into migration.json. Default: final tournament (island
  winners + baked, fresh seeds) keeping a diverse champion set — next
  run seeds each island from a different champion. Only a champion that
  beats baked on fresh seeds should ever be baked in.
- Local: run 4 shard processes in parallel (this machine: 4 cores visible,
  ~1.5 CPU shared quota, so local parallelism is modest), then champion.
- `.github/workflows/train.yml` — island model on GitHub Actions, one run:
  stage1 = 20 island runners in parallel (pop16 x 8 gens x 10 matches x
  90s), migration job (diverse elites travel via artifacts — runners
  cannot talk live mid-job, artifacts between blocks is the honest
  connection), stage2 = same 20 islands for 12 more gens with migrants
  from other islands in their population, final tournament. ~6,400
  candidate-generations/run, ~50-60 min wall. Champion job uploads the
  report and commits sim/champion.json (diverse set) back as next run's
  seeds. Watch live in the repo Actions tab (per-island style+gen logs).
  Setup (3 steps): 1) push this folder to a GitHub repo (private is fine;
  mind 2,000 free private minutes/month — one full run ~750
  runner-minutes, public repos are unlimited), 2) Actions tab -> enable
  workflows, 3) "SmashKart island evolution" -> Run workflow. No secrets.
  Simulator only — no gameplay frames/videos in the repo, no real matches.
- Fitness embodies kill+survive (kills/hits/win/survival minus
  deaths/walls/spin), reweighted per island style. Useless movement and
  dying are selected against every generation; migrants must survive the
  host island's style to breed — islands push each other up.

## 🎥 Learn-from-me data sharing (da's idea, 2026-12-24, v0.8.6)

Da drives, Brew trains on it offline. While **● Learn from me** is on
(and during live WASD corrections), the extension records training
samples at 10/s: the brain's 1728 frame features (32×18 brightness /
colour / motion — numbers, not an image), the keys da held
(W/A/S/D/Space/Shift), timestamps, and HUD context flags (weapon held,
enemy/loot seen, SMASH popup, low health, correction). Train tab shows
the live sample count. Buffer caps at 8000 samples (~13 min); past that
the oldest rotate out and the panel/export say how many dropped.

### Da ke steps
1. Private room join karo, side panel **🏆 Train** tab → **● Learn from me** ON.
2. 3-5 match apne best style me khelo (loot → hunt → fire → bacho).
   🎥 count badhta dikhega.
3. **⬇ Export my driving data** → `da-driving-YYYYMMDD.json` download hoga
   (~1.4 MB per minute of driving; 10 min ≈ 14 MB).
4. Wo file Brew ko chat me bhej do. Bas.

### Brew kya krta hai
`node sim/train-from-da.cjs da-driving-YYYYMMDD.json --bake`
- Har file ka last 20% held-out (training me use ni hota) — accuracy
  wahi pe measure hoti hai, pehle vs baad.
- Baked brain ki copy pe imitation fine-tune: Space/steering class
  weighting, correction + SMASH moments double weight, simulator replay
  1:1 mix (anti-forgetting, sim skills ni bhoolta).
- Hybrid candidate vs baked, 256 fresh sim seeds gate. Gate pass
  (score/kills better, ya score match + wallHits kam + da-data accuracy
  up) tabhi `default-brain.json` replace hota hai, purana backup ke saath.
  Fail = kuch bake ni hota, report `sim/train-from-da-report.json` me.

### Privacy
File me sirf game frame features + keys + HUD flags hai. Naam, account,
chat, screenshot — kuch personal ni. File da ke PC pe rehti hai jab tak
wo khud share na kare.

## 🎥 Always learn from my games (da's idea, 2026-12-24, v0.8.7)

Da asked: previous played games se bhi seekho, aur jo ab khelunga unse bhi.

**Previous games — honest answer: possible ni hai.** smashkarts.io pe koi
replay ya match-history ni hai (public pages/UI check kiya 2026-12-24;
game sirf aggregate stats rakhta hai — level, coins, XP. Third-party
trackers jaise Kart Companion bhi sirf aage se record krte hai, purana
match wapas ni la sakte). Purane match ki driving kahin save hi ni hui,
to usse seekhna impossible hai. Uske badle: internet gameplay videos
(18 videos, 70,766 frames) pehle se training me hai, aur ab se da ki har
game record hogi.

**Future games — 🎥 Always learn toggle (Train tab, default OFF):**
1. Ek baar ON kr do. Fir bas khelo — private room ya jaha bhi da khud
   drive kre, har live match khud record hoga, Learn from me har baar
   dabana ni padega. Menu me auto-pause, match shuru hote hi resume.
2. Panel me live dikhega: 🔴 recording / ⏸ pause, kitne match, kitne
   minute recorded. Toggle yaad rehta hai (browser band krke kholo to bhi).
3. Loop: recorded minutes → **⬇ Export my driving data** → file Brew ko
   chat me → Brew train krega → trained brain wapas.
4. Sirf da ke apne keys record hote hai, autopilot ke ni (bot apni galti
   khud ko ni sikhayega). Live corrections aur Learn from me pehle jaise
   hi chalte hai. Match-end auto-download ni hai (match-end detection
   reliable ni, faltu download spam hota) — export button hi sahi hai.
5. Privacy wahi: sirf game frame features + keys + HUD flags, personal
   kuch ni. Buffer cap 8000 samples (~13 min) — full hone pe panel bolega,
   export kr lena.

## 👁 Spectator learning (da's idea, 2026-12-24, v0.8.8)

Da: marne ke baad mai AFK dusre player ka perspective dekhta hu — usse
seekh sakta hai kya? Haan, weak-label version me.

**Kaise chalta hai:**
1. **🎥 Always learn** ya **● Learn from me** ON rakho. Bas khelo.
2. Mar gaye / AFK hue aur screen pe dusra player dikh rha hai (live
   match + HUD + tum keys pe ni ho, ~4s; death hint mile to ~1.2s) →
   panel me **👁 spectating-learning** dikhega aur wo screen record
   hogi. Key dabate hi band — tum wapas drive kr rhe ho.
3. Labels **inferred** hai, asli keys ni: steering scene ke shift se
   (features right = kart left muda), fire SMASH popup / weapon HUD
   change se. Har sample pe `spectator` flag + confidence flag lagta
   hai. Trainer (`sim/train-from-da.cjs`) inhe **0.3x weight** deta hai
   (low-confidence 0.15x), da ke asli samples full weight — routes/
   positioning seekhega, pr galat label da ki driving ko ni dabayega.
   Counts + accuracy da vs spectator alag report hote hai, aur bake
   gate wahi 256 fresh seeds wala hai.
4. Export wahi file hai — spectator samples usi me jaate hai, alag kuch
   krna ni padta.

**Sach wali limits:** detection heuristic hai (tum bas ruk gaye to bhi
spectating samajh sakta hai — tab bhi sirf weak label banta hai, tumhari
driving ke naam pe ni). Fire timing andaze se hai, exact ni. Ye da ke
apne data se kamzor teacher hai — bonus hai, replacement ni.

**Privacy/ethics:** sirf jo tumhari apni screen pe dikh rha hai jab tum
apne match me spectate kr rhe ho — dusre player ka koi private data ni,
naam/account/chat kuch ni. Autopilot private room me hi chalana hai,
public lobby me ni.

**Key gate (da bug fix, same version):** Learn/always-learn/spectator
mode me extension **zero synthetic keys** bhejta hai — marne pe respawn
key khud ni dabegi. Har key path (brain/hunter/exploration/unstick/
watchdog) ek final gate se guzarta hai jo autopilot ke bahar saare key
press block krta hai; block hua to panel log me 🚫 dikhega. Learn ya
Always-learn ON krne se auto-loop bhi off ho jata hai taaki wo chupke
se autopilot na chala de.

## v0.8.5 — pro driving + weapon discipline + self-cleaning
- Navigator (`src/navigator.js`): hunter decides WHAT, navigator drives
  HOW — route scoring vs left/centre/right wall sectors (near+far
  lookahead), gap choice with commit hysteresis, smooth proportional
  steering, drift only on sharp turns. Params evolved on 6,144
  target-reaching episodes; fresh 400: path efficiency 0.680 -> 0.712,
  success 72.5% -> 76%, time-to-target 7.30s -> 7.01s, spin 9.8 -> 3.4 rad.
  Navigator drives loot/flee/avoid/wall/wander; hunt aim keeps raw steering
  (nav hunt steering hurt aim conversion in validation).
- Weapon: enemy centred in front = FIRE, regardless of HUD weapon-state
  belief; wider fire window/range; hunter owns fire (brain Space off while
  hunter on). Panel log: 🔫 fired at enemy / 🚫 not firing: reason.
- Self-cleaning: `unlearn()` flips penalised behaviours, success replay
  reinforced, failure lessons expire, periodic prune of tiny brain weights
  (2.7% pruned at <0.02 with zero metric change on 48 seeds) + 🧹 log.
- 256 fresh sim seeds, hybrid vs v0.8.4: kills 0.340 -> 0.379, hits
  1.984 -> 1.953, loot 5.14 -> 5.49, wallHits 37.6 -> 36.9, win
  1.2% -> 2.3%, spin events 7.75 -> 0.81, steering reversals 244 -> 120,
  front-enemy fire rate 30.6% -> 81.8%, missed opportunities 19.9 -> 2.3.
  Deaths 1.41 -> 1.57 (worse). 1-2 kills/match still not reached.
  Real-game transfer unverified; private room / friends / bots only.

## 📡 Live pod dashboard (da's idea, 2026-12-24)

No replay file — a website link to watch every runner/pod while the
Actions run is going: **https://mykrwtttt.github.io/smashkart-brain/**
(GitHub Pages, `docs/index.html`; enable once in repo Settings → Pages →
Deploy from branch → `main` / `/docs` if it 404s).

- 20 pod cards, one per island/runner: style, stage, generation,
  candidates tested, best kills/hits/wallHits/fitness, current mode
  (hunt/loot/flee/fire…), keys W/A/S/D/FIRE/DRIFT lit up, and a mini
  canvas of what the bot sees — wall sectors (purple, far/near ×
  left/centre/right), enemy markers (red), loot boxes (yellow ?), own
  kart bottom-centre, health + weapon charges.
- How: each shard runs a short probe match with its current best genome
  and publishes the real perception snapshot (targets + hunter mode +
  exact keys) to its own `live/shard-N.json` on the orphan `live-data`
  branch via the Contents API (sole writer per file, no collisions),
  throttled to ≥15s. The page polls raw files every 15s.
- Honest freshness: **near-live, ~20-60s old data**, not per-second
  video — Actions runners cannot stream. Stale pods (>3 min) grey out;
  with no run live the page says so (local demo file shows sample data).
- Local demo with real probe-match sample data:
  `~/workspace/your_files/smashkart-live.html`
  (regenerate: `node sim/live-sample.cjs`).
- **Pod detail view**: click any pod card (or open `#pod=N`, e.g.
  `#pod=1`) for a big constantly-updating view of that one pod —
  large bot-eye canvas, mode, lit keys, generation/fitness/kills/
  hits/wallHits/deaths/loot/win, island style and updated-ago timer.
  It refreshes on the same 15s poll while open; ← saare pods / Esc /
  click outside returns to the grid.

## v0.8.9 — sim physics calibration (slipperiness/drift, 2026-12-24)
Da: preview arena liked, but sim slipperiness/drift didn't match real game.
Root cause: sim had NO velocity vector — speed was a scalar glued to
heading, zero slide. Now momentum vector + lateral grip (normal 5.2/s,
drift 1.7/s = slidey), steering lag, speed-dependent turn, drift release
boost, wall scrape slide, projectile inherits kart velocity. Drift lateral
slide measured 9.1 vs normal 3.7 (test/physics.test.cjs).
Open-source search: latest Smash-Karts-style clones have no licence
(go2devink-web/smashy-karts 2026-12-09, fekironguap-commits/Smash-Karts
2026-12-17) — not copied/hosted. Legit MIT references:
Orcus01/OrcusDash (kart battle, charged drift/mini-turbo) and
andreasknopke/GoKartGame (MIT per README) — ideas only, no code copied.
Most "SmashKarts" GitHub repos are unblocked mirrors of the proprietary
Unity WebGL build — not used. Awaiting da approval before hosting any
third-party game or running Actions.
Validation 256 fresh seeds (11000000, 90s), hybrid old→new physics:
kills 0.402→0.387, deaths 1.410→1.254, wallHits 37.6→19.5,
hits 1.754→2.016, loot 5.07→4.95, win 2.3%→1.2%. Numbers across a
physics change aren't directly comparable; bot must re-evolve under new
physics. 1-2 kills target still not reached.

## Private-lobby Actions bots (v0.9.0, ready — not run yet)

Da's idea: GitHub Actions runners join ONE private Smash Karts room as
bots (each runner = one bot, own genome), fight each other + da for max
time, selector breeds the next generation. **Private room only** — the
runner script and the extension autostart hook both refuse any URL
without a `?room=` code, so public lobbies can never be auto-joined.

Da ke steps:
1. Game me **Create** private room (max time / high score target rakho),
   **Copy Link** kr lo. Room khula rakho, tum host ho.
2. GitHub repo → **Actions** tab → **Private lobby bots** →
   **Run workflow** → room link paste karo, minutes (max 30) aur bots
   (1-8; room cap 8 hai host समेत, to 7 bots + tum best) choose karo.
3. Bots BrewBot1..N naam se join honge — match **tum start** karna
   (host), room band mat karna jab tak run khatam na ho.
4. Run khatam pe artifacts: har bot ka result + screenshots, aur
   `next-generation-genomes` (rank report + agli generation ke genomes).
   Agli run me generation number badha ke wahi genomes use honge
   (repo me `lobby/gen<G>/bot-*.json` commit karne pe).

Honest risks: runner pe WebGL swiftshader (software) hai — FPS kam
hoga, bot slow react karega; game headless/guest client ko alag treat
kar sakta hai; har runner pura game client hai; host start na kare to
bots lobby me wait karenge. Screenshots har bot ke start/mid/end ke
upload hote hai taaki fail dikhe, chhupe na. Extension autostart:
room link + `#autopilot=1&bot=N&gen=G` hash, fitness localStorage
`smashBrainResult` se runner padhta hai.

## v0.8.9 — da's first driving data + frozen-frame capture fix (2026-12-24)

Da sent his first Learn-from-me export: 4,241 samples, 897.5s, ext
0.8.6. Key rates sane (W 82%, A/D ~22% each, Space 8.4%) — but the
frames were **frozen**: only **2 unique frames** in 4,241 samples,
motion channel all zero, HUD flags constant. Capture had stuck on a
static canvas while his keys varied, so the file teaches only key
priors. Spectator samples in the file: 0 (recorded before the spectator
build; spectator pseudo-labels stay 0.3x weight when they arrive).

Training sweep (12 fine-tune configs, held-out last 20%): baked brain
keyAcc 0.7945 (constant W+D on real frames), best sweep 0.8879
(constant W-only) — not real learning, and the 256 fresh-seed hybrid
gate confirmed it: baked kills 0.434 / win 3.1% / score 5.276 vs
da-trained kills 0.363 / win 2.0% / score 4.404. **Not baked.** Auto-train
evolution round (pop16 x 8 gens x 8 matches x 60s, seeded from champion)
tournament winner was the baked genome itself — evolution has converged
near current defaults; bad traits (wall/spin/death genomes) keep dying
in selection, which is the self-cleaning leg working as designed.

Fixes so the next export is real:
- Page hook picks the game canvas by **pixel change** (probes top-4
  canvases every 1.5s; a changing canvas beats a static largest one).
- Frozen frames surface in panel (⚠ FRAME FROZEN) + log; recorder skips
  identical frames after 3 and counts `skippedFrozen` in the export.
- Trainer refuses to bake from a file with <5% unique frames.

Next: da re-records ~10 min with v0.8.9 (Always-learn ON; panel must NOT
show ⚠ frozen), exports, sends file. Then the three-source combine runs
for real: da data full weight + spectator 0.3x + auto-train evolution
cleaning his mistakes, gated on 256 fresh seeds before any bake.
Private-room / friends / bots framing as always.
