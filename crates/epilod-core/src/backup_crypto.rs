use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use serde::{Deserialize, Serialize};

use crate::ed25519::{decode_hex_fixed, encode_hex};

pub const ENCRYPTED_BACKUP_FORMAT: &str = "epilod-backup-enc";
pub const ENCRYPTED_BACKUP_SCHEMA: u32 = 2;
const ARGON2_M_COST_KIB: u32 = 19_456; // 19 MiB (OWASP minimum for Argon2id)
const ARGON2_T_COST: u32 = 2;
const ARGON2_P_COST: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncryptedBackupEnvelope {
    pub format: String,
    pub schema: u32,
    pub kdf: String,
    pub kdf_params: KdfParamsDto,
    pub cipher: String,
    pub app_version: String,
    pub created_at: u64,
    pub salt_hex: String,
    pub nonce_hex: String,
    pub ciphertext_hex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KdfParamsDto {
    pub m_kib: u32,
    pub t: u32,
    pub p: u32,
}

fn derive_key(
    passphrase: &str,
    salt: &[u8; 16],
    m_kib: u32,
    t: u32,
    p: u32,
) -> Result<[u8; 32], String> {
    if passphrase.is_empty() {
        return Err("Backup passphrase cannot be empty.".to_string());
    }
    if !(4_096..=262_144).contains(&m_kib) || !(1..=10).contains(&t) || !(1..=8).contains(&p) {
        return Err("Invalid Argon2id KDF parameters.".to_string());
    }
    let params = Params::new(m_kib, t, p, Some(32))
        .map_err(|_| "Failed to initialize Argon2id parameters.".to_string())?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = [0u8; 32];
    argon2
        .hash_password_into(passphrase.as_bytes(), salt, &mut key)
        .map_err(|_| "Argon2id key derivation failed.".to_string())?;
    Ok(key)
}

fn build_aad(format: &str, schema: u32, app_version: &str, created_at: u64) -> Vec<u8> {
    format!("{format}:v{schema}:{app_version}:{created_at}").into_bytes()
}

pub fn encrypt_backup_json(
    plaintext_json: &str,
    passphrase: &str,
    app_version: &str,
    created_at: u64,
) -> Result<String, String> {
    let mut salt = [0u8; 16];
    let mut nonce_bytes = [0u8; 12];
    getrandom::getrandom(&mut salt).map_err(|_| "OS CSPRNG failed for backup salt.".to_string())?;
    getrandom::getrandom(&mut nonce_bytes)
        .map_err(|_| "OS CSPRNG failed for backup nonce.".to_string())?;

    let key_bytes = derive_key(
        passphrase,
        &salt,
        ARGON2_M_COST_KIB,
        ARGON2_T_COST,
        ARGON2_P_COST,
    )?;
    let cipher = ChaCha20Poly1305::new(Key::from_slice(&key_bytes));
    let aad = build_aad(
        ENCRYPTED_BACKUP_FORMAT,
        ENCRYPTED_BACKUP_SCHEMA,
        app_version,
        created_at,
    );
    let ciphertext = cipher
        .encrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload {
                msg: plaintext_json.as_bytes(),
                aad: &aad,
            },
        )
        .map_err(|_| "Backup encryption failed.".to_string())?;

    let env = EncryptedBackupEnvelope {
        format: ENCRYPTED_BACKUP_FORMAT.to_string(),
        schema: ENCRYPTED_BACKUP_SCHEMA,
        kdf: "argon2id".to_string(),
        kdf_params: KdfParamsDto {
            m_kib: ARGON2_M_COST_KIB,
            t: ARGON2_T_COST,
            p: ARGON2_P_COST,
        },
        cipher: "chacha20poly1305".to_string(),
        app_version: app_version.to_string(),
        created_at,
        salt_hex: encode_hex(&salt),
        nonce_hex: encode_hex(&nonce_bytes),
        ciphertext_hex: encode_hex(&ciphertext),
    };
    serde_json::to_string(&env).map_err(|_| "Failed to serialize encrypted backup.".to_string())
}

