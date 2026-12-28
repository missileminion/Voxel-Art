// Autopilot plane. Outputs: motor 0; servos 0 left aileron, 1 right aileron, 2 elevator, 3 rudder.
// Three simple loops: speed -> throttle, height -> pitch, heading -> bank.
#include "drone.h"

Attitude att;
Altitude alt;
PID speedPid{0.10, 0.03, 0, 0.5};
PID climbPid{0.05, 0.02, 0, 0.15};   // m/s of climb error -> nose-up angle

const float CRUISE = 13;   // m/s

void setup() { print("Autopilot on"); }

void loop() {
  att.update();
  alt.update(att);
  Vec3 spin = imu::gyro(), pos = gps::position(), vel = gps::velocity(), goal = job::target();

  if (now() < 1.0f) return;   // still in the hand

  // Steer the track over the ground, not the nose, so wind doesn't push us off course
  float track = std::hypot(vel.x, vel.y) > 3 ? std::atan2(vel.y, vel.x) : att.yaw;
  float turn = wrap(std::atan2(goal.y - pos.y, goal.x - pos.x) - track);   // + means left
  float rollWanted = limit(-1.3f * turn, 0.65f);                            // + roll is right side down
  if (alt.height < 5) rollWanted = limit(rollWanted, 0.15f);

  float climbWanted = limit(0.5f * (goal.z - alt.height), 2.5f);
  float noseUp = 0.05f + limit(climbPid.step(climbWanted - alt.climb), 0.35f) + 0.12f * rollWanted * rollWanted;
  float pitchWanted = -noseUp;                                              // + pitch is nose DOWN

  float roll = 60 * (rollWanted - att.roll) - 9 * spin.x;                   // degrees of aileron
  servo::set(0, limit(roll, 25));
  servo::set(1, limit(-roll, 25));
  servo::set(2, limit(70 * (pitchWanted - att.pitch) - 12 * spin.y, 25));   // elevator up-force pushes the nose down
  servo::set(3, limit(-8 * spin.z - 0.0f, 15));                             // rudder only damps wagging
  motors::set(0, constrain(0.55f + speedPid.step(CRUISE - pitot::airspeed()), 0, 1));

  plot("roll wanted", degrees(rollWanted));
  plot("roll", degrees(att.roll));
  plot("climb wanted", climbWanted);
}
