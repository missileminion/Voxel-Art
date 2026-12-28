// Entry points the simulator calls. Your sketch supplies setup() and loop(); it is compiled inside this namespace.
namespace sketch { void setup(); void loop(); }
extern "C" __attribute__((export_name("sketch_setup"))) void sketch_setup() { sketch::setup(); }
extern "C" __attribute__((export_name("sketch_loop"))) void sketch_loop() { sketch::loop(); }
