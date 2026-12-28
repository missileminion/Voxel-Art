// Survey catamaran. Outputs: 0 left thruster, 1 right thruster. Run one harder to turn.
#include "drone.h"

void setup() {}

void loop() {
  Vec3 pos = gps::position(), goal = job::target();
  float away = std::hypot(goal.x - pos.x, goal.y - pos.y);
  float turn = wrap(std::atan2(goal.y - pos.y, goal.x - pos.x) - compass::heading());   // + means left

  float forward = std::fabs(turn) < 0.6f ? 0.55f : 0.15f;   // slow down for sharp turns
  float steer = limit(0.35f * turn - 0.25f * imu::gyro().z, 0.35f);
  motors::set(0, forward - steer);
  motors::set(1, forward + steer);

  plot("distance", away);
  plot("turn", degrees(turn));
}
