// Dual deploy plus fin servos that stop the rocket spinning. Pick fin servos in the Build tab first.
#include "drone.h"

float peak = 0, smooth = 0, roll = 0;
bool drogueOut = false, mainOut = false;

void setup() {}

void loop() {
  smooth += 0.05f * (baro::altitude() - smooth);
  peak = std::max(peak, smooth);
  if (!drogueOut && peak > 30 && smooth < peak - 3) { pyro::fire(0); drogueOut = true; }
  if (drogueOut && !mainOut && smooth < 120) { pyro::fire(1); mainOut = true; }

  float spin = imu::gyro().z;   // around the long axis
  roll += spin * dt;
  float fin = drogueOut ? 0 : limit(-degrees(0.05f * roll + 0.04f * spin), 8);
  for (int i = 0; i < 4; i++) servo::set(i, fin);
  plot("roll angle", degrees(roll));
  plot("fin angle", fin);
}
