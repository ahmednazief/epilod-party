use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::Notify;

const DEFAULT_DIAG_ENDPOINT: &str = "https://epilod-sync.ahmednazief.workers.dev/diag/report";
const MAX_BREADCRUMBS: usize = 40;
const MAX_MEM_QUEUE: usize = 64;
const MAX_DISK_QUEUE: usize = 32;
const MAX_BATCH_REPORTS: usize = 10;
const MAX_BATCH_BYTES: usize = 64 * 1024;
const DEDUP_WINDOW: Duration = Duration::from_secs(30);

static GLOBAL_REPORTER: OnceLock<Arc<ErrorReporter>> = OnceLock::new();
static CRASH_HOOK_ACTIVE: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ErrorBreadcrumb {
    pub ts_ms: u64,
    pub event: String,
    pub detail: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorReport {
    pub error_id: String,
    pub incident_id: String,
    pub timestamp_ms: u64,
    pub app_version: String,
    pub build_id: String,
    pub severity: String,
    pub subsystem: String,
    pub operation: String,
    pub error_code: String,
    pub message: String,
    pub stack_trace: String,
    pub source_location: String,
    pub watcher_id: String,
    pub session_id: String,
    pub peer_ref: String,
    pub transport_type: String,
    pub prev_transport_state: String,
    pub curr_transport_state: String,
    pub device_or_net_meta: HashMap<String, String>,
    pub recovery_outcome: String,
    pub breadcrumbs: Vec<ErrorBreadcrumb>,
    #[serde(default)]
    pub crash_report: bool,
}

#[derive(Clone, Debug, Default)]
pub struct ErrorReportInput {
    pub severity: &'static str,
    pub subsystem: &'static str,
    pub operation: String,
    pub error_code: String,
    pub message: String,
    pub stack_trace: Option<String>,
    pub source_location: Option<String>,
    pub peer_ref: Option<String>,
    pub transport_type: Option<String>,
    pub prev_transport_state: Option<String>,
    pub curr_transport_state: Option<String>,
    pub device_or_net_meta: HashMap<String, String>,
    pub recovery_outcome: Option<String>,
    pub crash_report: bool,
}

#[derive(Clone, Debug, Default)]
struct SessionContext {
    session_id: String,
    watcher_id: String,
    diag_token: String,
    token_exp_ms: u64,
}

struct ReporterInner {
    breadcrumbs: VecDeque<ErrorBreadcrumb>,
    queue: VecDeque<ErrorReport>,
    dedup_seen: HashMap<String, Instant>,
    session: SessionContext,
    token_requested: bool,
    endpoint: String,
    data_dir: Option<PathBuf>,
    consecutive_failures: u32,
    next_retry_at: Option<Instant>,
}

pub struct ErrorReporter {
    inner: Mutex<ReporterInner>,
    notify: Notify,
    token_req_notify: Notify,
    uploader_started: AtomicBool,
}

pub fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn random_id(prefix: &str) -> String {
    let mut bytes = [0u8; 8];
    if getrandom_bytes(&mut bytes).is_err() {
        let t = now_epoch_ms().to_le_bytes();
        bytes.copy_from_slice(&t);
    }
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    format!("{prefix}_{hex}")
}

fn getrandom_bytes(out: &mut [u8]) -> Result<(), ()> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Security::Cryptography::{
            BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        };
        let status = unsafe {
            BCryptGenRandom(
                std::ptr::null_mut(),
                out.as_mut_ptr(),
                out.len() as u32,
                BCRYPT_USE_SYSTEM_PREFERRED_RNG,
            )
        };
        if status == 0 {
            return Ok(());
        }
    }
    Err(())
}

/// Sanitizes error messages and stack traces against accidental secret, token, email,
/// or local OS username exposure.
pub fn sanitize_text(input: &str, max_len: usize) -> String {
    let mut out = String::with_capacity(input.len().min(max_len));
    for ch in input.chars() {
        if ch == '\n' || ch == '\r' || ch == '\t' || !ch.is_control() {
            out.push(ch);
        } else {
            out.push(' ');
        }
    }

    // Redact Windows user paths: C:\Users\<name>\... -> C:\Users\[REDACTED]\...
    let mut redacted = redact_user_paths(&out, "\\Users\\");
    redacted = redact_user_paths(&redacted, "/Users/");
    redacted = redact_user_paths(&redacted, "/home/");
    redacted = redact_url_query_secrets(&redacted);
    redacted = redact_key_value_secrets(&redacted);
    redacted = redact_bearer_tokens(&redacted);
    redacted = redact_loopback_stream_tokens(&redacted);
    redacted = redact_emails(&redacted);

    if redacted.len() > max_len {
        let mut end = max_len;
        while !redacted.is_char_boundary(end) && end > 0 {
            end -= 1;
        }
        redacted.truncate(end);
        redacted.push_str("...");
    }
    redacted
}

