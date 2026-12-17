# Matsya Dive

A browser game of the NIOT AUV course, for outreach events. Players drive the
real Matsya 7 CAD model through the five competition tasks.

Matsya can surface as well as dive: hold rise and it breaks through, with the
camera following it out into the open. The water is simulated, so the hull and
thrusters leave real waves, foam and moving light on the pool floor.

**It is a demo, not a simulator.** Use the Gazebo simulator in the
NIOT_comp repository for anything that depends on the physics.

## Play

Nothing to install but a browser:

```bash
git clone https://github.com/rathoreshur-gif/matsya-dive.git
cd matsya-dive
```

**Windows or Mac:** double-click `matsya-dive.html`.

**Linux:** use the launcher, which also picks the NVIDIA GPU on hybrid laptops:

```bash
./play.sh           # full screen, offline, needs only Chrome
./play.sh window    # in a window
```

`matsya-dive.html` is the whole game in one file. Copy it to a USB stick and open
it on any laptop with a recent Chrome, Edge or Firefox.

## Controls

The gamepad layout matches `gamepad_controller.py`. B and RB are additions.

| | Keyboard | Gamepad |
|---|---|---|
| Move and strafe | W A S D | Left stick |
| Turn, rise, dive | Arrow keys (or Q E, R F) | Right stick |
| **Action**: fire, drop or grab, whichever fits | **Space** | **RB** |
| Marker / torpedo / gripper | 1 / 2 / 3 | A / Y / X |
| Faster / fine control | Shift / X | RT / LT |
| Speed gear | Z | D-pad, or LB+RB+LT+RT |
| Camera | C | B |
| Pause | Esc | Start |
| Finish early and bank the time bonus | hold Backspace | hold Back |
| Night dive, mute | N, M | |

Phones and tablets get on-screen sticks.

On-screen instructions follow whatever was used last, and switch to the controller
when one connects. A browser only notices a controller at its first button press, so
press any button once. To fix the instructions to one or the other, use
**Instructions** on the title or pause menu: Automatic, Keyboard or Controller.
With that row selected, the title screen shows the full layout. Unplugging the
controller mid-dive pauses the game.

## Difficulty

| | Easy | Normal | Hard |
|---|---|---|---|
| Touching a prop | -10 | -30 | -50 |
| Depth | finds the working depth of each task by itself, and squares up to the target board | manual | manual |
| Aiming | strong help | some help | none |
| Gripper reach | 48 cm | 40 cm | 14 cm |
| Water | calm | wanders a little | steady current that slowly turns |
| Aim lines, advice, waypoint | yes | yes | no |

Course, task points and scoring windows are the same on every level. On Easy, steering
depth by hand takes over for a second or so. Each level and dive length has its own
leaderboard; scores from before there were levels are on Normal.

The touch penalty covers the gate, slalom poles, bins, target board and octagon
table. As with the gate flagger, one knock counts once until the vehicle has been
clear for three seconds. Pool walls are free, and so is settling gently onto
anything but the gate.

Stick centres are measured when the pad connects, so a worn stick does not turn
the vehicle by itself. Leave the sticks alone while plugging it in.

## Running a stand

- The title screen plays itself: the autopilot runs a shuffled course behind it.
- Walk away mid-dive and the game goes back to the title after 75 seconds.
- **Dive time** sets the run length.
- **Course: Standard** is the nominal layout, the same for every player. Use
  **Shuffled** for the official randomisation ranges.
- **Difficulty**: start newcomers on Easy. Aiming help only steers payloads into a
  target the player had lined up; it never scores anything on its own.
- The leaderboard stores three initials and a score, in that browser only.
  Press **Delete** twice on the title screen to clear it.
- **Graphics: Automatic** steps down if the machine cannot hold about 50 fps.

## What matches the competition, and what does not

Same as `competition_config.yaml` and the scoring nodes: course layout,
randomisation ranges, scoring windows, points, the once-only rule, the gate
penalty and the time bonus. A full course is worth 8350 before the bonus.

Different, on purpose:

- A dive is 5 minutes by default, not 20. The bonus is still 100 per minute.
- The vehicle rides higher when surfaced than the simulator's lid on the pool allows.
- The vehicle settles at about 1.5 m, just off the wall, before the clock starts.
- The competition only penalises touching the gate (-30). Here every prop costs
  points, and the amount depends on the difficulty.
- Payloads reload by themselves.
- The target board is solid, and its artwork is also on the side players
  approach from. The holes have not moved.
- The CAD export is missing the rear right surge thruster; the game mirrors the
  rear left one so the vehicle looks complete.
- Prizes are drawn larger and in brighter colours. On Normal the gripper
  takes the nearest one within 40 cm.
- The venue, floor mosaic, lane ropes, mooring lines, path arrows and ducks are
  decoration.

The course numbers are copied into `src/game/config.ts`. If the YAML changes,
change that file too and rebuild.

## Building

Needs Node 18 or newer.

```bash
npm ci
npm run dev      # live reload
npm run build    # type-check, then write matsya-dive.html
```

`npm run assets` rebuilds the models from `simulator/auv_worlds/models` in a
NIOT_comp checkout: `NIOT_COMP=/path/to/NIOT_comp npm run assets`. It needs
Python with `trimesh`, `fast_simplification`, `scipy` and `pillow`, and only has
to be run when the CAD changes. `python3 tools/bake_venue.py` does the same for the
poolside; it downloads about 130 MB of source material and also needs `opencv`.

## Credits

The surroundings, deck materials, plants, café furniture and lifebuoy are from
[Poly Haven](https://polyhaven.com), all CC0: `pool`, `sunny_rose_garden`,
`concrete_pavement`, `brown_planks_09`, `white_plaster_02`, `palm_tree_bark`,
`fern_02`, `anthurium_botany_01`, `pachira_aquatica_01`, `potted_plant_02`,
`outdoor_table_chair_set_01`, `lifebuoy`. Typefaces: Teko and Hind (SIL OFL).

| | |
|---|---|
| `src/game/` | rules, vehicle, autopilot, input, cameras |
| `src/render/` | water surface, caustics, light shafts, post-processing |
| `src/world/` | pool, course props, venue |
| `src/ui/` | HUD, menus, leaderboard |
