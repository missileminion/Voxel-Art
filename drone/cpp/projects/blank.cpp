// Your own design. Each part listens to the output number you gave it in the Build tab:
//   motors::set(0, 0.5f)   motor or thruster on output 0, half power
//   servo::set(0, 10)      control flap on servo output 0, 10 degrees
//   pyro::fire(0)          parachute or rocket motor on channel 0
// Open drone.h for every sensor and helper.
#include "drone.h"

Attitude att;
Altitude alt;

void setup() {
  print("Ready");
}

void loop() {
  att.update();
  alt.update(att);
  plot("height", alt.height);
}
