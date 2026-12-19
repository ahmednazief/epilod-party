use epilod_core::ed25519::{decode_hex_fixed, ed25519_sign, encode_hex};
use epilod_core::updater::{
    manifest_signing_message, patch_signing_message, PatchPackageManifest, ReleaseManifest,
};
use epilod_installer_core::archive::{
    attach_payload_sfx, hash_file, pack_directory_filtered,
};
use epilod_installer_core::plan::{ComponentId, APP_VERSION};
use std::env;
use std::fs;
use std::path::PathBuf;
use std::process;
use std::time::{SystemTime, UNIX_EPOCH};

fn format_utc_date_approx() -> String {
    // Simple ISO date format based on Unix seconds without needing extra chrono dependency
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("unix:{secs}")
}

fn load_signing_seed(raw_or_path: &str) -> Result<[u8; 32], String> {
    let candidate = raw_or_path.trim();
    if let Ok(seed) = decode_hex_fixed::<32>(candidate) {
        return Ok(seed);
    }
    let path = PathBuf::from(candidate);
    if path.is_file() {
        let contents =
            fs::read_to_string(&path).map_err(|e| format!("Failed reading key file: {e}"))?;
        return decode_hex_fixed::<32>(contents.trim()).map_err(|e| {
            format!(
                "Invalid 64-hex-char Ed25519 seed in {}: {e}",
                path.display()
            )
        });
    }
    Err(
        "Signing key must be a 64-hex-char Ed25519 private seed or a path to a file containing one"
            .into(),
    )
}