pub fn decrypt_backup_json(raw_json: &str, passphrase: &str) -> Result<String, String> {
    let env: EncryptedBackupEnvelope =
        serde_json::from_str(raw_json).map_err(|_| "Invalid encrypted backup JSON.".to_string())?;
    if env.format != ENCRYPTED_BACKUP_FORMAT || env.schema != ENCRYPTED_BACKUP_SCHEMA {
        return Err("Unsupported encrypted backup format or schema.".to_string());
    }
    if env.kdf != "argon2id" || env.cipher != "chacha20poly1305" {
        return Err("Unsupported backup KDF or cipher.".to_string());
    }
    let salt: [u8; 16] = decode_hex_fixed(&env.salt_hex).map_err(|e| e.to_string())?;
    let nonce_bytes: [u8; 12] = decode_hex_fixed(&env.nonce_hex).map_err(|e| e.to_string())?;
    let ct_clean = env.ciphertext_hex.trim();
    if !ct_clean.len().is_multiple_of(2) || ct_clean.len() < 32 {
        return Err("Invalid encrypted backup ciphertext.".to_string());
    }
    let mut ciphertext = Vec::with_capacity(ct_clean.len() / 2);
    for i in (0..ct_clean.len()).step_by(2) {
        let b = u8::from_str_radix(&ct_clean[i..i + 2], 16)
            .map_err(|_| "Invalid ciphertext hex.".to_string())?;
        ciphertext.push(b);
    }

    let key_bytes = derive_key(
        passphrase,
        &salt,
        env.kdf_params.m_kib,
        env.kdf_params.t,
        env.kdf_params.p,
    )?;
    let cipher = ChaCha20Poly1305::new(Key::from_slice(&key_bytes));
    let aad = build_aad(&env.format, env.schema, &env.app_version, env.created_at);
    let plaintext = cipher
        .decrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload {
                msg: &ciphertext,
                aad: &aad,
            },
        )
        .map_err(|_| "Wrong passphrase or corrupted/tampered backup.".to_string())?;

    String::from_utf8(plaintext).map_err(|_| "Decrypted backup was not valid UTF-8.".to_string())
}

/// Exact match for JS `computeBackupChecksum`: FNV-1a 32-bit over UTF-16 code units.
pub fn fnv1a_utf16_hex(raw: &str) -> String {
    let mut hash: u32 = 0x811c_9dc5;
    for unit in raw.encode_utf16() {
        hash ^= unit as u32;
        hash = hash.wrapping_mul(0x0100_0193);
    }
    format!("{:08x}", hash)
}

fn compact_json_preserve_order(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_string = false;
    let mut escaped = false;
    for ch in raw.chars() {
        if in_string {
            out.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
        } else if ch == '"' {
            in_string = true;
            out.push(ch);
        } else if !ch.is_ascii_whitespace() {
            out.push(ch);
        }
    }
    out
}

fn scan_json_string_end(bytes: &[u8], start_quote: usize) -> Option<usize> {
    let mut i = start_quote + 1;
    let mut escaped = false;
    while i < bytes.len() {
        let b = bytes[i];
        if escaped {
            escaped = false;
        } else if b == b'\\' {
            escaped = true;
        } else if b == b'"' {
            return Some(i + 1);
        }
        i += 1;
    }
    None
}

fn scan_json_value_end(bytes: &[u8], start: usize) -> Option<usize> {
    let mut i = start;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if i >= bytes.len() {
        return None;
    }
    match bytes[i] {
        b'"' => scan_json_string_end(bytes, i),
        b'{' | b'[' => {
            let mut depth = 0usize;
            let mut in_string = false;
            let mut escaped = false;
            while i < bytes.len() {
                let b = bytes[i];
                if in_string {
                    if escaped {
                        escaped = false;
                    } else if b == b'\\' {
                        escaped = true;
                    } else if b == b'"' {
                        in_string = false;
                    }
                } else {
                    match b {
                        b'"' => in_string = true,
                        b'{' | b'[' => depth += 1,
                        b'}' | b']' => {
                            depth = depth.checked_sub(1)?;
                            if depth == 0 {
                                return Some(i + 1);
                            }
                        }
                        _ => {}
                    }
                }
                i += 1;
            }
            None
        }
        _ => {
            while i < bytes.len()
                && !bytes[i].is_ascii_whitespace()
                && bytes[i] != b','
                && bytes[i] != b'}'
                && bytes[i] != b']'
            {
                i += 1;
            }
            Some(i)
        }
    }
}

/// Finds `(entry_start, val_start, val_end, entry_end)` byte offsets for a top-level JSON object key.
fn find_top_level_field_bounds(
    json: &str,
    target_key: &str,
) -> Option<(usize, usize, usize, usize)> {
    let bytes = json.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if i >= bytes.len() || bytes[i] != b'{' {
        return None;
    }
    i += 1;
    loop {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b',') {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] == b'}' {
            return None;
        }
        if bytes[i] != b'"' {
            return None;
        }
        let key_start = i;
        let key_end = scan_json_string_end(bytes, key_start)?;
        let key_str: String = serde_json::from_str(&json[key_start..key_end]).ok()?;
        i = key_end;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b':' {
            return None;
        }
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let val_start = i;
        let val_end = scan_json_value_end(bytes, val_start)?;
        if key_str == target_key {
            return Some((key_start, val_start, val_end, val_end));
        }
        i = val_end;
    }
}

