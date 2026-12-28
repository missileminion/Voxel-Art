// Solar glider. Climbs to 60 m, then circles the pad on as little power as it can. Same outputs as the plane.
// Three simple loops: speed -> throttle, height -> pitch, heading -> bank.
#include "drone.h"

Attitude att;
Altitude alt;
PID speedPid{0.10, 0.03, 0, 0.5};
PID climbPid{0.05, 0.02, 0, 0.15};   // m/s of climb error -> nose-up angle

const float CRUISE = 7.5;   // m/s

void setup() { print("Autopilot on"); }

void loop() {
  att.update();
  alt.update(att);
  Vec3 spin = imu::gyro(), pos = gps::position(), vel = gps::velocity(), goal = job::target();

  if (now() < 1.0f) return;   // still in the hand

  // Circle the pad: aim along the circle, and lean the aim inwards when too far out
  const float RADIUS = 60;
  float out = std::hypot(pos.x, pos.y), around = std::atan2(pos.y, pos.x) + HALF_PI + limit((out - RADIUS) / 40, 1.3f);
  float track = std::hypot(vel.x, vel.y) > 2 ? std::atan2(vel.y, vel.x) : att.yaw;
  float turn = wrap(around - track);
  float rollWanted = limit(-0.9f * turn - 0.1f, 0.45f);
  if (alt.height < 5) rollWanted = limit(rollWanted, 0.12f);

  float climbWanted = limit(0.5f * (goal.z - alt.height), 1.0f);
  float noseUp = 0.05f + limit(climbPid.step(climbWanted - alt.climb), 0.35f) + 0.12f * rollWanted * rollWanted;
  float pitchWanted = -noseUp;                                              // + pitch is nose DOWN

  float roll = 45 * (rollWanted - att.roll) - 14 * spin.x;                   // degrees of aileron
  servo::set(0, limit(roll, 25));
  servo::set(1, limit(-roll, 25));
  servo::set(2, limit(70 * (pitchWanted - att.pitch) - 12 * spin.y, 25));   // elevator up-force pushes the nose down
  servo::set(3, limit(-8 * spin.z - 0.0f, 15));                             // rudder only damps wagging
  motors::set(0, constrain(0.40f + speedPid.step(CRUISE - pitot::airspeed()), 0, 1));

  plot("roll wanted", degrees(rollWanted));
  plot("roll", degrees(att.roll));
  plot("climb wanted", climbWanted);
}