fn redact_user_paths(input: &str, marker: &str) -> String {
    let mut result = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(idx) = rest.find(marker) {
        let prefix_end = idx + marker.len();
        result.push_str(&rest[..prefix_end]);
        let after = &rest[prefix_end..];
        let seg_end = after
            .find(['\\', '/', '\r', '\n', ' ', '"', '\''])
            .unwrap_or(after.len());
        if seg_end > 0 {
            result.push_str("[REDACTED]");
        }
        rest = &after[seg_end..];
    }
    result.push_str(rest);
    result
}

fn redact_bearer_tokens(input: &str) -> String {
    let mut result = String::with_capacity(input.len());
    let mut i = 0;
    let bytes = input.as_bytes();
    while i < bytes.len() {
        let rem = &input[i..];
        let lower6 = rem.get(..6).map(|s| s.to_ascii_lowercase());
        let prefix_len = if lower6.as_deref() == Some("bearer")
            && rem
                .as_bytes()
                .get(6)
                .is_some_and(|b| b.is_ascii_whitespace())
        {
            Some(6usize)
        } else if rem.get(..5).map(|s| s.to_ascii_lowercase()).as_deref() == Some("basic")
            && rem
                .as_bytes()
                .get(5)
                .is_some_and(|b| b.is_ascii_whitespace())
        {
            Some(5usize)
        } else {
            None
        };
        if let Some(tag_len) = prefix_len {
            result.push_str(&rem[..tag_len]);
            result.push(' ');
            let mut j = tag_len;
            while j < rem.len() && rem.as_bytes()[j].is_ascii_whitespace() {
                j += 1;
            }
            let tok_start = j;
            while j < rem.len()
                && !matches!(
                    rem.as_bytes()[j],
                    b' ' | b'\t' | b'\r' | b'\n' | b'"' | b'\'' | b',' | b';' | b'}'
                )
            {
                j += 1;
            }
            if j > tok_start {
                result.push_str("[REDACTED]");
            }
            i += j;
            continue;
        }
        let ch = rem.chars().next().unwrap();
        result.push(ch);
        i += ch.len_utf8();
    }
    result
}

fn redact_loopback_stream_tokens(input: &str) -> String {
    // Redact `X-Epilod-Token: <secret>` headers regardless of casing.
    let mut out = String::with_capacity(input.len());
    let mut pos = 0usize;
    let lower = input.to_ascii_lowercase();
    let needle = "x-epilod-token:";
    while let Some(rel) = lower[pos..].find(needle) {
        let start = pos + rel;
        let val_start = start + needle.len();
        out.push_str(&input[pos..val_start]);
        let mut cursor = val_start;
        while cursor < input.len() && matches!(input.as_bytes()[cursor], b' ' | b'\t') {
            out.push(input.as_bytes()[cursor] as char);
            cursor += 1;
        }
        let mut end = cursor;
        while end < input.len()
            && !matches!(
                input.as_bytes()[end],
                b' ' | b'\t' | b'\r' | b'\n' | b'"' | b'\'' | b',' | b']' | b'}'
            )
        {
            end += 1;
        }
        if end > cursor {
            out.push_str("[REDACTED]");
        }
        pos = end;
    }
    out.push_str(&input[pos..]);

    // Redact secret path segments on `http://127.0.0.1:<port>/<long-hex>/...`
    let mut final_out = String::with_capacity(out.len());
    let mut p = 0usize;
    while let Some(rel) = out[p..].find("127.0.0.1:") {
        let start = p + rel;
        final_out.push_str(&out[p..start]);
        let after_host = start + "127.0.0.1:".len();
        let mut port_end = after_host;
        while port_end < out.len() && out.as_bytes()[port_end].is_ascii_digit() {
            port_end += 1;
        }
        final_out.push_str(&out[start..port_end]);
        if port_end < out.len() && out.as_bytes()[port_end] == b'/' {
            let seg_start = port_end + 1;
            let mut seg_end = seg_start;
            while seg_end < out.len()
                && !matches!(
                    out.as_bytes()[seg_end],
                    b'/' | b'?' | b'#' | b' ' | b'\t' | b'\r' | b'\n' | b'"' | b'\''
                )
            {
                seg_end += 1;
            }
            let seg = &out[seg_start..seg_end];
            if seg.len() >= 16 && seg.bytes().all(|b| b.is_ascii_hexdigit()) {
                final_out.push('/');
                final_out.push_str("[REDACTED]");
                p = seg_end;
                continue;
            }
        }
        p = port_end;
    }
    final_out.push_str(&out[p..]);
    final_out
}

fn redact_url_query_secrets(input: &str) -> String {
    const QUERY_KEYS: &[&str] = &[
        "token=",
        "code=",
        "key=",
        "secret=",
        "password=",
        "credential=",
        "api_key=",
        "apikey=",
        "client_secret=",
        "access_token=",
        "refresh_token=",
    ];
    let mut out = String::with_capacity(input.len());
    let mut pos = 0;
    while pos < input.len() {
        let rem = &input[pos..];
        let b0 = rem.as_bytes()[0];
        if b0 == b'?' || b0 == b'&' {
            let after = &rem[1..];
            let lower: String = after
                .chars()
                .take(24)
                .collect::<String>()
                .to_ascii_lowercase();
            if let Some(&qk) = QUERY_KEYS.iter().find(|&&k| lower.starts_with(k)) {
                out.push(b0 as char);
                out.push_str(&after[..qk.len()]);
                let val_rest = &after[qk.len()..];
                let mut j = 0usize;
                while j < val_rest.len()
                    && !matches!(
                        val_rest.as_bytes()[j],
                        b'&' | b' ' | b'\t' | b'\r' | b'\n' | b'"' | b'\'' | b'#' | b')'
                    )
                {
                    j += 1;
                }
                if j > 0 {
                    out.push_str("[REDACTED]");
                }
                pos += 1 + qk.len() + j;
                continue;
            }
        }
        let ch = rem.chars().next().unwrap();
        out.push(ch);
        pos += ch.len_utf8();
    }
    out
}