pub fn extract_top_level_json_field_raw<'a>(json: &'a str, target_key: &str) -> Option<&'a str> {
    let (_, val_start, val_end, _) = find_top_level_field_bounds(json, target_key)?;
    Some(&json[val_start..val_end])
}

pub fn insert_top_level_json_field_raw(
    json: &str,
    key: &str,
    raw_value: &str,
) -> Result<String, String> {
    let trimmed = json.trim();
    if !trimmed.starts_with('{') || !trimmed.ends_with('}') {
        return Err("Expected JSON object.".to_string());
    }
    let key_json =
        serde_json::to_string(key).map_err(|_| "Failed to encode JSON key.".to_string())?;
    let inner = trimmed[1..trimmed.len() - 1].trim_end();
    if inner.is_empty() {
        Ok(format!("{{{key_json}:{raw_value}}}"))
    } else {
        Ok(format!("{{{inner},{key_json}:{raw_value}}}"))
    }
}

pub fn remove_top_level_json_field(json: &str, target_key: &str) -> Result<String, String> {
    let Some((key_start, _, _, val_end)) = find_top_level_field_bounds(json, target_key) else {
        return Ok(json.to_string());
    };
    let bytes = json.as_bytes();
    // Check if there is a trailing comma after val_end
    let mut after = val_end;
    while after < bytes.len() && bytes[after].is_ascii_whitespace() {
        after += 1;
    }
    if after < bytes.len() && bytes[after] == b',' {
        let mut out = String::with_capacity(json.len());
        out.push_str(&json[..key_start]);
        out.push_str(&json[after + 1..]);
        return Ok(out);
    }
    // Otherwise check for a leading comma before key_start
    let mut before = key_start;
    while before > 0 && bytes[before - 1].is_ascii_whitespace() {
        before -= 1;
    }
    if before > 0 && bytes[before - 1] == b',' {
        let mut out = String::with_capacity(json.len());
        out.push_str(&json[..before - 1]);
        out.push_str(&json[val_end..]);
        return Ok(out);
    }
    let mut out = String::with_capacity(json.len());
    out.push_str(&json[..key_start]);
    out.push_str(&json[val_end..]);
    Ok(out)
}

pub fn validate_backup_checksum(
    plain_envelope_json: &str,
    expected_checksum: &str,
) -> Result<(), String> {
    let data_raw = extract_top_level_json_field_raw(plain_envelope_json, "data")
        .ok_or_else(|| "Backup is missing data payload.".to_string())?;
    let compact_data = compact_json_preserve_order(data_raw);
    let computed = fnv1a_utf16_hex(&compact_data);
    if computed != expected_checksum {
        return Err("Backup checksum mismatch — the file may be corrupted or edited.".to_string());
    }
    Ok(())
}

