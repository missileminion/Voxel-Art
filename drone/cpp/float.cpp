// Float at the target height, then cut away. Pumping in air makes it sink, venting makes it rise.
#include "drone.h"

Attitude att;
Altitude alt;
float climb = 0, inBand = 0;

void setup() {}

void loop() {
  att.update();
  alt.update(att);
  climb += 0.004f * (alt.climb - climb);   // the box swings, so average over a second

  // Where will it be in a while if nothing changes? Steer that to the target.
  float error = job::target().z - (alt.height + 45 * climb);
  float climbing = job::target().z - alt.height;

  bool nearby = climbing < 600;
  pump::set(nearby && error < -8 ? limit(-error / 60, 1) : 0);
  valve::set(nearby && error > 8 ? limit(error / 200, 1) : 0);

  if (std::fabs(climbing) < 40) inBand += dt; else inBand = 0;
  static bool cut = false;
  if (inBand > 125) cut = true;
  burnwire::heat(cut);
  if (cut) { pump::set(0); valve::set(0); }

  plot("error", climbing);
  plot("climb", climb * 10);
}