fn is_secret_key_name(key: &str) -> bool {
    const SUFFIXES: &[&str] = &[
        "token",
        "secret",
        "password",
        "credential",
        "api_key",
        "apikey",
        "key_id",
        "private_key",
        "session_key",
        "room_psk",
        "peek_proof",
        "authorization",
    ];
    let lower = key.to_ascii_lowercase();
    SUFFIXES.iter().any(|s| lower == *s || lower.ends_with(s))
}

fn redact_key_value_secrets(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut pos = 0;
    let bytes = input.as_bytes();
    while pos < bytes.len() {
        let b = bytes[pos];
        if b.is_ascii_alphanumeric() || b == b'_' || b == b'-' {
            let key_start = pos;
            let mut key_end = pos;
            while key_end < bytes.len()
                && (bytes[key_end].is_ascii_alphanumeric()
                    || bytes[key_end] == b'_'
                    || bytes[key_end] == b'-')
            {
                key_end += 1;
            }
            let key_str = &input[key_start..key_end];
            if is_secret_key_name(key_str) {
                let mut after_key = key_end;
                // Optional escaped or unescaped closing quote on JSON keys (e.g. "token": or \"token\":)
                if bytes.get(after_key) == Some(&b'\\')
                    && matches!(bytes.get(after_key + 1), Some(&b'"' | &b'\''))
                {
                    after_key += 2;
                } else if matches!(bytes.get(after_key), Some(&b'"' | &b'\'')) {
                    after_key += 1;
                }
                while after_key < bytes.len() && bytes[after_key] == b' ' {
                    after_key += 1;
                }
                if matches!(bytes.get(after_key), Some(&b'=' | &b':')) {
                    let sep_end = after_key + 1;
                    out.push_str(&input[key_start..sep_end]);
                    let mut val_start = sep_end;
                    while val_start < bytes.len() && bytes[val_start] == b' ' {
                        out.push(' ');
                        val_start += 1;
                    }
                    // Optional opening quote on value ("val", 'val', \"val\")
                    let mut quote_end = val_start;
                    let mut closing_quote: Option<&[u8]> = None;
                    if bytes.get(quote_end) == Some(&b'\\')
                        && matches!(bytes.get(quote_end + 1), Some(&b'"' | &b'\''))
                    {
                        closing_quote = Some(&bytes[quote_end..quote_end + 2]);
                        out.push_str(&input[quote_end..quote_end + 2]);
                        quote_end += 2;
                    } else if matches!(bytes.get(quote_end), Some(&b'"' | &b'\'')) {
                        closing_quote = Some(&bytes[quote_end..quote_end + 1]);
                        out.push_str(&input[quote_end..quote_end + 1]);
                        quote_end += 1;
                    }
                    let mut val_end = quote_end;
                    while val_end < bytes.len() {
                        if let Some(cq) = closing_quote {
                            if bytes[val_end..].starts_with(cq) {
                                break;
                            }
                        } else if matches!(
                            bytes[val_end],
                            b' ' | b'\t' | b'\r' | b'\n' | b',' | b';' | b'}' | b'"' | b'\''
                        ) {
                            break;
                        }
                        val_end += 1;
                    }
                    if val_end > quote_end {
                        out.push_str("[REDACTED]");
                    }
                    if let Some(cq) = closing_quote {
                        if bytes[val_end..].starts_with(cq) {
                            out.push_str(&input[val_end..val_end + cq.len()]);
                            val_end += cq.len();
                        }
                    }
                    pos = val_end;
                    continue;
                }
            }
            out.push_str(key_str);
            pos = key_end;
            continue;
        }
        let ch = input[pos..].chars().next().unwrap();
        out.push(ch);
        pos += ch.len_utf8();
    }
    out
}

fn redact_emails(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for word in input.split_inclusive(|c: char| c.is_whitespace()) {
        let trimmed = word.trim_end_matches(|c: char| c.is_whitespace());
        let ws = &word[trimmed.len()..];
        if let Some(at) = trimmed.find('@') {
            if at > 0 && trimmed[at + 1..].contains('.') && !trimmed.contains("://") {
                out.push_str("[REDACTED_EMAIL]");
                out.push_str(ws);
                continue;
            }
        }
        out.push_str(word);
    }
    out
}

