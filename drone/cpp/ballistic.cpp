// First launch: the motor lights by itself, but nothing opens the parachutes.
// It will come down like a dart. Your job: spot the peak and call pyro::fire(0), then pyro::fire(1) lower down.
#include "drone.h"

void setup() {
  print("Armed");
}

void loop() {
  plot("barometer", baro::altitude());
}
