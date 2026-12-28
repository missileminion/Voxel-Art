// Position hold: the hover sketch plus a GPS loop that leans into the wind.
#include "drone.h"

Attitude att;
Altitude alt;

PID climbPid{0.10, 0.06, 0, 0.3};
PID eastPid{1.8, 0.7, 0, 5};      // m/s of speed error -> m/s^2 of push
PID northPid{1.8, 0.7, 0, 5};

void setup() {}

void loop() {
  att.update();
  alt.update(att);
  Vec3 gyro = imu::gyro();
  Vec3 target = job::target(), pos = gps::position(), vel = gps::velocity();

  float climbWanted = limit(1.0f * (target.z - alt.height), 2);
  float throttle = craft::hoverThrottle() + climbPid.step(climbWanted - alt.climb);

  // Position error -> speed wanted -> push wanted, in world axes
  float pushEast = 0, pushNorth = 0;
  if (alt.height > 1) {
    pushEast  = limit(eastPid.step(limit(0.7f * (target.x - pos.x), 4) - vel.x), 5);
    pushNorth = limit(northPid.step(limit(0.7f * (target.y - pos.y), 4) - vel.y), 5);
  }

  // Turn the push into body axes, then into lean angles
  float forward = std::cos(att.yaw) * pushEast + std::sin(att.yaw) * pushNorth;
  float left    = -std::sin(att.yaw) * pushEast + std::cos(att.yaw) * pushNorth;
  float pitchWanted = std::atan2(forward, g);
  float rollWanted  = -std::atan2(left, g);

  // Leaning spends lift, so add it back
  throttle /= std::cos(att.roll) * std::cos(att.pitch);

  float roll  = 0.030f * (6 * (rollWanted - att.roll) - gyro.x);
  float pitch = 0.030f * (6 * (pitchWanted - att.pitch) - gyro.y);
  float yaw   = 0.15f * (2 * wrap(0 - att.yaw) - gyro.z);
  motors::mix(limit(throttle, 0.9f), limit(roll, 0.2f), limit(pitch, 0.2f), limit(yaw, 0.1f));

  plot("roll wanted", degrees(rollWanted));
  plot("pitch wanted", degrees(pitchWanted));
}