pub fn validate_decrypted_backup_envelope(
    plain_envelope_json: &str,
) -> Result<serde_json::Value, String> {
    let val: serde_json::Value = serde_json::from_str(plain_envelope_json)
        .map_err(|_| "Invalid decrypted backup JSON.".to_string())?;
    let obj = val
        .as_object()
        .ok_or_else(|| "Invalid backup structure.".to_string())?;
    if obj.get("format").and_then(|v| v.as_str()) != Some("epilod-backup") {
        return Err("This is not a valid Epilod Party backup file.".to_string());
    }
    let schema = obj
        .get("schema")
        .and_then(|v| v.as_u64())
        .ok_or_else(|| "This is not a valid Epilod Party backup file.".to_string())?;
    if schema != 1 {
        return Err(format!(
            "Backup schema v{schema} is unsupported by this version of Epilod Party."
        ));
    }
    let checksum = obj
        .get("checksum")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Backup checksum is missing or invalid.".to_string())?;
    let data = obj
        .get("data")
        .and_then(|v| v.as_object())
        .ok_or_else(|| "Backup is missing data object.".to_string())?;

    if let Some(settings) = data.get("settings") {
        if !settings.is_object() {
            return Err("Backup settings section is invalid.".to_string());
        }
    }
    if let Some(rooms) = data.get("rooms") {
        if !rooms.is_array() {
            return Err("Backup rooms section is invalid.".to_string());
        }
    }
    if let Some(progress) = data.get("progress") {
        if !progress.is_object() {
            return Err("Backup progress section is invalid.".to_string());
        }
    }
    if let Some(prefs) = data.get("prefs") {
        if !prefs.is_object() {
            return Err("Backup prefs section is invalid.".to_string());
        }
    }

    validate_backup_checksum(plain_envelope_json, checksum)?;
    Ok(val)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypted_backup_roundtrip_and_tamper_rejection() {
        let payload = r#"{"format":"epilod-backup","schema":1,"data":{"settings":{}}}"#;
        let enc = encrypt_backup_json(payload, "correct-horse-battery", "0.3.2", 1700000000000)
            .expect("encrypt");
        let dec = decrypt_backup_json(&enc, "correct-horse-battery").expect("decrypt");
        assert_eq!(dec, payload);

        // Wrong passphrase rejected
        assert!(decrypt_backup_json(&enc, "wrong-passphrase").is_err());

        // Tampered metadata (AAD) rejected
        let mut parsed: EncryptedBackupEnvelope = serde_json::from_str(&enc).unwrap();
        parsed.created_at += 1;
        let tampered_aad = serde_json::to_string(&parsed).unwrap();
        assert!(decrypt_backup_json(&tampered_aad, "correct-horse-battery").is_err());

        // Tampered ciphertext rejected
        let mut parsed_ct: EncryptedBackupEnvelope = serde_json::from_str(&enc).unwrap();
        let mut chars: Vec<char> = parsed_ct.ciphertext_hex.chars().collect();
        chars[0] = if chars[0] == 'a' { 'b' } else { 'a' };
        parsed_ct.ciphertext_hex = chars.into_iter().collect();
        let tampered_ct = serde_json::to_string(&parsed_ct).unwrap();
        assert!(decrypt_backup_json(&tampered_ct, "correct-horse-battery").is_err());

        // Valid encrypted envelope with invalid inner JSON decrypts but fails JSON parse before any commit
        let bad_inner_enc = encrypt_backup_json(
            "{not-valid-json",
            "correct-horse-battery",
            "0.3.2",
            1700000000001,
        )
        .expect("encrypt bad inner");
        let dec_bad =
            decrypt_backup_json(&bad_inner_enc, "correct-horse-battery").expect("decrypt");
        assert!(validate_decrypted_backup_envelope(&dec_bad).is_err());

        // Valid encrypted envelope with valid structure & non-alphabetical keys + UTF-16 chars + valid FNV-1a checksum
        let data_raw = r#"{"settings":{"ep.username":"أحمد🎬"},"progress":{"series":{},"resume":{}},"rooms":[]}"#;
        let checksum = fnv1a_utf16_hex(data_raw);
        let valid_plain = format!(
            r#"{{"format":"epilod-backup","schema":1,"appVersion":"0.3.2","createdAt":1700000000002,"checksum":"{checksum}","data":{data_raw}}}"#
        );
        let with_vault = insert_top_level_json_field_raw(
            &valid_plain,
            "vaultIdentity",
            r#"{"watcherId":"w_111111111111111111111111"}"#,
        )
        .expect("insert vaultIdentity");
        let valid_enc =
            encrypt_backup_json(&with_vault, "correct-horse-battery", "0.3.2", 1700000000002)
                .expect("encrypt valid");
        let dec_valid =
            decrypt_backup_json(&valid_enc, "correct-horse-battery").expect("decrypt valid");
        assert!(validate_decrypted_backup_envelope(&dec_valid).is_ok());
        let stripped =
            remove_top_level_json_field(&dec_valid, "vaultIdentity").expect("strip vault");
        assert_eq!(stripped, valid_plain);

        // Valid AEAD envelope with incorrect FNV-1a checksum MUST be rejected before any commit
        let bad_chk_plain = format!(
            r#"{{"format":"epilod-backup","schema":1,"appVersion":"0.3.2","createdAt":1700000000003,"checksum":"00000000","data":{data_raw}}}"#
        );
        let bad_chk_enc = encrypt_backup_json(
            &bad_chk_plain,
            "correct-horse-battery",
            "0.3.2",
            1700000000003,
        )
        .expect("encrypt bad chk");
        let dec_bad_chk =
            decrypt_backup_json(&bad_chk_enc, "correct-horse-battery").expect("decrypt bad chk");
        let err = validate_decrypted_backup_envelope(&dec_bad_chk).unwrap_err();
        assert!(err.contains("checksum"), "unexpected error: {err}");
    }
}
