// Ballast submarine. pump::set(+) takes on water and sinks it, pump::set(-) pumps it out.
// The tank is slow, so aim at where the depth is heading, not where it is.
#include "drone.h"

float depth = 0, last = 0, rate = 0;

void setup() { depth = last = water::depth(); }

void loop() {
  depth += 0.02f * (water::depth() - depth);
  rate += 0.01f * ((depth - last) / dt - rate);
  last = depth;

  float wanted = -job::target().z;
  float sinkWanted = limit(0.06f * (wanted - depth), 0.10f);   // m/s
  pump::set(limit(25 * (sinkWanted - rate), 1));

  plot("depth", depth);
  plot("sink rate", rate);
}
