#[tauri::command]
fn format_info() -> (String, u32) {
    (
        strata_format::EXTENSION.to_owned(),
        strata_format::FORMAT_VERSION,
    )
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![format_info])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
