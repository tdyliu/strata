fn main() {
    // Cloud sign-in registrations for local builds (docs/CLOUD-SYNC.md); CI sets the same names.
    println!("cargo:rerun-if-changed=.env");
    println!("cargo:rerun-if-changed=icons");
    for line in std::fs::read_to_string(".env").unwrap_or_default().lines() {
        if let Some((k, v)) = line.split_once('=')
            && k.trim().starts_with("STRATA_")
        {
            println!(
                "cargo:rustc-env={}={}",
                k.trim(),
                v.trim().trim_matches('"')
            );
        }
    }
    tauri_build::build()
}
