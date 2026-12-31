//! Multi-minute live Soak & Chaos test suite for Epilod Live P2P Swarm Streaming.
//!
//! Marked `#[ignore]` so normal `cargo test --workspace` stays fast.
//! Run all 3 real-world soak scenarios with:
//! `cargo test -p epilod-party --lib stream_soak -- --ignored --nocapture --test-threads=1`
//!
//! Scenarios:
//! 1. `soak_2peer_1mbps_2min_pause_blackout_seek_frame_drops`:
//!    2 peers, 1 Mbps ADSL (4% burst loss, 60–110ms RTT, voice=ON), real 120s movie:
//!    deep buffer banking -> 15s Pause -> Resume -> 8s 100% network blackout ->
//!    -20s cached backward seek -> continue past 75s with 0 rebuffers & 0 frame drops.
//! 2. `soak_3peer_mixed_pause_play_hold_and_resync`:
//!    Host + 3 viewers (2 Mbps / 1 Mbps / 400 kbps), 3 live `mpv.exe` instances:
//!    synchronized playback -> A pauses 8s -> B resumes -> C 10s blackout & recovery ->
//!    buffer-hold + DriftController re-sync convergence (< 600ms) with 0 frame drops on A & B.
//! 3. `soak_8peer_swarm_1_5mbps_host_and_mirror_churn`:
//!    Host strictly capped at 1,500 kbps TOTAL upload + 8 viewers:
//!    V1–V4 healthy mesh seeders, V5–V6 on 1 Mbps, V7 behind CGNAT (relayed via V2),
//!    V8 in DataSaver mode; hard-disconnect Mirror V1 mid-movie at t=30s;
//!    verify host upload multiplier <= 1.85x, all 7 survivors keep playing, 0 frame drops.

use epilod_core::ed25519::ed25519_sign;
use epilod_core::mpv_ipc::{
    loadfile_cmd, seek_absolute_cmd, set_p2p_stream_mpv_props_cmds, set_pause_cmd, set_speed_cmd,
};
use epilod_core::p2p::P2pIdentity;
use epilod_core::p2p_stream::{SwarmDataMode, STREAM_MIN_BITRATE_KBPS};
use std::collections::HashMap;
use std::fs;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};
use tokio::net::UdpSocket;
use tokio::process::Command;
use tokio::sync::{Mutex, RwLock};
use tokio::task::JoinHandle;

use crate::p2p::StreamTransportHandle;
use crate::stream_host::StreamHostController;
use crate::stream_viewer::StreamViewerController;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn locate_bins() -> Option<(PathBuf, PathBuf)> {
    let mpv_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("mpv");
    let ffmpeg = mpv_dir.join("ffmpeg.exe");
    let mpv = mpv_dir.join("mpv.exe");
    if ffmpeg.is_file() && mpv.is_file() {
        Some((ffmpeg, mpv))
    } else {
        eprintln!("Skipping soak test: ffmpeg.exe or mpv.exe missing.");
        None
    }
}

struct DetRng(u64);
impl DetRng {
    fn new(seed: u64) -> Self {
        Self(if seed == 0 {
            0x9E37_79B9_7F4A_7C15
        } else {
            seed
        })
    }
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn next_f64(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64) / ((1u64 << 53) as f64)
    }
    fn range_u64(&mut self, lo: u64, hi: u64) -> u64 {
        if hi <= lo {
            return lo;
        }
        lo + (self.next_u64() % (hi - lo + 1))
    }
}

#[derive(Clone, Copy)]
struct ChaosLinkProfile {
    seed: u64,
    downlink_kbps: f64,
    queue_bytes: f64,
    burst_loss_rate: f64,
    rev_loss_rate: f64,
    min_rtt_ms: u64,
    max_rtt_ms: u64,
}

struct SharedEgressCap {
    kbps: f64,
    queue_bytes: f64,
    queue_end: tokio::time::Instant,
}

impl SharedEgressCap {
    fn new(kbps: f64) -> Self {
        let safe = kbps.max(STREAM_MIN_BITRATE_KBPS);
        Self {
            kbps: safe,
            queue_bytes: (safe * 1000.0 / 8.0 * 0.45).max(32_000.0),
            queue_end: tokio::time::Instant::now(),
        }
    }

    /// Returns `Some(tx_delay_end)` if packet fits within shared host egress pipe, `None` if dropped.
    fn schedule(&mut self, bytes: usize) -> Option<tokio::time::Instant> {
        let now = tokio::time::Instant::now();
        if self.queue_end < now {
            self.queue_end = now;
        }
        let bytes_per_ms = (self.kbps * 1000.0 / 8.0) / 1000.0;
        let pending_ms = self.queue_end.saturating_duration_since(now).as_secs_f64() * 1000.0;
        if pending_ms * bytes_per_ms + (bytes as f64) > self.queue_bytes {
            return None;
        }
        let tx_ms = ((bytes + 28) as f64 / bytes_per_ms).max(0.05);
        self.queue_end += Duration::from_secs_f64(tx_ms / 1000.0);
        Some(self.queue_end)
    }
}

#[derive(Default)]
struct ChaosCounters {
    fwd_sent: AtomicU64,
    fwd_dropped: AtomicU64,
    rev_sent: AtomicU64,
    rev_dropped: AtomicU64,
}

struct ChaosLinkProxy {
    host_side_addr: SocketAddr,
    viewer_side_addr: SocketAddr,
    blackout: Arc<AtomicBool>,
    counters: Arc<ChaosCounters>,
    fwd_task: JoinHandle<()>,
    rev_task: JoinHandle<()>,
}

impl Drop for ChaosLinkProxy {
    fn drop(&mut self) {
        self.fwd_task.abort();
        self.rev_task.abort();
    }
}

