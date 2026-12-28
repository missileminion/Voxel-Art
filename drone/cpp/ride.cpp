// First balloon: goes up, does nothing. The pump, valve and burn wire are all yours to control.
#include "drone.h"

Attitude att;
Altitude alt;

void setup() {
  print("Released soon");
}

void loop() {
  att.update();
  alt.update(att);
  plot("climb", alt.climb);
}
