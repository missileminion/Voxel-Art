// Position hold: climbs to the target and stays there, leaning into the wind.
#include "drone.h"
#include <math.h>

Attitude att;
Altitude alt;

PID climbPid{0.10, 0.06, 0, 0.3};   // m/s of climb error -> throttle

// m/s of speed error -> lean angle (radians). The integral learns the steady wind.
PID forwardPid{0.15, 0.05, 0, 0.25};
PID sidePid{0.15, 0.05, 0, 0.25};

// Flip to -1 if the drone runs away along that axis (see notes).
const float PITCH_SIGN = -1;   // -1: positive pitch is nose UP
const float ROLL_SIGN  =  1;   //  1: positive roll moves toward +y at yaw 0

void setup() {
  print("Hello from the flight computer");
}

void loop() {
  att.update();
  alt.update(att);
  Vec3 gyro = imu::gyro();

  // ASSUMED NAMES: check drone.h. Meters and m/s, same axes as job::target().
  Vec3 pos = gps::position();
  Vec3 vel = gps::velocity();

  // 1. Height
  float climbWanted = limit(1.0f * (job::target().z - alt.height), 2);
  float throttle = craft::hoverThrottle() + climbPid.step(climbWanted - alt.climb);
  // A tilted drone loses some lift, so add it back
  throttle /= fmaxf(cosf(att.roll) * cosf(att.pitch), 0.8f);

  // 2. Which way should we lean?
  float rollWanted = 0;
  float pitchWanted = 0;
  float yawWanted = 0;

  if (alt.height > 0.5f) {   // don't wind up the integrals on the ground
    // Position error -> speed wanted back toward the target
    float vxWanted = limit(0.8f * (job::target().x - pos.x), 3);
    float vyWanted = limit(0.8f * (job::target().y - pos.y), 3);
    float ex = vxWanted - vel.x;
    float ey = vyWanted - vel.y;

    // Rotate from map axes into the drone's own forward/side axes
    float c = cosf(att.yaw), s = sinf(att.yaw);
    float forwardError =  c * ex + s * ey;
    float sideError    = -s * ex + c * ey;

    pitchWanted = PITCH_SIGN * limit(forwardPid.step(forwardError), 0.35f);
    rollWanted  = ROLL_SIGN  * limit(sidePid.step(sideError), 0.35f);
  }

  // 3. Lean that way: angle error -> turn rate wanted -> motor difference
  float roll  = 0.030f * (6 * (rollWanted - att.roll) - gyro.x);
  float pitch = 0.030f * (6 * (pitchWanted - att.pitch) - gyro.y);
  float yaw   = 0.15f * (2 * wrap(yawWanted - att.yaw) - gyro.z);

  motors::mix(limit(throttle, 0.9f), limit(roll, 0.2f), limit(pitch, 0.2f), limit(yaw, 0.1f));

  plot("climb wanted", climbWanted);
  plot("climb measured", alt.climb);
  plot("x error", job::target().x - pos.x);
  plot("y error", job::target().y - pos.y);
  plot("pitch wanted", pitchWanted);
  plot("roll wanted", rollWanted);
}