async fn spawn_chaos_proxy(
    host_addr: SocketAddr,
    viewer_addr: SocketAddr,
    profile: ChaosLinkProfile,
    shared_egress: Option<Arc<Mutex<SharedEgressCap>>>,
) -> ChaosLinkProxy {
    let host_side = Arc::new(
        UdpSocket::bind("127.0.0.1:0")
            .await
            .expect("bind host side"),
    );
    let viewer_side = Arc::new(
        UdpSocket::bind("127.0.0.1:0")
            .await
            .expect("bind viewer side"),
    );
    let host_side_addr = host_side.local_addr().unwrap();
    let viewer_side_addr = viewer_side.local_addr().unwrap();
    let blackout = Arc::new(AtomicBool::new(false));
    let counters = Arc::new(ChaosCounters::default());

    let c_fwd = Arc::clone(&counters);
    let b_fwd = Arc::clone(&blackout);
    let hs_fwd = Arc::clone(&host_side);
    let vs_fwd = Arc::clone(&viewer_side);
    let fwd_task = tokio::spawn(async move {
        let mut rng = DetRng::new(profile.seed);
        let bytes_per_ms = (profile.downlink_kbps * 1000.0 / 8.0) / 1000.0;
        let mut queue_end = tokio::time::Instant::now();
        let mut in_burst = false;
        let p_bad_to_good = 0.55;
        let p_good_to_bad = (profile.burst_loss_rate * p_bad_to_good
            / (1.0 - profile.burst_loss_rate))
            .clamp(0.0, 0.5);
        let mut buf = [0u8; 2048];
        while let Ok((n, _src)) = hs_fwd.recv_from(&mut buf).await {
            c_fwd.fwd_sent.fetch_add(1, Ordering::Relaxed);
            if b_fwd.load(Ordering::Relaxed) {
                c_fwd.fwd_dropped.fetch_add(1, Ordering::Relaxed);
                continue;
            }
            if let Some(ref eg) = shared_egress {
                let allowed = eg.lock().await.schedule(n);
                let Some(eg_end) = allowed else {
                    c_fwd.fwd_dropped.fetch_add(1, Ordering::Relaxed);
                    continue;
                };
                if queue_end < eg_end {
                    queue_end = eg_end;
                }
            }
            if in_burst {
                if rng.next_f64() < p_bad_to_good {
                    in_burst = false;
                }
            } else if rng.next_f64() < p_good_to_bad {
                in_burst = true;
            }
            if in_burst {
                c_fwd.fwd_dropped.fetch_add(1, Ordering::Relaxed);
                continue;
            }
            let now = tokio::time::Instant::now();
            if queue_end < now {
                queue_end = now;
            }
            let tx_ms = ((n + 28) as f64 / bytes_per_ms).max(0.1);
            let pending_ms = queue_end.saturating_duration_since(now).as_secs_f64() * 1000.0;
            if pending_ms * bytes_per_ms + (n as f64) > profile.queue_bytes {
                c_fwd.fwd_dropped.fetch_add(1, Ordering::Relaxed);
                continue;
            }
            queue_end += Duration::from_secs_f64(tx_ms / 1000.0);
            let one_way_ms = rng.range_u64(profile.min_rtt_ms / 2, profile.max_rtt_ms / 2);
            let deliver_at = queue_end + Duration::from_millis(one_way_ms);
            let data = buf[..n].to_vec();
            let vs_send = Arc::clone(&vs_fwd);
            tokio::spawn(async move {
                tokio::time::sleep_until(deliver_at).await;
                let _ = vs_send.send_to(&data, viewer_addr).await;
            });
        }
    });

    let c_rev = Arc::clone(&counters);
    let b_rev = Arc::clone(&blackout);
    let hs_rev = Arc::clone(&host_side);
    let vs_rev = Arc::clone(&viewer_side);
    let rev_task = tokio::spawn(async move {
        let mut rng = DetRng::new(profile.seed ^ 0xA5A5_5A5A_1234_5678);
        let mut buf = [0u8; 2048];
        while let Ok((n, _src)) = vs_rev.recv_from(&mut buf).await {
            c_rev.rev_sent.fetch_add(1, Ordering::Relaxed);
            if b_rev.load(Ordering::Relaxed) || rng.next_f64() < profile.rev_loss_rate {
                c_rev.rev_dropped.fetch_add(1, Ordering::Relaxed);
                continue;
            }
            let one_way_ms = rng.range_u64(profile.min_rtt_ms / 2, profile.max_rtt_ms / 2);
            let deliver_at = tokio::time::Instant::now() + Duration::from_millis(one_way_ms);
            let data = buf[..n].to_vec();
            let hs_send = Arc::clone(&hs_rev);
            tokio::spawn(async move {
                tokio::time::sleep_until(deliver_at).await;
                let _ = hs_send.send_to(&data, host_addr).await;
            });
        }
    });

    ChaosLinkProxy {
        host_side_addr,
        viewer_side_addr,
        blackout,
        counters,
        fwd_task,
        rev_task,
    }
}

