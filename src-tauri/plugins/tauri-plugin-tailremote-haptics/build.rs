const COMMANDS: &[&str] = &["trigger_haptic", "set_immersive"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .ios_path("ios")
        .android_path("android")
        .build();
}
