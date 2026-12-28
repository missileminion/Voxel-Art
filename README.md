# Voyager 2 Voxel

A voxel-art simulation of Voyager 2: Titan IIIE/Centaur launch from SLC-41 (20 Aug 1977), the Jupiter, Saturn,
Uranus and Neptune flybys, and the cruise into interstellar space (data runs to the end of 2049).

## Run it

It is a static site (HTML + ES modules + data files), no build step:

```bash
python3 -m http.server 8000
```

then open http://localhost:8000. GitHub Pages serves it as-is.

URL options: `?t=<seconds after liftoff>` or `?t=1989-08-25T04:00Z` to jump, `?auto=0` to start with manual speed.
Keys: space pause, `[` `]` speed, `a` auto speed. Drag to orbit the camera, wheel to zoom.

## How the trajectory is made (`tools/`)

- `ephem.py`: JPL DE421 planetary ephemeris (from the `de421` PyPI package).
- `cruise.py`, `nbody.py`: n-body propagation (Sun, all planets, Moon) and B-plane targeting.
- `launch.py`: launch azimuth, parking orbit, escape burn (stylised ascent; geometry derived from the solution).
- `final.py`: builds the trajectory: published encounter times and radii, correction burns, Neptune approach
  fitted to the 2007 termination-shock (83.7 AU) and 2018 heliopause (119 AU) distances.
- `export.py`: writes `app/data/` (trajectory, planet ephemerides, moons placed from the trajectory, events).
- `textures.py`: writes `app/tex/` (Earth from Natural Earth coastlines; stars to magnitude 8 from the d3-celestial catalogue; Milky Way from galactic coordinates; planets and moons painted from Voyager-era features).

Every event carries a tag: `sourced` (published), `derived` (computed here), `approx` (date known roughly),
`guess` (educated guess, e.g. launch staging times).

# Apollo 11 Live (`apollo11.html`)

Apollo 11 at 1:1 real time, from T-60 s on the pad to splashdown, with detailed models (Saturn V, CSM, LM,
crew, surface experiments), the real Sun direction, shadows, Earth/Moon eclipses and earthshine. The mission
clock is anchored to the wall clock and keeps running while the page is closed; an hour after splashdown
it starts over from T-60 s. "Real time" re-syncs it, `?t=<MET seconds>` jumps.

Attitude: each vehicle turns toward its commanded attitude (burn attitude 20 min before SPS burns, PTC roll,
local horizontal, entry attitude) at a limited rate and acceleration; the RCS jets that produce each angular
acceleration (torque about the centre of mass) are lit, plus deadband pulses in attitude hold, ullage, and the
report's translation burns along the solved delta-V.

Trajectory (`tools/apollo/`): n-body (Earth, Moon, Sun from DE421; lunar orientation from DE421 librations),
finite burns with the report's ignition times, durations and delta-V. Fitted to the Mission Report:
TLI 10,432 ft/s (report 10,441), pericynthion 60 nmi on the far side in a retrograde orbit through
Tranquility Base, LOI-2 to 53.7 x 65.7 nmi, DOI to 8.5 nmi, powered descent by explicit guidance through
the report's P64/P66 gates (6,878 ft/s vs 6,930), ascent to 9.0 x 45.5 nmi (report 9.4 x 45.2),
coelliptic rendezvous, TEI, and a lifting entry (L/D 0.3) to the Pacific.
Run `tli_fit4.py`, then `mission.py`, then `export.py`.

# Dead Reckoning (`drone.html`)

**To play on a Mac:** double-click `Play Dead Reckoning.command`. It fetches the latest version and opens the game. Elsewhere, run `python3 tools/serve.py`.

A dark-mode sandbox for autonomous craft: snap parts together, write the flight controller in C++, launch it into simulated weather, then
scrub through the flight recorder to see what went wrong. Three craft, each with one job plus free flight:

- **Quadcopter:** hold position in gusts. Optional rescue parachute.
- **Rocket:** Level 1 and Level 2 solid motors, nose cones, tubes, fins, fin servos, two parachutes with ejection charges.
- **Weather balloon:** latex or superpressure, with a pump, solenoid valve, nichrome burn wire and parachute.

The flight computer is always an ESP32. Sketches are Arduino-style C++ (`setup()`, `loop()`, `Serial`, `millis()`), but they are compiled
to WebAssembly and use the game's own `drone.h`; they are not run on an emulated ESP32.

- `drone/js/catalog.js`: the parts database. Motor and propeller data are in `drone/data/`, built by `tools/drone/motors.mjs` and `tools/drone/props.py`.
- `drone/js/parts.js`: craft assembly (mass, balance, inertia of every part) and the workshop estimates.
- `drone/js/sim.js`: the physics. Each part contributes a force; the sum drives a rigid body whose mass and inertia change as propellant burns or gas is vented.
- `drone/js/world.js`: terrain, the standard atmosphere, wind, gusts and jet stream.
- `drone/cpp/`: `drone.h` (everything a sketch can call) and the example sketches. `loop()` runs at 250 Hz.
- `drone/vendor/`: Clang for WebAssembly (25 MB, downloaded once, then cached by the browser) and the code editor. Rebuild with `tools/drone/vendor.sh`.

Compiling and flying both happen in the browser, in workers; an endless loop in a sketch only ends that flight.
**Your own design** is the free-form builder: put any part anywhere (drag it in the 3D view or type a position), mirror it, wire it to an output, and save or export the whole project. Its library covers motors and propellers, underwater thrusters, solid motors, wings with control flaps, tubes and sealed hulls, foam, solar cells, parachutes, balloons, burn wires, valves, pumps and ballast tanks. Seven complete examples come with code: a plane, a solar glider, a six-motor copter, a cluster rocket, a balloon-dropped glider, a catamaran and a submarine.

Not modelled: waves, propeller wash over the tail, water dragged along by a hull, structural failure, and collisions with trees.

Tests compile the real sketches and fly them: `node --test drone/test/*.test.mjs`.

Measured data: 400 motor thrust curves from ThrustCurve.org (via the `thrustcurve-db` npm package, ISC), 15 propellers from the UIUC Propeller
Data Site, latex burst sizes from Kaymont, rotor drag within the range in arXiv:1712.02402. Parts marked "typical" in the game are usual values
for their class. Rocket stability uses the Barrowman equations.

What is approximate: turbulence is random gusts plus a random sideways flicker on drag, not fluid simulation. A balloon and its payload move as one
body with a damped swing. Ejection pressure assumes a sealed bay. Rockets do not flex or weathercock at supersonic speed realistically, and nothing
collides with trees or buildings. Good for learning and comparing builds, not for certifying or flying a real one.
