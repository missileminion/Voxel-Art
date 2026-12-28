// A blank sketch. All four motors at 20%, which will not get you off the ground.
#include "drone.h"

void setup() {
  print("Motor test");
}

void loop() {
  motors::setAll(0.2f);
}
