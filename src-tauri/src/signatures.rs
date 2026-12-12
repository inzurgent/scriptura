//! Local reusable wet-ink / image signatures for PDF placement.
//! Stored under the user data dir (not Documents) as PNG + index.json.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignatureInfo {
    pub id: String,
    pub name: String,
    /// Absolute path to the PNG (or imported image) on disk.
    pub path: String,
    pub created_at: u64,
}

#[derive(Debug, thiserror::Error)]
pub enum SignatureError {
    #[error("{0}")]
    Message(String),
}

fn map_io(context: &str, e: std::io::Error) -> SignatureError {
    SignatureError::Message(format!("{context}: {e}"))
}

pub fn signatures_dir() -> Result<PathBuf, SignatureError> {
    // Android (and optional desktop override): Tauri seeds SCRIPTURA_DATA_DIR
    // from app.path().app_data_dir() at startup so we don't rely on XDG/dirs.
    let dir = if let Ok(base) = std::env::var("SCRIPTURA_DATA_DIR") {
        if !base.is_empty() {
            PathBuf::from(base).join("signatures")
        } else {
            desktop_signatures_dir()?
        }
    } else {
        desktop_signatures_dir()?
    };
    fs::create_dir_all(&dir).map_err(|e| map_io("create signatures dir", e))?;
    Ok(dir)
}

fn desktop_signatures_dir() -> Result<PathBuf, SignatureError> {
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
        if !xdg.is_empty() {
            return Ok(PathBuf::from(xdg).join("scriptura").join("signatures"));
        }
    }
    Ok(fallback_data_dir()?.join("scriptura").join("signatures"))
}

fn fallback_data_dir() -> Result<PathBuf, SignatureError> {
    dirs::data_local_dir().ok_or_else(|| {
        SignatureError::Message("could not resolve local data directory".into())
    })
}

fn index_path(dir: &Path) -> PathBuf {
    dir.join("index.json")
}

fn resolve_signature_file(dir: &Path, stored: &str) -> Option<PathBuf> {
    let stored_path = Path::new(stored);
    if stored_path.is_file() {
        return Some(stored_path.to_path_buf());
    }
    let name = stored_path.file_name()?;
    let alt = dir.join(name);
    if alt.is_file() {
        Some(alt)
    } else {
        None
    }
}

fn read_index(dir: &Path) -> Result<Vec<SignatureInfo>, SignatureError> {
    let path = index_path(dir);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(&path).map_err(|e| map_io("read signature index", e))?;
    let list: Vec<SignatureInfo> =
        serde_json::from_str(&raw).map_err(|e| SignatureError::Message(e.to_string()))?;
    // Drop entries whose files vanished. Recover a moved library file by name.
    Ok(list
        .into_iter()
        .filter_map(|mut s| {
            let resolved = resolve_signature_file(dir, &s.path)?;
            s.path = resolved.to_string_lossy().into_owned();
            Some(s)
        })
        .collect())
}

fn write_index(dir: &Path, list: &[SignatureInfo]) -> Result<(), SignatureError> {
    let raw = serde_json::to_string_pretty(list)
        .map_err(|e| SignatureError::Message(e.to_string()))?;
    let path = index_path(dir);
    // Atomic-ish commit: write temp then rename (replace). Avoids torn index.json.
    let tmp = dir.join(format!("index.{}.tmp", std::process::id()));
    fs::write(&tmp, &raw).map_err(|e| map_io("write signature index tmp", e))?;
    if path.exists() {
        fs::remove_file(&path).map_err(|e| map_io("replace signature index", e))?;
    }
    fs::rename(&tmp, &path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        map_io("commit signature index", e)
    })?;
    Ok(())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn slug_name(name: &str) -> String {
    let s: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    let s = s.trim_matches('-').to_string();
    if s.is_empty() {
        "signature".into()
    } else {
        s.chars().take(40).collect()
    }
}

pub fn list_signatures() -> Result<Vec<SignatureInfo>, SignatureError> {
    let dir = signatures_dir()?;
    let mut list = read_index(&dir)?;
    list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(list)
}

