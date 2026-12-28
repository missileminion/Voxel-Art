// Cluster rocket: small parachute at the peak, big one near the ground.
// It works, but it is naive: it trusts the raw barometer, which lies near the speed of sound in real life.
#include "drone.h"

float peak = 0, smooth = 0;
int belowPeak = 0;
bool drogueOut = false, mainOut = false;

const float MAIN_HEIGHT = 120;   // metres

void setup() {
  print("Armed");
}

void loop() {
  smooth += 0.05f * (baro::altitude() - smooth);
  peak = std::max(peak, smooth);

  // At the peak the height stops rising. Wait for 25 readings in a row so noise can't trigger it.
  bool falling = peak > 30 && smooth < peak - 2;
  belowPeak = falling ? belowPeak + 1 : 0;

  if (!drogueOut && belowPeak > 25) {
    pyro::fire(0);
    drogueOut = true;
    print("Drogue");
  }
  if (drogueOut && !mainOut && smooth < MAIN_HEIGHT) {
    pyro::fire(1);
    mainOut = true;
    print("Main");
  }
  plot("smoothed height", smooth);
}