impl ErrorReporter {
    pub fn new(endpoint: String, data_dir: Option<PathBuf>) -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(ReporterInner {
                breadcrumbs: VecDeque::with_capacity(MAX_BREADCRUMBS),
                queue: VecDeque::with_capacity(MAX_MEM_QUEUE),
                dedup_seen: HashMap::new(),
                session: SessionContext::default(),
                token_requested: false,
                endpoint,
                data_dir,
                consecutive_failures: 0,
                next_retry_at: None,
            }),
            notify: Notify::new(),
            token_req_notify: Notify::new(),
            uploader_started: AtomicBool::new(false),
        })
    }

    pub fn global() -> Arc<Self> {
        GLOBAL_REPORTER
            .get_or_init(|| {
                let data_dir = std::env::var_os("LOCALAPPDATA")
                    .map(PathBuf::from)
                    .map(|p| p.join("EpilodParty"));
                Self::new(DEFAULT_DIAG_ENDPOINT.to_string(), data_dir)
            })
            .clone()
    }

    pub fn set_session_context(&self, session_id: String, watcher_id: String) {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let changed = g.session.session_id != session_id || g.session.watcher_id != watcher_id;
        if changed {
            g.session.session_id = sanitize_text(&session_id, 96);
            g.session.watcher_id = sanitize_text(&watcher_id, 64);
            g.session.diag_token.clear();
            g.session.token_exp_ms = 0;
            g.token_requested = false;
        }
    }

    pub fn set_diag_token(&self, session_id: String, token: String, exp_ms: u64) {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if g.session.session_id == session_id {
            g.session.diag_token = token;
            g.session.token_exp_ms = exp_ms;
            g.token_requested = false;
            drop(g);
            self.notify.notify_one();
        }
    }

    pub fn clear_session_context(&self) {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.session = SessionContext::default();
        g.token_requested = false;
    }

    /// Returns true if an error is queued for the active session (or recovered crash) and a fresh diagToken is needed.
    pub fn take_diag_token_request_needed(&self) -> Option<(String, String)> {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let now = now_epoch_ms();
        let has_eligible_err = !g.session.session_id.is_empty()
            && g.queue
                .iter()
                .any(|r| r.crash_report || r.session_id == g.session.session_id);
        let token_valid = !g.session.diag_token.is_empty() && g.session.token_exp_ms > now + 10_000;
        if has_eligible_err && !token_valid && !g.token_requested {
            g.token_requested = true;
            return Some((g.session.session_id.clone(), g.session.watcher_id.clone()));
        }
        None
    }

    /// Records a bounded technical breadcrumb preceding a potential failure. Never triggers upload.
    pub fn push_breadcrumb(&self, event: &str, detail: &str) {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if g.breadcrumbs.len() >= MAX_BREADCRUMBS {
            g.breadcrumbs.pop_front();
        }
        g.breadcrumbs.push_back(ErrorBreadcrumb {
            ts_ms: now_epoch_ms(),
            event: sanitize_text(event, 64),
            detail: sanitize_text(detail, 256),
        });
    }

    /// Returns a snapshot of the most recent sanitized breadcrumbs for beta bug reports.
    pub fn recent_breadcrumbs(&self) -> Vec<ErrorBreadcrumb> {
        let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.breadcrumbs.iter().cloned().collect()
    }

    /// Records a confirmed error/failure report and schedules non-blocking background upload.
    pub fn report_error(&self, input: ErrorReportInput) -> Option<String> {
        let now_ms = now_epoch_ms();
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());

        let dedup_key = format!(
            "{}:{}:{}:{}:{}",
            g.session.session_id,
            input.subsystem,
            input.operation,
            input.error_code,
            input.peer_ref.as_deref().unwrap_or("")
        );
        let now_inst = Instant::now();
        g.dedup_seen
            .retain(|_, t| now_inst.duration_since(*t) < DEDUP_WINDOW);
        if !input.crash_report && g.dedup_seen.contains_key(&dedup_key) {
            return None;
        }
        g.dedup_seen.insert(dedup_key, now_inst);

        let error_id = random_id("err");
        let session_id = if input.crash_report && g.session.session_id.is_empty() {
            "startup".to_string()
        } else {
            g.session.session_id.clone()
        };
        let incident_id = format!(
            "inc_{}_{}",
            if session_id.is_empty() {
                "local"
            } else {
                &session_id
            },
            now_ms / 30_000
        );
        let meta = input
            .device_or_net_meta
            .into_iter()
            .take(16)
            .map(|(k, v)| (sanitize_text(&k, 40), sanitize_text(&v, 128)))
            .collect();

        let report = ErrorReport {
            error_id: error_id.clone(),
            incident_id,
            timestamp_ms: now_ms,
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            build_id: format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH),
            severity: input.severity.to_string(),
            subsystem: input.subsystem.to_string(),
            operation: sanitize_text(&input.operation, 64),
            error_code: sanitize_text(&input.error_code, 64),
            message: sanitize_text(&input.message, 1024),
            stack_trace: input
                .stack_trace
                .map(|s| sanitize_text(&s, 4096))
                .unwrap_or_default(),
            source_location: input
                .source_location
                .map(|s| sanitize_text(&s, 128))
                .unwrap_or_default(),
            watcher_id: g.session.watcher_id.clone(),
            session_id,
            peer_ref: input
                .peer_ref
                .map(|s| sanitize_text(&s, 64))
                .unwrap_or_default(),
            transport_type: input
                .transport_type
                .map(|s| sanitize_text(&s, 32))
                .unwrap_or_default(),
            prev_transport_state: input
                .prev_transport_state
                .map(|s| sanitize_text(&s, 32))
                .unwrap_or_default(),
            curr_transport_state: input
                .curr_transport_state
                .map(|s| sanitize_text(&s, 32))
                .unwrap_or_default(),
            device_or_net_meta: meta,
            recovery_outcome: input
                .recovery_outcome
                .map(|s| sanitize_text(&s, 32))
                .unwrap_or_else(|| "unknown".to_string()),
            breadcrumbs: g.breadcrumbs.iter().cloned().collect(),
            crash_report: input.crash_report,
        };

        if g.queue.len() >= MAX_MEM_QUEUE {
            g.queue.pop_front();
        }
        g.queue.push_back(report);
        let needs_tok = !input.crash_report
            && !g.session.session_id.is_empty()
            && g.session.diag_token.is_empty();
        drop(g);
        if needs_tok {
            self.token_req_notify.notify_one();
        }
        self.notify.notify_one();
        Some(error_id)
    }

    /// Synchronously writes a minimal sanitized crash record to disk inside the panic hook
    /// with a recursion guard so crash reporting can never panic or block startup.
    pub fn write_crash_record(&self, msg: &str, backtrace: &str) {
        if CRASH_HOOK_ACTIVE.swap(true, Ordering::SeqCst) {
            return;
        }
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let Some(ref dir) = g.data_dir else {
                return;
            };
            let _ = std::fs::create_dir_all(dir);
            let now_ms = now_epoch_ms();
            let report = ErrorReport {
                error_id: random_id("crash"),
                incident_id: format!("inc_crash_{}", now_ms / 30_000),
                timestamp_ms: now_ms,
                app_version: env!("CARGO_PKG_VERSION").to_string(),
                build_id: format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH),
                severity: "fatal".to_string(),
                subsystem: "app_runtime".to_string(),
                operation: "rust_panic".to_string(),
                error_code: "ERR_PANIC".to_string(),
                message: sanitize_text(msg, 1024),
                stack_trace: sanitize_text(backtrace, 4096),
                source_location: String::new(),
                watcher_id: g.session.watcher_id.clone(),
                session_id: if g.session.session_id.is_empty() {
                    "startup".to_string()
                } else {
                    g.session.session_id.clone()
                },
                peer_ref: String::new(),
                transport_type: String::new(),
                prev_transport_state: String::new(),
                curr_transport_state: String::new(),
                device_or_net_meta: HashMap::new(),
                recovery_outcome: "failed".to_string(),
                breadcrumbs: g.breadcrumbs.iter().cloned().collect(),
                crash_report: true,
            };
            if let Ok(json) = serde_json::to_string(&report) {
                let tmp = dir.join("crash-pending.json.tmp");
                let path = dir.join("crash-pending.json");
                if std::fs::write(&tmp, json).is_ok() {
                    let _ = std::fs::rename(&tmp, &path);
                } else {
                    let _ = std::fs::remove_file(&tmp);
                }
            }
        }));
        let _ = result;
        CRASH_HOOK_ACTIVE.store(false, Ordering::SeqCst);
    }

    /// Loads any pending crash record and offline queue on startup without failing startup.
    pub fn load_pending_on_startup(&self) {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let Some(ref dir) = g.data_dir.clone() else {
            return;
        };
        let _ = std::fs::remove_file(dir.join("crash-pending.json.tmp"));
        let crash_path = dir.join("crash-pending.json");
        if let Ok(raw) = std::fs::read_to_string(&crash_path) {
            if let Ok(mut rep) = serde_json::from_str::<ErrorReport>(&raw) {
                rep.crash_report = true;
                if g.queue.len() < MAX_MEM_QUEUE {
                    g.queue.push_back(rep);
                }
            }
            let _ = std::fs::remove_file(&crash_path);
        }
        let queue_path = dir.join("error-queue.json");
        if let Ok(raw) = std::fs::read_to_string(&queue_path) {
            if let Ok(items) = serde_json::from_str::<Vec<ErrorReport>>(&raw) {
                for item in items.into_iter().take(MAX_DISK_QUEUE) {
                    if g.queue.len() < MAX_MEM_QUEUE {
                        g.queue.push_back(item);
                    }
                }
            }
            let _ = std::fs::remove_file(&queue_path);
        }
        if !g.queue.is_empty() {
            drop(g);
            self.notify.notify_one();
        }
    }

    pub fn persist_queue_bounded(&self) {
        let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let Some(ref dir) = g.data_dir else {
            return;
        };
        if g.queue.is_empty() {
            let _ = std::fs::remove_file(dir.join("error-queue.json"));
            return;
        }
        let _ = std::fs::create_dir_all(dir);
        let items: Vec<ErrorReport> = g.queue.iter().take(MAX_DISK_QUEUE).cloned().collect();
        if let Ok(json) = serde_json::to_string(&items) {
            let tmp = dir.join("error-queue.json.tmp");
            let path = dir.join("error-queue.json");
            if std::fs::write(&tmp, json).is_ok() {
                let _ = std::fs::rename(&tmp, &path);
            } else {
                let _ = std::fs::remove_file(&tmp);
            }
        }
    }

    pub fn queue_len(&self) -> usize {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .queue
            .len()
    }

    pub fn spawn_uploader(self: &Arc<Self>) {
        if self.uploader_started.swap(true, Ordering::SeqCst) {
            return;
        }
        self.load_pending_on_startup();
        let this = Arc::clone(self);
        let fut = async move {
            loop {
                tokio::select! {
                    _ = this.notify.notified() => {}
                    _ = tokio::time::sleep(Duration::from_secs(10)) => {}
                }
                let _ = this.flush_once().await;
            }
        };
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(fut);
        } else {
            tauri::async_runtime::spawn(fut);
        }
    }

    pub async fn flush_once(&self) -> bool {
        let (endpoint, batch, diag_token, session_id, watcher_id) = {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if g.queue.is_empty() {
                return true;
            }
            if g.next_retry_at.is_some_and(|t| Instant::now() < t) {
                return false;
            }
            let now = now_epoch_ms();
            let token_valid = !g.session.diag_token.is_empty()
                && !g.session.session_id.is_empty()
                && g.session.token_exp_ms > now;
            if !token_valid {
                return false;
            }
            let mut picked = Vec::new();
            let mut total_bytes = 0usize;
            for item in &g.queue {
                if !item.crash_report && item.session_id != g.session.session_id {
                    continue;
                }
                if picked.len() >= MAX_BATCH_REPORTS {
                    break;
                }
                let mut cloned = item.clone();
                if cloned.crash_report {
                    cloned.watcher_id = g.session.watcher_id.clone();
                }
                let est = serde_json::to_string(&cloned)
                    .map(|s| s.len())
                    .unwrap_or(512);
                if !picked.is_empty() && total_bytes + est > MAX_BATCH_BYTES {
                    break;
                }
                total_bytes += est;
                picked.push(cloned);
            }
            if picked.is_empty() {
                return false;
            }
            (
                g.endpoint.clone(),
                picked,
                g.session.diag_token.clone(),
                g.session.session_id.clone(),
                g.session.watcher_id.clone(),
            )
        };

        let payload = serde_json::json!({
            "diagToken": diag_token,
            "sessionId": session_id,
            "watcherId": watcher_id,
            "reports": batch,
        })
        .to_string();

        match post_diag_json(&endpoint, &payload).await {
            Ok(status)
                if (200..300).contains(&status)
                    || status == 400
                    || status == 401
                    || status == 403
                    || status == 413 =>
            {
                // Remove accepted (or permanently invalid) batch items
                let sent_ids: Vec<String> = batch.iter().map(|r| r.error_id.clone()).collect();
                let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                g.queue.retain(|r| !sent_ids.contains(&r.error_id));
                g.consecutive_failures = 0;
                g.next_retry_at = None;
                drop(g);
                self.persist_queue_bounded();
                true
            }
            Ok(_) | Err(_) => {
                let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                g.consecutive_failures = g.consecutive_failures.saturating_add(1).min(6);
                let backoff_secs = 5u64 * (1u64 << (g.consecutive_failures - 1));
                let jitter_ms = (std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.subsec_millis() as u64)
                    .unwrap_or(0))
                    % 1000;
                g.next_retry_at = Some(
                    Instant::now()
                        + Duration::from_secs(backoff_secs)
                        + Duration::from_millis(jitter_ms),
                );
                drop(g);
                self.persist_queue_bounded();
                false
            }
        }
    }
}

