// Entry points the simulator calls. Your sketch supplies setup() and loop().
void setup();
void loop();
extern "C" __attribute__((export_name("sketch_setup"))) void sketch_setup() { setup(); }
extern "C" __attribute__((export_name("sketch_loop"))) void sketch_loop() { loop(); }