fn main() {
    let args: Vec<String> = env::args().collect();

    if args.len() == 5 && args[1] == "--attach-sfx" {
        let base_exe = PathBuf::from(&args[2]);
        let archive = PathBuf::from(&args[3]);
        let out_exe = PathBuf::from(&args[4]);

        match attach_payload_sfx(&base_exe, &archive, &out_exe) {
            Ok(bytes) => {
                println!(
                    "Embedded payload overlay ({} bytes total) into standalone setup {}",
                    bytes,
                    out_exe.display()
                );
                return;
            }
            Err(err) => {
                eprintln!("Failed to attach SFX payload overlay: {err}");
                process::exit(1);
            }
        }
    }

    if args.len() >= 6 && args[1] == "--write-update-manifest" {
        let setup_exe = PathBuf::from(&args[2]);
        let version = args[3].trim().trim_start_matches(['v', 'V']).to_string();
        let download_url = args[4].clone();
        let out_json = PathBuf::from(&args[5]);

        let mut notes: Option<String> = None;
        let mut sign_key_arg: Option<String> = None;
        let mut patch_exe_arg: Option<PathBuf> = None;
        let mut patch_url_arg: Option<String> = None;
        let mut patch_min_ver_arg: Option<String> = None;
        let mut mandatory = false;
        let mut min_required_version: Option<String> = None;
        let mut mandatory_reason: Option<String> = None;
        let mut idx = 6;
        while idx < args.len() {
            if args[idx] == "--sign-key" {
                let Some(val) = args.get(idx + 1) else {
                    eprintln!("--sign-key requires a 64-hex-char seed or key file path");
                    process::exit(2);
                };
                sign_key_arg = Some(val.clone());
                idx += 2;
            } else if args[idx] == "--patch-exe" {
                let Some(val) = args.get(idx + 1) else {
                    eprintln!("--patch-exe requires a path to the CoreUpdate executable");
                    process::exit(2);
                };
                patch_exe_arg = Some(PathBuf::from(val));
                idx += 2;
            } else if args[idx] == "--patch-url" {
                let Some(val) = args.get(idx + 1) else {
                    eprintln!("--patch-url requires a download URL");
                    process::exit(2);
                };
                patch_url_arg = Some(val.clone());
                idx += 2;
            } else if args[idx] == "--patch-min-version" {
                let Some(val) = args.get(idx + 1) else {
                    eprintln!("--patch-min-version requires a semver string");
                    process::exit(2);
                };
                patch_min_ver_arg = Some(val.trim().trim_start_matches(['v', 'V']).to_string());
                idx += 2;
            } else if args[idx] == "--mandatory" {
                mandatory = true;
                idx += 1;
            } else if args[idx] == "--min-required-version" {
                let Some(val) = args.get(idx + 1) else {
                    eprintln!("--min-required-version requires a semver string");
                    process::exit(2);
                };
                let norm = val.trim().trim_start_matches(['v', 'V']).to_string();
                if !norm.is_empty() {
                    min_required_version = Some(norm);
                }
                idx += 2;
            } else if args[idx] == "--mandatory-reason" {
                let Some(val) = args.get(idx + 1) else {
                    eprintln!("--mandatory-reason requires a text string");
                    process::exit(2);
                };
                let trimmed = val.trim().to_string();
                if !trimmed.is_empty() {
                    mandatory_reason = Some(trimmed);
                }
                idx += 2;
            } else if args[idx] == "--notes-file" {
                let Some(path) = args.get(idx + 1) else {
                    eprintln!("--notes-file requires a path to a UTF-8 release notes file");
                    process::exit(2);
                };
                match fs::read_to_string(path) {
                    Ok(content) => {
                        let normalized = content.replace("\r\n", "\n").trim().to_string();
                        if !normalized.is_empty() {
                            notes = Some(normalized);
                        }
                    }
                    Err(err) => {
                        eprintln!("Failed to read notes file '{path}': {err}");
                        process::exit(1);
                    }
                }
                idx += 2;
            } else if notes.is_none() {
                notes = Some(args[idx].replace("\r\n", "\n").trim().to_string());
                idx += 1;
            } else {
                eprintln!("Unexpected extra argument: {}", args[idx]);
                process::exit(2);
            }
        }
        let notes = notes.unwrap_or_else(|| format!("Epilod Party v{version} Windows release"));

        let signing_input = sign_key_arg.or_else(|| {
            env::var("EPILOD_SIGNING_PRIVATE_KEY")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        });

        match hash_file(&setup_exe) {
            Ok((size_bytes, sha256)) => {
                let file_name = setup_exe
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("Epilod Party Setup.exe")
                    .to_string();
                let patch = match (patch_exe_arg, patch_url_arg) {
                    (Some(patch_exe), Some(patch_url)) => match hash_file(&patch_exe) {
                        Ok((patch_size_bytes, patch_sha256)) => {
                            let patch_file_name = patch_exe
                                .file_name()
                                .and_then(|s| s.to_str())
                                .unwrap_or("Epilod.Party.CoreUpdate.exe")
                                .to_string();
                            Some(PatchPackageManifest {
                                download_url: patch_url,
                                sha256: patch_sha256,
                                size_bytes: patch_size_bytes,
                                min_supported_version: patch_min_ver_arg
                                    .unwrap_or_else(|| version.clone()),
                                file_name: Some(patch_file_name),
                                signature: None,
                            })
                        }
                        Err(err) => {
                            eprintln!(
                                "Failed hashing patch exe {}: {err}",
                                patch_exe.display()
                            );
                            process::exit(1);
                        }
                    },
                    (None, None) => None,
                    _ => {
                        eprintln!("--patch-exe and --patch-url must be provided together");
                        process::exit(2);
                    }
                };
                let mut manifest = ReleaseManifest {
                    version,
                    released_at: format_utc_date_approx(),
                    notes,
                    download_url,
                    sha256,
                    size_bytes,
                    min_supported_version: Some("0.1.0".to_string()),
                    file_name: Some(file_name),
                    signature: None,
                    patch,
                    mandatory,
                    min_required_version,
                    mandatory_reason,
                };
                if let Some(key_spec) = signing_input {
                    match load_signing_seed(&key_spec) {
                        Ok(seed) => {
                            let msg = manifest_signing_message(&manifest);
                            let (pubkey, sig) = ed25519_sign(&seed, &msg);
                            manifest.signature = Some(encode_hex(&sig));
                            if let Some(ref mut patch_pkg) = manifest.patch {
                                let p_msg = patch_signing_message(&manifest.version, patch_pkg);
                                let (_, p_sig) = ed25519_sign(&seed, &p_msg);
                                patch_pkg.signature = Some(encode_hex(&p_sig));
                            }
                            println!(
                                "Signed update manifest with Ed25519 public key: {}",
                                encode_hex(&pubkey)
                            );
                        }
                        Err(err) => {
                            eprintln!("Failed loading signing key: {err}");
                            process::exit(1);
                        }
                    }
                }
                match serde_json::to_vec_pretty(&manifest) {
                    Ok(bytes) => {
                        if let Err(err) = fs::write(&out_json, bytes) {
                            eprintln!(
                                "Failed writing update manifest {}: {err}",
                                out_json.display()
                            );
                            process::exit(1);
                        }
                        println!(
                            "Generated update manifest {} (sha256: {}, {} bytes{})",
                            out_json.display(),
                            manifest.sha256,
                            manifest.size_bytes,
                            if manifest.signature.is_some() {
                                ", signed"
                            } else {
                                ""
                            }
                        );
                        return;
                    }
                    Err(err) => {
                        eprintln!("Failed serializing update manifest: {err}");
                        process::exit(1);
                    }
                }
            }
            Err(err) => {
                eprintln!("Failed hashing setup exe {}: {err}", setup_exe.display());
                process::exit(1);
            }
        }
    }

    // Standard pack usage:
    //   epilod-pack <source-staging-dir> <output-epkg-path> [--version <ver>] [--components <core,mpv,fonts,syncplay>]
    if args.len() < 3 {
        eprintln!(
            "Usage:\n  epilod-pack <source-staging-dir> <output-epkg-path> [--version <ver>] [--components <list>]\n  epilod-pack --attach-sfx <base-exe> <archive.epkg> <out-setup-exe>\n  epilod-pack --write-update-manifest <setup-exe> <version> <download-url> <out-json> [notes | --notes-file <path>] [--sign-key <hex-or-file>] [--patch-exe <path> --patch-url <url> [--patch-min-version <ver>]] [--mandatory] [--min-required-version <ver>] [--mandatory-reason <text>]"
        );
        process::exit(2);
    }

    let source_dir = PathBuf::from(&args[1]);
    let out_archive = PathBuf::from(&args[2]);
    let mut version = APP_VERSION.to_string();
    let mut components_filter: Option<Vec<ComponentId>> = None;
    let mut idx = 3;
    while idx < args.len() {
        if args[idx] == "--version" {
            let Some(val) = args.get(idx + 1) else {
                eprintln!("--version requires a version string");
                process::exit(2);
            };
            version = val.trim().trim_start_matches(['v', 'V']).to_string();
            idx += 2;
        } else if args[idx] == "--components" {
            let Some(val) = args.get(idx + 1) else {
                eprintln!("--components requires a comma-separated list (core,mpv,fonts,syncplay)");
                process::exit(2);
            };
            let mut parsed = Vec::new();
            for token in val.split(',').map(|s| s.trim().to_ascii_lowercase()) {
                match token.as_str() {
                    "core" => parsed.push(ComponentId::Core),
                    "mpv" => parsed.push(ComponentId::Mpv),
                    "fonts" => parsed.push(ComponentId::Fonts),
                    "weights" => parsed.push(ComponentId::Weights),
                    "syncplay" => parsed.push(ComponentId::Syncplay),
                    other => {
                        eprintln!("Unknown component '{other}' in --components");
                        process::exit(2);
                    }
                }
            }
            if parsed.is_empty() {
                eprintln!("--components list cannot be empty");
                process::exit(2);
            }
            components_filter = Some(parsed);
            idx += 2;
        } else {
            eprintln!("Unexpected extra argument: {}", args[idx]);
            process::exit(2);
        }
    }

    match pack_directory_filtered(
        &source_dir,
        &out_archive,
        &version,
        components_filter.as_deref(),
    ) {
        Ok(manifest) => {
            println!(
                "Packed {} verified files ({} bytes, v{}) into {}",
                manifest.entries.len(),
                manifest.total_bytes,
                manifest.version,
                out_archive.display()
            );
        }
        Err(err) => {
            eprintln!("Failed to pack installer payload: {err}");
            process::exit(1);
        }
    }
}
