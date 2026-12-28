//! Elen Docs — couche native Tauri v2.
//!
//! Le frontend (le même que la version web) n'appelle que ces commandes :
//!  - `native_save_file` / `native_open_file` : boîtes de dialogue natives et lecture/écriture
//!    de fichiers choisis explicitement par l'utilisateur (aucun accès disque libre) ;
//!  - `secret_set` / `secret_get` / `secret_delete` : jeton de session dans le Gestionnaire
//!    d'identifiants Windows, jamais dans localStorage ni IndexedDB.

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use tauri_plugin_dialog::DialogExt;

/// Taille maximale d'un fichier ouvert (alignée sur MAX_IMPORT_BYTES côté frontend : 15 Mo).
const MAX_OPEN_BYTES: u64 = 15 * 1024 * 1024;
/// Taille maximale d'un fichier enregistré (garde-fou).
const MAX_SAVE_BYTES: usize = 64 * 1024 * 1024;
/// Service sous lequel les secrets sont rangés dans le Gestionnaire d'identifiants.
const KEYRING_SERVICE: &str = "Elen Docs";
/// Seules ces clés peuvent être lues ou écrites par le frontend.
const ALLOWED_SECRET_KEYS: &[&str] = &["elen-docs-session"];

#[derive(Debug, Deserialize)]
struct FileFilter {
    name: String,
    extensions: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenedFile {
    name: String,
    data_base64: String,
}

/// Nettoie un nom de fichier proposé : pas de chemin, pas de caractères interdits sous Windows.
fn sanitize_file_name(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = base
        .chars()
        .map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.').trim().to_string();
    if cleaned.is_empty() {
        "document".to_string()
    } else {
        cleaned.chars().take(120).collect()
    }
}

/// Garde uniquement des extensions alphanumériques courtes.
fn clean_extensions(extensions: &[String]) -> Vec<String> {
    extensions
        .iter()
        .map(|e| e.trim().trim_start_matches('.').to_lowercase())
        .filter(|e| !e.is_empty() && e.len() <= 10 && e.chars().all(|c| c.is_ascii_alphanumeric()))
        .collect()
}

fn check_secret_key(key: &str) -> Result<(), String> {
    if ALLOWED_SECRET_KEYS.contains(&key) {
        Ok(())
    } else {
        Err("Clé de stockage sécurisé non autorisée.".to_string())
    }
}

fn secret_entry(key: &str) -> Result<keyring::Entry, String> {
    check_secret_key(key)?;
    keyring::Entry::new(KEYRING_SERVICE, key).map_err(|e| format!("Stockage sécurisé indisponible : {e}"))
}

/// Enregistre `data_base64` dans un fichier choisi par l'utilisateur.
/// Retourne le chemin, ou `None` si l'utilisateur a annulé.
#[tauri::command]
async fn native_save_file(
    app: tauri::AppHandle,
    default_name: String,
    data_base64: String,
    filters: Option<Vec<FileFilter>>,
) -> Result<Option<String>, String> {
    let bytes = STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|_| "Données du fichier invalides.".to_string())?;
    if bytes.len() > MAX_SAVE_BYTES {
        return Err("Le fichier est trop volumineux pour être enregistré.".to_string());
    }
    let file_name = sanitize_file_name(&default_name);
    let filters = filters.unwrap_or_default();

    tauri::async_runtime::spawn_blocking(move || -> Result<Option<String>, String> {
        let mut dialog = app.dialog().file().set_title("Enregistrer").set_file_name(&file_name);
        for filter in &filters {
            let exts = clean_extensions(&filter.extensions);
            if !exts.is_empty() {
                let refs: Vec<&str> = exts.iter().map(String::as_str).collect();
                dialog = dialog.add_filter(&filter.name, &refs);
            }
        }
        let Some(chosen) = dialog.blocking_save_file() else {
            return Ok(None);
        };
        let path = chosen.into_path().map_err(|e| format!("Chemin invalide : {e}"))?;
        std::fs::write(&path, &bytes).map_err(|e| format!("Écriture impossible : {e}"))?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| format!("Erreur interne : {e}"))?
}

/// Ouvre un fichier choisi par l'utilisateur. Retourne `None` si l'utilisateur a annulé.
#[tauri::command]
async fn native_open_file(
    app: tauri::AppHandle,
    filters: Option<Vec<FileFilter>>,
) -> Result<Option<OpenedFile>, String> {
    let filters = filters.unwrap_or_default();

    tauri::async_runtime::spawn_blocking(move || -> Result<Option<OpenedFile>, String> {
        let mut dialog = app.dialog().file().set_title("Ouvrir");
        for filter in &filters {
            let exts = clean_extensions(&filter.extensions);
            if !exts.is_empty() {
                let refs: Vec<&str> = exts.iter().map(String::as_str).collect();
                dialog = dialog.add_filter(&filter.name, &refs);
            }
        }
        let Some(chosen) = dialog.blocking_pick_file() else {
            return Ok(None);
        };
        let path = chosen.into_path().map_err(|e| format!("Chemin invalide : {e}"))?;
        let meta = std::fs::metadata(&path).map_err(|e| format!("Lecture impossible : {e}"))?;
        if !meta.is_file() {
            return Err("Ce n'est pas un fichier.".to_string());
        }
        if meta.len() > MAX_OPEN_BYTES {
            return Err("Fichier trop volumineux (15 Mo maximum).".to_string());
        }
        let bytes = std::fs::read(&path).map_err(|e| format!("Lecture impossible : {e}"))?;
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "document".to_string());
        Ok(Some(OpenedFile { name, data_base64: STANDARD.encode(bytes) }))
    })
    .await
    .map_err(|e| format!("Erreur interne : {e}"))?
}

#[tauri::command]
fn secret_set(key: String, value: String) -> Result<(), String> {
    if value.is_empty() || value.len() > 4096 {
        return Err("Valeur de secret invalide.".to_string());
    }
    secret_entry(&key)?
        .set_password(&value)
        .map_err(|e| format!("Enregistrement impossible : {e}"))
}

#[tauri::command]
fn secret_get(key: String) -> Result<Option<String>, String> {
    match secret_entry(&key)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("Lecture impossible : {e}")),
    }
}

#[tauri::command]
fn secret_delete(key: String) -> Result<(), String> {
    match secret_entry(&key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Suppression impossible : {e}")),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            native_save_file,
            native_open_file,
            secret_set,
            secret_get,
            secret_delete
        ])
        .run(tauri::generate_context!())
        .expect("erreur au lancement d'Elen Docs");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nettoie_les_noms_de_fichier() {
        assert_eq!(sanitize_file_name("..\\..\\Windows\\rapport.docx"), "rapport.docx");
        assert_eq!(sanitize_file_name("a:b*c?.txt"), "a_b_c_.txt");
        assert_eq!(sanitize_file_name("   "), "document");
    }

    #[test]
    fn filtre_les_extensions() {
        let exts = vec![".DOCX".to_string(), "t xt".to_string(), "".to_string(), "pdf".to_string()];
        assert_eq!(clean_extensions(&exts), vec!["docx".to_string(), "pdf".to_string()]);
    }

    #[test]
    fn refuse_les_cles_inconnues() {
        assert!(check_secret_key("elen-docs-session").is_ok());
        assert!(check_secret_key("autre").is_err());
    }
}