/// Save a PNG/JPEG (base64, optional data-URL prefix) into the library.
pub fn save_png(name: String, png_base64: String) -> Result<SignatureInfo, SignatureError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(SignatureError::Message("signature name required".into()));
    }
    let trimmed = png_base64.trim();
    let (ext, b64) = if let Some(rest) = trimmed.strip_prefix("data:image/png;base64,") {
        ("png", rest)
    } else if let Some(rest) = trimmed.strip_prefix("data:image/jpeg;base64,") {
        ("jpg", rest)
    } else if let Some(rest) = trimmed.strip_prefix("data:image/jpg;base64,") {
        ("jpg", rest)
    } else {
        ("png", trimmed)
    };
    use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
    let bytes = B64
        .decode(b64.as_bytes())
        .map_err(|e| SignatureError::Message(format!("invalid signature image data: {e}")))?;
    if bytes.len() < 32 {
        return Err(SignatureError::Message("signature image too small".into()));
    }
    let dir = signatures_dir()?;
    let id = format!("{}-{}", now_ms(), slug_name(name));
    let file = dir.join(format!("{id}.{ext}"));
    fs::write(&file, &bytes).map_err(|e| map_io("write signature image", e))?;
    let info = SignatureInfo {
        id: id.clone(),
        name: name.to_string(),
        path: file.to_string_lossy().into_owned(),
        created_at: now_ms(),
    };
    let mut list = read_index(&dir)?;
    list.push(info.clone());
    write_index(&dir, &list)?;
    Ok(info)
}

/// Copy an existing image file into the signature library.
pub fn import_image(name: String, source_path: String) -> Result<SignatureInfo, SignatureError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(SignatureError::Message("signature name required".into()));
    }
    let src = PathBuf::from(source_path.trim());
    if !src.is_file() {
        return Err(SignatureError::Message(format!(
            "image not found: {}",
            src.display()
        )));
    }
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    let ext = match ext.as_str() {
        "png" | "jpg" | "jpeg" | "webp" => ext,
        _ => {
            return Err(SignatureError::Message(
                "unsupported image type (use png/jpg/webp)".into(),
            ))
        }
    };
    let dir = signatures_dir()?;
    let id = format!("{}-{}", now_ms(), slug_name(name));
    let dest = dir.join(format!("{id}.{ext}"));
    fs::copy(&src, &dest).map_err(|e| map_io("copy signature image", e))?;
    let info = SignatureInfo {
        id: id.clone(),
        name: name.to_string(),
        path: dest.to_string_lossy().into_owned(),
        created_at: now_ms(),
    };
    let mut list = read_index(&dir)?;
    list.push(info.clone());
    write_index(&dir, &list)?;
    Ok(info)
}

pub fn delete_signature(id: String) -> Result<(), SignatureError> {
    let id = id.trim();
    if id.is_empty() {
        return Err(SignatureError::Message("signature id required".into()));
    }
    let dir = signatures_dir()?;
    let mut list = read_index(&dir)?;
    let Some(pos) = list.iter().position(|s| s.id == id) else {
        return Err(SignatureError::Message("signature not found".into()));
    };
    let removed = list.remove(pos);
    let _ = fs::remove_file(&removed.path);
    write_index(&dir, &list)?;
    Ok(())
}

/// Strip Windows verbatim `\\?\` / `\\?\UNC\` prefixes so path prefix checks work.
fn strip_verbatim_prefix(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p.to_path_buf()
    }
}

fn path_is_within(child: &Path, parent: &Path) -> bool {
    let norm = |p: &Path| {
        let mut s = p.to_string_lossy().replace('/', "\\");
        while s.ends_with('\\') {
            s.pop();
        }
        #[cfg(windows)]
        {
            s.make_ascii_lowercase();
        }
        s
    };
    let child_s = norm(child);
    let parent_s = norm(parent);
    child_s == parent_s || child_s.starts_with(&(parent_s + "\\"))
}

/// Data-URL for a library file (must live under the signatures directory).
pub fn read_data_url(path: String) -> Result<String, SignatureError> {
    let dir_path = signatures_dir()?;
    let dir = strip_verbatim_prefix(
        &dir_path
            .canonicalize()
            .map_err(|e| map_io("canonicalize signatures dir", e))?,
    );
    let requested = PathBuf::from(path.trim());
    let resolved = resolve_signature_file(&dir_path, path.trim()).unwrap_or(requested);
    let canon = strip_verbatim_prefix(
        &resolved
            .canonicalize()
            .map_err(|e| map_io("canonicalize signature file", e))?,
    );
    if !path_is_within(&canon, &dir) {
        return Err(SignatureError::Message(
            "refusing to read file outside signatures directory".into(),
        ));
    }
    let bytes = fs::read(&canon).map_err(|e| map_io("read signature file", e))?;
    use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
    let b64 = B64.encode(bytes);
    let mime = match canon
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase()
        .as_str()
    {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        _ => "image/png",
    };
    Ok(format!("data:{mime};base64,{b64}"))
}