pub fn push_breadcrumb(event: &str, detail: &str) {
    ErrorReporter::global().push_breadcrumb(event, detail);
}

pub fn report_error(input: ErrorReportInput) -> Option<String> {
    ErrorReporter::global().report_error(input)
}

async fn post_diag_json(endpoint: &str, body: &str) -> Result<u16, String> {
    let (use_tls, rest) = if let Some(r) = endpoint.strip_prefix("https://") {
        (true, r)
    } else if let Some(r) = endpoint.strip_prefix("http://") {
        (false, r)
    } else {
        return Err("Unsupported scheme".to_string());
    };
    let (host_port, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    let (host, port) = if let Some((h, p)) = host_port.rsplit_once(':') {
        let port = p.parse::<u16>().map_err(|_| "Invalid port".to_string())?;
        (h, port)
    } else {
        (host_port, if use_tls { 443 } else { 80 })
    };

    let req = format!(
        "POST {path} HTTP/1.1\r\nHost: {host_port}\r\nUser-Agent: EpilodParty/{}\r\nX-Epilod-App: EpilodParty/{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        env!("CARGO_PKG_VERSION"),
        env!("CARGO_PKG_VERSION"),
        body.len()
    );

    let tcp = tokio::time::timeout(
        Duration::from_millis(2500),
        TcpStream::connect((host, port)),
    )
    .await
    .map_err(|_| "diag connect timeout".to_string())?
    .map_err(|e| format!("diag connect failed: {e}"))?;

    let mut resp_buf = Vec::with_capacity(512);
    if use_tls {
        let connector =
            native_tls::TlsConnector::new().map_err(|e| format!("diag TLS init: {e}"))?;
        let tls = tokio_native_tls::TlsConnector::from(connector);
        let mut stream = tokio::time::timeout(Duration::from_millis(2500), tls.connect(host, tcp))
            .await
            .map_err(|_| "diag TLS timeout".to_string())?
            .map_err(|e| format!("diag TLS failed: {e}"))?;
        stream
            .write_all(req.as_bytes())
            .await
            .map_err(|e| format!("diag write: {e}"))?;
        let _ = tokio::time::timeout(
            Duration::from_millis(2500),
            stream.read_to_end(&mut resp_buf),
        )
        .await;
    } else {
        let mut stream = tcp;
        stream
            .write_all(req.as_bytes())
            .await
            .map_err(|e| format!("diag write: {e}"))?;
        let _ = tokio::time::timeout(
            Duration::from_millis(2500),
            stream.read_to_end(&mut resp_buf),
        )
        .await;
    }

    let text = String::from_utf8_lossy(&resp_buf);
    let status_line = text.lines().next().unwrap_or("");
    let code = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| "Invalid HTTP response".to_string())?;
    Ok(code)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn secret_and_stack_trace_redaction() {
        let raw = "Bearer tok_1234567890abcdef turn_api_token=supersecret99 C:\\Users\\Ahmed\\Desktop\\file.txt alice@example.com";
        let clean = sanitize_text(raw, 512);
        assert!(!clean.contains("tok_1234567890abcdef"));
        assert!(!clean.contains("supersecret99"));
        assert!(!clean.contains("Ahmed"));
        assert!(!clean.contains("alice@example.com"));
        assert!(clean.contains("[REDACTED]"));
        assert!(clean.contains("[REDACTED_EMAIL]"));
    }

    #[test]
    fn healthy_session_breadcrumbs_generate_zero_uploads_and_errors_deduplicate() {
        let rep = ErrorReporter::new("http://127.0.0.1:1/diag".to_string(), None);
        rep.set_session_context(
            "room-1".to_string(),
            "w_0123456789abcdef01234567".to_string(),
        );
        for i in 0..20 {
            rep.push_breadcrumb("direct.ok", &format!("ping={i}"));
        }
        assert_eq!(rep.queue_len(), 0);

        let id1 = rep.report_error(ErrorReportInput {
            severity: "error",
            subsystem: "voice_network",
            operation: "turn_alloc".to_string(),
            error_code: "ERR_TURN".to_string(),
            message: "TURN failed".to_string(),
            ..Default::default()
        });
        assert!(id1.is_some());
        assert_eq!(rep.queue_len(), 1);

        // Duplicate within 30s window is coalesced
        let id2 = rep.report_error(ErrorReportInput {
            severity: "error",
            subsystem: "voice_network",
            operation: "turn_alloc".to_string(),
            error_code: "ERR_TURN".to_string(),
            message: "TURN failed".to_string(),
            ..Default::default()
        });
        assert!(id2.is_none());
        assert_eq!(rep.queue_len(), 1);
    }

    #[test]
    fn crash_record_write_and_startup_recovery() {
        let dir = std::env::temp_dir().join(format!("epilod_crash_test_{}", now_epoch_ms()));
        let rep = ErrorReporter::new("http://127.0.0.1:1/diag".to_string(), Some(dir.clone()));
        rep.push_breadcrumb("voice.init", "opening mic");
        rep.write_crash_record(
            "PANIC token=secret_crash_tok",
            "at C:\\Users\\Bob\\main.rs:42",
        );
        assert!(dir.join("crash-pending.json").exists());

        let rep2 = ErrorReporter::new("http://127.0.0.1:1/diag".to_string(), Some(dir.clone()));
        rep2.load_pending_on_startup();
        assert_eq!(rep2.queue_len(), 1);
        assert!(!dir.join("crash-pending.json").exists());
        let g = rep2.inner.lock().unwrap();
        let item = g.queue.front().unwrap();
        assert!(item.crash_report);
        assert!(!item.message.contains("secret_crash_tok"));
        assert!(!item.stack_trace.contains("Bob"));
        drop(g);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn offline_retry_and_backend_failure_isolation() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr: std::net::SocketAddr = listener.local_addr().unwrap();
        let attempts = Arc::new(std::sync::atomic::AtomicU32::new(0));
        let att_c = Arc::clone(&attempts);

        let srv = tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let mut buf = [0u8; 4096];
                let _ = sock.read(&mut buf).await;
                let n = att_c.fetch_add(1, Ordering::SeqCst);
                let resp = if n == 0 {
                    "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                } else {
                    "HTTP/1.1 200 OK\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}"
                };
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });

        let dir = std::env::temp_dir().join(format!("epilod_retry_test_{}", now_epoch_ms()));
        let rep = ErrorReporter::new(format!("http://{addr}/diag/report"), Some(dir.clone()));
        rep.set_session_context(
            "room-retry".to_string(),
            "w_0123456789abcdef01234567".to_string(),
        );
        rep.set_diag_token(
            "room-retry".to_string(),
            "9999999999999.sig".to_string(),
            now_epoch_ms() + 60_000,
        );
        rep.report_error(ErrorReportInput {
            severity: "error",
            subsystem: "voice_audio",
            operation: "wasapi_open".to_string(),
            error_code: "ERR_AUDIO_INIT".to_string(),
            message: "mic failed".to_string(),
            ..Default::default()
        });
        assert_eq!(rep.queue_len(), 1);

        // First flush hits 503 -> stays queued + persisted to disk
        assert!(!rep.flush_once().await);
        assert_eq!(rep.queue_len(), 1);
        assert!(dir.join("error-queue.json").exists());

        // Clear backoff timer to test immediate retry -> 200 OK clears queue
        rep.inner.lock().unwrap().next_retry_at = None;
        assert!(rep.flush_once().await);
        assert_eq!(rep.queue_len(), 0);
        assert!(!dir.join("error-queue.json").exists());

        srv.abort();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn strengthened_redaction_covers_prefixed_json_url_and_multiline_secrets() {
        let raw = concat!(
            "turn_api_token=sec_1 TURN_API_TOKEN=sec_2\n",
            "\"token\":\"json_tok_3\" \"access_token\": \"json_acc_4\"\n",
            "https://epilod.test/cb?token=q_tok_5&code=q_code_6&client_secret=q_cs_7\n",
            "Bearer bear_8 Basic basic_9\n",
            "at C:\\Users\\Ahmed\\src\\p2p.rs:10"
        );
        let clean = sanitize_text(raw, 2048);
        for leaked in [
            "sec_1",
            "sec_2",
            "json_tok_3",
            "json_acc_4",
            "q_tok_5",
            "q_code_6",
            "q_cs_7",
            "bear_8",
            "basic_9",
            "Ahmed",
        ] {
            assert!(
                !clean.contains(leaked),
                "secret leaked in sanitized text: {leaked} -> {clean}"
            );
        }
        assert!(clean.contains("[REDACTED]"));
    }

    #[test]
    fn dedup_distinguishes_peers_and_sessions_and_handles_corrupt_startup_files() {
        let dir = std::env::temp_dir().join(format!("epilod_dedup_corrupt_{}", now_epoch_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("crash-pending.json"), "{corrupt json").unwrap();
        std::fs::write(dir.join("error-queue.json"), "[broken").unwrap();

        let rep = ErrorReporter::new("http://127.0.0.1:1/diag".to_string(), Some(dir.clone()));
        rep.load_pending_on_startup();
        assert_eq!(rep.queue_len(), 0);
        assert!(!dir.join("crash-pending.json").exists());
        assert!(!dir.join("error-queue.json").exists());

        rep.set_session_context(
            "room-1".to_string(),
            "w_0123456789abcdef01234567".to_string(),
        );
        let a1 = rep.report_error(ErrorReportInput {
            severity: "error",
            subsystem: "voice_network",
            operation: "outbound-blackhole".to_string(),
            error_code: "ERR_OUTBOUND_BLACKHOLE".to_string(),
            message: "peer A failed".to_string(),
            peer_ref: Some("peer_a".to_string()),
            ..Default::default()
        });
        let a2 = rep.report_error(ErrorReportInput {
            severity: "error",
            subsystem: "voice_network",
            operation: "outbound-blackhole".to_string(),
            error_code: "ERR_OUTBOUND_BLACKHOLE".to_string(),
            message: "peer A failed again".to_string(),
            peer_ref: Some("peer_a".to_string()),
            ..Default::default()
        });
        let b1 = rep.report_error(ErrorReportInput {
            severity: "error",
            subsystem: "voice_network",
            operation: "outbound-blackhole".to_string(),
            error_code: "ERR_OUTBOUND_BLACKHOLE".to_string(),
            message: "peer B failed".to_string(),
            peer_ref: Some("peer_b".to_string()),
            ..Default::default()
        });
        assert!(a1.is_some());
        assert!(a2.is_none()); // Same peer deduplicated
        assert!(b1.is_some()); // Different peer NOT deduplicated

        // Persist on graceful shutdown and reload on next startup
        rep.persist_queue_bounded();
        let rep2 = ErrorReporter::new("http://127.0.0.1:1/diag".to_string(), Some(dir.clone()));
        rep2.load_pending_on_startup();
        assert_eq!(rep2.queue_len(), 2);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sanitize_text_redacts_loopback_stream_tokens_and_paths() {
        let raw = "mpv failed on http://127.0.0.1:54321/0123456789abcdef0123456789abcdef/stream.m3u8 with X-Epilod-Token: deadbeefcafebabe1234";
        let clean = sanitize_text(raw, 400);
        assert!(!clean.contains("0123456789abcdef0123456789abcdef"));
        assert!(!clean.contains("deadbeefcafebabe1234"));
        assert!(clean.contains("X-Epilod-Token: [REDACTED]"));
        assert!(clean.contains("127.0.0.1:54321/[REDACTED]/stream.m3u8"));
    }
}
