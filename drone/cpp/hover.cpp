// First hover: climbs to the target height and stays level.
// It never looks at the GPS, so any wind carries it away. Fixing that is your job.
#include "drone.h"

Attitude att;
Altitude alt;

PID climbPid{0.10, 0.06, 0, 0.3};   // m/s of climb error -> throttle

void setup() {
  print("Hello from the flight computer");
}

void loop() {
  att.update();
  alt.update(att);
  Vec3 gyro = imu::gyro();

  // 1. Height: how far off are we, so how fast should we climb?
  float climbWanted = limit(1.0f * (job::target().z - alt.height), 2);
  float throttle = craft::hoverThrottle() + climbPid.step(climbWanted - alt.climb);

  // 2. Which way should we lean? (0 = level)
  float rollWanted = 0;
  float pitchWanted = 0;
  float yawWanted = 0;

  // 3. Lean that way: angle error -> turn rate wanted -> motor difference
  float roll  = 0.030f * (6 * (rollWanted - att.roll) - gyro.x);
  float pitch = 0.030f * (6 * (pitchWanted - att.pitch) - gyro.y);
  float yaw   = 0.15f * (2 * wrap(yawWanted - att.yaw) - gyro.z);

  motors::mix(limit(throttle, 0.9f), limit(roll, 0.2f), limit(pitch, 0.2f), limit(yaw, 0.1f));

  // These show up in the flight recorder
  plot("climb wanted", climbWanted);
  plot("climb measured", alt.climb);
}