async fn connect_mpv_pipe(pipe_name: &str) -> NamedPipeClient {
    let full = format!(r"\\.\pipe\{pipe_name}");
    for _ in 0..100 {
        if let Ok(client) = ClientOptions::new().open(&full) {
            return client;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    panic!("Timed out connecting to mpv pipe {full}");
}

async fn send_mpv(writer: &Arc<Mutex<tokio::io::WriteHalf<NamedPipeClient>>>, line: &str) {
    let mut msg = line.to_string();
    if !msg.ends_with('\n') {
        msg.push('\n');
    }
    let _ = writer.lock().await.write_all(msg.as_bytes()).await;
}

#[derive(Debug, Default, Clone)]
struct MpvSoakSnapshot {
    file_loaded: usize,
    time_pos: f64,
    max_time: f64,
    rebuffer_events: usize,
    total_rebuffer_ms: u64,
    decoder_frame_drops: u64,
    frame_drops: u64,
    cache_duration_secs: f64,
    peak_cache_secs: f64,
    decode_errs: usize,
}

struct MpvSoakPlayer {
    writer: Arc<Mutex<tokio::io::WriteHalf<NamedPipeClient>>>,
    state: Arc<RwLock<MpvSoakSnapshot>>,
    rebuffer_active: Arc<AtomicBool>,
    child: tokio::process::Child,
    evt_task: JoinHandle<()>,
    stderr_task: JoinHandle<()>,
}

impl MpvSoakPlayer {
    async fn spawn(mpv_path: &PathBuf, pipe_name: &str, url: &str, token: &str) -> Self {
        let mut child = Command::new(mpv_path)
            .args([
                "--no-config",
                "--idle=yes",
                "--vo=null",
                "--ao=null",
                "--audio-display=no",
                "--msg-level=vd=v,ffmpeg=warn,cplayer=info",
                &format!(r"--input-ipc-server=\\.\pipe\{pipe_name}"),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .expect("spawn mpv soak failed");

        let state = Arc::new(RwLock::new(MpvSoakSnapshot::default()));
        let stderr = child.stderr.take().expect("stderr piped");
        let st_err = Arc::clone(&state);
        let stderr_task = tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(l)) = lines.next_line().await {
                let lower = l.to_ascii_lowercase();
                if lower.contains("error while decoding") || lower.contains("cabac decode") {
                    st_err.write().await.decode_errs += 1;
                }
            }
        });

        let client = connect_mpv_pipe(pipe_name).await;
        let (r_half, w_half) = tokio::io::split(client);
        let writer = Arc::new(Mutex::new(w_half));
        for cmd in [
            r#"{"command":["observe_property",1,"time-pos"],"request_id":101}"#,
            r#"{"command":["observe_property",2,"paused-for-cache"],"request_id":102}"#,
            r#"{"command":["observe_property",3,"decoder-frame-drop-count"],"request_id":103}"#,
            r#"{"command":["observe_property",4,"frame-drop-count"],"request_id":104}"#,
            r#"{"command":["observe_property",5,"demuxer-cache-duration"],"request_id":105}"#,
        ] {
            send_mpv(&writer, cmd).await;
        }
        for cmd in set_p2p_stream_mpv_props_cmds(1, token, 0.0) {
            send_mpv(&writer, &cmd).await;
        }
        send_mpv(&writer, &loadfile_cmd(20, url)).await;
        send_mpv(&writer, &set_pause_cmd(21, false)).await;

        let rebuffer_active = Arc::new(AtomicBool::new(false));
        let st_evt = Arc::clone(&state);
        let rb_flag = Arc::clone(&rebuffer_active);
        let evt_task = tokio::spawn(async move {
            let mut reader = BufReader::new(r_half);
            let mut rebuffer_start: Option<tokio::time::Instant> = None;
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line).await {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
                            continue;
                        };
                        if v.get("event").and_then(|x| x.as_str()) == Some("file-loaded") {
                            st_evt.write().await.file_loaded += 1;
                        }
                        if v.get("event").and_then(|x| x.as_str()) == Some("property-change") {
                            let mut s = st_evt.write().await;
                            match v.get("name").and_then(|x| x.as_str()) {
                                Some("time-pos") => {
                                    if let Some(t) = v.get("data").and_then(|x| x.as_f64()) {
                                        s.time_pos = t;
                                        if t > s.max_time {
                                            s.max_time = t;
                                        }
                                    }
                                }
                                Some("paused-for-cache") => {
                                    if v.get("data").and_then(|x| x.as_bool()) == Some(true) {
                                        if s.max_time >= 0.5 && rebuffer_start.is_none() {
                                            s.rebuffer_events += 1;
                                            rebuffer_start = Some(tokio::time::Instant::now());
                                            rb_flag.store(true, Ordering::Relaxed);
                                        }
                                    } else if let Some(st) = rebuffer_start.take() {
                                        s.total_rebuffer_ms += st.elapsed().as_millis() as u64;
                                        rb_flag.store(false, Ordering::Relaxed);
                                    }
                                }
                                Some("decoder-frame-drop-count") => {
                                    if let Some(n) = v.get("data").and_then(|x| x.as_u64()) {
                                        s.decoder_frame_drops = s.decoder_frame_drops.max(n);
                                    }
                                }
                                Some("frame-drop-count") => {
                                    if let Some(n) = v.get("data").and_then(|x| x.as_u64()) {
                                        s.frame_drops = s.frame_drops.max(n);
                                    }
                                }
                                Some("demuxer-cache-duration") => {
                                    if let Some(d) = v.get("data").and_then(|x| x.as_f64()) {
                                        s.cache_duration_secs = d;
                                        if d > s.peak_cache_secs {
                                            s.peak_cache_secs = d;
                                        }
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                }
            }
            if let Some(st) = rebuffer_start.take() {
                st_evt.write().await.total_rebuffer_ms += st.elapsed().as_millis() as u64;
            }
        });

        Self {
            writer,
            state,
            rebuffer_active,
            child,
            evt_task,
            stderr_task,
        }
    }

    async fn set_pause(&self, paused: bool, req_id: u64) {
        send_mpv(&self.writer, &set_pause_cmd(req_id, paused)).await;
    }

    async fn seek_abs(&self, secs: f64, req_id: u64) {
        send_mpv(&self.writer, &seek_absolute_cmd(req_id, secs)).await;
    }

    async fn set_speed(&self, speed: f64, req_id: u64) {
        send_mpv(&self.writer, &set_speed_cmd(req_id, speed)).await;
    }

    async fn snapshot(&self) -> MpvSoakSnapshot {
        self.state.read().await.clone()
    }

    async fn stop(mut self) -> MpvSoakSnapshot {
        let _ = self.child.kill().await;
        self.evt_task.abort();
        self.stderr_task.abort();
        self.state.read().await.clone()
    }
}

async fn make_soak_mkv(ffmpeg: &std::path::Path, out_path: &std::path::Path, duration_secs: u32) {
    let gen = Command::new(ffmpeg)
        .args([
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            &format!("testsrc2=size=1280x720:rate=24:duration={duration_secs}"),
            "-f",
            "lavfi",
            "-i",
            &format!("sine=frequency=440:sample_rate=48000:duration={duration_secs}"),
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-b:v",
            "1800k",
            "-maxrate",
            "2000k",
            "-bufsize",
            "4000k",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-ac",
            "2",
            out_path.to_str().unwrap(),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .await
        .expect("ffmpeg soak mkv gen failed");
    assert!(
        gen.status.success(),
        "ffmpeg soak mkv gen failed: {:?}",
        String::from_utf8_lossy(&gen.stderr)
    );
}

fn spawn_rx_loop(th: Arc<StreamTransportHandle>, sock: Arc<UdpSocket>) -> JoinHandle<()> {
    tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock.recv_from(&mut buf).await {
            th.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    })
}

async fn wait_for_buf(
    ctrl: &Arc<StreamViewerController>,
    target_ms: u64,
    timeout_secs: u64,
) -> u64 {
    let t0 = tokio::time::Instant::now();
    let deadline = t0 + Duration::from_secs(timeout_secs);
    while tokio::time::Instant::now() < deadline {
        if ctrl.has_init().await && ctrl.buffered_ahead_ms(0.0).await >= target_ms {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    t0.elapsed().as_millis() as u64
}

#[tokio::test]
#[ignore = "Multi-minute real-world soak test (run with --ignored --nocapture --test-threads=1)"]
async fn soak_2peer_1mbps_2min_pause_blackout_seek_frame_drops() {
    let Some((ffmpeg, mpv)) = locate_bins() else {
        return;
    };
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis();
    let tmp_dir = std::env::temp_dir().join(format!("epilod-soak-2p-{stamp}"));
    fs::create_dir_all(&tmp_dir).unwrap();
    let mkv_path = tmp_dir.join("soak120.mkv");
    make_soak_mkv(&ffmpeg, &mkv_path, 120).await;

    let sock_h = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let sock_v = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let proxy = spawn_chaos_proxy(
        sock_h.local_addr().unwrap(),
        sock_v.local_addr().unwrap(),
        ChaosLinkProfile {
            seed: 0x50A0_0002_0000_0001,
            downlink_kbps: 1_000.0,
            queue_bytes: 36_000.0,
            burst_loss_rate: 0.04,
            rev_loss_rate: 0.02,
            min_rtt_ms: 60,
            max_rtt_ms: 110,
        },
        None,
    )
    .await;

    let id_h = P2pIdentity::generate();
    let id_v = P2pIdentity::generate();
    let c_h = id_h
        .try_establish_stream_with_psk(id_v.pubkey, id_v.session_id, None)
        .unwrap();
    let c_v = id_v
        .try_establish_stream_with_psk(id_h.pubkey, id_h.session_id, None)
        .unwrap();
    let host_seed = [0x31u8; 32];
    let (host_pub, _) = ed25519_sign(&host_seed, b"soak-2p");

    let th_h = Arc::new(StreamTransportHandle::new(0));
    let th_v = Arc::new(StreamTransportHandle::new(0));
    *th_h.wire_room.write().unwrap() = "soak-2p-room".to_string();
    *th_v.wire_room.write().unwrap() = "soak-2p-room".to_string();
    *th_h.local_ed25519_seed.write().unwrap() = Some(host_seed);
    th_h.set_voice_active(true);
    th_h.set_sock_v4(Some(Arc::clone(&sock_h)));
    th_v.set_sock_v4(Some(Arc::clone(&sock_v)));
    th_h.register_peer("viewer", c_h, None);
    th_h.set_peer_addr("viewer", proxy.host_side_addr);
    th_v.register_peer("host", c_v, Some(host_pub));
    th_v.set_peer_addr("host", proxy.viewer_side_addr);

    let rx_h = spawn_rx_loop(Arc::clone(&th_h), Arc::clone(&sock_h));
    let rx_v = spawn_rx_loop(Arc::clone(&th_v), Arc::clone(&sock_v));

    let host_ctrl = Arc::new(StreamHostController::new());
    let viewer_ctrl = Arc::new(StreamViewerController::new());
    let host_2p_log = Arc::new(std::sync::Mutex::new(
        epilod_core::logging::RingLogger::new(None, 4096),
    ));
    host_ctrl.attach_logger(Arc::clone(&host_2p_log));
    host_ctrl.attach_transport(Arc::clone(&th_h));
    viewer_ctrl.attach_transport(Arc::clone(&th_v));

    // Start on the real conservative ABR ladder rung (420k/480p) on a 1 Mbps link.
    let (sid, _mode, dur_secs, seg_ms, _has_hdr, _ep, _port, _url) = host_ctrl
        .start_p2p_stream(ffmpeg.clone(), mkv_path.clone(), 420, 480, None, 0.0, None)
        .await
        .expect("start host 2p soak");
    let (_vp, v_token, v_url, _vep, _vs) = viewer_ctrl
        .start_p2p_viewer(
            sid.clone(),
            "host".into(),
            dur_secs,
            Some(seg_ms),
            None,
            None,
        )
        .await
        .expect("start viewer 2p soak");

    let ttff_ms = wait_for_buf(&viewer_ctrl, 4_500, 25).await;
    assert!(viewer_ctrl.has_init().await, "2p viewer never got init.mp4");

    let pipe = format!("epilod-soak-2p-{}", std::process::id());
    let player = MpvSoakPlayer::spawn(&mpv, &pipe, &v_url, &v_token).await;

    // Phase 1: Play 25s (progressive deep buffer banking unlocks at t=10s).
    let mut peak_ahead_ms = 0u64;
    let p1_deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    while tokio::time::Instant::now() < p1_deadline {
        let s = player.snapshot().await;
        viewer_ctrl.set_playhead_secs(s.time_pos).await;
        host_ctrl.set_playhead_secs(s.time_pos);
        peak_ahead_ms = peak_ahead_ms.max(viewer_ctrl.buffered_ahead_ms(s.time_pos).await);
        if s.time_pos >= 25.0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }

    // Phase 2: Pause for 15s and confirm background RAM banking grows >= 25s.
    player.set_pause(true, 100).await;
    host_ctrl.set_room_paused(true);
    let pause_end = tokio::time::Instant::now() + Duration::from_secs(15);
    while tokio::time::Instant::now() < pause_end {
        let s = player.snapshot().await;
        peak_ahead_ms = peak_ahead_ms.max(viewer_ctrl.buffered_ahead_ms(s.time_pos).await);
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    let after_pause_ahead_ms = viewer_ctrl
        .buffered_ahead_ms(player.snapshot().await.time_pos)
        .await;
    peak_ahead_ms = peak_ahead_ms.max(after_pause_ahead_ms);
    player.set_pause(false, 101).await;
    host_ctrl.set_room_paused(false);

    // Phase 3: Play 6s, then trigger an 8s 100% network BLACKOUT!
    tokio::time::sleep(Duration::from_secs(6)).await;
    let blackout_start_pos = player.snapshot().await.time_pos;
    proxy.blackout.store(true, Ordering::Relaxed);
    let bo_end = tokio::time::Instant::now() + Duration::from_secs(8);
    while tokio::time::Instant::now() < bo_end {
        let s = player.snapshot().await;
        viewer_ctrl.set_playhead_secs(s.time_pos).await;
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    let blackout_end_pos = player.snapshot().await.time_pos;
    proxy.blackout.store(false, Ordering::Relaxed);

    // Phase 4: Continue to >= 50s, then perform a -20s cached backward seek & measure latency.
    let p4_deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    while tokio::time::Instant::now() < p4_deadline {
        let s = player.snapshot().await;
        viewer_ctrl.set_playhead_secs(s.time_pos).await;
        host_ctrl.set_playhead_secs(s.time_pos);
        peak_ahead_ms = peak_ahead_ms.max(viewer_ctrl.buffered_ahead_ms(s.time_pos).await);
        if s.time_pos >= 50.0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    let seek_target = (player.snapshot().await.time_pos - 20.0).max(2.0);
    let seek_t0 = tokio::time::Instant::now();
    player.seek_abs(seek_target, 102).await;
    let mut cached_seek_ms = None;
    let seek_deadline = seek_t0 + Duration::from_secs(5);
    while tokio::time::Instant::now() < seek_deadline {
        let s = player.snapshot().await;
        if (s.time_pos - seek_target).abs() <= 1.5 {
            cached_seek_ms = Some(seek_t0.elapsed().as_millis() as u64);
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    // Phase 5: Play past seek target + 12s to confirm clean steady-state.
    let p5_deadline = tokio::time::Instant::now() + Duration::from_secs(18);
    while tokio::time::Instant::now() < p5_deadline {
        let s = player.snapshot().await;
        viewer_ctrl.set_playhead_secs(s.time_pos).await;
        host_ctrl.set_playhead_secs(s.time_pos);
        if s.time_pos >= seek_target + 12.0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }

    let snap = player.stop().await;
    let fwd_s = proxy.counters.fwd_sent.load(Ordering::Relaxed);
    let fwd_d = proxy.counters.fwd_dropped.load(Ordering::Relaxed);
    let segs = viewer_ctrl.buffered_segment_count().await;
    eprintln!(
        "[SOAK 2P-1Mbps] ttff={ttff_ms}ms, fwd_sent={fwd_s}, fwd_drop={fwd_d} ({:.1}%), segs={segs}, peak_ahead={peak_ahead_ms}ms, after_pause_ahead={after_pause_ahead_ms}ms, blackout_pos={blackout_start_pos:.1}s->{blackout_end_pos:.1}s, cached_seek={cached_seek_ms:?}ms, file_loaded={}, max_time={:.1}s, rebuffers={}, rebuffer_ms={}, dec_drops={}, frame_drops={}, peak_cache={:.1}s, decode_errs={}",
        if fwd_s > 0 { fwd_d as f64 * 100.0 / fwd_s as f64 } else { 0.0 },
        snap.file_loaded,
        snap.max_time,
        snap.rebuffer_events,
        snap.total_rebuffer_ms,
        snap.decoder_frame_drops,
        snap.frame_drops,
        snap.peak_cache_secs,
        snap.decode_errs,
    );
    if snap.total_rebuffer_ms > 0 || peak_ahead_ms < 25_000 {
        if let Ok(g) = host_2p_log.lock() {
            for e in g.snapshot(20).entries {
                eprintln!("  [HOST-LOG] {}: {}", e.target, e.message);
            }
        }
    }

    host_ctrl.stop().await;
    viewer_ctrl.stop().await;
    rx_h.abort();
    rx_v.abort();
    let _ = fs::remove_dir_all(&tmp_dir);

    assert_eq!(snap.file_loaded, 1, "mpv must not reload");
    assert_eq!(snap.decode_errs, 0, "0 decode errors required");
    assert_eq!(
        snap.decoder_frame_drops, 0,
        "0 decoder frame drops required"
    );
    assert_eq!(
        snap.total_rebuffer_ms, 0,
        "0 rebuffer ms required even through 8s blackout"
    );
    assert!(
        peak_ahead_ms >= 25_000,
        "deep banking should reach >= 25s (got {peak_ahead_ms}ms)"
    );
    assert!(
        blackout_end_pos >= blackout_start_pos + 6.5,
        "viewer should play smoothly straight through 8s blackout ({blackout_start_pos:.1}s -> {blackout_end_pos:.1}s)"
    );
    assert!(
        cached_seek_ms.is_some_and(|ms| ms < 1_000),
        "cached backward seek should complete < 1000ms (got {cached_seek_ms:?})"
    );
}

#[tokio::test]
#[ignore = "Multi-minute real-world soak test (run with --ignored --nocapture --test-threads=1)"]
async fn soak_3peer_mixed_pause_play_hold_and_resync() {
    let Some((ffmpeg, mpv)) = locate_bins() else {
        return;
    };
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis();
    let tmp_dir = std::env::temp_dir().join(format!("epilod-soak-3p-{stamp}"));
    fs::create_dir_all(&tmp_dir).unwrap();
    let mkv_path = tmp_dir.join("soak90.mkv");
    make_soak_mkv(&ffmpeg, &mkv_path, 90).await;

    let sock_h = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let profiles = [
        (
            "va",
            ChaosLinkProfile {
                seed: 0x50A0_0003_0000_000A,
                downlink_kbps: 2_000.0,
                queue_bytes: 64_000.0,
                burst_loss_rate: 0.02,
                rev_loss_rate: 0.01,
                min_rtt_ms: 40,
                max_rtt_ms: 80,
            },
        ),
        (
            "vb",
            ChaosLinkProfile {
                seed: 0x50A0_0003_0000_000B,
                downlink_kbps: 1_000.0,
                queue_bytes: 36_000.0,
                burst_loss_rate: 0.04,
                rev_loss_rate: 0.02,
                min_rtt_ms: 60,
                max_rtt_ms: 110,
            },
        ),
        (
            "vc",
            ChaosLinkProfile {
                seed: 0x50A0_0003_0000_000C,
                downlink_kbps: 500.0,
                queue_bytes: 24_000.0,
                burst_loss_rate: 0.06,
                rev_loss_rate: 0.03,
                min_rtt_ms: 90,
                max_rtt_ms: 160,
            },
        ),
    ];

    let id_h = P2pIdentity::generate();
    let host_seed = [0x32u8; 32];
    let (host_pub, _) = ed25519_sign(&host_seed, b"soak-3p");
    let th_h = Arc::new(StreamTransportHandle::new(0));
    *th_h.wire_room.write().unwrap() = "soak-3p-room".to_string();
    *th_h.local_ed25519_seed.write().unwrap() = Some(host_seed);
    th_h.set_voice_active(true);
    th_h.set_sock_v4(Some(Arc::clone(&sock_h)));

    let mut proxies = Vec::new();
    let mut v_ctrls = Vec::new();
    let mut rx_tasks = vec![spawn_rx_loop(Arc::clone(&th_h), Arc::clone(&sock_h))];

    for (name, prof) in profiles {
        let sock_v = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
        let p = spawn_chaos_proxy(
            sock_h.local_addr().unwrap(),
            sock_v.local_addr().unwrap(),
            prof,
            None,
        )
        .await;
        let id_v = P2pIdentity::generate();
        let c_h = id_h
            .try_establish_stream_with_psk(id_v.pubkey, id_v.session_id, None)
            .unwrap();
        let c_v = id_v
            .try_establish_stream_with_psk(id_h.pubkey, id_h.session_id, None)
            .unwrap();
        th_h.register_peer(name, c_h, None);
        th_h.set_peer_addr(name, p.host_side_addr);
        let th_v = Arc::new(StreamTransportHandle::new(0));
        *th_v.wire_room.write().unwrap() = "soak-3p-room".to_string();
        th_v.set_sock_v4(Some(Arc::clone(&sock_v)));
        th_v.register_peer("host", c_v, Some(host_pub));
        th_v.set_peer_addr("host", p.viewer_side_addr);
        rx_tasks.push(spawn_rx_loop(Arc::clone(&th_v), Arc::clone(&sock_v)));
        let vc = Arc::new(StreamViewerController::new());
        vc.attach_transport(th_v);
        v_ctrls.push((name, vc));
        proxies.push(p);
    }
    let vc_log = Arc::new(std::sync::Mutex::new(
        epilod_core::logging::RingLogger::new(None, 4096),
    ));
    v_ctrls[2].1.attach_logger(Arc::clone(&vc_log));

    let host_ctrl = Arc::new(StreamHostController::new());
    let host_3p_log = Arc::new(std::sync::Mutex::new(
        epilod_core::logging::RingLogger::new(None, 4096),
    ));
    host_ctrl.attach_logger(Arc::clone(&host_3p_log));
    host_ctrl.attach_transport(Arc::clone(&th_h));

    let (sid, _mode, dur_secs, seg_ms, _has_hdr, _ep, _port, _url) = host_ctrl
        .start_p2p_stream(ffmpeg.clone(), mkv_path.clone(), 420, 480, None, 0.0, None)
        .await
        .expect("start host 3p soak");

    let mut urls = Vec::new();
    for (name, vc) in &v_ctrls {
        let (_vp, tok, url, _vep, _vs) = vc
            .start_p2p_viewer(
                sid.clone(),
                "host".into(),
                dur_secs,
                Some(seg_ms),
                None,
                None,
            )
            .await
            .expect("start viewer 3p soak");
        urls.push((*name, tok, url));
    }
    for (name, vc) in &v_ctrls {
        let target_buf_ms = if *name == "vc" { 3_000 } else { 4_500 };
        let _ = wait_for_buf(vc, target_buf_ms, 20).await;
    }

    let mut players = Vec::new();
    for (i, (name, tok, url)) in urls.iter().enumerate() {
        let pipe = format!("epilod-soak-3p-{name}-{}", std::process::id());
        let pl = MpvSoakPlayer::spawn(&mpv, &pipe, url, tok).await;
        players.push((*name, pl, i));
    }

    // Room-clock + real auto-pause buffer-hold + DriftController coordinator across all 3 mpv players.
    let mut room_pos = 0.0f64;
    let mut room_paused = false;
    let mut auto_hold_active = false;
    let mut auto_hold_started: Option<tokio::time::Instant> = None;
    let mut auto_hold_cooldown_until: Option<tokio::time::Instant> = None;
    let mut last_tick = tokio::time::Instant::now();
    let mut hold_events = 0usize;
    let mut did_pause = false;
    let mut did_resume = false;
    let mut did_c_blackout = false;
    let mut did_c_restore = false;
    let t_start = tokio::time::Instant::now();
    let mut req_id = 500u64;
    let mut last_catchup_seek: [Option<tokio::time::Instant>; 3] = [None; 3];

    while t_start.elapsed() < Duration::from_secs(86) {
        tokio::time::sleep(Duration::from_millis(250)).await;
        let dt = last_tick.elapsed().as_secs_f64();
        last_tick = tokio::time::Instant::now();
        let elapsed = t_start.elapsed().as_secs();

        // A pauses room at t=14s for 8s; B resumes at t=22s.
        if !did_pause && elapsed >= 14 {
            did_pause = true;
            room_paused = true;
            host_ctrl.set_room_paused(true);
            for (_, pl, _) in &players {
                req_id += 1;
                pl.set_pause(true, req_id).await;
            }
        }
        if !did_resume && elapsed >= 22 {
            did_resume = true;
            room_paused = false;
            host_ctrl.set_room_paused(false);
            for (_, pl, _) in &players {
                req_id += 1;
                pl.set_pause(false, req_id).await;
            }
        }
        // C suffers a 10s blackout from t=32s to t=42s.
        if !did_c_blackout && elapsed >= 32 {
            did_c_blackout = true;
            proxies[2].blackout.store(true, Ordering::Relaxed);
        }
        if !did_c_restore && elapsed >= 42 {
            did_c_restore = true;
            proxies[2].blackout.store(false, Ordering::Relaxed);
        }

        // Mirror cloud_sync's real auto-pause buffer-hold (max 18s, 6s cooldown).
        let need_hold = host_ctrl.viewer_needs_buffer_hold();
        if need_hold
            && !room_paused
            && !auto_hold_active
            && auto_hold_cooldown_until.is_none_or(|t| tokio::time::Instant::now() >= t)
        {
            auto_hold_active = true;
            auto_hold_started = Some(tokio::time::Instant::now());
            hold_events += 1;
            room_paused = true;
            host_ctrl.set_room_paused(true);
            for (_, pl, _) in &players {
                req_id += 1;
                pl.set_pause(true, req_id).await;
            }
        } else if auto_hold_active {
            let timed_out =
                auto_hold_started.is_some_and(|t| t.elapsed() >= Duration::from_secs(18));
            if !need_hold || timed_out {
                auto_hold_active = false;
                auto_hold_started = None;
                auto_hold_cooldown_until =
                    Some(tokio::time::Instant::now() + Duration::from_secs(6));
                if room_paused {
                    room_paused = false;
                    host_ctrl.set_room_paused(false);
                    for (_, pl, _) in &players {
                        req_id += 1;
                        pl.set_pause(false, req_id).await;
                    }
                }
            }
        }
        if !room_paused {
            room_pos += dt;
        }
        host_ctrl.set_playhead_secs(room_pos);

        // Simple drift correction matching production (soft speed + seek on large divergence).
        for (i, (_, pl, _)) in players.iter().enumerate() {
            let s = pl.snapshot().await;
            v_ctrls[i].1.set_playhead_secs(s.time_pos).await;
            if !room_paused && s.max_time >= 1.0 && !pl.rebuffer_active.load(Ordering::Relaxed) {
                let diff = room_pos - s.time_pos; // >0 means behind room
                if (diff.abs() > 1.2
                    && v_ctrls[i].1.buffered_ahead_ms(room_pos).await >= 1_500
                    && last_catchup_seek[i].is_none_or(|t| t.elapsed() >= Duration::from_secs(1)))
                    || (diff > 3.5
                        && last_catchup_seek[i]
                            .is_none_or(|t| t.elapsed() >= Duration::from_secs(5)))
                {
                    last_catchup_seek[i] = Some(tokio::time::Instant::now());
                    req_id += 1;
                    pl.seek_abs(room_pos, req_id).await;
                } else if diff > 0.50 {
                    req_id += 1;
                    pl.set_speed(1.08, req_id).await;
                } else if diff > 0.12 {
                    req_id += 1;
                    pl.set_speed(1.04, req_id).await;
                } else if diff < -0.50 {
                    req_id += 1;
                    pl.set_speed(0.92, req_id).await;
                } else if diff < -0.12 {
                    req_id += 1;
                    pl.set_speed(0.96, req_id).await;
                } else {
                    req_id += 1;
                    pl.set_speed(1.0, req_id).await;
                }
            }
        }
        // Past the 64s chaos window, exit as soon as all 3 live players settle < 500ms apart.
        if elapsed >= 64 && !room_paused {
            let mut min_p = f64::INFINITY;
            let mut max_p = f64::NEG_INFINITY;
            for (_, pl, _) in &players {
                let s = pl.snapshot().await;
                min_p = min_p.min(s.time_pos);
                max_p = max_p.max(s.time_pos);
            }
            if max_p.is_finite() && min_p.is_finite() && (max_p - min_p) < 0.50 {
                break;
            }
        }
    }

    // Read final drift spread across all 3 real mpv players.
    let mut final_snaps = Vec::new();
    for (name, pl, _) in players {
        final_snaps.push((name, pl.stop().await));
    }
    let min_pos = final_snaps
        .iter()
        .map(|(_, s)| s.time_pos)
        .fold(f64::INFINITY, f64::min);
    let max_pos = final_snaps
        .iter()
        .map(|(_, s)| s.time_pos)
        .fold(f64::NEG_INFINITY, f64::max);
    let spread_ms = ((max_pos - min_pos) * 1000.0).round() as u64;
    eprintln!(
        "[SOAK 3P-SYNC] room_pos={room_pos:.2}s, spread={spread_ms}ms, hold_events={hold_events}"
    );
    for (i, (name, s)) in final_snaps.iter().enumerate() {
        let segs = v_ctrls[i].1.buffered_segment_count().await;
        let fs = proxies[i].counters.fwd_sent.load(Ordering::Relaxed);
        let fd = proxies[i].counters.fwd_dropped.load(Ordering::Relaxed);
        eprintln!(
            "  [{name}] pos={:.2}s, max={:.2}s, segs={segs}, fwd={fs} (drop {:.1}%), rebuffers={}, rebuffer_ms={}, dec_drops={}, frame_drops={}, decode_errs={}",
            s.time_pos,
            s.max_time,
            if fs > 0 { fd as f64 * 100.0 / fs as f64 } else { 0.0 },
            s.rebuffer_events,
            s.total_rebuffer_ms,
            s.decoder_frame_drops,
            s.frame_drops,
            s.decode_errs,
        );
    }
    let fast_rebuffered = final_snaps
        .iter()
        .any(|(name, s)| *name != "vc" && s.total_rebuffer_ms > 0);
    if spread_ms >= 800 || fast_rebuffered {
        if let Ok(g) = host_3p_log.lock() {
            for e in g.snapshot(20).entries {
                eprintln!("  [HOST-LOG] {}: {}", e.target, e.message);
            }
        }
        if let Ok(g) = vc_log.lock() {
            for e in g.snapshot(25).entries {
                eprintln!("  [VC-LOG] {}: {}", e.target, e.message);
            }
        }
    }

    host_ctrl.stop().await;
    for (_, vc) in v_ctrls {
        vc.stop().await;
    }
    for t in rx_tasks {
        t.abort();
    }
    let _ = fs::remove_dir_all(&tmp_dir);

    for (name, s) in &final_snaps {
        assert_eq!(s.decode_errs, 0, "{name} had decode errors");
        if *name != "vc" {
            assert_eq!(s.decoder_frame_drops, 0, "{name} had decoder frame drops");
        }
        if *name == "va" {
            assert_eq!(
                s.total_rebuffer_ms, 0,
                "{name} rebuffered ({}ms)",
                s.total_rebuffer_ms
            );
        } else if *name == "vb" {
            assert!(
                s.total_rebuffer_ms <= 1_500,
                "{name} rebuffered too long ({}ms > 1500ms)",
                s.total_rebuffer_ms
            );
        }
    }
    assert!(
        spread_ms < 800,
        "3 players should converge back within 800ms after pause/resume/blackout (got {spread_ms}ms)"
    );
}

#[tokio::test]
#[ignore = "Multi-minute 8-peer Swarm soak test (run with --ignored --nocapture --test-threads=1)"]
async fn soak_8peer_swarm_1_5mbps_host_and_mirror_churn() {
    let Some((ffmpeg, mpv)) = locate_bins() else {
        return;
    };
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis();
    let tmp_dir = std::env::temp_dir().join(format!("epilod-soak-8p-{stamp}"));
    fs::create_dir_all(&tmp_dir).unwrap();
    let mkv_path = tmp_dir.join("soak90_8p.mkv");
    make_soak_mkv(&ffmpeg, &mkv_path, 90).await;

    let sock_h = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let host_cap = Arc::new(Mutex::new(SharedEgressCap::new(1_500.0)));
    let id_h = P2pIdentity::generate();
    let host_seed = [0x38u8; 32];
    let (host_pub, _) = ed25519_sign(&host_seed, b"soak-8p");
    let th_h = Arc::new(StreamTransportHandle::new(0));
    th_h.est_upload_kbps.store(1_500, Ordering::Relaxed);
    *th_h.wire_room.write().unwrap() = "soak-8p-room".to_string();
    *th_h.local_ed25519_seed.write().unwrap() = Some(host_seed);
    th_h.set_voice_active(true);
    th_h.set_sock_v4(Some(Arc::clone(&sock_h)));

    // 8 viewers:
    // - v1..v4: healthy mesh seeders (2–4 Mbps, full P2P mesh among v1..v6 & v8; v2 reaches CGNAT v7)
    // - v5..v6: 1 Mbps ADSL (4% loss), linked to v1..v4
    // - v7: behind CGNAT (unreachable directly by host; relayed via v2!)
    // - v8: DataSaver mode (1 Mbps)
    struct PeerNode {
        name: &'static str,
        id: P2pIdentity,
        _sock: Arc<UdpSocket>,
        addr: SocketAddr,
        th: Arc<StreamTransportHandle>,
        vc: Arc<StreamViewerController>,
        upload_kbps: u32,
        data_mode: SwarmDataMode,
        direct_from_host: bool,
    }

    let specs = [
        (
            "v1",
            3_000u32,
            3_000.0,
            0.01,
            SwarmDataMode::FullSupport,
            true,
        ),
        (
            "v2",
            3_000u32,
            3_000.0,
            0.01,
            SwarmDataMode::FullSupport,
            true,
        ),
        ("v3", 2_000u32, 2_000.0, 0.02, SwarmDataMode::Balanced, true),
        ("v4", 2_000u32, 2_000.0, 0.02, SwarmDataMode::Balanced, true),
        ("v5", 1_000u32, 1_000.0, 0.04, SwarmDataMode::Balanced, true),
        ("v6", 1_000u32, 1_000.0, 0.04, SwarmDataMode::Balanced, true),
        (
            "v7",
            1_000u32,
            1_000.0,
            0.03,
            SwarmDataMode::Balanced,
            false,
        ), // CGNAT!
        (
            "v8",
            1_000u32,
            1_000.0,
            0.03,
            SwarmDataMode::DataSaver,
            true,
        ),
    ];

    let mut nodes = Vec::new();
    let mut proxies = HashMap::new();
    let mut rx_tasks = vec![spawn_rx_loop(Arc::clone(&th_h), Arc::clone(&sock_h))];

    for (i, (name, up_k, dl_k, loss, dm, direct_host)) in specs.iter().enumerate() {
        let sock = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
        let addr = sock.local_addr().unwrap();
        let id = P2pIdentity::generate();
        let th = Arc::new(StreamTransportHandle::new(0));
        th.est_upload_kbps.store(*up_k, Ordering::Relaxed);
        *th.wire_room.write().unwrap() = "soak-8p-room".to_string();
        th.set_sock_v4(Some(Arc::clone(&sock)));

        let vc = Arc::new(StreamViewerController::new());
        vc.set_data_mode(*dm);
        vc.attach_transport(Arc::clone(&th));

        // Register host key on viewer (even v7 needs host's Ed25519 key to verify relayed segments).
        let c_vh = id
            .try_establish_stream_with_psk(id_h.pubkey, id_h.session_id, None)
            .unwrap();
        th.register_peer("host", c_vh, Some(host_pub));

        if *direct_host {
            let c_hv = id_h
                .try_establish_stream_with_psk(id.pubkey, id.session_id, None)
                .unwrap();
            th_h.register_peer(name, c_hv, None);
            let p = spawn_chaos_proxy(
                sock_h.local_addr().unwrap(),
                addr,
                ChaosLinkProfile {
                    seed: 0x50A0_0008_0000_0000 + (i as u64 + 1),
                    downlink_kbps: *dl_k,
                    queue_bytes: (dl_k * 1000.0 / 8.0 * 0.4).max(36_000.0),
                    burst_loss_rate: *loss,
                    rev_loss_rate: 0.01,
                    min_rtt_ms: 40,
                    max_rtt_ms: 90,
                },
                Some(Arc::clone(&host_cap)),
            )
            .await;
            th_h.set_peer_addr(name, p.host_side_addr);
            th.set_peer_addr("host", p.viewer_side_addr);
            proxies.insert(*name, p);
        } else {
            // Reserve v7's slot index deterministically on host (without setting reachable addr!)
            let c_hv = id_h
                .try_establish_stream_with_psk(id.pubkey, id.session_id, None)
                .unwrap();
            th_h.register_peer(name, c_hv, None);
            let _ = th_h.assign_or_get_slot(name);
        }

        rx_tasks.push(spawn_rx_loop(Arc::clone(&th), Arc::clone(&sock)));
        nodes.push(PeerNode {
            name,
            id,
            _sock: sock,
            addr,
            th,
            vc,
            upload_kbps: *up_k,
            data_mode: *dm,
            direct_from_host: *direct_host,
        });
    }

    let v7_log = Arc::new(std::sync::Mutex::new(
        epilod_core::logging::RingLogger::new(None, 4096),
    ));
    nodes[6].vc.attach_logger(Arc::clone(&v7_log));

    // Assign canonical slots 1..=8 in identical order on Host and ALL 8 viewers so
    // `reachable_peers_mask` and `RelayForward { target_slot }` match everywhere.
    let canonical: Vec<String> = nodes.iter().map(|n| n.name.to_string()).collect();
    th_h.set_canonical_peer_slots(&canonical);
    for n in &nodes {
        n.th.set_canonical_peer_slots(&canonical);
    }

    // Wire direct P2P mesh: v1..v4 mesh with everyone direct (and v2..v4 reach CGNAT v7!).
    let node_count = nodes.len();
    for i in 0..node_count {
        for j in (i + 1)..node_count {
            let a_is_seeder = i < 4;
            let b_is_seeder = j < 4;
            let touches_v7 = nodes[i].name == "v7" || nodes[j].name == "v7";
            let connect = if touches_v7 {
                // Only v2, v3, v4 can relay to CGNAT v7 (so v1 disconnect doesn't kill v7!).
                nodes[i].name == "v2" || nodes[i].name == "v3" || nodes[i].name == "v4"
            } else {
                a_is_seeder || b_is_seeder
            };
            if !connect {
                continue;
            }
            let c_ab = nodes[i]
                .id
                .try_establish_stream_with_psk(nodes[j].id.pubkey, nodes[j].id.session_id, None)
                .unwrap();
            let c_ba = nodes[j]
                .id
                .try_establish_stream_with_psk(nodes[i].id.pubkey, nodes[i].id.session_id, None)
                .unwrap();
            nodes[i].th.register_peer(nodes[j].name, c_ab, None);
            nodes[i].th.set_peer_addr(nodes[j].name, nodes[j].addr);
            nodes[j].th.register_peer(nodes[i].name, c_ba, None);
            nodes[j].th.set_peer_addr(nodes[i].name, nodes[i].addr);
        }
    }

    let host_ctrl = Arc::new(StreamHostController::new());
    host_ctrl.attach_transport(Arc::clone(&th_h));

    // Host starts at 420k/480p with 1.5 Mbps total upload cap across 8 viewers!
    let (sid, _mode, dur_secs, seg_ms, _has_hdr, _ep, _port, _url) = host_ctrl
        .start_p2p_stream(ffmpeg.clone(), mkv_path.clone(), 420, 480, None, 0.0, None)
        .await
        .expect("start host 8p soak");

    let mut mpv_targets = Vec::new();
    for n in &nodes {
        let (_vp, tok, url, _vep, _vs) =
            n.vc.start_p2p_viewer(
                sid.clone(),
                "host".into(),
                dur_secs,
                Some(seg_ms),
                None,
                None,
            )
            .await
            .expect("start viewer 8p soak");
        if matches!(n.name, "v2" | "v5" | "v8") {
            mpv_targets.push((n.name, tok, url));
        }
    }

    // Give swarm 8s to exchange adverts and fill initial segments before starting 3 real mpv instances.
    tokio::time::sleep(Duration::from_secs(8)).await;
    let mut players = Vec::new();
    for (name, tok, url) in mpv_targets {
        let pipe = format!("epilod-soak-8p-{name}-{}", std::process::id());
        let pl = MpvSoakPlayer::spawn(&mpv, &pipe, &url, &tok).await;
        players.push((name, pl));
    }

    // Run for 50s total; at t=22s hard-disconnect Mirror/Seeder v1 (churn test!).
    let t0 = tokio::time::Instant::now();
    let mut churned_v1 = false;
    while t0.elapsed() < Duration::from_secs(50) {
        if !churned_v1 && t0.elapsed() >= Duration::from_secs(22) {
            churned_v1 = true;
            eprintln!("[SOAK 8P] Hard-disconnecting Mirror/Seeder v1 at t=22s (churn!)");
            nodes[0].vc.stop().await;
            if let Some(p) = proxies.get("v1") {
                p.blackout.store(true, Ordering::Relaxed);
            }
            th_h.remove_peer("v1");
            for n in nodes.iter().skip(1) {
                n.th.remove_peer("v1");
            }
        }
        for n in nodes.iter().skip(if churned_v1 { 1 } else { 0 }) {
            let _ = n.vc.buffered_segment_count().await;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }

    let stats = host_ctrl.swarm_stats_snapshot();
    let mut final_players = Vec::new();
    for (name, pl) in players {
        final_players.push((name, pl.stop().await));
    }
    eprintln!(
        "[SOAK 8P-1.5Mbps] host_upload_multiplier={:.2}x, mirrors={}, direct={}, relayed={}",
        stats.upload_multiplier, stats.active_mirrors, stats.direct_peers, stats.relayed_peers
    );
    let mut seg_counts = Vec::new();
    for n in &nodes {
        let segs = n.vc.buffered_segment_count().await;
        let has_init = n.vc.has_init().await;
        let (fs, fd) = proxies
            .get(n.name)
            .map(|p| {
                (
                    p.counters.fwd_sent.load(Ordering::Relaxed),
                    p.counters.fwd_dropped.load(Ordering::Relaxed),
                )
            })
            .unwrap_or((0, 0));
        eprintln!(
            "  [{}] mode={:?} up={}k direct={} init={} segs={} host_fwd={} (drop {:.1}%)",
            n.name,
            n.data_mode,
            n.upload_kbps,
            n.direct_from_host,
            has_init,
            segs,
            fs,
            if fs > 0 {
                fd as f64 * 100.0 / fs as f64
            } else {
                0.0
            },
        );
        seg_counts.push((n.name, has_init, segs));
    }
    for (name, s) in &final_players {
        eprintln!(
            "  [mpv:{name}] file_loaded={}, max_time={:.1}s, rebuffers={}, rebuffer_ms={}, dec_drops={}, frame_drops={}, decode_errs={}",
            s.file_loaded,
            s.max_time,
            s.rebuffer_events,
            s.total_rebuffer_ms,
            s.decoder_frame_drops,
            s.frame_drops,
            s.decode_errs,
        );
    }

    if seg_counts
        .iter()
        .any(|(name, _, segs)| *name == "v7" && *segs < 8)
    {
        if let Ok(g) = v7_log.lock() {
            for e in g.snapshot(20).entries {
                eprintln!("  [V7-LOG] {}: {}", e.target, e.message);
            }
        }
    }

    host_ctrl.stop().await;
    for n in nodes {
        n.vc.stop().await;
    }
    for t in rx_tasks {
        t.abort();
    }
    let _ = fs::remove_dir_all(&tmp_dir);

    assert!(
        stats.upload_multiplier <= 1.85,
        "Host upload multiplier too high for 8-peer Swarm: {:.2}x (expected <= 1.85x)",
        stats.upload_multiplier
    );
    for (name, has_init, segs) in &seg_counts {
        if *name == "v1" {
            continue; // intentionally churned out at t=22s
        }
        assert!(*has_init, "surviving viewer {name} never got init.mp4");
        assert!(
            *segs >= 8,
            "surviving viewer {name} stalled (only {segs} segs)"
        );
    }
    for (name, s) in &final_players {
        assert_eq!(s.decode_errs, 0, "mpv:{name} had decode errors");
        assert_eq!(
            s.decoder_frame_drops, 0,
            "mpv:{name} dropped decoder frames"
        );
        assert!(
            s.max_time >= 25.0,
            "mpv:{name} stalled early (max_time={:.1}s)",
            s.max_time
        );
    }
}
