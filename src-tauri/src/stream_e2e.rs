//! Full live Windows end-to-end verification for Epilod Live P2P Swarm Streaming.
//!
//! Exercises the real production components end-to-end:
//! 1. Bundled `ffmpeg.exe` generating a real 12s MKV movie with embedded SRT subtitle.
//! 2. Decoupled MKV text subtitle extraction (`stream_subtitles`).
//! 3. Real encrypted UDP peer pair (`ChaCha20Poly1305`, `0x80..=0xBF` tags, Ed25519 signatures).
//! 4. Real 1.5s pre-flight `UploadProbe`/`UploadProbeAck` over encrypted UDP.
//! 5. Auto-Next pre-warm cache (`prewarm_next_episode`).
//! 6. Host `StreamHostController` -> encrypted UDP -> Viewer `StreamViewerController` loopback HLS
//!    -> real `mpv.exe v0.42.0` IPC playback with embedded GLSL shaders (`CAS/FSR` + `Anime4K`).
//! 7. Live Big Seek (`6.0s` -> Epoch 2 -> `tfdt` shift -> live `mpv.exe` reload).
//! 8. Live Emergency `Audio-Only` `-f tee` switch (`Epoch 3` -> real `mpv.exe` playback).

use epilod_core::ed25519::ed25519_sign;
use epilod_core::fmp4::safe_mpv_epoch_start_secs;
use epilod_core::mpv_ipc::{
    loadfile_cmd, seek_absolute_cmd, set_glsl_shaders_cmd, set_p2p_stream_mpv_props_cmds,
    set_pause_cmd,
};
use epilod_core::p2p::P2pIdentity;
use epilod_core::p2p_stream::StreamPacket;
use std::fs;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};
use tokio::net::UdpSocket;
use tokio::process::Command;
use tokio::sync::mpsc;

use crate::p2p::StreamTransportHandle;
use crate::stream_host::StreamHostController;
use crate::stream_shaders::ensure_stream_shader_paths_in;
use crate::stream_subtitles::extract_embedded_text_subtitles;
use crate::stream_viewer::StreamViewerController;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
static LIVE_E2E_SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn connect_mpv_pipe(pipe_name: &str) -> NamedPipeClient {
    let full = format!(r"\\.\pipe\{pipe_name}");
    for _ in 0..100 {
        if let Ok(client) = ClientOptions::new().open(&full) {
            return client;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    panic!("Timed out connecting to mpv named pipe {full}");
}

async fn send_mpv_line(writer: &mut tokio::io::WriteHalf<NamedPipeClient>, line: &str) {
    let mut msg = line.to_string();
    if !msg.ends_with('\n') {
        msg.push('\n');
    }
    writer
        .write_all(msg.as_bytes())
        .await
        .expect("failed writing mpv IPC command");
    writer.flush().await.expect("failed flushing mpv IPC");
}

async fn wait_for_mpv_playback(
    reader: &mut BufReader<tokio::io::ReadHalf<NamedPipeClient>>,
    min_time_pos: f64,
    check_shader_reply_id: Option<u64>,
    timeout: Duration,
) -> (bool, f64, bool) {
    let deadline = tokio::time::Instant::now() + timeout;
    let mut file_loaded = false;
    let mut max_time = -1.0f64;
    let mut shader_ok = check_shader_reply_id.is_none();
    let mut line = String::new();

    while tokio::time::Instant::now() < deadline {
        let remain = deadline - tokio::time::Instant::now();
        line.clear();
        let read = tokio::time::timeout(remain, reader.read_line(&mut line)).await;
        match read {
            Ok(Ok(0)) | Err(_) => break,
            Ok(Err(_)) => break,
            Ok(Ok(_)) => {
                let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
                    continue;
                };
                if let Some(req_id) = check_shader_reply_id {
                    if v.get("request_id").and_then(|x| x.as_u64()) == Some(req_id) {
                        let err = v.get("error").and_then(|x| x.as_str()).unwrap_or("");
                        assert_eq!(err, "success", "mpv glsl-shaders command failed: {v}");
                        shader_ok = true;
                    }
                }
                if v.get("event").and_then(|x| x.as_str()) == Some("end-file")
                    && v.get("reason").and_then(|x| x.as_str()) == Some("error")
                {
                    panic!("mpv emitted unexpected end-file error: {v}");
                }
                if v.get("event").and_then(|x| x.as_str()) == Some("file-loaded") {
                    file_loaded = true;
                }
                if v.get("event").and_then(|x| x.as_str()) == Some("property-change")
                    && v.get("name").and_then(|x| x.as_str()) == Some("time-pos")
                {
                    if let Some(t) = v.get("data").and_then(|x| x.as_f64()) {
                        if t > max_time {
                            max_time = t;
                        }
                    }
                }
                if file_loaded && shader_ok && max_time >= min_time_pos {
                    return (file_loaded, max_time, shader_ok);
                }
            }
        }
    }
    (file_loaded, max_time, shader_ok)
}

#[tokio::test]
async fn live_e2e_ffmpeg_encrypted_udp_mpv_seek_shaders_audio_only_and_subtitles() {
    let _e2e_guard = LIVE_E2E_SERIAL.lock().await;
    let mpv_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("mpv");
    let ffmpeg = mpv_dir.join("ffmpeg.exe");
    let mpv = mpv_dir.join("mpv.exe");
    if !ffmpeg.is_file() || !mpv.is_file() {
        eprintln!("Skipping live E2E: ffmpeg.exe or mpv.exe missing.");
        return;
    }

    let unique = format!(
        "epilod-e2e-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    );
    let tmp_dir = std::env::temp_dir().join(&unique);
    let subs_dir = tmp_dir.join("subs");
    let shader_dir = tmp_dir.join("shaders");
    fs::create_dir_all(&tmp_dir).expect("create e2e temp dir");

    // Stage A: Synthesize real 12s MKV movie with embedded SRT subtitle.
    let srt_src = tmp_dir.join("in.srt");
    let mkv_path = tmp_dir.join("movie.mkv");
    let cue = "Epilod Live E2E Subtitle";
    fs::write(
        &srt_src,
        format!("1\r\n00:00:00,000 --> 00:00:10,000\r\n{cue}\r\n"),
    )
    .unwrap();
    let mut mux = Command::new(&ffmpeg);
    mux.args([
        "-hide_banner",
        "-nostdin",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc=size=640x360:rate=24:duration=12",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:sample_rate=48000:duration=12",
        "-i",
    ])
    .arg(&srt_src)
    .args([
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-map",
        "2:s:0",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-g",
        "72",
        "-keyint_min",
        "72",
        "-sc_threshold",
        "0",
        "-c:a",
        "aac",
        "-b:a",
        "96k",
        "-c:s",
        "srt",
        "-metadata:s:s:0",
        "language=eng",
    ])
    .arg(&mkv_path)
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::piped())
    .creation_flags(CREATE_NO_WINDOW);
    let mux_out = mux.output().await.expect("mux failed");
    assert!(
        mux_out.status.success(),
        "mux stderr: {}",
        String::from_utf8_lossy(&mux_out.stderr)
    );
    eprintln!("[E2E Stage A] Generated 12s MKV movie OK");

    // Stage B: Decoupled MKV subtitle extraction.
    let extracted = extract_embedded_text_subtitles(&ffmpeg, &mkv_path, &subs_dir).await;
    assert_eq!(extracted.len(), 1, "expected 1 extracted SRT");
    assert!(fs::read_to_string(&extracted[0].path)
        .unwrap()
        .contains(cue));
    eprintln!("[E2E Stage B] Decoupled MKV SRT extraction OK");

    // Stage C: Real encrypted P2P UDP sockets with Ed25519 identity binding.
    let sock_host = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let sock_viewer = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let addr_host = sock_host.local_addr().unwrap();
    let addr_viewer = sock_viewer.local_addr().unwrap();

    let id_host = P2pIdentity::generate();
    let id_viewer = P2pIdentity::generate();
    let c_host = id_host
        .try_establish_stream_with_psk(id_viewer.pubkey, id_viewer.session_id, None)
        .unwrap();
    let c_viewer = id_viewer
        .try_establish_stream_with_psk(id_host.pubkey, id_host.session_id, None)
        .unwrap();

    let host_seed = [0x33u8; 32];
    let (host_pub, _) = ed25519_sign(&host_seed, b"e2e-init");

    let th_host = Arc::new(StreamTransportHandle::new(0));
    let th_viewer = Arc::new(StreamTransportHandle::new(0));
    *th_host.wire_room.write().unwrap() = "e2e-room".to_string();
    *th_viewer.wire_room.write().unwrap() = "e2e-room".to_string();
    *th_host.local_ed25519_seed.write().unwrap() = Some(host_seed);
    th_host.set_sock_v4(Some(Arc::clone(&sock_host)));
    th_viewer.set_sock_v4(Some(Arc::clone(&sock_viewer)));
    th_host.register_peer("bob", c_host, None);
    th_host.set_peer_addr("bob", addr_viewer);
    th_viewer.register_peer("alice", c_viewer, Some(host_pub));
    th_viewer.set_peer_addr("alice", addr_host);

    let th_host_rx = Arc::clone(&th_host);
    let sock_host_rx = Arc::clone(&sock_host);
    let rx_host_task = tokio::spawn(async move {
        let t_rx = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_host_rx.recv_from(&mut buf).await {
            th_host_rx.dispatch_inbound(src, &buf[..n], t_rx.elapsed().as_millis() as u64);
        }
    });
    let th_viewer_rx = Arc::clone(&th_viewer);
    let sock_viewer_rx = Arc::clone(&sock_viewer);
    let rx_viewer_task = tokio::spawn(async move {
        let t_rx = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_viewer_rx.recv_from(&mut buf).await {
            th_viewer_rx.dispatch_inbound(src, &buf[..n], t_rx.elapsed().as_millis() as u64);
        }
    });

    let host_ctrl = Arc::new(StreamHostController::new());
    let host_local_viewer = Arc::new(StreamViewerController::new());
    let viewer_ctrl = Arc::new(StreamViewerController::new());
    host_ctrl.attach_transport(Arc::clone(&th_host));
    viewer_ctrl.attach_transport(Arc::clone(&th_viewer));

    // Stage D: Real 1.5s pre-flight upload probe over encrypted UDP.
    let (probe_tx, mut probe_rx) = mpsc::channel::<(std::net::SocketAddr, Vec<u8>)>(64);
    th_viewer.set_inbound_tx(probe_tx);
    let th_v_probe = Arc::clone(&th_viewer);
    let probe_responder = tokio::spawn(async move {
        while let Some((src, raw)) = probe_rx.recv().await {
            if let Some((
                peer,
                StreamPacket::UploadProbe {
                    probe_id,
                    payload_len,
                    ..
                },
            )) = th_v_probe.open_from_addr(src, &raw)
            {
                let _ = th_v_probe
                    .send_packet(
                        &peer,
                        &StreamPacket::UploadProbeAck {
                            probe_id,
                            received_pkts: 1,
                            received_bytes: payload_len as u32,
                            elapsed_ms: 10,
                            min_rtt_ms: 1,
                            max_rtt_ms: 5,
                        },
                    )
                    .await;
            }
        }
    });
    let probe = host_ctrl.probe_upload(false).await;
    probe_responder.abort();
    th_viewer.clear_inbound_tx();
    assert!(
        probe.direct_peer_used,
        "probe_upload must receive real UploadProbeAck over UDP"
    );
    assert!(probe.measured_kbps > 0);
    assert!(
        probe.recommended_kbps >= 180,
        "expected recommended_kbps >= 180, got {} (measured={})",
        probe.recommended_kbps,
        probe.measured_kbps
    );
    eprintln!(
        "[E2E Stage D] Upload probe OK: measured={} kbps, rec={} kbps ({}p)",
        probe.measured_kbps, probe.recommended_kbps, probe.recommended_height
    );

    // Stage E: Auto-Next pre-warm cache.
    let prewarm = host_ctrl
        .prewarm_next_episode(ffmpeg.clone(), mkv_path.clone(), 750)
        .await;
    assert!(
        prewarm.duration_secs.unwrap_or(0.0) >= 11.0,
        "unexpected prewarm duration: {:?}",
        prewarm.duration_secs
    );
    eprintln!(
        "[E2E Stage E] Pre-warm cache OK: mode={}, dur={:?}",
        prewarm.mode, prewarm.duration_secs
    );

    // Stage F: Start live Host + Viewer P2P stream -> wait for buffer -> play in real mpv.exe!
    let (session_id, mode, dur_secs, seg_ms, _hdr, _ep, _hp, _hurl) = host_ctrl
        .start_p2p_stream(
            ffmpeg.clone(),
            mkv_path.clone(),
            750,
            720,
            None,
            0.0,
            Some(Arc::clone(&host_local_viewer)),
        )
        .await
        .expect("start_p2p_stream failed");
    let (_, _, _, _, _) = host_local_viewer.session_snapshot().await.unwrap();
    let (viewer_port, viewer_token, viewer_url, _viewer_epoch, _viewer_start) = viewer_ctrl
        .start_p2p_viewer(
            session_id.clone(),
            "alice".to_string(),
            dur_secs,
            Some(seg_ms),
            None,
            None,
        )
        .await
        .expect("start_p2p_viewer failed");

    // Wait until viewer receives init.mp4 AND at least 3s of verified segment data.
    let buf_deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    let mut ahead_ms = 0u64;
    let mut got_init = false;
    while tokio::time::Instant::now() < buf_deadline {
        ahead_ms = viewer_ctrl.buffered_ahead_ms(0.0).await;
        got_init = viewer_ctrl.has_init().await;
        if got_init && ahead_ms >= 3_000 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(
        got_init && ahead_ms >= 3_000,
        "viewer buffered only {ahead_ms}ms, got_init={got_init} over encrypted UDP (mode={mode})"
    );
    let host_stats = host_ctrl.swarm_stats_snapshot();
    let viewer_stats = viewer_ctrl.swarm_stats_snapshot().await;
    assert!(host_stats.direct_peers >= 1);
    assert!(viewer_stats.direct_peers >= 1);
    eprintln!(
        "[E2E Stage F1] Encrypted UDP P2P stream buffered {ahead_ms}ms (mode={mode}, host_peers={})",
        host_stats.direct_peers
    );

    let shader_paths =
        ensure_stream_shader_paths_in(&shader_dir, true, true).expect("materialize shaders failed");
    let pipe_name = format!("epilod-e2e-mpv-{}", std::process::id());
    let mut mpv_child = Command::new(&mpv)
        .args([
            "--no-config",
            "--idle=yes",
            "--vo=null",
            "--ao=null",
            "--audio-display=no",
            &format!(r"--input-ipc-server=\\.\pipe\{pipe_name}"),
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .expect("failed spawning mpv.exe");

    let pipe_client = connect_mpv_pipe(&pipe_name).await;
    let (r_half, mut w_half) = tokio::io::split(pipe_client);
    let mut reader = BufReader::new(r_half);

    send_mpv_line(
        &mut w_half,
        r#"{"command":["observe_property",1,"time-pos"],"request_id":100}"#,
    )
    .await;
    for cmd in set_p2p_stream_mpv_props_cmds(1, &viewer_token, 0.0) {
        send_mpv_line(&mut w_half, &cmd).await;
    }
    send_mpv_line(&mut w_half, &set_glsl_shaders_cmd(15, &shader_paths)).await;
    send_mpv_line(&mut w_half, &loadfile_cmd(20, &viewer_url)).await;
    send_mpv_line(&mut w_half, &set_pause_cmd(21, false)).await;

    let (loaded1, pos1, shader_ok) =
        wait_for_mpv_playback(&mut reader, 0.8, Some(15), Duration::from_secs(15)).await;
    if !loaded1 {
        let v_snap = viewer_ctrl.session_snapshot().await;
        let h_snap = host_local_viewer.session_snapshot().await;
        panic!("mpv failed to load P2P HLS stream epoch 1 (shader_ok={shader_ok}, pos={pos1:.2}, host_local={h_snap:?}, viewer={v_snap:?})");
    }
    assert!(pos1 >= 0.8, "mpv time-pos only reached {pos1:.2}s");
    eprintln!(
        "[E2E Stage F2] Real mpv.exe v0.42.0 playback + CAS/FSR + Anime4K OK (time-pos={pos1:.2}s)"
    );

    // Stage F3: Wait until mpv advances into segment 1 (>= 3.2s), then seek backward to 0:00
    // and verify playback recovers cleanly past 1.8s with zero end-file errors.
    let mut reached_seg1 = pos1 >= 3.2;
    let mut line = String::new();
    let seg1_deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while !reached_seg1 && tokio::time::Instant::now() < seg1_deadline {
        let remain = seg1_deadline - tokio::time::Instant::now();
        line.clear();
        match tokio::time::timeout(remain, reader.read_line(&mut line)).await {
            Ok(Ok(n)) if n > 0 => {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) {
                    if v.get("event").and_then(|x| x.as_str()) == Some("end-file")
                        && v.get("reason").and_then(|x| x.as_str()) == Some("error")
                    {
                        panic!("mpv emitted end-file error before backward seek: {v}");
                    }
                    if v.get("event").and_then(|x| x.as_str()) == Some("property-change")
                        && v.get("name").and_then(|x| x.as_str()) == Some("time-pos")
                    {
                        if let Some(t) = v.get("data").and_then(|x| x.as_f64()) {
                            if t >= 3.2 {
                                reached_seg1 = true;
                            }
                        }
                    }
                }
            }
            _ => break,
        }
    }
    assert!(
        reached_seg1,
        "mpv did not advance into segment 1 (>= 3.2s) before backward seek"
    );
    send_mpv_line(&mut w_half, &seek_absolute_cmd(25, 0.0)).await;
    let mut saw_back_to_start = false;
    let mut resumed_past_1_8 = false;
    let back_deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    let mut back_events: Vec<String> = Vec::new();
    while tokio::time::Instant::now() < back_deadline {
        let remain = back_deadline - tokio::time::Instant::now();
        line.clear();
        match tokio::time::timeout(remain, reader.read_line(&mut line)).await {
            Ok(Ok(n)) if n > 0 => {
                let trimmed = line.trim();
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) {
                    if v.get("event").and_then(|x| x.as_str()) == Some("end-file")
                        && v.get("reason").and_then(|x| x.as_str()) == Some("error")
                    {
                        panic!("mpv emitted end-file error during backward seek: {v}");
                    }
                    if v.get("event").and_then(|x| x.as_str()) == Some("property-change")
                        && v.get("name").and_then(|x| x.as_str()) == Some("time-pos")
                    {
                        if let Some(t) = v.get("data").and_then(|x| x.as_f64()) {
                            if t < 1.5 {
                                saw_back_to_start = true;
                            } else if saw_back_to_start && t >= 1.8 {
                                resumed_past_1_8 = true;
                                break;
                            }
                        }
                    } else if (v.get("event").is_some()
                        || v.get("request_id").and_then(|x| x.as_u64()) == Some(25))
                        && back_events.len() < 20
                    {
                        back_events.push(trimmed.to_string());
                    }
                }
            }
            _ => break,
        }
    }
    assert!(
        saw_back_to_start && resumed_past_1_8,
        "backward seek to 0:00 failed (saw_back={saw_back_to_start}, resumed={resumed_past_1_8}, events={back_events:?})"
    );
    eprintln!(
        "[E2E Stage F3] Backward seek from >=3.2s to 0:00 and resume >=1.8s OK (zero errors)"
    );

    // Stage G: Live Big Seek (6.0s -> Epoch 2 -> tfdt shift -> live mpv reload).
    let (ep2, aligned_secs) = host_ctrl
        .seek_p2p_stream(6.0, Some(Arc::clone(&host_local_viewer)))
        .await
        .expect("seek_p2p_stream failed");
    assert_eq!(ep2, 2);
    let ep2_deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    let mut ep2_ready = false;
    while tokio::time::Instant::now() < ep2_deadline {
        if let Some((_, cur_ep, _, ep_s, ahead)) = viewer_ctrl.session_snapshot().await {
            if cur_ep == 2 && viewer_ctrl.is_buffered(6.05).await && ahead >= 2_500 {
                eprintln!("[E2E Stage G0] Epoch 2 buffered (ep_start={ep_s:.3}s, ahead={ahead}ms)");
                ep2_ready = true;
                break;
            }
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    if !ep2_ready {
        let h_snap = host_local_viewer.session_snapshot().await;
        let v_snap = viewer_ctrl.session_snapshot().await;
        panic!(
            "viewer did not buffer epoch 2 at 6.0s (aligned={aligned_secs:.3}s, host_local={h_snap:?}, viewer={v_snap:?})"
        );
    }

    let ep2_start = safe_mpv_epoch_start_secs(6.0, aligned_secs);
    let ep2_url = format!("http://127.0.0.1:{viewer_port}/2/stream.m3u8");
    for cmd in set_p2p_stream_mpv_props_cmds(30, &viewer_token, ep2_start) {
        send_mpv_line(&mut w_half, &cmd).await;
    }
    send_mpv_line(&mut w_half, &loadfile_cmd(40, &ep2_url)).await;
    send_mpv_line(&mut w_half, &set_pause_cmd(41, false)).await;

    let (loaded2, pos2, _) =
        wait_for_mpv_playback(&mut reader, 5.5, None, Duration::from_secs(15)).await;
    assert!(loaded2, "mpv failed reloading epoch 2 after seek");
    assert!(pos2 >= 5.5, "mpv epoch 2 time-pos only reached {pos2:.2}s");
    eprintln!(
        "[E2E Stage G] Live Big Seek Epoch 2 OK (aligned={aligned_secs:.3}s, time-pos={pos2:.2}s)"
    );

    // Stage H: Live Emergency Audio-Only (-f tee) switch over encrypted UDP (Epoch 3).
    let set_audio_res = viewer_ctrl.set_audio_only_mode(true).await;
    set_audio_res
        .as_ref()
        .expect("set_audio_only_mode(true) failed");
    let ep3_deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    let mut ep3_num = 0u16;
    let mut ep3_ahead = 0u64;
    while tokio::time::Instant::now() < ep3_deadline {
        if let Some((_, cur_ep, _, ep_start_s, ahead)) = viewer_ctrl.session_snapshot().await {
            if cur_ep >= 3 && ahead >= 2_500 {
                ep3_num = cur_ep;
                ep3_ahead = ahead;
                eprintln!("[E2E Stage H1] Audio-Only Epoch {cur_ep} buffered {ahead}ms (start={ep_start_s:.2}s)");
                break;
            }
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    if !(ep3_num >= 3 && ep3_ahead >= 2_500) {
        let viewer_snap = viewer_ctrl.session_snapshot().await;
        let host_stats = host_ctrl.swarm_stats_snapshot();
        panic!(
            "Audio-Only -f tee branch did not buffer epoch 3 (ep={ep3_num}, ahead={ep3_ahead}ms, viewer_snap={viewer_snap:?}, host_stats={host_stats:?})"
        );
    }
    let ep3_url = format!("http://127.0.0.1:{viewer_port}/{ep3_num}/stream.m3u8");
    send_mpv_line(&mut w_half, &loadfile_cmd(50, &ep3_url)).await;
    send_mpv_line(&mut w_half, &set_pause_cmd(51, false)).await;
    let (loaded3, _pos3, _) =
        wait_for_mpv_playback(&mut reader, 0.0, None, Duration::from_secs(15)).await;
    assert!(loaded3, "mpv failed loading Audio-Only epoch {ep3_num}");
    eprintln!("[E2E Stage H2] Real mpv.exe Audio-Only -f tee playback OK (epoch={ep3_num})");

    // Stage I: Clean teardown.
    send_mpv_line(&mut w_half, r#"{"command":["quit"]}"#).await;
    let _ = tokio::time::timeout(Duration::from_secs(3), mpv_child.wait()).await;
    let _ = mpv_child.kill().await;
    host_ctrl.stop().await;
    host_local_viewer.stop().await;
    viewer_ctrl.stop().await;
    rx_host_task.abort();
    rx_viewer_task.abort();
    let _ = fs::remove_dir_all(&tmp_dir);
    eprintln!("[E2E Complete] ALL Stages Aâ€“I PASSED!");
}

#[tokio::test]
async fn regression_host_no_loopback_mid_movie_start_and_seek_if_needed() {
    let _e2e_guard = LIVE_E2E_SERIAL.lock().await;
    let mpv_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("mpv");
    let ffmpeg = mpv_dir.join("ffmpeg.exe");
    let mpv = mpv_dir.join("mpv.exe");
    if !ffmpeg.is_file() || !mpv.is_file() {
        return;
    }

    let unique = format!(
        "epilod-mid-e2e-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    );
    let tmp_dir = std::env::temp_dir().join(&unique);
    fs::create_dir_all(&tmp_dir).unwrap();
    let mkv_path = tmp_dir.join("mid.mkv");
    let mut mux = Command::new(&ffmpeg);
    mux.args([
        "-hide_banner",
        "-nostdin",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc=size=320x180:rate=24:duration=15",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:sample_rate=48000:duration=15",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-g",
        "72",
        "-keyint_min",
        "72",
        "-sc_threshold",
        "0",
        "-c:a",
        "aac",
        "-b:a",
        "64k",
    ])
    .arg(&mkv_path)
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null())
    .creation_flags(CREATE_NO_WINDOW);
    assert!(mux.status().await.unwrap().success());

    let sock_host = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let sock_viewer = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let addr_host = sock_host.local_addr().unwrap();
    let addr_viewer = sock_viewer.local_addr().unwrap();
    let id_host = P2pIdentity::generate();
    let id_viewer = P2pIdentity::generate();
    let c_host = id_host
        .try_establish_stream_with_psk(id_viewer.pubkey, id_viewer.session_id, None)
        .unwrap();
    let c_viewer = id_viewer
        .try_establish_stream_with_psk(id_host.pubkey, id_host.session_id, None)
        .unwrap();
    let host_seed = [0x55u8; 32];
    let (host_pub, _) = ed25519_sign(&host_seed, b"mid-init");
    let th_host = Arc::new(StreamTransportHandle::new(0));
    let th_viewer = Arc::new(StreamTransportHandle::new(0));
    *th_host.wire_room.write().unwrap() = "mid-room".to_string();
    *th_viewer.wire_room.write().unwrap() = "mid-room".to_string();
    *th_host.local_ed25519_seed.write().unwrap() = Some(host_seed);
    th_host.set_sock_v4(Some(Arc::clone(&sock_host)));
    th_viewer.set_sock_v4(Some(Arc::clone(&sock_viewer)));
    th_host.register_peer("bob", c_host, None);
    th_host.set_peer_addr("bob", addr_viewer);
    th_viewer.register_peer("alice", c_viewer, Some(host_pub));
    th_viewer.set_peer_addr("alice", addr_host);

    let th_h_rx = Arc::clone(&th_host);
    let sh_rx = Arc::clone(&sock_host);
    let rx_h = tokio::spawn(async move {
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sh_rx.recv_from(&mut buf).await {
            th_h_rx.dispatch_inbound(src, &buf[..n], 0);
        }
    });
    let th_v_rx = Arc::clone(&th_viewer);
    let sv_rx = Arc::clone(&sock_viewer);
    let rx_v = tokio::spawn(async move {
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sv_rx.recv_from(&mut buf).await {
            th_v_rx.dispatch_inbound(src, &buf[..n], 0);
        }
    });

    let host_ctrl = Arc::new(StreamHostController::new());
    let viewer_ctrl = Arc::new(StreamViewerController::new());
    host_ctrl.attach_transport(Arc::clone(&th_host));
    viewer_ctrl.attach_transport(Arc::clone(&th_viewer));

    // Production P2P host: `viewer = None` (zero redundant loopback) + mid-movie start at 6.0s!
    let (sid, _mode, dur_secs, seg_ms, _hdr, ep, port, url) = host_ctrl
        .start_p2p_stream(ffmpeg.clone(), mkv_path.clone(), 750, 720, None, 6.0, None)
        .await
        .expect("mid-movie start_p2p_stream failed");
    assert_eq!(
        port, 0,
        "production host must not bind redundant loopback HTTP"
    );
    assert!(url.is_empty());
    assert_eq!(ep, 1);

    // Wait briefly so ffmpeg encodes past 9.0s before testing buffered seek skip.
    tokio::time::sleep(Duration::from_millis(700)).await;

    // Small buffered jump inside current window must NOT trigger epoch restart.
    let skip_res = host_ctrl
        .seek_p2p_stream_if_needed(9.0, None)
        .await
        .expect("seek_if_needed failed");
    assert!(
        skip_res.is_none(),
        "small forward seek inside window should skip restart"
    );

    // Backward seek before epoch_start_secs MUST trigger a new epoch restart.
    let restart_res = host_ctrl
        .seek_p2p_stream_if_needed(0.0, None)
        .await
        .expect("backward seek_if_needed failed");
    assert!(
        restart_res.is_some(),
        "backward seek before epoch_start_secs must restart"
    );

    // Verify viewer mid-movie join automatically snaps epoch_start_seg to seg > 0!
    let (_sid2, _m2, _d2, _s2, _h2, _e2, _p2, _u2) = host_ctrl
        .start_p2p_stream(ffmpeg.clone(), mkv_path.clone(), 750, 720, None, 6.0, None)
        .await
        .unwrap();
    // Wait briefly so host encodes seg_2+, then viewer joins mid-movie.
    let _ = viewer_ctrl
        .start_p2p_viewer(
            host_ctrl.active_session_id().await.unwrap(),
            "alice".into(),
            dur_secs,
            Some(seg_ms),
            None,
            None,
        )
        .await
        .unwrap();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(12);
    let mut aligned_mid = false;
    while tokio::time::Instant::now() < deadline {
        if viewer_ctrl.has_init().await {
            if let Some((_, _, _, ep_start, ahead)) = viewer_ctrl.session_snapshot().await {
                if ep_start >= 5.5 && ahead >= 2_500 {
                    aligned_mid = true;
                    break;
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(
        aligned_mid,
        "viewer failed auto-aligning mid-movie epoch_start_seg: {:?}",
        viewer_ctrl.session_snapshot().await
    );

    // Confirm host_ctrl.set_playhead_secs updates live playhead atomically.
    host_ctrl.set_playhead_secs(180.0);
    assert!((host_ctrl.playhead_secs() - 180.0).abs() < 0.01);

    // Confirm viewer swarm_stats_snapshot returns live buffered_ahead_ms > 0.
    let v_stats = viewer_ctrl.swarm_stats_snapshot().await;
    assert!(v_stats.buffered_ahead_ms >= 2_500);
    assert_eq!(v_stats.epoch, 1);
    let _ = sid;

    host_ctrl.stop().await;
    viewer_ctrl.stop().await;
    rx_h.abort();
    rx_v.abort();
    let _ = fs::remove_dir_all(&tmp_dir);
}

#[tokio::test]
async fn live_e2e_seamless_mid_stream_abr_zero_reload() {
    let _e2e_guard = LIVE_E2E_SERIAL.lock().await;
    let mpv_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("mpv");
    let ffmpeg = mpv_dir.join("ffmpeg.exe");
    let mpv = mpv_dir.join("mpv.exe");
    if !ffmpeg.is_file() || !mpv.is_file() {
        eprintln!("Skipping seamless ABR E2E: ffmpeg.exe or mpv.exe missing.");
        return;
    }

    let unique = format!(
        "epilod-e2e-abr-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    );
    let tmp_dir = std::env::temp_dir().join(&unique);
    fs::create_dir_all(&tmp_dir).expect("create abr e2e temp dir");
    let mkv_path = tmp_dir.join("hd_movie.mkv");

    // Generate a 24s 720p MKV at ~2500kbps so host deterministically picks Transcode mode for 750k target
    // and cannot hit EOF before mid-stream adapt_bitrate_in_place runs.
    let mux_out = Command::new(&ffmpeg)
        .args([
            "-hide_banner",
            "-nostdin",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=1280x720:rate=24:duration=24",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=24",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-b:v",
            "2500k",
            "-g",
            "48",
            "-keyint_min",
            "48",
            "-sc_threshold",
            "0",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
        ])
        .arg(&mkv_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .await
        .expect("mux hd movie failed");
    assert!(
        mux_out.status.success(),
        "mux stderr: {}",
        String::from_utf8_lossy(&mux_out.stderr)
    );

    let sock_h = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let sock_v = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let addr_h = sock_h.local_addr().unwrap();
    let addr_v = sock_v.local_addr().unwrap();
    let id_h = P2pIdentity::generate();
    let id_v = P2pIdentity::generate();
    let c_h = id_h
        .try_establish_stream_with_psk(id_v.pubkey, id_v.session_id, None)
        .unwrap();
    let c_v = id_v
        .try_establish_stream_with_psk(id_h.pubkey, id_h.session_id, None)
        .unwrap();
    let host_seed = [0x44u8; 32];
    let (host_pub, _) = ed25519_sign(&host_seed, b"e2e-abr");

    let th_h = Arc::new(StreamTransportHandle::new(0));
    let th_v = Arc::new(StreamTransportHandle::new(0));
    *th_h.wire_room.write().unwrap() = "e2e-abr-room".to_string();
    *th_v.wire_room.write().unwrap() = "e2e-abr-room".to_string();
    *th_h.local_ed25519_seed.write().unwrap() = Some(host_seed);
    th_h.set_sock_v4(Some(Arc::clone(&sock_h)));
    th_v.set_sock_v4(Some(Arc::clone(&sock_v)));
    th_h.register_peer("bob", c_h, None);
    th_h.set_peer_addr("bob", addr_v);
    th_v.register_peer("alice", c_v, Some(host_pub));
    th_v.set_peer_addr("alice", addr_h);

    let th_h_rx = Arc::clone(&th_h);
    let sock_h_rx = Arc::clone(&sock_h);
    let rx_h = tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_h_rx.recv_from(&mut buf).await {
            th_h_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    });
    let th_v_rx = Arc::clone(&th_v);
    let sock_v_rx = Arc::clone(&sock_v);
    let rx_v = tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_v_rx.recv_from(&mut buf).await {
            th_v_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    });

    let host_ctrl = Arc::new(StreamHostController::new());
    let viewer_ctrl = Arc::new(StreamViewerController::new());
    host_ctrl.attach_transport(Arc::clone(&th_h));
    viewer_ctrl.attach_transport(Arc::clone(&th_v));

    let (sid, mode, dur_secs, seg_ms, _has_hdr, ep, _port, _url) = host_ctrl
        .start_p2p_stream(ffmpeg.clone(), mkv_path.clone(), 750, 720, None, 0.0, None)
        .await
        .expect("start_p2p_stream abr failed");
    assert_eq!(
        mode, "transcode",
        "ABR seamless test requires transcode mode"
    );
    assert_eq!(ep, 1);

    let (_vp, v_token, v_url, _vep, _vstart) = viewer_ctrl
        .start_p2p_viewer(
            sid.clone(),
            "alice".into(),
            dur_secs,
            Some(seg_ms),
            None,
            None,
        )
        .await
        .expect("start_p2p_viewer abr failed");

    // Wait for init + at least 1 segment on viewer before launching mpv.
    let buf_deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    while tokio::time::Instant::now() < buf_deadline {
        if viewer_ctrl.has_init().await && viewer_ctrl.buffered_ahead_ms(0.0).await >= 2_500 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
    assert!(
        viewer_ctrl.has_init().await,
        "viewer never received init.mp4"
    );

    // Trigger mid-stream ABR switch from 750k/720p -> 280k/360p while epoch stays 1!
    host_ctrl
        .adapt_bitrate_in_place(280, 360, 2.0, None)
        .await
        .expect("adapt_bitrate_in_place failed");
    assert_eq!(
        host_ctrl.swarm_stats_snapshot().epoch,
        1,
        "seamless ABR continuation must keep epoch == 1"
    );

    let pipe_name = format!("epilod-e2e-abr-mpv-{}", std::process::id());
    let mut mpv_child = Command::new(&mpv)
        .args([
            "--no-config",
            "--idle=yes",
            "--vo=null",
            "--ao=null",
            "--audio-display=no",
            &format!(r"--input-ipc-server=\\.\pipe\{pipe_name}"),
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .expect("spawn mpv for abr e2e failed");

    let pipe_client = connect_mpv_pipe(&pipe_name).await;
    let (r_half, mut w_half) = tokio::io::split(pipe_client);
    let mut reader = BufReader::new(r_half);
    send_mpv_line(
        &mut w_half,
        r#"{"command":["observe_property",1,"time-pos"],"request_id":100}"#,
    )
    .await;
    for cmd in set_p2p_stream_mpv_props_cmds(1, &v_token, 0.0) {
        send_mpv_line(&mut w_half, &cmd).await;
    }
    send_mpv_line(&mut w_half, &loadfile_cmd(20, &v_url)).await;
    send_mpv_line(&mut w_half, &set_pause_cmd(21, false)).await;

    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    let mut file_loaded_count = 0usize;
    let mut max_time = -1.0f64;
    let mut line = String::new();
    while tokio::time::Instant::now() < deadline {
        let remain = deadline - tokio::time::Instant::now();
        line.clear();
        match tokio::time::timeout(remain, reader.read_line(&mut line)).await {
            Ok(Ok(0)) | Err(_) | Ok(Err(_)) => break,
            Ok(Ok(_)) => {
                let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
                    continue;
                };
                if v.get("event").and_then(|x| x.as_str()) == Some("end-file")
                    && v.get("reason").and_then(|x| x.as_str()) == Some("error")
                {
                    panic!("mpv emitted end-file error across seamless ABR switch: {v}");
                }
                if v.get("event").and_then(|x| x.as_str()) == Some("file-loaded") {
                    file_loaded_count += 1;
                }
                if v.get("event").and_then(|x| x.as_str()) == Some("property-change")
                    && v.get("name").and_then(|x| x.as_str()) == Some("time-pos")
                {
                    if let Some(t) = v.get("data").and_then(|x| x.as_f64()) {
                        if t > max_time {
                            max_time = t;
                        }
                    }
                }
                if file_loaded_count >= 1 && max_time >= 7.5 {
                    break;
                }
            }
        }
    }
    eprintln!(
        "[E2E ABR] file_loaded_count={file_loaded_count}, max_time={max_time:.2}s, epoch={}",
        host_ctrl.swarm_stats_snapshot().epoch
    );
    assert_eq!(
        file_loaded_count, 1,
        "mpv must NOT reload across seamless ABR switch"
    );
    assert!(
        max_time >= 7.5,
        "mpv stalled before crossing seamless ABR handoff boundary (max_time={max_time:.2}s)"
    );
    assert_eq!(
        host_ctrl.swarm_stats_snapshot().epoch,
        1,
        "host epoch must remain 1 across seamless ABR switch"
    );

    let _ = mpv_child.kill().await;
    host_ctrl.stop().await;
    viewer_ctrl.stop().await;
    rx_h.abort();
    rx_v.abort();

    // Stage 2: Deterministic splice proof using production `build_ffmpeg_args`
    // (750k/720p seg0 + 280k/360p seg1 on same init.mp4) verified inside real mpv.exe
    // for BOTH height transitions (720 AND 360), single file-loaded, and ZERO decode errors.
    use crate::stream_host::{
        build_ffmpeg_args, FfmpegCommandSpec, HostEncodeMode, ProbedMediaInfo, StreamEncoderKind,
    };
    use crate::stream_viewer::ViewerSessionMeta;
    use epilod_core::fmp4::{compute_transcode_grid, Fmp4Chunk, Fmp4StreamSplitter};

    let media_720 = ProbedMediaInfo {
        duration_secs: Some(6.0),
        has_video: true,
        video_codec: Some("h264".into()),
        width: 1280,
        height: 720,
        fps_num: 24,
        fps_den: 1,
        has_audio: true,
        audio_codec: Some("aac".into()),
        audio_channels: 2,
        ..Default::default()
    };
    let grid = compute_transcode_grid(24, 1);

    let encode_fmp4 = |target_kbps: u32, max_w: u32, max_h: u32| {
        let ffmpeg = ffmpeg.clone();
        let mkv_path = mkv_path.clone();
        let media = media_720.clone();
        async move {
            let spec = FfmpegCommandSpec {
                input_path: mkv_path,
                mode: HostEncodeMode::Transcode,
                encoder: StreamEncoderKind::Libx264,
                use_d3d11va_decode: false,
                vulkan_libplacebo: false,
                nvenc_tier: crate::stream_host::NvencQualityTier::Compat,
                nvenc_bframes: false,
                target_kbps,
                max_width: max_w,
                max_height: max_h,
                aligned_start_secs: 0.0,
                grid,
                audio_ff_index: None,
                audio_only_tee_port: None,
                media,
            };
            let mut args = build_ffmpeg_args(&spec);
            // Cap input duration to 6s so we deterministically emit 2 complete 3s segments.
            if let Some(pos) = args.iter().position(|a| a == "-i") {
                args.insert(pos, "6".into());
                args.insert(pos, "-t".into());
            }
            let out = Command::new(&ffmpeg)
                .args(&args)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .await
                .expect("production build_ffmpeg_args encode failed");
            assert!(
                out.status.success(),
                "ffmpeg failed: {}",
                String::from_utf8_lossy(&out.stderr)
            );
            let mut splitter = Fmp4StreamSplitter::new();
            let chunks = splitter.push(&out.stdout).expect("split fmp4 failed");
            let mut init = None;
            let mut segs = Vec::new();
            for c in chunks {
                match c {
                    Fmp4Chunk::Init(b) => init = Some(b),
                    Fmp4Chunk::Segment(b) => segs.push(b),
                }
            }
            (init.expect("missing init.mp4"), segs)
        }
    };

    let (hi_init, hi_segs) = encode_fmp4(750, 1280, 720).await;
    let (_lo_init, lo_segs) = encode_fmp4(280, 640, 360).await;
    assert!(
        !hi_segs.is_empty() && lo_segs.len() >= 2,
        "expected hi>=1, lo>=2 segs"
    );

    let splice_viewer = Arc::new(StreamViewerController::new());
    let splice_sid = "abrsplice00000000000000000000001".to_string();
    let (sp_port, sp_token) = splice_viewer
        .start_session(ViewerSessionMeta {
            session_id: splice_sid.clone(),
            epoch: 1,
            epoch_start_seg: 0,
            seg_duration_secs: grid.seg_duration_secs,
            seg_durations_override: None,
            total_segments: 2,
            is_vod: true,
        })
        .await
        .expect("start_session splice failed");
    splice_viewer.push_init(&splice_sid, 1, hi_init).await;
    splice_viewer
        .push_segment(&splice_sid, 1, 0, hi_segs[0].clone())
        .await;
    splice_viewer
        .push_segment(&splice_sid, 1, 1, lo_segs[1].clone())
        .await;
    splice_viewer.mark_eof(&splice_sid, 1).await;

    let sp_url = format!("http://127.0.0.1:{sp_port}/1/stream.m3u8");
    let sp_pipe = format!("epilod-e2e-abr-splice-{}", std::process::id());
    let mut sp_mpv = Command::new(&mpv)
        .args([
            "--no-config",
            "--idle=yes",
            "--vo=null",
            "--ao=null",
            "--audio-display=no",
            "--untimed",
            "--msg-level=vd=v,ffmpeg=warn,cplayer=info",
            &format!(r"--input-ipc-server=\\.\pipe\{sp_pipe}"),
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .expect("spawn splice mpv failed");

    let sp_stderr = sp_mpv.stderr.take().expect("stderr piped");
    let stderr_task = tokio::spawn(async move {
        let mut lines = BufReader::new(sp_stderr).lines();
        let mut errs = Vec::new();
        while let Ok(Some(l)) = lines.next_line().await {
            let lower = l.to_ascii_lowercase();
            if lower.contains("error while decoding") || lower.contains("cabac decode") {
                errs.push(l);
            }
        }
        errs
    });

    let sp_client = connect_mpv_pipe(&sp_pipe).await;
    let (sp_r, mut sp_w) = tokio::io::split(sp_client);
    let mut sp_reader = BufReader::new(sp_r);
    send_mpv_line(
        &mut sp_w,
        r#"{"command":["observe_property",1,"video-params/h"],"request_id":101}"#,
    )
    .await;
    for cmd in set_p2p_stream_mpv_props_cmds(1, &sp_token, 0.0) {
        send_mpv_line(&mut sp_w, &cmd).await;
    }
    send_mpv_line(&mut sp_w, &loadfile_cmd(20, &sp_url)).await;
    send_mpv_line(&mut sp_w, &set_pause_cmd(21, false)).await;

    let mut sp_file_loaded = 0usize;
    let mut observed_heights: Vec<i64> = Vec::new();
    let sp_deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    let mut sp_line = String::new();
    while tokio::time::Instant::now() < sp_deadline {
        let remain = sp_deadline - tokio::time::Instant::now();
        sp_line.clear();
        match tokio::time::timeout(remain, sp_reader.read_line(&mut sp_line)).await {
            Ok(Ok(0)) | Err(_) | Ok(Err(_)) => break,
            Ok(Ok(_)) => {
                let Ok(v) = serde_json::from_str::<serde_json::Value>(sp_line.trim()) else {
                    continue;
                };
                if v.get("event").and_then(|x| x.as_str()) == Some("file-loaded") {
                    sp_file_loaded += 1;
                }
                if v.get("event").and_then(|x| x.as_str()) == Some("property-change")
                    && v.get("name").and_then(|x| x.as_str()) == Some("video-params/h")
                {
                    if let Some(h) = v.get("data").and_then(|x| x.as_i64()) {
                        if !observed_heights.contains(&h) {
                            observed_heights.push(h);
                        }
                    }
                }
                if v.get("event").and_then(|x| x.as_str()) == Some("end-file")
                    && v.get("reason").and_then(|x| x.as_str()) == Some("eof")
                {
                    break;
                }
                if v.get("event").and_then(|x| x.as_str()) == Some("end-file")
                    && v.get("reason").and_then(|x| x.as_str()) == Some("error")
                {
                    panic!("splice mpv emitted end-file error: {v}");
                }
            }
        }
    }
    let _ = sp_mpv.kill().await;
    let decode_errs = stderr_task.await.unwrap_or_default();
    eprintln!(
        "[E2E ABR SPLICE] file_loaded={sp_file_loaded}, heights={observed_heights:?}, decode_errs={}",
        decode_errs.len()
    );
    assert_eq!(sp_file_loaded, 1, "splice must NOT reload mpv");
    assert!(
        observed_heights.contains(&720) && observed_heights.contains(&360),
        "expected mpv to decode BOTH 720 and 360 across splice, got {observed_heights:?}"
    );
    assert!(
        decode_errs.is_empty(),
        "expected ZERO decoder errors across 720p->360p splice, got: {decode_errs:?}"
    );
    splice_viewer.stop().await;

    let _ = fs::remove_dir_all(&tmp_dir);
}

#[derive(Clone, Copy)]
struct WeakLinkProfile {
    label: &'static str,
    seed: u64,
    downlink_kbps: f64,
    queue_bytes: f64,
    burst_loss_rate: f64,
    rev_loss_rate: f64,
    min_rtt_ms: u64,
    max_rtt_ms: u64,
}

#[derive(Default)]
struct ProxyCounters {
    fwd_sent: std::sync::atomic::AtomicU64,
    fwd_dropped: std::sync::atomic::AtomicU64,
    rev_sent: std::sync::atomic::AtomicU64,
    rev_dropped: std::sync::atomic::AtomicU64,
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

/// Deterministic unidirectional UDP token-bucket + Gilbert-Elliott burst loss + jitter proxy.
/// Used to simulate Egyptian ADSL / weak 4G links reproducibly in live E2E tests.
async fn spawn_weak_net_proxy(
    host_addr: std::net::SocketAddr,
    viewer_addr: std::net::SocketAddr,
    profile: WeakLinkProfile,
) -> (
    std::net::SocketAddr,
    std::net::SocketAddr,
    Arc<ProxyCounters>,
    tokio::task::JoinHandle<()>,
    tokio::task::JoinHandle<()>,
) {
    let host_side = Arc::new(
        UdpSocket::bind("127.0.0.1:0")
            .await
            .expect("bind proxy host side"),
    );
    let viewer_side = Arc::new(
        UdpSocket::bind("127.0.0.1:0")
            .await
            .expect("bind proxy viewer side"),
    );
    let host_side_addr = host_side.local_addr().unwrap();
    let viewer_side_addr = viewer_side.local_addr().unwrap();
    let counters = Arc::new(ProxyCounters::default());

    let c_fwd = Arc::clone(&counters);
    let hs_fwd = Arc::clone(&host_side);
    let vs_fwd = Arc::clone(&viewer_side);
    let fwd_task = tokio::spawn(async move {
        let mut rng = DetRng::new(profile.seed);
        let bytes_per_ms = (profile.downlink_kbps * 1000.0 / 8.0) / 1000.0;
        let mut queue_end = tokio::time::Instant::now();
        let mut in_burst = false;
        // 2-state Gilbert-Elliott targeting average `profile.burst_loss_rate`.
        let p_bad_to_good = 0.55;
        let p_good_to_bad = (profile.burst_loss_rate * p_bad_to_good
            / (1.0 - profile.burst_loss_rate))
            .clamp(0.0, 0.5);
        let mut buf = [0u8; 2048];
        while let Ok((n, _src)) = hs_fwd.recv_from(&mut buf).await {
            c_fwd
                .fwd_sent
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            if in_burst {
                if rng.next_f64() < p_bad_to_good {
                    in_burst = false;
                }
            } else if rng.next_f64() < p_good_to_bad {
                in_burst = true;
            }
            if in_burst {
                let seq = c_fwd
                    .fwd_dropped
                    .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
                    + 1;
                if std::env::var_os("EPILOD_250K_FORENSICS").is_some() {
                    let wall_ms = SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_millis();
                    eprintln!(
                        "[250K-P wall={wall_ms}ms] DROP kind=burst drop_n={seq} sent={} len={n}",
                        c_fwd.fwd_sent.load(std::sync::atomic::Ordering::Relaxed)
                    );
                }
                continue;
            }
            let now = tokio::time::Instant::now();
            if queue_end < now {
                queue_end = now;
            }
            let tx_ms = ((n + 28) as f64 / bytes_per_ms).max(0.2);
            let pending_ms = queue_end.saturating_duration_since(now).as_secs_f64() * 1000.0;
            let pending_bytes = pending_ms * bytes_per_ms;
            if pending_bytes + (n as f64) > profile.queue_bytes {
                let seq = c_fwd
                    .fwd_dropped
                    .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
                    + 1;
                if std::env::var_os("EPILOD_250K_FORENSICS").is_some() {
                    let wall_ms = SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_millis();
                    eprintln!("[250K-P wall={wall_ms}ms] DROP kind=queue drop_n={seq} sent={} len={n} pending_ms={pending_ms:.0}", c_fwd.fwd_sent.load(std::sync::atomic::Ordering::Relaxed));
                }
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
    let hs_rev = Arc::clone(&host_side);
    let vs_rev = Arc::clone(&viewer_side);
    let rev_task = tokio::spawn(async move {
        let mut rng = DetRng::new(profile.seed ^ 0xA5A5_5A5A_1234_5678);
        let mut buf = [0u8; 2048];
        while let Ok((n, _src)) = vs_rev.recv_from(&mut buf).await {
            c_rev
                .rev_sent
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            if rng.next_f64() < profile.rev_loss_rate {
                c_rev
                    .rev_dropped
                    .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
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

    (
        host_side_addr,
        viewer_side_addr,
        counters,
        fwd_task,
        rev_task,
    )
}

struct MpvPlaybackMetrics {
    file_loaded: usize,
    max_time: f64,
    rebuffer_events: usize,
    total_rebuffer_ms: u64,
    cached_seek_ms: Option<u64>,
    decode_errs: usize,
}

async fn run_mpv_weak_net_probe(
    mpv_path: &PathBuf,
    pipe_name: &str,
    v_url: &str,
    v_token: &str,
    target_play_secs: f64,
    timeout_secs: u64,
    do_cached_seek: bool,
) -> MpvPlaybackMetrics {
    let mut mpv_child = Command::new(mpv_path)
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
        .expect("spawn mpv failed");

    let stderr = mpv_child.stderr.take().expect("stderr piped");
    let stderr_task = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        let mut errs = 0usize;
        while let Ok(Some(l)) = lines.next_line().await {
            let lower = l.to_ascii_lowercase();
            if lower.contains("error while decoding") || lower.contains("cabac decode") {
                errs += 1;
            }
        }
        errs
    });

    let client = connect_mpv_pipe(pipe_name).await;
    let (r_half, mut w_half) = tokio::io::split(client);
    let mut reader = BufReader::new(r_half);
    send_mpv_line(
        &mut w_half,
        r#"{"command":["observe_property",1,"time-pos"],"request_id":100}"#,
    )
    .await;
    send_mpv_line(
        &mut w_half,
        r#"{"command":["observe_property",2,"paused-for-cache"],"request_id":101}"#,
    )
    .await;
    for cmd in set_p2p_stream_mpv_props_cmds(1, v_token, 0.0) {
        send_mpv_line(&mut w_half, &cmd).await;
    }
    send_mpv_line(&mut w_half, &loadfile_cmd(20, v_url)).await;
    send_mpv_line(&mut w_half, &set_pause_cmd(21, false)).await;

    let deadline = tokio::time::Instant::now() + Duration::from_secs(timeout_secs);
    let mut file_loaded = 0usize;
    let mut max_time = -1.0f64;
    let mut rebuffer_events = 0usize;
    let mut rebuffer_start: Option<tokio::time::Instant> = None;
    let mut total_rebuffer_ms = 0u64;
    let mut seek_sent_at: Option<tokio::time::Instant> = None;
    let mut cached_seek_ms: Option<u64> = None;
    let mut line = String::new();
    while tokio::time::Instant::now() < deadline {
        let remain = deadline - tokio::time::Instant::now();
        line.clear();
        match tokio::time::timeout(remain, reader.read_line(&mut line)).await {
            Ok(Ok(0)) | Err(_) | Ok(Err(_)) => break,
            Ok(Ok(_)) => {
                let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
                    continue;
                };
                if v.get("event").and_then(|x| x.as_str()) == Some("file-loaded") {
                    file_loaded += 1;
                }
                if v.get("event").and_then(|x| x.as_str()) == Some("end-file")
                    && v.get("reason").and_then(|x| x.as_str()) == Some("error")
                {
                    panic!("mpv emitted end-file error: {v}");
                }
                if v.get("event").and_then(|x| x.as_str()) == Some("property-change") {
                    match v.get("name").and_then(|x| x.as_str()) {
                        Some("paused-for-cache") => {
                            if v.get("data").and_then(|x| x.as_bool()) == Some(true) {
                                // Only count mid-playback rebuffer once playback actually began.
                                if max_time >= 0.5
                                    && seek_sent_at.is_none()
                                    && rebuffer_start.is_none()
                                {
                                    rebuffer_events += 1;
                                    rebuffer_start = Some(tokio::time::Instant::now());
                                    if std::env::var_os("EPILOD_ABR_FORENSICS").is_some() {
                                        let wall_ms = std::time::SystemTime::now()
                                            .duration_since(std::time::UNIX_EPOCH)
                                            .unwrap_or_default()
                                            .as_millis();
                                        eprintln!(
                                            "[ABR-MPV wall={wall_ms}ms] REBUF-START pipe={pipe_name} ev={rebuffer_events} max_time={max_time:.2}s"
                                        );
                                    }
                                }
                            } else if let Some(st) = rebuffer_start.take() {
                                let d = st.elapsed().as_millis() as u64;
                                total_rebuffer_ms += d;
                                if std::env::var_os("EPILOD_ABR_FORENSICS").is_some() {
                                    let wall_ms = std::time::SystemTime::now()
                                        .duration_since(std::time::UNIX_EPOCH)
                                        .unwrap_or_default()
                                        .as_millis();
                                    eprintln!(
                                        "[ABR-MPV wall={wall_ms}ms] REBUF-END pipe={pipe_name} dur_ms={d} total_ms={total_rebuffer_ms} max_time={max_time:.2}s"
                                    );
                                }
                            }
                        }
                        Some("time-pos") => {
                            if let Some(t) = v.get("data").and_then(|x| x.as_f64()) {
                                if let Some(st) = seek_sent_at {
                                    if t <= 1.2 {
                                        cached_seek_ms = Some(st.elapsed().as_millis() as u64);
                                        break;
                                    }
                                } else {
                                    if t > max_time {
                                        max_time = t;
                                    }
                                    if max_time >= target_play_secs {
                                        if do_cached_seek {
                                            seek_sent_at = Some(tokio::time::Instant::now());
                                            send_mpv_line(&mut w_half, &seek_absolute_cmd(30, 0.2))
                                                .await;
                                        } else {
                                            break;
                                        }
                                    }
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
        total_rebuffer_ms += st.elapsed().as_millis() as u64;
    }
    let _ = mpv_child.kill().await;
    let decode_errs = stderr_task.await.unwrap_or(0);
    MpvPlaybackMetrics {
        file_loaded,
        max_time,
        rebuffer_events,
        total_rebuffer_ms,
        cached_seek_ms,
        decode_errs,
    }
}

async fn make_24s_test_mkv(ffmpeg: &std::path::Path, out_path: &std::path::Path) {
    let gen = Command::new(ffmpeg)
        .args([
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1280x720:rate=24:duration=24",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=24",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-b:v",
            "2500k",
            "-maxrate",
            "2500k",
            "-bufsize",
            "5000k",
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
        .expect("ffmpeg 24s mkv gen failed");
    assert!(
        gen.status.success(),
        "ffmpeg 24s mkv gen failed: {:?}",
        String::from_utf8_lossy(&gen.stderr)
    );
}

fn locate_bundled_bins() -> Option<(PathBuf, PathBuf)> {
    let mpv_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("mpv");
    let ffmpeg = mpv_dir.join("ffmpeg.exe");
    let mpv = mpv_dir.join("mpv.exe");
    if ffmpeg.is_file() && mpv.is_file() {
        Some((ffmpeg, mpv))
    } else {
        eprintln!("Skipping weak-net E2E: ffmpeg.exe or mpv.exe missing.");
        None
    }
}

#[tokio::test]
async fn regression_egyptian_adsl_weak_net_zero_stall_live_e2e() {
    let _e2e_guard = LIVE_E2E_SERIAL.lock().await;
    let Some((ffmpeg, mpv)) = locate_bundled_bins() else {
        return;
    };
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis();
    let tmp_dir = std::env::temp_dir().join(format!("epilod-adsl-e2e-{stamp}"));
    fs::create_dir_all(&tmp_dir).unwrap();
    let mkv_path = tmp_dir.join("adsl24.mkv");
    make_24s_test_mkv(&ffmpeg, &mkv_path).await;

    let sock_h = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let sock_v = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let addr_h = sock_h.local_addr().unwrap();
    let addr_v = sock_v.local_addr().unwrap();
    let profile = WeakLinkProfile {
        label: "ADSL-700k",
        seed: 0xE10D_AD51_0000_0001,
        downlink_kbps: 700.0,
        queue_bytes: 28_000.0,
        burst_loss_rate: 0.05,
        rev_loss_rate: 0.02,
        min_rtt_ms: 70,
        max_rtt_ms: 120,
    };
    let (p_h, p_v, counters, fwd_t, rev_t) = spawn_weak_net_proxy(addr_h, addr_v, profile).await;

    let id_h = P2pIdentity::generate();
    let id_v = P2pIdentity::generate();
    let c_h = id_h
        .try_establish_stream_with_psk(id_v.pubkey, id_v.session_id, None)
        .unwrap();
    let c_v = id_v
        .try_establish_stream_with_psk(id_h.pubkey, id_h.session_id, None)
        .unwrap();
    let host_seed = [0x51u8; 32];
    let (host_pub, _) = ed25519_sign(&host_seed, b"e2e-adsl");

    let th_h = Arc::new(StreamTransportHandle::new(0));
    let th_v = Arc::new(StreamTransportHandle::new(0));
    *th_h.wire_room.write().unwrap() = "e2e-adsl-room".to_string();
    *th_v.wire_room.write().unwrap() = "e2e-adsl-room".to_string();
    *th_h.local_ed25519_seed.write().unwrap() = Some(host_seed);
    th_h.set_voice_active(true);
    th_h.set_sock_v4(Some(Arc::clone(&sock_h)));
    th_v.set_sock_v4(Some(Arc::clone(&sock_v)));
    th_h.register_peer("viewer_a", c_h, None);
    th_h.set_peer_addr("viewer_a", p_h);
    th_v.register_peer("host", c_v, Some(host_pub));
    th_v.set_peer_addr("host", p_v);

    let th_h_rx = Arc::clone(&th_h);
    let sock_h_rx = Arc::clone(&sock_h);
    let rx_h = tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_h_rx.recv_from(&mut buf).await {
            th_h_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    });
    let th_v_rx = Arc::clone(&th_v);
    let sock_v_rx = Arc::clone(&sock_v);
    let rx_v = tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_v_rx.recv_from(&mut buf).await {
            th_v_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    });

    let host_ctrl = Arc::new(StreamHostController::new());
    let viewer_ctrl = Arc::new(StreamViewerController::new());
    let h_log = Arc::new(std::sync::Mutex::new(
        epilod_core::logging::RingLogger::new(None, 4096),
    ));
    let v_log = Arc::new(std::sync::Mutex::new(
        epilod_core::logging::RingLogger::new(None, 4096),
    ));
    host_ctrl.attach_logger(Arc::clone(&h_log));
    viewer_ctrl.attach_logger(Arc::clone(&v_log));
    host_ctrl.attach_transport(Arc::clone(&th_h));
    viewer_ctrl.attach_transport(Arc::clone(&th_v));

    let (sid, mode, dur_secs, seg_ms, _has_hdr, _ep, _port, _url) = host_ctrl
        .start_p2p_stream(ffmpeg.clone(), mkv_path.clone(), 750, 720, None, 0.0, None)
        .await
        .expect("start_p2p_stream adsl failed");
    assert_eq!(mode, "transcode");

    let (_vp, v_token, v_url, _vep, _vstart) = viewer_ctrl
        .start_p2p_viewer(
            sid.clone(),
            "host".into(),
            dur_secs,
            Some(seg_ms),
            None,
            None,
        )
        .await
        .expect("start_p2p_viewer adsl failed");

    let start_wait = tokio::time::Instant::now();
    let buf_deadline = start_wait + Duration::from_secs(20);
    while tokio::time::Instant::now() < buf_deadline {
        if viewer_ctrl.has_init().await && viewer_ctrl.buffered_ahead_ms(0.0).await >= 4_500 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
    let buf_ms = start_wait.elapsed().as_millis() as u64;
    assert!(
        viewer_ctrl.has_init().await,
        "ADSL viewer never got init.mp4"
    );

    let pipe_name = format!("epilod-e2e-adsl-{}", std::process::id());
    let metrics = run_mpv_weak_net_probe(&mpv, &pipe_name, &v_url, &v_token, 12.0, 40, true).await;
    let fwd_sent = counters.fwd_sent.load(std::sync::atomic::Ordering::Relaxed);
    let fwd_dropped = counters
        .fwd_dropped
        .load(std::sync::atomic::Ordering::Relaxed);
    let segs = viewer_ctrl.buffered_segment_count().await;
    eprintln!(
        "[E2E {}] buf_2500={}ms, fwd_sent={fwd_sent}, fwd_dropped={fwd_dropped} ({:.1}%), segs={segs}, file_loaded={}, max_time={:.2}s, rebuffers={}, rebuffer_ms={}, cached_seek={:?}ms, decode_errs={}",
        profile.label,
        buf_ms,
        if fwd_sent > 0 { fwd_dropped as f64 * 100.0 / fwd_sent as f64 } else { 0.0 },
        metrics.file_loaded,
        metrics.max_time,
        metrics.rebuffer_events,
        metrics.total_rebuffer_ms,
        metrics.cached_seek_ms,
        metrics.decode_errs,
    );
    for (tag, lg) in [("H", &h_log), ("V", &v_log)] {
        if let Ok(g) = lg.lock() {
            for e in g.snapshot(20).entries {
                eprintln!("  [{tag}] {}: {}", e.target, e.message);
            }
        }
    }

    assert_eq!(metrics.file_loaded, 1, "ADSL viewer must not reload mpv");
    assert_eq!(
        metrics.decode_errs, 0,
        "ADSL viewer must have 0 decode errors"
    );
    assert!(
        metrics.max_time >= 12.0,
        "ADSL viewer stalled before 12s (max_time={:.2}s)",
        metrics.max_time
    );
    assert!(
        metrics.total_rebuffer_ms <= 250 && metrics.rebuffer_events <= 1,
        "ADSL viewer must not stall mid-playback (got {}ms across {} events)",
        metrics.total_rebuffer_ms,
        metrics.rebuffer_events
    );
    assert!(
        metrics.cached_seek_ms.is_some_and(|ms| ms < 1_500),
        "expected cached backward seek < 1500ms, got {:?}",
        metrics.cached_seek_ms
    );

    host_ctrl.stop().await;
    viewer_ctrl.stop().await;
    rx_h.abort();
    rx_v.abort();
    fwd_t.abort();
    rev_t.abort();
    let _ = fs::remove_dir_all(&tmp_dir);
}

#[tokio::test]
async fn regression_mixed_speed_multi_viewer_zero_starvation_live_e2e() {
    let _e2e_guard = LIVE_E2E_SERIAL.lock().await;
    let Some((ffmpeg, mpv)) = locate_bundled_bins() else {
        return;
    };
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis();
    let tmp_dir = std::env::temp_dir().join(format!("epilod-mixed-e2e-{stamp}"));
    fs::create_dir_all(&tmp_dir).unwrap();
    let mkv_path = tmp_dir.join("mixed24.mkv");
    make_24s_test_mkv(&ffmpeg, &mkv_path).await;

    let sock_h = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let sock_a = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let sock_b = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let addr_h = sock_h.local_addr().unwrap();
    let addr_a = sock_a.local_addr().unwrap();
    let addr_b = sock_b.local_addr().unwrap();

    let prof_a = WeakLinkProfile {
        label: "A-ADSL-700k",
        seed: 0xE10D_000A_0000_0002,
        downlink_kbps: 700.0,
        queue_bytes: 28_000.0,
        burst_loss_rate: 0.05,
        rev_loss_rate: 0.02,
        min_rtt_ms: 70,
        max_rtt_ms: 120,
    };
    let prof_b = WeakLinkProfile {
        label: "B-4G-220k",
        seed: 0xE10D_000B_0000_0003,
        downlink_kbps: 220.0,
        queue_bytes: 14_000.0,
        burst_loss_rate: 0.08,
        rev_loss_rate: 0.04,
        min_rtt_ms: 150,
        max_rtt_ms: 240,
    };
    let (pa_h, pa_v, cnt_a, fa_t, ra_t) = spawn_weak_net_proxy(addr_h, addr_a, prof_a).await;
    let (pb_h, pb_v, cnt_b, fb_t, rb_t) = spawn_weak_net_proxy(addr_h, addr_b, prof_b).await;

    let id_h = P2pIdentity::generate();
    let id_a = P2pIdentity::generate();
    let id_b = P2pIdentity::generate();
    let c_ha = id_h
        .try_establish_stream_with_psk(id_a.pubkey, id_a.session_id, None)
        .unwrap();
    let c_ah = id_a
        .try_establish_stream_with_psk(id_h.pubkey, id_h.session_id, None)
        .unwrap();
    let c_hb = id_h
        .try_establish_stream_with_psk(id_b.pubkey, id_b.session_id, None)
        .unwrap();
    let c_bh = id_b
        .try_establish_stream_with_psk(id_h.pubkey, id_h.session_id, None)
        .unwrap();
    let host_seed = [0x61u8; 32];
    let (host_pub, _) = ed25519_sign(&host_seed, b"e2e-mixed");

    let th_h = Arc::new(StreamTransportHandle::new(0));
    let th_a = Arc::new(StreamTransportHandle::new(0));
    let th_b = Arc::new(StreamTransportHandle::new(0));
    *th_h.wire_room.write().unwrap() = "e2e-mixed-room".to_string();
    *th_a.wire_room.write().unwrap() = "e2e-mixed-room".to_string();
    *th_b.wire_room.write().unwrap() = "e2e-mixed-room".to_string();
    *th_h.local_ed25519_seed.write().unwrap() = Some(host_seed);
    th_h.set_voice_active(true);
    th_h.set_sock_v4(Some(Arc::clone(&sock_h)));
    th_a.set_sock_v4(Some(Arc::clone(&sock_a)));
    th_b.set_sock_v4(Some(Arc::clone(&sock_b)));
    // Host <-> A and Host <-> B only (NO direct A <-> B mesh, simulating CGNAT).
    th_h.register_peer("viewer_a", c_ha, None);
    th_h.set_peer_addr("viewer_a", pa_h);
    th_h.register_peer("viewer_b", c_hb, None);
    th_h.set_peer_addr("viewer_b", pb_h);
    th_a.register_peer("host", c_ah, Some(host_pub));
    th_a.set_peer_addr("host", pa_v);
    th_b.register_peer("host", c_bh, Some(host_pub));
    th_b.set_peer_addr("host", pb_v);

    let th_h_rx = Arc::clone(&th_h);
    let sh_rx = Arc::clone(&sock_h);
    let rx_h = tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sh_rx.recv_from(&mut buf).await {
            th_h_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    });
    let th_a_rx = Arc::clone(&th_a);
    let sa_rx = Arc::clone(&sock_a);
    let rx_a = tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sa_rx.recv_from(&mut buf).await {
            th_a_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    });
    let th_b_rx = Arc::clone(&th_b);
    let sb_rx = Arc::clone(&sock_b);
    let rx_b = tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sb_rx.recv_from(&mut buf).await {
            th_b_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    });

    let host_ctrl = Arc::new(StreamHostController::new());
    let va_ctrl = Arc::new(StreamViewerController::new());
    let vb_ctrl = Arc::new(StreamViewerController::new());
    let h_log = Arc::new(std::sync::Mutex::new(
        epilod_core::logging::RingLogger::new(None, 4096),
    ));
    let va_log = Arc::new(std::sync::Mutex::new(
        epilod_core::logging::RingLogger::new(None, 4096),
    ));
    let vb_log = Arc::new(std::sync::Mutex::new(
        epilod_core::logging::RingLogger::new(None, 4096),
    ));
    host_ctrl.attach_logger(Arc::clone(&h_log));
    va_ctrl.attach_logger(Arc::clone(&va_log));
    vb_ctrl.attach_logger(Arc::clone(&vb_log));
    host_ctrl.attach_transport(Arc::clone(&th_h));
    va_ctrl.attach_transport(Arc::clone(&th_a));
    vb_ctrl.attach_transport(Arc::clone(&th_b));

    let (sid, mode, dur_secs, seg_ms, _has_hdr, _ep, _port, _url) = host_ctrl
        .start_p2p_stream(ffmpeg.clone(), mkv_path.clone(), 750, 720, None, 0.0, None)
        .await
        .expect("start_p2p_stream mixed failed");
    assert_eq!(mode, "transcode");

    let (_vpa, va_token, va_url, _vepa, _vsa) = va_ctrl
        .start_p2p_viewer(
            sid.clone(),
            "host".into(),
            dur_secs,
            Some(seg_ms),
            None,
            None,
        )
        .await
        .expect("start_p2p_viewer A failed");
    let (_vpb, _vb_token, _vb_url, _vepb, _vsb) = vb_ctrl
        .start_p2p_viewer(
            sid.clone(),
            "host".into(),
            dur_secs,
            Some(seg_ms),
            None,
            None,
        )
        .await
        .expect("start_p2p_viewer B failed");

    let start_wait = tokio::time::Instant::now();
    let buf_deadline = start_wait + Duration::from_secs(25);
    while tokio::time::Instant::now() < buf_deadline {
        if va_ctrl.has_init().await && va_ctrl.buffered_ahead_ms(0.0).await >= 4_500 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
    let va_buf_ms = start_wait.elapsed().as_millis() as u64;
    assert!(va_ctrl.has_init().await, "Viewer A never got init.mp4");

    let pipe_a = format!("epilod-e2e-mixed-a-{}", std::process::id());
    let ma = run_mpv_weak_net_probe(&mpv, &pipe_a, &va_url, &va_token, 10.0, 40, false).await;

    // Allow slow Viewer B (220 kbps) up to 40s after fast Viewer A finishes to prove it
    // completes initial seg=0 plus post-ABR 110k/240p segments without deadlock or flooding.
    let vb_deadline = tokio::time::Instant::now() + Duration::from_secs(40);
    while tokio::time::Instant::now() < vb_deadline {
        if vb_ctrl.buffered_segment_count().await >= 3 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    let va_fwd = cnt_a.fwd_sent.load(std::sync::atomic::Ordering::Relaxed);
    let va_drop = cnt_a.fwd_dropped.load(std::sync::atomic::Ordering::Relaxed);
    let vb_fwd = cnt_b.fwd_sent.load(std::sync::atomic::Ordering::Relaxed);
    let vb_drop = cnt_b.fwd_dropped.load(std::sync::atomic::Ordering::Relaxed);
    let vb_drop_pct = if vb_fwd > 0 {
        vb_drop as f64 * 100.0 / vb_fwd as f64
    } else {
        0.0
    };
    let va_segs = va_ctrl.buffered_segment_count().await;
    let vb_segs = vb_ctrl.buffered_segment_count().await;
    let vb_init = vb_ctrl.has_init().await;
    let vb_bm = vb_ctrl.get_have_bitmap(0).await;
    eprintln!(
        "[E2E MIXED-A] buf_2500={va_buf_ms}ms, fwd_sent={va_fwd}, fwd_dropped={va_drop} ({:.1}%), segs={va_segs}, file_loaded={}, max_time={:.2}s, rebuffers={}, rebuffer_ms={}, decode_errs={}",
        if va_fwd > 0 { va_drop as f64 * 100.0 / va_fwd as f64 } else { 0.0 },
        ma.file_loaded,
        ma.max_time,
        ma.rebuffer_events,
        ma.total_rebuffer_ms,
        ma.decode_errs,
    );
    eprintln!(
        "[E2E MIXED-B] init={vb_init}, fwd_sent={vb_fwd}, fwd_dropped={vb_drop} ({vb_drop_pct:.1}%), segs={vb_segs}, have_bm={vb_bm:08b}",
    );
    for (tag, lg) in [("H", &h_log), ("VA", &va_log), ("VB", &vb_log)] {
        if let Ok(g) = lg.lock() {
            for e in g.snapshot(20).entries {
                eprintln!("  [{tag}] {}: {}", e.target, e.message);
            }
        }
    }

    assert_eq!(ma.file_loaded, 1, "Viewer A must not reload mpv");
    assert_eq!(ma.decode_errs, 0, "Viewer A must have 0 decode errors");
    assert!(
        ma.max_time >= 10.0,
        "Viewer A starved/stalled before 10s (max_time={:.2}s)",
        ma.max_time
    );
    assert!(
        ma.total_rebuffer_ms <= 600 && ma.rebuffer_events <= 1,
        "Viewer A must not starve due to slow Viewer B (got {}ms across {} events)",
        ma.total_rebuffer_ms,
        ma.rebuffer_events
    );
    assert!(vb_init, "Viewer B must receive init.mp4");
    assert!(
        vb_drop_pct < 35.0,
        "Viewer B router flooded! fwd_drop_pct={vb_drop_pct:.1}% (expected < 35%)"
    );
    assert!(
        vb_segs >= 3,
        "Viewer B should receive >= 3 segments without stalling (got {vb_segs})"
    );

    host_ctrl.stop().await;
    va_ctrl.stop().await;
    vb_ctrl.stop().await;
    rx_h.abort();
    rx_a.abort();
    rx_b.abort();
    fa_t.abort();
    ra_t.abort();
    fb_t.abort();
    rb_t.abort();
    let _ = fs::remove_dir_all(&tmp_dir);
}

#[tokio::test]
async fn regression_quarter_mbps_250k_host_uplink_smooth_movie_live_e2e() {
    let _e2e_guard = LIVE_E2E_SERIAL.lock().await;
    let Some((ffmpeg, mpv)) = locate_bundled_bins() else {
        return;
    };
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis();
    let tmp_dir = std::env::temp_dir().join(format!("epilod-250k-e2e-{stamp}"));
    fs::create_dir_all(&tmp_dir).unwrap();
    let mkv_path = tmp_dir.join("ultra24.mkv");
    make_24s_test_mkv(&ffmpeg, &mkv_path).await;

    let sock_h = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let sock_v = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let addr_h = sock_h.local_addr().unwrap();
    let addr_v = sock_v.local_addr().unwrap();
    let profile = WeakLinkProfile {
        label: "HOST-250k-UL",
        seed: 0xE10D_0250_0000_0001,
        downlink_kbps: 250.0,
        queue_bytes: 16_000.0,
        burst_loss_rate: 0.04,
        rev_loss_rate: 0.02,
        min_rtt_ms: 80,
        max_rtt_ms: 140,
    };
    let (p_h, p_v, counters, fwd_t, rev_t) = spawn_weak_net_proxy(addr_h, addr_v, profile).await;

    let id_h = P2pIdentity::generate();
    let id_v = P2pIdentity::generate();
    let c_h = id_h
        .try_establish_stream_with_psk(id_v.pubkey, id_v.session_id, None)
        .unwrap();
    let c_v = id_v
        .try_establish_stream_with_psk(id_h.pubkey, id_h.session_id, None)
        .unwrap();
    let host_seed = [0x61u8; 32];
    let (host_pub, _) = ed25519_sign(&host_seed, b"e2e-250k");

    let th_h = Arc::new(StreamTransportHandle::new(0));
    let th_v = Arc::new(StreamTransportHandle::new(0));
    *th_h.wire_room.write().unwrap() = "e2e-250k-room".to_string();
    *th_v.wire_room.write().unwrap() = "e2e-250k-room".to_string();
    *th_h.local_ed25519_seed.write().unwrap() = Some(host_seed);
    th_h.set_voice_active(true);
    th_h.set_sock_v4(Some(Arc::clone(&sock_h)));
    th_v.set_sock_v4(Some(Arc::clone(&sock_v)));
    th_h.register_peer("viewer_a", c_h, None);
    th_h.set_peer_addr("viewer_a", p_h);
    th_v.register_peer("host", c_v, Some(host_pub));
    th_v.set_peer_addr("host", p_v);

    let th_h_rx = Arc::clone(&th_h);
    let sock_h_rx = Arc::clone(&sock_h);
    let rx_h = tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_h_rx.recv_from(&mut buf).await {
            th_h_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    });
    let th_v_rx = Arc::clone(&th_v);
    let sock_v_rx = Arc::clone(&sock_v);
    let rx_v = tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_v_rx.recv_from(&mut buf).await {
            th_v_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    });

    let host_ctrl = Arc::new(StreamHostController::new());
    let viewer_ctrl = Arc::new(StreamViewerController::new());
    let h_log = Arc::new(std::sync::Mutex::new(
        epilod_core::logging::RingLogger::new(None, 4096),
    ));
    let v_log = Arc::new(std::sync::Mutex::new(
        epilod_core::logging::RingLogger::new(None, 4096),
    ));
    host_ctrl.attach_logger(Arc::clone(&h_log));
    viewer_ctrl.attach_logger(Arc::clone(&v_log));
    host_ctrl.attach_transport(Arc::clone(&th_h));
    viewer_ctrl.attach_transport(Arc::clone(&th_v));

    // Cold-start at 750k/720p with unknown upload (0) to exercise real-time ABR landing onto 110k/80k.
    let (sid, mode, dur_secs, seg_ms, _has_hdr, _ep, _port, _url) = host_ctrl
        .start_p2p_stream(ffmpeg.clone(), mkv_path.clone(), 750, 720, None, 0.0, None)
        .await
        .expect("start_p2p_stream 250k failed");
    assert_eq!(mode, "transcode");

    let (_vp, v_token, v_url, _vep, _vstart) = viewer_ctrl
        .start_p2p_viewer(
            sid.clone(),
            "host".into(),
            dur_secs,
            Some(seg_ms),
            None,
            None,
        )
        .await
        .expect("start_p2p_viewer 250k failed");

    let start_wait = tokio::time::Instant::now();
    let buf_deadline = start_wait + Duration::from_secs(35);
    while tokio::time::Instant::now() < buf_deadline {
        if viewer_ctrl.has_init().await && viewer_ctrl.buffered_ahead_ms(0.0).await >= 4_500 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let buf_ms = start_wait.elapsed().as_millis() as u64;
    assert!(
        viewer_ctrl.has_init().await,
        "250k viewer never got init.mp4"
    );

    let pipe_name = format!("epilod-e2e-250k-{}", std::process::id());
    let metrics = run_mpv_weak_net_probe(&mpv, &pipe_name, &v_url, &v_token, 12.0, 55, false).await;
    let fwd_sent = counters.fwd_sent.load(std::sync::atomic::Ordering::Relaxed);
    let fwd_dropped = counters
        .fwd_dropped
        .load(std::sync::atomic::Ordering::Relaxed);
    let fwd_drop_pct = if fwd_sent > 0 {
        fwd_dropped as f64 * 100.0 / fwd_sent as f64
    } else {
        0.0
    };
    let segs = viewer_ctrl.buffered_segment_count().await;
    eprintln!(
        "[E2E {}] buf_4500={}ms, fwd_sent={fwd_sent}, fwd_dropped={fwd_dropped} ({fwd_drop_pct:.1}%), segs={segs}, file_loaded={}, max_time={:.2}s, rebuffers={}, rebuffer_ms={}, decode_errs={}",
        profile.label,
        buf_ms,
        metrics.file_loaded,
        metrics.max_time,
        metrics.rebuffer_events,
        metrics.total_rebuffer_ms,
        metrics.decode_errs,
    );
    for (tag, lg) in [("H", &h_log), ("V", &v_log)] {
        if let Ok(g) = lg.lock() {
            for e in g.snapshot(20).entries {
                eprintln!("  [{tag}] {}: {}", e.target, e.message);
            }
        }
    }

    assert_eq!(metrics.file_loaded, 1, "250k viewer must not reload mpv");
    assert_eq!(
        metrics.decode_errs, 0,
        "250k viewer must have 0 decode errors"
    );
    assert!(
        metrics.max_time >= 12.0,
        "250k viewer stalled before 12s (max_time={:.2}s)",
        metrics.max_time
    );
    assert!(
        metrics.total_rebuffer_ms <= 400 && metrics.rebuffer_events <= 1,
        "250k viewer must stay smooth mid-playback (got {}ms across {} events)",
        metrics.total_rebuffer_ms,
        metrics.rebuffer_events
    );
    assert!(
        fwd_drop_pct < 25.0,
        "250k host uplink flooded! fwd_drop_pct={fwd_drop_pct:.1}% (expected < 25%)"
    );

    host_ctrl.stop().await;
    viewer_ctrl.stop().await;
    rx_h.abort();
    rx_v.abort();
    fwd_t.abort();
    rev_t.abort();
    let _ = fs::remove_dir_all(&tmp_dir);
}

#[tokio::test]
async fn regression_dual_tier_simulcast_keeps_fast_viewer_hd_while_slow_viewer_stays_smooth_live_e2e(
) {
    let _e2e_guard = LIVE_E2E_SERIAL.lock().await;
    let Some((ffmpeg, mpv)) = locate_bundled_bins() else {
        return;
    };
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis();
    let tmp_dir = std::env::temp_dir().join(format!("epilod-dualtier-e2e-{stamp}"));
    fs::create_dir_all(&tmp_dir).unwrap();
    let mkv_path = tmp_dir.join("dualtier24.mkv");
    make_24s_test_mkv(&ffmpeg, &mkv_path).await;

    let sock_h = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let sock_a = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let sock_b = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let addr_h = sock_h.local_addr().unwrap();
    let addr_a = sock_a.local_addr().unwrap();
    let addr_b = sock_b.local_addr().unwrap();

    let prof_a = WeakLinkProfile {
        label: "DT-A-1200k",
        seed: 0xE10D_00D1_0000_0001,
        downlink_kbps: 1_200.0,
        queue_bytes: 48_000.0,
        burst_loss_rate: 0.03,
        rev_loss_rate: 0.01,
        min_rtt_ms: 40,
        max_rtt_ms: 70,
    };
    let prof_b = WeakLinkProfile {
        label: "DT-B-220k",
        seed: 0xE10D_00D2_0000_0002,
        downlink_kbps: 220.0,
        queue_bytes: 14_000.0,
        burst_loss_rate: 0.08,
        rev_loss_rate: 0.04,
        min_rtt_ms: 150,
        max_rtt_ms: 240,
    };
    let (pa_h, pa_v, cnt_a, fa_t, ra_t) = spawn_weak_net_proxy(addr_h, addr_a, prof_a).await;
    let (pb_h, pb_v, cnt_b, fb_t, rb_t) = spawn_weak_net_proxy(addr_h, addr_b, prof_b).await;

    let id_h = P2pIdentity::generate();
    let id_a = P2pIdentity::generate();
    let id_b = P2pIdentity::generate();
    let c_ha = id_h
        .try_establish_stream_with_psk(id_a.pubkey, id_a.session_id, None)
        .unwrap();
    let c_ah = id_a
        .try_establish_stream_with_psk(id_h.pubkey, id_h.session_id, None)
        .unwrap();
    let c_hb = id_h
        .try_establish_stream_with_psk(id_b.pubkey, id_b.session_id, None)
        .unwrap();
    let c_bh = id_b
        .try_establish_stream_with_psk(id_h.pubkey, id_h.session_id, None)
        .unwrap();
    let host_seed = [0x71u8; 32];
    let (host_pub, _) = ed25519_sign(&host_seed, b"e2e-dualtier");

    let th_h = Arc::new(StreamTransportHandle::new(0));
    let th_a = Arc::new(StreamTransportHandle::new(0));
    let th_b = Arc::new(StreamTransportHandle::new(0));
    *th_h.wire_room.write().unwrap() = "e2e-dualtier-room".to_string();
    *th_a.wire_room.write().unwrap() = "e2e-dualtier-room".to_string();
    *th_b.wire_room.write().unwrap() = "e2e-dualtier-room".to_string();
    *th_h.local_ed25519_seed.write().unwrap() = Some(host_seed);
    th_h.set_voice_active(true);
    th_h.set_sock_v4(Some(Arc::clone(&sock_h)));
    th_a.set_sock_v4(Some(Arc::clone(&sock_a)));
    th_b.set_sock_v4(Some(Arc::clone(&sock_b)));
    th_h.register_peer("viewer_a", c_ha, None);
    th_h.set_peer_addr("viewer_a", pa_h);
    th_h.register_peer("viewer_b", c_hb, None);
    th_h.set_peer_addr("viewer_b", pb_h);
    th_a.register_peer("host", c_ah, Some(host_pub));
    th_a.set_peer_addr("host", pa_v);
    th_b.register_peer("host", c_bh, Some(host_pub));
    th_b.set_peer_addr("host", pb_v);

    let th_h_rx = Arc::clone(&th_h);
    let sh_rx = Arc::clone(&sock_h);
    let rx_h = tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sh_rx.recv_from(&mut buf).await {
            th_h_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    });
    let th_a_rx = Arc::clone(&th_a);
    let sa_rx = Arc::clone(&sock_a);
    let rx_a = tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sa_rx.recv_from(&mut buf).await {
            th_a_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    });
    let th_b_rx = Arc::clone(&th_b);
    let sb_rx = Arc::clone(&sock_b);
    let rx_b = tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sb_rx.recv_from(&mut buf).await {
            th_b_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    });

    let host_ctrl = Arc::new(StreamHostController::new());
    let va_ctrl = Arc::new(StreamViewerController::new());
    let vb_ctrl = Arc::new(StreamViewerController::new());
    let h_log = Arc::new(std::sync::Mutex::new(
        epilod_core::logging::RingLogger::new(None, 4096),
    ));
    let va_log = Arc::new(std::sync::Mutex::new(
        epilod_core::logging::RingLogger::new(None, 4096),
    ));
    let vb_log = Arc::new(std::sync::Mutex::new(
        epilod_core::logging::RingLogger::new(None, 4096),
    ));
    host_ctrl.attach_logger(Arc::clone(&h_log));
    va_ctrl.attach_logger(Arc::clone(&va_log));
    vb_ctrl.attach_logger(Arc::clone(&vb_log));
    host_ctrl.attach_transport(Arc::clone(&th_h));
    va_ctrl.attach_transport(Arc::clone(&th_a));
    vb_ctrl.attach_transport(Arc::clone(&th_b));

    let (sid, mode, dur_secs, seg_ms, _has_hdr, _ep, _port, _url) = host_ctrl
        .start_p2p_stream(ffmpeg.clone(), mkv_path.clone(), 750, 720, None, 0.0, None)
        .await
        .expect("start_p2p_stream dualtier failed");
    assert_eq!(mode, "transcode");

    let (_vpa, va_token, va_url, _vepa, _vsa) = va_ctrl
        .start_p2p_viewer(
            sid.clone(),
            "host".into(),
            dur_secs,
            Some(seg_ms),
            None,
            None,
        )
        .await
        .expect("start_p2p_viewer A failed");
    let (_vpb, _vb_token, _vb_url, _vepb, _vsb) = vb_ctrl
        .start_p2p_viewer(
            sid.clone(),
            "host".into(),
            dur_secs,
            Some(seg_ms),
            None,
            None,
        )
        .await
        .expect("start_p2p_viewer B failed");

    let start_wait = tokio::time::Instant::now();
    let buf_deadline = start_wait + Duration::from_secs(25);
    while tokio::time::Instant::now() < buf_deadline {
        if va_ctrl.has_init().await && va_ctrl.buffered_ahead_ms(0.0).await >= 4_500 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
    let va_buf_ms = start_wait.elapsed().as_millis() as u64;
    assert!(va_ctrl.has_init().await, "Viewer A never got init.mp4");

    let pipe_a = format!("epilod-e2e-dualtier-a-{}", std::process::id());
    let ma = run_mpv_weak_net_probe(&mpv, &pipe_a, &va_url, &va_token, 10.0, 40, false).await;

    let vb_deadline = tokio::time::Instant::now() + Duration::from_secs(40);
    while tokio::time::Instant::now() < vb_deadline {
        if vb_ctrl.buffered_segment_count().await >= 3 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    let va_fwd = cnt_a.fwd_sent.load(std::sync::atomic::Ordering::Relaxed);
    let va_drop = cnt_a.fwd_dropped.load(std::sync::atomic::Ordering::Relaxed);
    let vb_fwd = cnt_b.fwd_sent.load(std::sync::atomic::Ordering::Relaxed);
    let vb_drop = cnt_b.fwd_dropped.load(std::sync::atomic::Ordering::Relaxed);
    let vb_drop_pct = if vb_fwd > 0 {
        vb_drop as f64 * 100.0 / vb_fwd as f64
    } else {
        0.0
    };
    let va_segs = va_ctrl.buffered_segment_count().await;
    let vb_segs = vb_ctrl.buffered_segment_count().await;
    let vb_init = vb_ctrl.has_init().await;
    let host_stats = host_ctrl.swarm_stats_snapshot();

    let mut va_post_sizes = Vec::new();
    for seg in 2..=4 {
        if let Some(bytes) = va_ctrl.get_buffered_segment(seg).await {
            va_post_sizes.push(bytes.len());
        }
    }
    let va_post_avg = if !va_post_sizes.is_empty() {
        va_post_sizes.iter().sum::<usize>() / va_post_sizes.len()
    } else {
        0
    };

    let mut vb_low_sizes = Vec::new();
    for seg in 1..=2 {
        if let Some(bytes) = vb_ctrl.get_buffered_segment(seg).await {
            vb_low_sizes.push(bytes.len());
        }
    }

    eprintln!(
        "[E2E DUAL-TIER-A] buf_4500={va_buf_ms}ms, fwd_sent={va_fwd}, fwd_dropped={va_drop} ({:.1}%), segs={va_segs}, post_sizes={va_post_sizes:?} avg={va_post_avg}B, file_loaded={}, max_time={:.2}s, rebuffers={}, rebuffer_ms={}, decode_errs={}, dual_tier_active={}",
        if va_fwd > 0 { va_drop as f64 * 100.0 / va_fwd as f64 } else { 0.0 },
        ma.file_loaded,
        ma.max_time,
        ma.rebuffer_events,
        ma.total_rebuffer_ms,
        ma.decode_errs,
        host_stats.dual_tier_active,
    );
    eprintln!(
        "[E2E DUAL-TIER-B] init={vb_init}, fwd_sent={vb_fwd}, fwd_dropped={vb_drop} ({vb_drop_pct:.1}%), segs={vb_segs}, low_sizes={vb_low_sizes:?}",
    );
    for (tag, lg) in [("H", &h_log), ("VA", &va_log), ("VB", &vb_log)] {
        if let Ok(g) = lg.lock() {
            for e in g.snapshot(25).entries {
                eprintln!("  [{tag}] {}: {}", e.target, e.message);
            }
        }
    }

    assert_eq!(ma.file_loaded, 1, "Viewer A must not reload mpv");
    assert_eq!(ma.decode_errs, 0, "Viewer A must have 0 decode errors");
    assert!(
        ma.max_time >= 10.0,
        "Viewer A starved/stalled before 10s (max_time={:.2}s)",
        ma.max_time
    );
    assert!(
        ma.total_rebuffer_ms <= 600 && ma.rebuffer_events <= 1,
        "Viewer A must not starve (got {}ms across {} events)",
        ma.total_rebuffer_ms,
        ma.rebuffer_events
    );
    assert!(
        !va_post_sizes.is_empty() && va_post_avg >= 120 * 1024,
        "Viewer A post-start segs 2..4 avg must stay HD >= 120 KB (got {va_post_avg}B from {va_post_sizes:?})"
    );
    assert!(vb_init, "Viewer B must receive init.mp4");
    assert!(
        vb_drop_pct < 35.0,
        "Viewer B router flooded! fwd_drop_pct={vb_drop_pct:.1}% (expected < 35%)"
    );
    assert!(
        vb_segs >= 3,
        "Viewer B should receive >= 3 segments without stalling (got {vb_segs})"
    );
    assert!(
        !vb_low_sizes.is_empty() && vb_low_sizes.iter().all(|&sz| sz <= 75 * 1024),
        "Viewer B isolated low-tier segs 1..2 must each be <= 75 KB (got {vb_low_sizes:?})"
    );

    host_ctrl.stop().await;
    va_ctrl.stop().await;
    vb_ctrl.stop().await;
    rx_h.abort();
    rx_a.abort();
    rx_b.abort();
    fa_t.abort();
    ra_t.abort();
    fb_t.abort();
    rb_t.abort();
    let _ = fs::remove_dir_all(&tmp_dir);
}

#[tokio::test]
async fn live_e2e_variable_gop_remux_authenticated_durations_and_mpv_seek() {
    let _e2e_guard = LIVE_E2E_SERIAL.lock().await;
    let Some((ffmpeg, mpv)) = locate_bundled_bins() else {
        return;
    };
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis();
    let tmp_dir = std::env::temp_dir().join(format!("epilod-vargop-e2e-{stamp}"));
    fs::create_dir_all(&tmp_dir).unwrap();
    let mp4_path = tmp_dir.join("vargop15.mp4");

    // Generate a 15s 24fps H.264/AAC MP4 with explicit variable keyframe intervals:
    //   seg=0 ~2.70s (short) -> seg=1 ~3.25s (long) -> seg=2 ~2.85s (short)
    //   -> seg=3 ~3.10s (medium) -> seg=4 ~3.10s (tail)
    // Spread (~0.55s) fits within Host `are_remux_durations_p2p_safe` (<= 0.60s)
    // so this exercises the REAL SmartRemux + Ed25519 SegmentMeta + UDP path.
    let gen = Command::new(&ffmpeg)
        .args([
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1280x720:rate=24:duration=15",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=15",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-b:v",
            "1200k",
            "-maxrate",
            "1200k",
            "-bufsize",
            "2400k",
            "-pix_fmt",
            "yuv420p",
            "-g",
            "999",
            "-keyint_min",
            "999",
            "-sc_threshold",
            "0",
            "-force_key_frames",
            "0,2.70,5.95,8.80,11.90",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-ac",
            "2",
            mp4_path.to_str().unwrap(),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .await
        .expect("ffmpeg vargop mp4 gen failed");
    assert!(
        gen.status.success(),
        "ffmpeg vargop mp4 gen failed: {:?}",
        String::from_utf8_lossy(&gen.stderr)
    );

    // Independently probe real keyframes from the produced MP4 (never assume requested == actual).
    let keyframes = crate::stream_host::extract_remux_keyframes(&mp4_path)
        .expect("extract_remux_keyframes failed");
    let probed_dur = crate::stream_host::probe_media_file(&ffmpeg, &mp4_path)
        .await
        .duration_secs;
    let probed_durs = crate::stream_host::keyframes_to_seg_durations(&keyframes, probed_dur);
    eprintln!("[E2E VARGOP] keyframes={keyframes:?} probed_durs={probed_durs:?}");
    assert!(
        probed_durs.len() >= 4,
        "expected >= 4 variable-GOP segments from fixture, got {probed_durs:?}"
    );
    assert!(
        probed_durs[0] + 0.25 < probed_durs[1] && probed_durs[2] + 0.25 < probed_durs[1],
        "expected short/long/short pattern in first 3 segments, got {:?}",
        &probed_durs[..3]
    );

    let sock_h = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let sock_v = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let addr_h = sock_h.local_addr().unwrap();
    let addr_v = sock_v.local_addr().unwrap();

    let id_h = P2pIdentity::generate();
    let id_v = P2pIdentity::generate();
    let c_h = id_h
        .try_establish_stream_with_psk(id_v.pubkey, id_v.session_id, None)
        .unwrap();
    let c_v = id_v
        .try_establish_stream_with_psk(id_h.pubkey, id_h.session_id, None)
        .unwrap();
    let host_seed = [0x71u8; 32];
    let (host_pub, _) = ed25519_sign(&host_seed, b"e2e-vargop");

    let th_h = Arc::new(StreamTransportHandle::new(0));
    let th_v = Arc::new(StreamTransportHandle::new(0));
    *th_h.wire_room.write().unwrap() = "e2e-vargop-room".to_string();
    *th_v.wire_room.write().unwrap() = "e2e-vargop-room".to_string();
    *th_h.local_ed25519_seed.write().unwrap() = Some(host_seed);
    th_h.set_sock_v4(Some(Arc::clone(&sock_h)));
    th_v.set_sock_v4(Some(Arc::clone(&sock_v)));
    th_h.register_peer("viewer_a", c_h, None);
    th_h.set_peer_addr("viewer_a", addr_v);
    th_v.register_peer("host", c_v, Some(host_pub));
    th_v.set_peer_addr("host", addr_h);

    let th_h_rx = Arc::clone(&th_h);
    let sock_h_rx = Arc::clone(&sock_h);
    let rx_h = tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_h_rx.recv_from(&mut buf).await {
            th_h_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    });
    let th_v_rx = Arc::clone(&th_v);
    let sock_v_rx = Arc::clone(&sock_v);
    let rx_v = tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_v_rx.recv_from(&mut buf).await {
            th_v_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    });

    let host_ctrl = Arc::new(StreamHostController::new());
    let viewer_ctrl = Arc::new(StreamViewerController::new());
    host_ctrl.attach_transport(Arc::clone(&th_h));
    viewer_ctrl.attach_transport(Arc::clone(&th_v));

    let (sid, mode, dur_secs, seg_ms, _has_hdr, _ep, _port, _url) = host_ctrl
        .start_p2p_stream(ffmpeg.clone(), mp4_path.clone(), 1500, 720, None, 0.0, None)
        .await
        .expect("start_p2p_stream vargop failed");
    assert_eq!(
        mode, "remux",
        "expected real Host SmartRemux for variable-GOP fixture"
    );

    let (v_port, v_token, v_url, _vep, _vstart) = viewer_ctrl
        .start_p2p_viewer(
            sid.clone(),
            "host".into(),
            dur_secs,
            Some(seg_ms),
            None,
            None,
        )
        .await
        .expect("start_p2p_viewer vargop failed");

    let expected_seg_count = probed_durs.len();
    let wait_deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    while tokio::time::Instant::now() < wait_deadline {
        if viewer_ctrl.has_init().await
            && viewer_ctrl.buffered_segment_count().await >= expected_seg_count
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let seg_count = viewer_ctrl.buffered_segment_count().await;
    assert!(
        viewer_ctrl.has_init().await,
        "vargop viewer never received init.mp4"
    );
    assert_eq!(
        seg_count, expected_seg_count,
        "expected all {expected_seg_count} authenticated segments buffered before playlist fetch/mpv open, got {seg_count}"
    );

    // Fetch actual served HLS playlist from loopback HTTP server with X-Epilod-Token.
    let path_idx = v_url
        .find("/1/")
        .expect("expected /1/ playlist path in v_url");
    let req_path = &v_url[path_idx..];
    let mut tcp = tokio::net::TcpStream::connect(("127.0.0.1", v_port))
        .await
        .expect("connect viewer loopback http");
    use tokio::io::AsyncWriteExt;
    let raw_req = format!(
        "GET {req_path} HTTP/1.1\r\nHost: 127.0.0.1:{v_port}\r\nX-Epilod-Token: {v_token}\r\nConnection: close\r\n\r\n"
    );
    tcp.write_all(raw_req.as_bytes()).await.unwrap();
    let mut resp = Vec::new();
    tokio::io::AsyncReadExt::read_to_end(&mut tcp, &mut resp)
        .await
        .unwrap();
    let resp_str = String::from_utf8_lossy(&resp);
    let body = resp_str.split("\r\n\r\n").nth(1).unwrap_or("");
    eprintln!("[E2E VARGOP] playlist:\n{body}");

    let target_dur: u32 = body
        .lines()
        .find_map(|l| l.strip_prefix("#EXT-X-TARGETDURATION:"))
        .and_then(|v| v.trim().parse().ok())
        .expect("missing #EXT-X-TARGETDURATION");
    let extinfs: Vec<f64> = body
        .lines()
        .filter_map(|l| l.strip_prefix("#EXTINF:"))
        .filter_map(|v| v.trim_end_matches(',').trim().parse().ok())
        .collect();
    assert_eq!(
        extinfs.len(),
        expected_seg_count,
        "expected exactly {expected_seg_count} #EXTINF entries, got {extinfs:?}"
    );

    let expected_target = extinfs
        .iter()
        .copied()
        .fold(seg_ms as f64 / 1000.0, f64::max)
        .ceil()
        .max(1.0) as u32;
    assert_eq!(target_dur, expected_target, "TARGETDURATION mismatch");

    for (i, (&ext, &probed)) in extinfs.iter().zip(probed_durs.iter()).enumerate() {
        let diff = (ext - probed).abs();
        assert!(
            diff <= 0.06,
            "seg={i} #EXTINF={ext} differs from probed={probed} by {diff:.4}s (> 0.06s)"
        );
    }
    assert!(
        extinfs[0] + 0.25 < extinfs[1] && extinfs[2] + 0.25 < extinfs[1],
        "HLS #EXTINF must preserve short/long/short pattern: {:?}",
        &extinfs[..3]
    );

    // Cumulative timeline & buffered_ahead_ms check against actual variable durations.
    let expected_sum_ms: u64 = extinfs
        .iter()
        .take(seg_count)
        .map(|d| (d * 1000.0).round() as u64)
        .sum();
    let ahead_ms = viewer_ctrl.buffered_ahead_ms(0.0).await;
    eprintln!("[E2E VARGOP] extinfs={extinfs:?} seg_count={seg_count} ahead_ms={ahead_ms} expected_sum_ms={expected_sum_ms}");
    assert!(
        (ahead_ms as i64 - expected_sum_ms as i64).abs() <= 100,
        "buffered_ahead_ms(0.0)={ahead_ms} != expected variable sum {expected_sum_ms}"
    );

    // Real bundled mpv.exe playback + seeks into seg=1 (long) and seg=2 (short).
    let pipe_name = format!("epilod-e2e-vargop-{}", std::process::id());
    let mut mpv_child = Command::new(&mpv)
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
        .expect("spawn mpv failed");

    let stderr = mpv_child.stderr.take().expect("stderr piped");
    let stderr_task = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        let mut errs = 0usize;
        while let Ok(Some(l)) = lines.next_line().await {
            let lower = l.to_ascii_lowercase();
            if lower.contains("error while decoding") || lower.contains("cabac decode") {
                errs += 1;
            }
        }
        errs
    });

    let client = connect_mpv_pipe(&pipe_name).await;
    let (r_half, mut w_half) = tokio::io::split(client);
    let mut reader = BufReader::new(r_half);
    send_mpv_line(
        &mut w_half,
        r#"{"command":["observe_property",1,"time-pos"],"request_id":100}"#,
    )
    .await;
    send_mpv_line(
        &mut w_half,
        r#"{"command":["observe_property",2,"paused-for-cache"],"request_id":101}"#,
    )
    .await;
    for cmd in set_p2p_stream_mpv_props_cmds(1, &v_token, 0.0) {
        send_mpv_line(&mut w_half, &cmd).await;
    }
    send_mpv_line(&mut w_half, &loadfile_cmd(20, &v_url)).await;
    send_mpv_line(&mut w_half, &set_pause_cmd(21, false)).await;

    let seg1_start = extinfs[0];
    let seg2_start = extinfs[0] + extinfs[1];
    let seg4_start: f64 = extinfs.iter().take(expected_seg_count - 1).sum();
    let tail_play_target =
        (seg4_start + 1.80).min(seg4_start + extinfs[expected_seg_count - 1] - 0.50);
    let seek1_target = seg1_start + 0.70;
    let seek2_target = seg2_start + 0.60;
    let seek3_target = seg4_start + 0.80;
    let mut file_loaded = 0usize;
    let mut max_time = -1.0f64;
    let mut rebuffers = 0usize;
    let mut phase = 0u8; // 0=play into tail seg, 1=seek seg=1, 2=seek seg=2, 3=seek final tail seg, 4=wait EOF, 5=done
    let mut seek1_landed: Option<f64> = None;
    let mut seek2_landed: Option<f64> = None;
    let mut seek3_landed: Option<f64> = None;
    let mut eof_seen = false;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(40);
    let mut line = String::new();
    while tokio::time::Instant::now() < deadline && phase < 5 {
        let remain = deadline - tokio::time::Instant::now();
        line.clear();
        match tokio::time::timeout(remain, reader.read_line(&mut line)).await {
            Ok(Ok(0)) | Err(_) | Ok(Err(_)) => break,
            Ok(Ok(_)) => {
                let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
                    continue;
                };
                if v.get("event").and_then(|x| x.as_str()) == Some("file-loaded") {
                    file_loaded += 1;
                }
                if v.get("event").and_then(|x| x.as_str()) == Some("end-file") {
                    match v.get("reason").and_then(|x| x.as_str()) {
                        Some("error") => panic!("mpv emitted end-file error: {v}"),
                        Some("eof") => {
                            eof_seen = true;
                            if phase == 4 {
                                phase = 5;
                            }
                        }
                        _ => {}
                    }
                }
                if v.get("event").and_then(|x| x.as_str()) == Some("property-change") {
                    match v.get("name").and_then(|x| x.as_str()) {
                        Some("paused-for-cache") => {
                            if v.get("data").and_then(|x| x.as_bool()) == Some(true)
                                && phase == 0
                                && max_time >= 0.5
                            {
                                rebuffers += 1;
                            }
                        }
                        Some("time-pos") => {
                            if let Some(t) = v.get("data").and_then(|x| x.as_f64()) {
                                if phase == 0 {
                                    if t > max_time {
                                        max_time = t;
                                    }
                                    if max_time >= tail_play_target {
                                        phase = 1;
                                        send_mpv_line(
                                            &mut w_half,
                                            &seek_absolute_cmd(30, seek1_target),
                                        )
                                        .await;
                                    }
                                } else if phase == 1 {
                                    if (t - seek1_target).abs() <= 0.60 {
                                        seek1_landed = Some(t);
                                        phase = 2;
                                        send_mpv_line(
                                            &mut w_half,
                                            &seek_absolute_cmd(31, seek2_target),
                                        )
                                        .await;
                                    }
                                } else if phase == 2 {
                                    if (t - seek2_target).abs() <= 0.60 {
                                        seek2_landed = Some(t);
                                        phase = 3;
                                        send_mpv_line(
                                            &mut w_half,
                                            &seek_absolute_cmd(32, seek3_target),
                                        )
                                        .await;
                                    }
                                } else if phase == 3 && (t - seek3_target).abs() <= 0.60 {
                                    seek3_landed = Some(t);
                                    phase = 4;
                                    if eof_seen {
                                        phase = 5;
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    }
    let _ = mpv_child.kill().await;
    let decode_errs = stderr_task.await.unwrap_or(0);
    eprintln!(
        "[E2E VARGOP MPV] file_loaded={file_loaded} max_time={max_time:.2}s target={tail_play_target:.2}s rebuffers={rebuffers} decode_errs={decode_errs} eof_seen={eof_seen} seek1={seek1_target:.2}s->{seek1_landed:?} seek2={seek2_target:.2}s->{seek2_landed:?} seek3={seek3_target:.2}s->{seek3_landed:?}"
    );
    assert_eq!(file_loaded, 1, "mpv must load playlist once");
    assert_eq!(decode_errs, 0, "mpv must report 0 decode errors");
    assert!(
        max_time >= tail_play_target,
        "mpv did not play into final tail segment ({tail_play_target:.2}s; max_time={max_time:.2}s)"
    );
    assert_eq!(
        rebuffers, 0,
        "expected 0 mid-playback cache stalls over lossless loopback"
    );
    assert!(
        seek1_landed.is_some(),
        "seek into seg=1 ({seek1_target:.2}s) did not land within ±0.60s"
    );
    assert!(
        seek2_landed.is_some(),
        "seek into seg=2 ({seek2_target:.2}s) did not land within ±0.60s"
    );
    assert!(
        seek3_landed.is_some(),
        "seek into final tail seg ({seek3_target:.2}s) did not land within ±0.60s"
    );
    assert!(
        eof_seen,
        "mpv did not emit end-file reason=eof before the 40s deadline"
    );

    host_ctrl.stop().await;
    viewer_ctrl.stop().await;
    rx_h.abort();
    rx_v.abort();
    let _ = fs::remove_dir_all(&tmp_dir);
}

#[tokio::test]
async fn live_e2e_wide_variable_gop_smart_remux_mpv_eof() {
    let _e2e_guard = LIVE_E2E_SERIAL.lock().await;
    let Some((ffmpeg, mpv)) = locate_bundled_bins() else {
        return;
    };
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis();
    let tmp_dir = std::env::temp_dir().join(format!("epilod-wide-vargop-e2e-{stamp}"));
    fs::create_dir_all(&tmp_dir).unwrap();
    let mp4_path = tmp_dir.join("wide_vargop14.mp4");

    // 14s 24fps H.264/AAC MP4 with WIDE variable GOP spread (~3.7s >> 0.60s strict cap):
    //   [1.8s, 4.2s, 2.5s, 5.5s] — only eligible under O7-B `are_remux_durations_var_gop_safe`.
    let gen = Command::new(&ffmpeg)
        .args([
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1280x720:rate=24:duration=14",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=14",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-b:v",
            "1200k",
            "-maxrate",
            "1200k",
            "-bufsize",
            "2400k",
            "-pix_fmt",
            "yuv420p",
            "-g",
            "999",
            "-keyint_min",
            "999",
            "-sc_threshold",
            "0",
            "-force_key_frames",
            "0,1.8,6.0,8.5",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-ac",
            "2",
            mp4_path.to_str().unwrap(),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .await
        .expect("ffmpeg wide vargop mp4 gen failed");
    assert!(
        gen.status.success(),
        "ffmpeg wide vargop mp4 gen failed: {:?}",
        String::from_utf8_lossy(&gen.stderr)
    );

    let keyframes = crate::stream_host::extract_remux_keyframes(&mp4_path)
        .expect("extract_remux_keyframes failed");
    let probed_dur = crate::stream_host::probe_media_file(&ffmpeg, &mp4_path)
        .await
        .duration_secs;
    let probed_durs = crate::stream_host::keyframes_to_seg_durations(&keyframes, probed_dur);
    let min_d = probed_durs.iter().copied().fold(f64::INFINITY, f64::min);
    let max_d = probed_durs
        .iter()
        .copied()
        .fold(f64::NEG_INFINITY, f64::max);
    eprintln!(
        "[E2E WIDE-VARGOP] keyframes={keyframes:?} probed_durs={probed_durs:?} spread={:.3}s",
        max_d - min_d
    );
    assert_eq!(
        probed_durs.len(),
        4,
        "expected 4 wide var-GOP segments, got {probed_durs:?}"
    );
    assert!(
        max_d - min_d > 3.0,
        "expected wide spread > 3.0s, got {:.3}s",
        max_d - min_d
    );
    assert!(!crate::stream_host::are_remux_durations_p2p_safe(
        &probed_durs,
        3.003
    ));
    assert!(crate::stream_host::are_remux_durations_var_gop_safe(
        &probed_durs
    ));

    let sock_h = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let sock_v = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let addr_h = sock_h.local_addr().unwrap();
    let addr_v = sock_v.local_addr().unwrap();

    let id_h = P2pIdentity::generate();
    let id_v = P2pIdentity::generate();
    let c_h = id_h
        .try_establish_stream_with_psk(id_v.pubkey, id_v.session_id, None)
        .unwrap();
    let c_v = id_v
        .try_establish_stream_with_psk(id_h.pubkey, id_h.session_id, None)
        .unwrap();
    let host_seed = [0x82u8; 32];
    let (host_pub, _) = ed25519_sign(&host_seed, b"e2e-wide-vargop");

    let th_h = Arc::new(StreamTransportHandle::new(0));
    let th_v = Arc::new(StreamTransportHandle::new(0));
    *th_h.wire_room.write().unwrap() = "e2e-wide-vargop-room".to_string();
    *th_v.wire_room.write().unwrap() = "e2e-wide-vargop-room".to_string();
    *th_h.local_ed25519_seed.write().unwrap() = Some(host_seed);
    th_h.set_sock_v4(Some(Arc::clone(&sock_h)));
    th_v.set_sock_v4(Some(Arc::clone(&sock_v)));
    th_h.register_peer("viewer_a", c_h, None);
    th_h.set_peer_addr("viewer_a", addr_v);
    th_v.register_peer("host", c_v, Some(host_pub));
    th_v.set_peer_addr("host", addr_h);

    let th_h_rx = Arc::clone(&th_h);
    let sock_h_rx = Arc::clone(&sock_h);
    let rx_h = tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_h_rx.recv_from(&mut buf).await {
            th_h_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    });
    let th_v_rx = Arc::clone(&th_v);
    let sock_v_rx = Arc::clone(&sock_v);
    let rx_v = tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_v_rx.recv_from(&mut buf).await {
            th_v_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    });

    let host_ctrl = Arc::new(StreamHostController::new());
    let viewer_ctrl = Arc::new(StreamViewerController::new());
    let h_log = Arc::new(std::sync::Mutex::new(
        epilod_core::logging::RingLogger::new(None, 4096),
    ));
    let v_log = Arc::new(std::sync::Mutex::new(
        epilod_core::logging::RingLogger::new(None, 4096),
    ));
    host_ctrl.attach_logger(Arc::clone(&h_log));
    viewer_ctrl.attach_logger(Arc::clone(&v_log));
    host_ctrl.attach_transport(Arc::clone(&th_h));
    viewer_ctrl.attach_transport(Arc::clone(&th_v));

    let (sid, mode, dur_secs, seg_ms, _has_hdr, _ep, _port, _url) = host_ctrl
        .start_p2p_stream(ffmpeg.clone(), mp4_path.clone(), 1500, 720, None, 0.0, None)
        .await
        .expect("start_p2p_stream wide vargop failed");
    assert_eq!(mode, "remux", "wide variable-GOP must select SmartRemux");
    assert_eq!(host_ctrl.active_aligned_start().await, Some((0, 0.0)));

    let (v_port, v_token, v_url, _vep, _vstart) = viewer_ctrl
        .start_p2p_viewer(
            sid.clone(),
            "host".into(),
            dur_secs,
            Some(seg_ms),
            None,
            None,
        )
        .await
        .expect("start_p2p_viewer wide vargop failed");

    let wait_deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    while tokio::time::Instant::now() < wait_deadline {
        if viewer_ctrl.has_init().await && viewer_ctrl.buffered_segment_count().await >= 4 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let seg_count = viewer_ctrl.buffered_segment_count().await;
    assert!(
        viewer_ctrl.has_init().await,
        "wide vargop viewer never got init.mp4"
    );
    assert_eq!(
        seg_count, 4,
        "expected all 4 wide var-GOP segments buffered, got {seg_count}"
    );

    let path_idx = v_url.find("/1/").expect("expected /1/ playlist path");
    let req_path = &v_url[path_idx..];
    let mut tcp = tokio::net::TcpStream::connect(("127.0.0.1", v_port))
        .await
        .unwrap();
    use tokio::io::AsyncWriteExt;
    tcp.write_all(
        format!("GET {req_path} HTTP/1.1\r\nHost: 127.0.0.1:{v_port}\r\nX-Epilod-Token: {v_token}\r\nConnection: close\r\n\r\n").as_bytes()
    ).await.unwrap();
    let mut resp = Vec::new();
    tokio::io::AsyncReadExt::read_to_end(&mut tcp, &mut resp)
        .await
        .unwrap();
    let resp_str = String::from_utf8_lossy(&resp);
    let body = resp_str.split("\r\n\r\n").nth(1).unwrap_or("");
    eprintln!(
        "[E2E WIDE-VARGOP] raw_resp_head={:?}",
        resp_str.lines().next()
    );
    for (tag, lg) in [("H", &h_log), ("V", &v_log)] {
        if let Ok(g) = lg.lock() {
            for e in g.snapshot(25).entries {
                eprintln!("  [{tag}] {}: {}", e.target, e.message);
            }
        }
    }
    let target_dur: u32 = body
        .lines()
        .find_map(|l| l.strip_prefix("#EXT-X-TARGETDURATION:"))
        .and_then(|v| v.trim().parse().ok())
        .unwrap_or_else(|| panic!("missing #EXT-X-TARGETDURATION; resp={resp_str}"));
    let extinfs: Vec<f64> = body
        .lines()
        .filter_map(|l| l.strip_prefix("#EXTINF:"))
        .filter_map(|v| v.trim_end_matches(',').trim().parse().ok())
        .collect();
    assert_eq!(extinfs.len(), 4);
    assert_eq!(target_dur, max_d.ceil() as u32);
    for (i, (&ext, &probed)) in extinfs.iter().zip(probed_durs.iter()).enumerate() {
        assert!(
            (ext - probed).abs() <= 0.06,
            "seg={i} EXTINF={ext} != probed={probed}"
        );
    }
    let expected_sum_ms: u64 = extinfs.iter().map(|d| (d * 1000.0).round() as u64).sum();
    let ahead_ms = viewer_ctrl.buffered_ahead_ms(0.0).await;
    eprintln!("[E2E WIDE-VARGOP] target={target_dur} extinfs={extinfs:?} ahead_ms={ahead_ms} expected_sum_ms={expected_sum_ms}");
    assert!((ahead_ms as i64 - expected_sum_ms as i64).abs() <= 100);

    // Real bundled mpv.exe: seek across all 3 boundaries (seg=1, seg=2, seg=3) and verify EOF.
    let pipe_name = format!("epilod-e2e-wide-vargop-{}", std::process::id());
    let mut mpv_child = Command::new(&mpv)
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
        .expect("spawn mpv failed");
    let stderr = mpv_child.stderr.take().expect("stderr piped");
    let stderr_task = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        let mut errs = 0usize;
        while let Ok(Some(l)) = lines.next_line().await {
            let lower = l.to_ascii_lowercase();
            if lower.contains("error while decoding") || lower.contains("cabac decode") {
                errs += 1;
            }
        }
        errs
    });

    let client = connect_mpv_pipe(&pipe_name).await;
    let (r_half, mut w_half) = tokio::io::split(client);
    let mut reader = BufReader::new(r_half);
    send_mpv_line(
        &mut w_half,
        r#"{"command":["observe_property",1,"time-pos"],"request_id":100}"#,
    )
    .await;
    send_mpv_line(
        &mut w_half,
        r#"{"command":["observe_property",2,"paused-for-cache"],"request_id":101}"#,
    )
    .await;
    for cmd in set_p2p_stream_mpv_props_cmds(1, &v_token, 0.0) {
        send_mpv_line(&mut w_half, &cmd).await;
    }
    send_mpv_line(&mut w_half, &loadfile_cmd(20, &v_url)).await;
    send_mpv_line(&mut w_half, &set_pause_cmd(21, false)).await;

    let s1 = extinfs[0] + 0.70;
    let s2 = extinfs[0] + extinfs[1] + 0.70;
    let s3 = extinfs[0] + extinfs[1] + extinfs[2] + 1.00;
    let mut file_loaded = 0usize;
    let mut rebuffers = 0usize;
    let mut phase = 0u8;
    let mut landed = [None; 3];
    let mut eof_seen = false;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(40);
    let mut line = String::new();
    while tokio::time::Instant::now() < deadline && phase < 5 {
        let remain = deadline - tokio::time::Instant::now();
        line.clear();
        match tokio::time::timeout(remain, reader.read_line(&mut line)).await {
            Ok(Ok(0)) | Err(_) | Ok(Err(_)) => break,
            Ok(Ok(_)) => {
                let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
                    continue;
                };
                if v.get("event").and_then(|x| x.as_str()) == Some("file-loaded") {
                    file_loaded += 1;
                    if phase == 0 {
                        phase = 1;
                        send_mpv_line(&mut w_half, &seek_absolute_cmd(30, s1)).await;
                    }
                }
                if v.get("event").and_then(|x| x.as_str()) == Some("end-file") {
                    match v.get("reason").and_then(|x| x.as_str()) {
                        Some("error") => panic!("mpv error: {v}"),
                        Some("eof") => {
                            eof_seen = true;
                            if phase == 4 {
                                phase = 5;
                            }
                        }
                        _ => {}
                    }
                }
                if v.get("event").and_then(|x| x.as_str()) == Some("property-change") {
                    match v.get("name").and_then(|x| x.as_str()) {
                        Some("paused-for-cache") => {
                            if v.get("data").and_then(|x| x.as_bool()) == Some(true)
                                && (1..=3).contains(&phase)
                            {
                                rebuffers += 1;
                            }
                        }
                        Some("time-pos") => {
                            if let Some(t) = v.get("data").and_then(|x| x.as_f64()) {
                                if phase == 1 && (t - s1).abs() <= 0.60 {
                                    landed[0] = Some(t);
                                    phase = 2;
                                    send_mpv_line(&mut w_half, &seek_absolute_cmd(31, s2)).await;
                                } else if phase == 2 && (t - s2).abs() <= 0.60 {
                                    landed[1] = Some(t);
                                    phase = 3;
                                    send_mpv_line(&mut w_half, &seek_absolute_cmd(32, s3)).await;
                                } else if phase == 3 && (t - s3).abs() <= 0.60 {
                                    landed[2] = Some(t);
                                    phase = 4;
                                    if eof_seen {
                                        phase = 5;
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    }
    let _ = mpv_child.kill().await;
    let decode_errs = stderr_task.await.unwrap_or(0);
    eprintln!(
        "[E2E WIDE-VARGOP MPV] file_loaded={file_loaded} rebuffers={rebuffers} decode_errs={decode_errs} eof_seen={eof_seen} seeks={landed:?}"
    );
    assert_eq!(file_loaded, 1);
    assert_eq!(decode_errs, 0);
    assert_eq!(rebuffers, 0);
    assert!(
        landed.iter().all(|x| x.is_some()),
        "missing seek landing: {landed:?}"
    );
    assert!(eof_seen, "mpv did not reach end-file reason=eof");

    host_ctrl.stop().await;
    viewer_ctrl.stop().await;
    rx_h.abort();
    rx_v.abort();
    let _ = fs::remove_dir_all(&tmp_dir);
}

#[tokio::test]
async fn live_e2e_wide_vargop_old_peer_fallback_and_late_join_alignment() {
    let _e2e_guard = LIVE_E2E_SERIAL.lock().await;
    let Some((ffmpeg, mpv)) = locate_bundled_bins() else {
        return;
    };
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis();
    let tmp_dir = std::env::temp_dir().join(format!("epilod-o7b-f3-e2e-{stamp}"));
    fs::create_dir_all(&tmp_dir).unwrap();
    let mp4_path = tmp_dir.join("wide_vargop14_f3.mp4");

    let gen = Command::new(&ffmpeg)
        .args([
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1280x720:rate=24:duration=14",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=14",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-b:v",
            "1200k",
            "-maxrate",
            "1200k",
            "-bufsize",
            "2400k",
            "-pix_fmt",
            "yuv420p",
            "-g",
            "999",
            "-keyint_min",
            "999",
            "-sc_threshold",
            "0",
            "-force_key_frames",
            "0,1.8,6.0,8.5",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-ac",
            "2",
            mp4_path.to_str().unwrap(),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .await
        .expect("ffmpeg f3 mp4 gen failed");
    assert!(gen.status.success());

    let keyframes = crate::stream_host::extract_remux_keyframes(&mp4_path).unwrap();
    let probed_dur = crate::stream_host::probe_media_file(&ffmpeg, &mp4_path)
        .await
        .duration_secs;
    let probed_durs = crate::stream_host::keyframes_to_seg_durations(&keyframes, probed_dur);
    assert_eq!(probed_durs.len(), 4);
    assert!(!crate::stream_host::are_remux_durations_p2p_safe(
        &probed_durs,
        3.003
    ));
    assert!(crate::stream_host::are_remux_durations_var_gop_safe(
        &probed_durs
    ));

    // --- PART 1: Legacy viewer (cap_bits == 0) forces safe SmartRemux -> Transcode fallback ---
    let sock_h1 = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let sock_o1 = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let addr_h1 = sock_h1.local_addr().unwrap();
    let addr_o1 = sock_o1.local_addr().unwrap();
    let id_h1 = P2pIdentity::generate();
    let id_o1 = P2pIdentity::generate();
    let c_h1 = id_h1
        .try_establish_stream_with_psk(id_o1.pubkey, id_o1.session_id, None)
        .unwrap();
    let c_o1 = id_o1
        .try_establish_stream_with_psk(id_h1.pubkey, id_h1.session_id, None)
        .unwrap();
    let seed1 = [0x91u8; 32];
    let (pub1, _) = ed25519_sign(&seed1, b"e2e-o7b-f3-old");
    let th_h1 = Arc::new(StreamTransportHandle::new(0));
    let th_o1 = Arc::new(StreamTransportHandle::new(0));
    *th_h1.wire_room.write().unwrap() = "e2e-o7b-f3-old".to_string();
    *th_o1.wire_room.write().unwrap() = "e2e-o7b-f3-old".to_string();
    *th_h1.local_ed25519_seed.write().unwrap() = Some(seed1);
    th_h1.set_sock_v4(Some(Arc::clone(&sock_h1)));
    th_o1.set_sock_v4(Some(Arc::clone(&sock_o1)));
    th_h1.register_peer("old_viewer", c_h1, None);
    th_h1.set_peer_addr("old_viewer", addr_o1);
    th_o1.register_peer("host", c_o1, Some(pub1));
    th_o1.set_peer_addr("host", addr_h1);

    let th_h1_rx = Arc::clone(&th_h1);
    let sock_h1_rx = Arc::clone(&sock_h1);
    let rx_h1 = tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_h1_rx.recv_from(&mut buf).await {
            th_h1_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    });
    let host1 = Arc::new(StreamHostController::new());
    let h1_log = Arc::new(std::sync::Mutex::new(
        epilod_core::logging::RingLogger::new(None, 2048),
    ));
    host1.attach_logger(Arc::clone(&h1_log));
    host1.attach_transport(Arc::clone(&th_h1));

    let (sid1_hex, mode1, _dur1, _seg1, _hdr1, _ep1, _p1, _u1) = host1
        .start_p2p_stream(ffmpeg.clone(), mp4_path.clone(), 1500, 720, None, 0.0, None)
        .await
        .expect("start_p2p_stream f3 old peer failed");
    assert_eq!(mode1, "remux");
    let mut sid1_bytes = [0u8; 16];
    for i in 0..16 {
        sid1_bytes[i] = u8::from_str_radix(&sid1_hex[i * 2..i * 2 + 2], 16).unwrap();
    }
    // Wait briefly so Host processes Init and sets current_sid, then advertise legacy cap_bits=0.
    tokio::time::sleep(Duration::from_millis(250)).await;
    let old_caps = epilod_core::p2p_stream::StreamPacket::PeerCaps {
        session_id: sid1_bytes,
        caps_version: epilod_core::p2p_stream::PEER_CAPS_VERSION_V1,
        cap_bits: 0,
        state_bits: 0,
    };
    let _ = th_o1.send_packet("host", &old_caps).await;

    let mut fallback_observed = false;
    let fb_deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while tokio::time::Instant::now() < fb_deadline {
        if let Ok(g) = h1_log.lock() {
            if g.snapshot(50)
                .entries
                .iter()
                .any(|e| e.message.contains("ABR adapted stream:"))
            {
                fallback_observed = true;
                break;
            }
        }
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
    eprintln!("[E2E O7B-F3 OLD-PEER] fallback_observed={fallback_observed}");
    assert!(
        fallback_observed,
        "legacy peer (cap_bits == 0) must trigger safe SmartRemux -> Transcode fallback"
    );
    host1.stop().await;
    rx_h1.abort();

    // --- PART 2: Real UDP late join at 11.0s aligns to exact keyframe (seg=3, 8.5s) & mpv EOF ---
    let sock_h2 = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let sock_v2 = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let addr_h2 = sock_h2.local_addr().unwrap();
    let addr_v2 = sock_v2.local_addr().unwrap();
    let id_h2 = P2pIdentity::generate();
    let id_v2 = P2pIdentity::generate();
    let c_h2 = id_h2
        .try_establish_stream_with_psk(id_v2.pubkey, id_v2.session_id, None)
        .unwrap();
    let c_v2 = id_v2
        .try_establish_stream_with_psk(id_h2.pubkey, id_h2.session_id, None)
        .unwrap();
    let seed2 = [0x92u8; 32];
    let (pub2, _) = ed25519_sign(&seed2, b"e2e-o7b-f3-join");
    let th_h2 = Arc::new(StreamTransportHandle::new(0));
    let th_v2 = Arc::new(StreamTransportHandle::new(0));
    *th_h2.wire_room.write().unwrap() = "e2e-o7b-f3-join".to_string();
    *th_v2.wire_room.write().unwrap() = "e2e-o7b-f3-join".to_string();
    *th_h2.local_ed25519_seed.write().unwrap() = Some(seed2);
    th_h2.set_sock_v4(Some(Arc::clone(&sock_h2)));
    th_v2.set_sock_v4(Some(Arc::clone(&sock_v2)));
    th_h2.register_peer("viewer_late", c_h2, None);
    th_h2.set_peer_addr("viewer_late", addr_v2);
    th_v2.register_peer("host", c_v2, Some(pub2));
    th_v2.set_peer_addr("host", addr_h2);

    let th_h2_rx = Arc::clone(&th_h2);
    let sock_h2_rx = Arc::clone(&sock_h2);
    let rx_h2 = tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_h2_rx.recv_from(&mut buf).await {
            th_h2_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    });
    let th_v2_rx = Arc::clone(&th_v2);
    let sock_v2_rx = Arc::clone(&sock_v2);
    let rx_v2 = tokio::spawn(async move {
        let t0 = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_v2_rx.recv_from(&mut buf).await {
            th_v2_rx.dispatch_inbound(src, &buf[..n], t0.elapsed().as_millis() as u64);
        }
    });

    let host2 = Arc::new(StreamHostController::new());
    let viewer2 = Arc::new(StreamViewerController::new());
    host2.attach_transport(Arc::clone(&th_h2));
    viewer2.attach_transport(Arc::clone(&th_v2));

    let (sid2, mode2, dur2, seg_ms2, _hdr2, _ep2, _p2, _u2) = host2
        .start_p2p_stream(
            ffmpeg.clone(),
            mp4_path.clone(),
            1500,
            720,
            None,
            11.0,
            None,
        )
        .await
        .expect("start_p2p_stream f3 late join failed");
    assert_eq!(mode2, "remux");
    let aligned = host2
        .active_aligned_start()
        .await
        .expect("expected active_aligned_start for SmartRemux");
    eprintln!("[E2E O7B-F3 LATE-JOIN] aligned={aligned:?} keyframes={keyframes:?}");
    assert_eq!(
        aligned.0, 3,
        "11.0s in [0, 1.833, 6.0, 8.5] must snap to seg=3"
    );
    assert!(
        (aligned.1 - 8.5).abs() <= 0.05,
        "expected aligned start ~8.5s, got {}",
        aligned.1
    );

    let (_vp2, v_token2, v_url2, _vep2, settled_start) = viewer2
        .start_p2p_viewer_aligned(
            sid2,
            "host".into(),
            dur2,
            Some(seg_ms2),
            None,
            Some(11.0),
            Some(aligned),
        )
        .await
        .expect("start_p2p_viewer_aligned failed");
    assert!(
        (settled_start - aligned.1).abs() <= 0.05,
        "settled_start={settled_start} aligned={aligned:?} seg_ms2={seg_ms2}"
    );

    let wait_dl = tokio::time::Instant::now() + Duration::from_secs(20);
    while tokio::time::Instant::now() < wait_dl {
        if viewer2.has_init().await && viewer2.buffered_segment_count().await >= 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(viewer2.has_init().await);
    assert_eq!(viewer2.buffered_segment_count().await, 1);
    let rem_ahead_ms = viewer2.buffered_ahead_ms(settled_start).await;
    eprintln!(
        "[E2E O7B-F3 LATE-JOIN] settled_start={settled_start:.3}s rem_ahead_ms={rem_ahead_ms}"
    );
    // Remaining duration from keyframe 8.5s to EOF 14.0s MUST be ~5.5s (NOT 8.0s from 6.0s!).
    assert!(
        (rem_ahead_ms as i64 - 5_500).abs() <= 150,
        "expected ~5500ms remaining from {settled_start:.3}s, got {rem_ahead_ms}ms"
    );

    let pipe_name = format!("epilod-e2e-o7b-f3-{}", std::process::id());
    let mut mpv_child = Command::new(&mpv)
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
        .expect("spawn mpv failed");
    let stderr = mpv_child.stderr.take().unwrap();
    let stderr_task = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        let mut errs = 0usize;
        while let Ok(Some(l)) = lines.next_line().await {
            let lower = l.to_ascii_lowercase();
            if lower.contains("error while decoding") || lower.contains("cabac decode") {
                errs += 1;
            }
        }
        errs
    });

    let client = connect_mpv_pipe(&pipe_name).await;
    let (r_half, mut w_half) = tokio::io::split(client);
    let mut reader = BufReader::new(r_half);
    send_mpv_line(
        &mut w_half,
        r#"{"command":["observe_property",1,"time-pos"],"request_id":100}"#,
    )
    .await;
    for cmd in set_p2p_stream_mpv_props_cmds(1, &v_token2, aligned.1) {
        send_mpv_line(&mut w_half, &cmd).await;
    }
    send_mpv_line(&mut w_half, &loadfile_cmd(20, &v_url2)).await;
    send_mpv_line(&mut w_half, &set_pause_cmd(21, false)).await;

    let mut file_loaded = 0usize;
    let mut eof_seen = false;
    let mut first_pos: Option<f64> = None;
    let dl = tokio::time::Instant::now() + Duration::from_secs(30);
    let mut line = String::new();
    while tokio::time::Instant::now() < dl && !eof_seen {
        let remain = dl - tokio::time::Instant::now();
        line.clear();
        match tokio::time::timeout(remain, reader.read_line(&mut line)).await {
            Ok(Ok(0)) | Err(_) | Ok(Err(_)) => break,
            Ok(Ok(_)) => {
                let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
                    continue;
                };
                if v.get("event").and_then(|x| x.as_str()) == Some("file-loaded") {
                    file_loaded += 1;
                }
                if v.get("event").and_then(|x| x.as_str()) == Some("end-file") {
                    match v.get("reason").and_then(|x| x.as_str()) {
                        Some("error") => panic!("mpv error on late join: {v}"),
                        Some("eof") => eof_seen = true,
                        _ => {}
                    }
                }
                if first_pos.is_none()
                    && v.get("event").and_then(|x| x.as_str()) == Some("property-change")
                    && v.get("name").and_then(|x| x.as_str()) == Some("time-pos")
                {
                    first_pos = v.get("data").and_then(|x| x.as_f64());
                }
            }
        }
    }
    let _ = mpv_child.kill().await;
    let decode_errs = stderr_task.await.unwrap_or(0);
    eprintln!(
        "[E2E O7B-F3 LATE-JOIN MPV] file_loaded={file_loaded} first_pos={first_pos:?} decode_errs={decode_errs} eof_seen={eof_seen}"
    );
    assert_eq!(file_loaded, 1);
    assert_eq!(decode_errs, 0);
    assert!(eof_seen, "late-join mpv did not reach end-file reason=eof");

    host2.stop().await;
    viewer2.stop().await;
    rx_h2.abort();
    rx_v2.abort();
    let _ = fs::remove_dir_all(&tmp_dir);
}

/// Generates a short deterministic 6s 8-bit SDR AV1 (`yuv420p`, `av01`, `av1C`) + AAC MP4
/// fixture using bundled `ffmpeg.exe` (`av1_nvenc`). Returns `Ok(false)` when `av1_nvenc`
/// is unavailable on the host GPU/driver so callers can skip cleanly.
async fn make_av1_aac_test_mp4(
    ffmpeg: &std::path::Path,
    out_path: &std::path::Path,
) -> Result<bool, String> {
    let mut cmd = Command::new(ffmpeg);
    cmd.args([
        "-hide_banner",
        "-nostdin",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=1280x720:rate=24:duration=6",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:sample_rate=48000:duration=6",
        "-c:v",
        "av1_nvenc",
        "-pix_fmt",
        "yuv420p",
        "-tag:v",
        "av01",
        "-preset",
        "p5",
        "-b:v",
        "500k",
        "-maxrate",
        "600k",
        "-bufsize",
        "1000k",
        "-g",
        "48",
        "-keyint_min",
        "48",
        "-no-scenecut",
        "1",
        "-c:a",
        "aac",
        "-b:a",
        "64k",
        "-ac",
        "2",
        "-ar",
        "48000",
        "-movflags",
        "+faststart",
    ])
    .arg(out_path)
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::piped())
    .creation_flags(CREATE_NO_WINDOW);
    let out = cmd
        .output()
        .await
        .map_err(|e| format!("failed spawning ffmpeg for AV1 fixture: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let lower = stderr.to_ascii_lowercase();
        if lower.contains("unknown encoder")
            || lower.contains("cannot load nvcuda")
            || lower.contains("no capable devices")
            || lower.contains("unsupported device")
            || lower.contains("driver does not support")
            || lower.contains("av1") && lower.contains("not supported")
            || lower.contains("error while opening encoder")
        {
            eprintln!("[O8C-P1.5] av1_nvenc unavailable, skipping fixture test: {stderr}");
            return Ok(false);
        }
        return Err(format!(
            "ffmpeg AV1+AAC fixture generation failed: {stderr}"
        ));
    }

    let bytes = fs::read(out_path).map_err(|e| format!("read AV1 fixture: {e}"))?;
    if !bytes.windows(4).any(|w| w == b"av01") {
        return Err("AV1 fixture missing av01 sample entry".to_string());
    }
    if !bytes.windows(4).any(|w| w == b"av1C") {
        return Err("AV1 fixture missing av1C config box".to_string());
    }

    let mut probe = Command::new(ffmpeg);
    probe
        .args(["-hide_banner", "-nostdin", "-i"])
        .arg(out_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW);
    let probe_out = probe
        .output()
        .await
        .map_err(|e| format!("ffmpeg probe failed: {e}"))?;
    let info = String::from_utf8_lossy(&probe_out.stderr);
    if !info.contains("Video: av1") || !info.contains("yuv420p") {
        return Err(format!("AV1 fixture video stream mismatch: {info}"));
    }
    if !info.contains("Audio: aac") {
        return Err(format!("AV1 fixture missing AAC audio stream: {info}"));
    }
    if !info.contains("Duration: 00:00:06") && !info.contains("Duration: 00:00:05.9") {
        return Err(format!("AV1 fixture unexpected duration: {info}"));
    }
    if let Some(dur_line) = info.lines().find(|l| l.contains("Duration:")) {
        eprintln!("[O8C-P1.5 Fixture] {}", dur_line.trim());
    }
    Ok(true)
}

async fn spawn_o8c_udp_pair() -> (
    Arc<StreamHostController>,
    Arc<StreamViewerController>,
    tokio::task::JoinHandle<()>,
    tokio::task::JoinHandle<()>,
) {
    let sock_host = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let sock_viewer = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let addr_host = sock_host.local_addr().unwrap();
    let addr_viewer = sock_viewer.local_addr().unwrap();

    let id_host = P2pIdentity::generate();
    let id_viewer = P2pIdentity::generate();
    let c_host = id_host
        .try_establish_stream_with_psk(id_viewer.pubkey, id_viewer.session_id, None)
        .unwrap();
    let c_viewer = id_viewer
        .try_establish_stream_with_psk(id_host.pubkey, id_host.session_id, None)
        .unwrap();

    let host_seed = [0x44u8; 32];
    let (host_pub, _) = ed25519_sign(&host_seed, b"o8c-p15-init");

    let th_host = Arc::new(StreamTransportHandle::new(0));
    let th_viewer = Arc::new(StreamTransportHandle::new(0));
    *th_host.wire_room.write().unwrap() = "o8c-p15-room".to_string();
    *th_viewer.wire_room.write().unwrap() = "o8c-p15-room".to_string();
    *th_host.local_ed25519_seed.write().unwrap() = Some(host_seed);
    th_host.set_sock_v4(Some(Arc::clone(&sock_host)));
    th_viewer.set_sock_v4(Some(Arc::clone(&sock_viewer)));
    th_host.register_peer("bob", c_host, None);
    th_host.set_peer_addr("bob", addr_viewer);
    th_viewer.register_peer("alice", c_viewer, Some(host_pub));
    th_viewer.set_peer_addr("alice", addr_host);

    let th_host_rx = Arc::clone(&th_host);
    let sock_host_rx = Arc::clone(&sock_host);
    let rx_host = tokio::spawn(async move {
        let t_rx = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_host_rx.recv_from(&mut buf).await {
            th_host_rx.dispatch_inbound(src, &buf[..n], t_rx.elapsed().as_millis() as u64);
        }
    });
    let th_viewer_rx = Arc::clone(&th_viewer);
    let sock_viewer_rx = Arc::clone(&sock_viewer);
    let rx_viewer = tokio::spawn(async move {
        let t_rx = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_viewer_rx.recv_from(&mut buf).await {
            th_viewer_rx.dispatch_inbound(src, &buf[..n], t_rx.elapsed().as_millis() as u64);
        }
    });

    let host_ctrl = Arc::new(StreamHostController::new());
    let viewer_ctrl = Arc::new(StreamViewerController::new());
    host_ctrl.attach_transport(th_host);
    viewer_ctrl.attach_transport(th_viewer);
    (host_ctrl, viewer_ctrl, rx_host, rx_viewer)
}

struct RestoreAv1DormantGuard;
impl Drop for RestoreAv1DormantGuard {
    fn drop(&mut self) {
        crate::stream_viewer::set_av1_decode_supported(false);
    }
}

/// O8-C Phase 1.5 deterministic harness coordination test:
/// 1. Host exposes `sid` via `start_p2p_stream_with_sid_notify` while capability wait is pending.
/// 2. Real Viewer connects through `start_p2p_viewer` using that `sid`.
/// 3. Real `StreamPacket::PeerCaps(CAP_VIEWER_AV1)` arrives over encrypted UDP before the
///    1,000ms deadline and is accepted by the Host P2P task (via `PrepareSession`).
/// 4. Host naturally selects `SmartRemux` (`mode == "remux"`, `is_av1_active == true`).
/// 5. Non-AV1 peer and timeout (no viewer) both fail closed to `Transcode`.
#[tokio::test]
async fn o8c_phase1_5_av1_smart_remux_harness_coordination_and_fail_closed() {
    let _e2e_guard = LIVE_E2E_SERIAL.lock().await;
    let _restore_av1 = RestoreAv1DormantGuard;

    let mpv_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("mpv");
    let ffmpeg = mpv_dir.join("ffmpeg.exe");
    let mpv = mpv_dir.join("mpv.exe");
    if !ffmpeg.is_file() || !mpv.is_file() {
        eprintln!("Skipping O8-C Phase 1.5 test: bundled ffmpeg.exe or mpv.exe missing.");
        return;
    }

    let unique = format!(
        "epilod-o8c-p15-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    );
    let tmp_dir = std::env::temp_dir().join(&unique);
    fs::create_dir_all(&tmp_dir).expect("create o8c p1.5 temp dir");
    let av1_mp4 = tmp_dir.join("av1_sdr8_aac.mp4");

    match make_av1_aac_test_mp4(&ffmpeg, &av1_mp4).await {
        Ok(true) => {}
        Ok(false) => {
            let _ = fs::remove_dir_all(&tmp_dir);
            return;
        }
        Err(e) => {
            let _ = fs::remove_dir_all(&tmp_dir);
            panic!("{e}");
        }
    }
    eprintln!("[O8C-P1.5] Generated & verified 6s 8-bit SDR AV1 (av01/av1C) + AAC fixture");

    // Case 1: Real bundled AV1 decode probe passes -> real Viewer advertises CAP_VIEWER_AV1
    // during the 1,000ms wait -> Host selects SmartRemux with is_av1_active == true.
    crate::stream_viewer::clear_av1_withdrawn_for_test();
    let probe_ok = crate::stream_viewer::probe_viewer_av1_decode_once(&ffmpeg, &mpv).await;
    if !probe_ok {
        eprintln!(
            "Skipping O8-C Phase 1.5 happy path: bundled mpv AV1 decode probe returned false."
        );
        let _ = fs::remove_dir_all(&tmp_dir);
        return;
    }
    assert!(crate::stream_viewer::av1_decode_supported());

    {
        let (host, viewer, rx_h, rx_v) = spawn_o8c_udp_pair().await;
        let (sid_tx, sid_rx) = tokio::sync::oneshot::channel::<String>();
        let host_c = Arc::clone(&host);
        let ff_c = ffmpeg.clone();
        let mp4_c = av1_mp4.clone();
        let host_task = tokio::spawn(async move {
            host_c
                .start_p2p_stream_with_sid_notify(ff_c, mp4_c, 750, 720, None, 0.0, None, sid_tx)
                .await
        });

        let sid = tokio::time::timeout(Duration::from_secs(5), sid_rx)
            .await
            .expect("timed out waiting for early sid notification")
            .expect("sid_tx dropped before sending sid");
        assert!(
            !host_task.is_finished(),
            "host start_p2p_stream must still be pending when sid is exposed"
        );

        viewer
            .start_p2p_viewer(
                sid.clone(),
                "alice".to_string(),
                Some(6.0),
                Some(2_000),
                None,
                None,
            )
            .await
            .expect("viewer start_p2p_viewer failed");

        let (returned_sid, mode, _dur, _seg_ms, _hdr, _ep, _hp, _hurl) = host_task
            .await
            .expect("host start task panicked")
            .expect("host start_p2p_stream failed");
        eprintln!(
            "[O8C-P1.5 Case 1] sid_match={} mode={} is_av1_active={}",
            returned_sid == sid,
            mode,
            host.is_av1_active_for_test()
        );
        assert_eq!(returned_sid, sid);
        assert_eq!(
            mode, "remux",
            "expected AV1 SmartRemux when real Viewer advertises CAP_VIEWER_AV1"
        );
        assert!(
            host.is_av1_active_for_test(),
            "is_av1_active must be true for AV1 SmartRemux"
        );

        host.stop().await;
        viewer.stop().await;
        rx_h.abort();
        rx_v.abort();
    }

    // Case 2: Non-AV1 peer connects during wait -> fails closed to Transcode.
    crate::stream_viewer::set_av1_decode_supported(false);
    assert!(!crate::stream_viewer::av1_decode_supported());
    {
        let (host, viewer, rx_h, rx_v) = spawn_o8c_udp_pair().await;
        let (sid_tx, sid_rx) = tokio::sync::oneshot::channel::<String>();
        let host_c = Arc::clone(&host);
        let ff_c = ffmpeg.clone();
        let mp4_c = av1_mp4.clone();
        let host_task = tokio::spawn(async move {
            host_c
                .start_p2p_stream_with_sid_notify(ff_c, mp4_c, 750, 720, None, 0.0, None, sid_tx)
                .await
        });

        let sid = tokio::time::timeout(Duration::from_secs(5), sid_rx)
            .await
            .expect("timed out waiting for early sid (case 2)")
            .expect("sid_tx dropped (case 2)");
        viewer
            .start_p2p_viewer(
                sid.clone(),
                "alice".to_string(),
                Some(6.0),
                Some(2_000),
                None,
                None,
            )
            .await
            .expect("viewer start_p2p_viewer failed (case 2)");

        let (_returned_sid, mode, _dur, _seg_ms, _hdr, _ep, _hp, _hurl) = host_task
            .await
            .expect("host task panicked (case 2)")
            .expect("host start_p2p_stream failed (case 2)");
        eprintln!(
            "[O8C-P1.5 Case 2 non-AV1 peer] mode={} is_av1_active={}",
            mode,
            host.is_av1_active_for_test()
        );
        assert_eq!(
            mode, "transcode",
            "non-AV1 peer must fail closed to transcode"
        );
        assert!(!host.is_av1_active_for_test());

        host.stop().await;
        viewer.stop().await;
        rx_h.abort();
        rx_v.abort();
    }

    // Case 3: No viewer connects before 1,000ms deadline -> timeout fails closed to Transcode.
    {
        let (host, viewer, rx_h, rx_v) = spawn_o8c_udp_pair().await;
        let t0 = std::time::Instant::now();
        let (_sid, mode, _dur, _seg_ms, _hdr, _ep, _hp, _hurl) = host
            .start_p2p_stream(ffmpeg.clone(), av1_mp4.clone(), 750, 720, None, 0.0, None)
            .await
            .expect("host start_p2p_stream failed (case 3)");
        let elapsed_ms = t0.elapsed().as_millis();
        eprintln!(
            "[O8C-P1.5 Case 3 timeout] mode={} elapsed_ms={} is_av1_active={}",
            mode,
            elapsed_ms,
            host.is_av1_active_for_test()
        );
        assert_eq!(
            mode, "transcode",
            "timeout without PeerCaps must fail closed to transcode"
        );
        assert!(!host.is_av1_active_for_test());
        assert!(
            elapsed_ms >= 900,
            "expected bounded ~1,000ms wait before timeout, got {elapsed_ms}ms"
        );

        host.stop().await;
        viewer.stop().await;
        rx_h.abort();
        rx_v.abort();
    }

    let _ = fs::remove_dir_all(&tmp_dir);
}

async fn http_get_viewer_bytes(port: u16, path: &str, token: &str) -> Result<Vec<u8>, String> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .map_err(|e| format!("connect 127.0.0.1:{port}: {e}"))?;
    let req = format!(
        "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Epilod-Token: {token}\r\nConnection: close\r\n\r\n"
    );
    stream
        .write_all(req.as_bytes())
        .await
        .map_err(|e| format!("write req {path}: {e}"))?;
    let mut raw = Vec::new();
    stream
        .read_to_end(&mut raw)
        .await
        .map_err(|e| format!("read resp {path}: {e}"))?;
    let Some(hdr_end) = raw.windows(4).position(|w| w == b"\r\n\r\n") else {
        return Err(format!("malformed HTTP response for {path}"));
    };
    let hdr = String::from_utf8_lossy(&raw[..hdr_end]);
    if !hdr.starts_with("HTTP/1.1 200") && !hdr.starts_with("HTTP/1.0 200") {
        return Err(format!("non-200 HTTP response for {path}: {hdr}"));
    }
    Ok(raw[hdr_end + 4..].to_vec())
}

fn parse_hex_sid_16(hex: &str) -> [u8; 16] {
    let mut out = [0u8; 16];
    assert_eq!(hex.len(), 32, "expected 32-char hex session id, got {hex}");
    for i in 0..16 {
        out[i] = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).expect("valid hex byte");
    }
    out
}

/// O8-C Phase 1.4 Phase B — Positive live AV1 SmartRemux media E2E:
/// - Real host startup + early sid notification + real Viewer PeerCaps(CAP_VIEWER_AV1)
/// - Verifies SmartRemux selection (`mode == "remux"`, `is_av1_active == true`)
/// - Verifies real emitted `init.mp4` (`av01`, `av1C`, `mp4a`) & parsed fMP4 media fragments (`moof`/`mdat`)
/// - Plays live via bundled `mpv.exe` (verifies AV1 video + AAC audio)
/// - Performs a non-zero seek (`3.0s`), verifies playback resumes, and waits for clean EOF
#[tokio::test]
async fn o8c_phase1_4_live_av1_smart_remux_media_seek_and_eof() {
    let _e2e_guard = LIVE_E2E_SERIAL.lock().await;
    let _restore_av1 = RestoreAv1DormantGuard;

    let mpv_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("mpv");
    let ffmpeg = mpv_dir.join("ffmpeg.exe");
    let mpv = mpv_dir.join("mpv.exe");
    if !ffmpeg.is_file() || !mpv.is_file() {
        eprintln!(
            "Skipping O8-C Phase 1.4 live media test: bundled ffmpeg.exe or mpv.exe missing."
        );
        return;
    }

    let unique = format!(
        "epilod-o8c-p14b-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    );
    let tmp_dir = std::env::temp_dir().join(&unique);
    fs::create_dir_all(&tmp_dir).expect("create o8c p1.4b temp dir");
    let av1_mp4 = tmp_dir.join("av1_sdr8_aac.mp4");
    match make_av1_aac_test_mp4(&ffmpeg, &av1_mp4).await {
        Ok(true) => {}
        Ok(false) => {
            let _ = fs::remove_dir_all(&tmp_dir);
            return;
        }
        Err(e) => {
            let _ = fs::remove_dir_all(&tmp_dir);
            panic!("{e}");
        }
    }

    crate::stream_viewer::clear_av1_withdrawn_for_test();
    let probe_ok = crate::stream_viewer::probe_viewer_av1_decode_once(&ffmpeg, &mpv).await;
    if !probe_ok {
        eprintln!("Skipping O8-C Phase 1.4 live media test: bundled mpv AV1 decode probe false.");
        let _ = fs::remove_dir_all(&tmp_dir);
        return;
    }

    let (host, viewer, rx_h, rx_v) = spawn_o8c_udp_pair().await;
    let (sid_tx, sid_rx) = tokio::sync::oneshot::channel::<String>();
    let host_c = Arc::clone(&host);
    let ff_c = ffmpeg.clone();
    let mp4_c = av1_mp4.clone();
    let host_task = tokio::spawn(async move {
        host_c
            .start_p2p_stream_with_sid_notify(ff_c, mp4_c, 750, 720, None, 0.0, None, sid_tx)
            .await
    });

    let sid = tokio::time::timeout(Duration::from_secs(5), sid_rx)
        .await
        .expect("early sid timeout")
        .expect("sid_tx dropped");
    assert!(
        !host_task.is_finished(),
        "host must be pending when sid arrives"
    );

    let (v_port, v_token, v_url, _v_epoch, _v_start) = viewer
        .start_p2p_viewer(
            sid.clone(),
            "alice".to_string(),
            Some(6.0),
            Some(2_000),
            None,
            None,
        )
        .await
        .expect("start_p2p_viewer failed");

    let (returned_sid, mode, dur_secs, seg_ms, _hdr, _ep, _hp, _hurl) = host_task
        .await
        .expect("host task panicked")
        .expect("host start_p2p_stream failed");
    assert_eq!(returned_sid, sid);
    assert_eq!(mode, "remux");
    assert!(host.is_av1_active_for_test());
    eprintln!(
        "[O8C-P1.4B] Started AV1 SmartRemux sid={sid} mode={mode} dur={dur_secs:?} seg_ms={seg_ms} is_av1_active=true"
    );

    // Wait for init.mp4 + all segments (3 segments expected for 6s @ 2s GOP).
    let buf_dl = tokio::time::Instant::now() + Duration::from_secs(20);
    let mut seg_count = 0usize;
    while tokio::time::Instant::now() < buf_dl {
        let got_init = viewer.has_init().await;
        seg_count = viewer.buffered_segment_count().await;
        if got_init && seg_count >= 3 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let (_, init_epoch, _, _, ahead_ms) = viewer
        .session_snapshot()
        .await
        .expect("viewer session snapshot missing");
    assert!(viewer.has_init().await, "viewer did not receive init.mp4");
    assert!(
        seg_count >= 2,
        "expected >=2 AV1 fragments received, got {seg_count}"
    );

    let init_bytes = http_get_viewer_bytes(v_port, &format!("/{init_epoch}/init.mp4"), &v_token)
        .await
        .expect("fetch init.mp4 failed");
    let has_av01 = init_bytes.windows(4).any(|w| w == b"av01");
    let has_av1c = init_bytes.windows(4).any(|w| w == b"av1C");
    let has_mp4a = init_bytes.windows(4).any(|w| w == b"mp4a");
    let has_opus = init_bytes.windows(4).any(|w| w == b"Opus");
    let has_ftyp = init_bytes.windows(4).any(|w| w == b"ftyp");
    let has_moov = init_bytes.windows(4).any(|w| w == b"moov");
    eprintln!(
        "[O8C-P1.4B INIT] epoch={init_epoch} bytes={} ftyp={has_ftyp} moov={has_moov} av01={has_av01} av1C={has_av1c} mp4a={has_mp4a} Opus={has_opus} seg_count={seg_count} ahead_ms={ahead_ms}",
        init_bytes.len()
    );
    assert!(has_ftyp && has_moov, "init.mp4 missing ftyp/moov");
    assert!(has_av01 && has_av1c, "init.mp4 missing av01/av1C");
    assert!(
        has_mp4a || has_opus,
        "init.mp4 missing mp4a/Opus audio sample entry"
    );

    let m3u8_bytes = http_get_viewer_bytes(v_port, &format!("/{init_epoch}/stream.m3u8"), &v_token)
        .await
        .expect("fetch stream.m3u8 failed");
    let m3u8 = String::from_utf8_lossy(&m3u8_bytes);
    let mut fetched_segs = 0usize;
    let mut extinf_list = Vec::new();
    for line in m3u8.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("#EXTINF:") {
            extinf_list.push(rest.trim_end_matches(',').to_string());
        } else if trimmed.ends_with(".m4s") {
            let path = if trimmed.starts_with('/') {
                trimmed.to_string()
            } else {
                format!("/{init_epoch}/{trimmed}")
            };
            if let Ok(seg_bytes) = http_get_viewer_bytes(v_port, &path, &v_token).await {
                let has_moof = seg_bytes.windows(4).any(|w| w == b"moof");
                let has_mdat = seg_bytes.windows(4).any(|w| w == b"mdat");
                eprintln!(
                    "[O8C-P1.4B SEG] path={path} bytes={} moof={has_moof} mdat={has_mdat}",
                    seg_bytes.len()
                );
                assert!(has_moof && has_mdat, "segment {path} missing moof/mdat");
                fetched_segs += 1;
            }
        }
    }
    eprintln!("[O8C-P1.4B M3U8] fetched_segs={fetched_segs} extinf={extinf_list:?}");
    assert!(
        fetched_segs >= 2,
        "expected >=2 valid m4s segments, got {fetched_segs}"
    );

    // Drive real bundled mpv.exe: load -> verify AV1+AAC codecs -> seek to 3.0s -> EOF.
    let pipe_name = format!("epilod-o8c-p14b-mpv-{}", std::process::id());
    let mut mpv_child = Command::new(&mpv)
        .args([
            "--no-config",
            "--idle=yes",
            "--vo=null",
            "--ao=null",
            "--audio-display=no",
            "--msg-level=vd=v,ad=v,ffmpeg=warn,cplayer=info",
            &format!(r"--input-ipc-server=\\.\pipe\{pipe_name}"),
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .expect("spawn mpv failed");
    let stderr = mpv_child.stderr.take().unwrap();
    let stderr_task = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        let mut errs = 0usize;
        while let Ok(Some(l)) = lines.next_line().await {
            let lower = l.to_ascii_lowercase();
            if lower.contains("error while decoding") || lower.contains("decoding failed") {
                errs += 1;
            }
        }
        errs
    });

    let client = connect_mpv_pipe(&pipe_name).await;
    let (r_half, mut w_half) = tokio::io::split(client);
    let mut reader = BufReader::new(r_half);
    send_mpv_line(
        &mut w_half,
        r#"{"command":["observe_property",1,"time-pos"],"request_id":101}"#,
    )
    .await;
    send_mpv_line(
        &mut w_half,
        r#"{"command":["observe_property",2,"video-codec"],"request_id":102}"#,
    )
    .await;
    send_mpv_line(
        &mut w_half,
        r#"{"command":["observe_property",3,"audio-codec-name"],"request_id":103}"#,
    )
    .await;
    for cmd in set_p2p_stream_mpv_props_cmds(1, &v_token, 0.0) {
        send_mpv_line(&mut w_half, &cmd).await;
    }
    send_mpv_line(&mut w_half, &loadfile_cmd(20, &v_url)).await;
    send_mpv_line(&mut w_half, &set_pause_cmd(21, false)).await;

    let mut file_loaded = false;
    let mut max_pos_before_seek = -1.0f64;
    let mut max_pos_after_seek = -1.0f64;
    let mut seek_sent = false;
    let mut eof_seen = false;
    let mut video_codec: Option<String> = None;
    let mut audio_codec: Option<String> = None;
    let dl = tokio::time::Instant::now() + Duration::from_secs(30);
    let mut line = String::new();

    while tokio::time::Instant::now() < dl && !eof_seen {
        let remain = dl - tokio::time::Instant::now();
        line.clear();
        match tokio::time::timeout(remain, reader.read_line(&mut line)).await {
            Ok(Ok(0)) | Err(_) | Ok(Err(_)) => break,
            Ok(Ok(_)) => {
                let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
                    continue;
                };
                if v.get("event").and_then(|x| x.as_str()) == Some("file-loaded") {
                    file_loaded = true;
                }
                if v.get("event").and_then(|x| x.as_str()) == Some("end-file") {
                    match v.get("reason").and_then(|x| x.as_str()) {
                        Some("error") => {
                            panic!("mpv end-file error during AV1 SmartRemux playback: {v}")
                        }
                        Some("eof") => eof_seen = true,
                        _ => {}
                    }
                }
                if v.get("event").and_then(|x| x.as_str()) == Some("property-change") {
                    match v.get("name").and_then(|x| x.as_str()) {
                        Some("video-codec") => {
                            if let Some(s) = v.get("data").and_then(|x| x.as_str()) {
                                if !s.is_empty() {
                                    video_codec = Some(s.to_string());
                                }
                            }
                        }
                        Some("audio-codec-name") => {
                            if let Some(s) = v.get("data").and_then(|x| x.as_str()) {
                                if !s.is_empty() {
                                    audio_codec = Some(s.to_string());
                                }
                            }
                        }
                        Some("time-pos") => {
                            if let Some(t) = v.get("data").and_then(|x| x.as_f64()) {
                                if !seek_sent {
                                    if t > max_pos_before_seek {
                                        max_pos_before_seek = t;
                                    }
                                    if file_loaded && t >= 0.8 {
                                        send_mpv_line(&mut w_half, &seek_absolute_cmd(30, 3.0))
                                            .await;
                                        seek_sent = true;
                                    }
                                } else if t > max_pos_after_seek {
                                    max_pos_after_seek = t;
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    }
    let _ = mpv_child.kill().await;
    let decode_errs = stderr_task.await.unwrap_or(0);
    let (_, final_epoch, _, _, _) = viewer
        .session_snapshot()
        .await
        .expect("viewer snapshot after playback missing");
    eprintln!(
        "[O8C-P1.4B MPV] file_loaded={file_loaded} init_epoch={init_epoch} final_epoch={final_epoch} video_codec={video_codec:?} audio_codec={audio_codec:?} max_before_seek={max_pos_before_seek:.3} seek_sent={seek_sent} max_after_seek={max_pos_after_seek:.3} eof_seen={eof_seen} decode_errs={decode_errs}"
    );
    assert!(file_loaded, "mpv did not load AV1 SmartRemux stream");
    assert!(
        video_codec
            .as_deref()
            .is_some_and(|c| c.to_ascii_lowercase().contains("av1")),
        "expected AV1 video codec in mpv, got {video_codec:?}"
    );
    assert!(
        audio_codec.as_deref().is_some_and(|c| {
            let l = c.to_ascii_lowercase();
            l.contains("aac") || l.contains("opus")
        }),
        "expected AAC or Opus audio codec in mpv, got {audio_codec:?}"
    );
    assert!(seek_sent, "did not reach 0.8s playback to issue seek");
    assert!(
        max_pos_after_seek >= 2.8,
        "expected playback to resume >=2.8s after seek to 3.0s, got {max_pos_after_seek:.3}"
    );
    assert!(eof_seen, "mpv did not reach clean end-file reason=eof");
    assert_eq!(decode_errs, 0, "mpv reported {decode_errs} decode errors");

    host.stop().await;
    viewer.stop().await;
    rx_h.abort();
    rx_v.abort();
    let _ = fs::remove_dir_all(&tmp_dir);
}

/// O8-C Phase 1.4 Phase C — Mid-session non-AV1 second peer:
/// - Viewer 1 (`bob`) starts AV1 SmartRemux (`mode == "remux"`, `is_av1_active == true`).
/// - Second encrypted UDP peer (`charlie`) joins and sends authenticated `PeerCaps`
///   WITHOUT `CAP_VIEWER_AV1`.
/// - Verifies `charlie` receives 0 AV1 init/segment packets, host falls back to non-AV1
///   transcode on a fresh epoch (`epoch >= 2`), and Viewer 1's new-epoch `init.mp4` contains
///   no `av01`/`av1C`.
#[tokio::test]
async fn o8c_phase1_4_mid_session_non_av1_peer_blocks_and_falls_back() {
    let _e2e_guard = LIVE_E2E_SERIAL.lock().await;
    let _restore_av1 = RestoreAv1DormantGuard;

    let mpv_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("mpv");
    let ffmpeg = mpv_dir.join("ffmpeg.exe");
    let mpv = mpv_dir.join("mpv.exe");
    if !ffmpeg.is_file() || !mpv.is_file() {
        eprintln!("Skipping O8-C Phase 1.4C test: bundled ffmpeg.exe or mpv.exe missing.");
        return;
    }

    let unique = format!(
        "epilod-o8c-p14c-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    );
    let tmp_dir = std::env::temp_dir().join(&unique);
    fs::create_dir_all(&tmp_dir).expect("create o8c p1.4c temp dir");
    let av1_mp4 = tmp_dir.join("av1_sdr8_aac.mp4");
    match make_av1_aac_test_mp4(&ffmpeg, &av1_mp4).await {
        Ok(true) => {}
        Ok(false) => {
            let _ = fs::remove_dir_all(&tmp_dir);
            return;
        }
        Err(e) => {
            let _ = fs::remove_dir_all(&tmp_dir);
            panic!("{e}");
        }
    }

    crate::stream_viewer::clear_av1_withdrawn_for_test();
    let probe_ok = crate::stream_viewer::probe_viewer_av1_decode_once(&ffmpeg, &mpv).await;
    if !probe_ok {
        eprintln!("Skipping O8-C Phase 1.4C test: bundled mpv AV1 decode probe false.");
        let _ = fs::remove_dir_all(&tmp_dir);
        return;
    }

    // Build real encrypted UDP star: alice (host) <-> bob (Viewer 1, AV1-capable).
    let sock_host = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let sock_bob = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let sock_charlie = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let addr_host = sock_host.local_addr().unwrap();
    let addr_bob = sock_bob.local_addr().unwrap();
    let addr_charlie = sock_charlie.local_addr().unwrap();

    let id_host = P2pIdentity::generate();
    let id_bob = P2pIdentity::generate();
    let id_charlie = P2pIdentity::generate();

    let c_hb = id_host
        .try_establish_stream_with_psk(id_bob.pubkey, id_bob.session_id, None)
        .unwrap();
    let c_bh = id_bob
        .try_establish_stream_with_psk(id_host.pubkey, id_host.session_id, None)
        .unwrap();
    let c_hc = id_host
        .try_establish_stream_with_psk(id_charlie.pubkey, id_charlie.session_id, None)
        .unwrap();
    let c_ch = id_charlie
        .try_establish_stream_with_psk(id_host.pubkey, id_host.session_id, None)
        .unwrap();

    let host_seed = [0x55u8; 32];
    let (host_pub, _) = ed25519_sign(&host_seed, b"o8c-p14c-init");

    let th_host = Arc::new(StreamTransportHandle::new(0));
    let th_bob = Arc::new(StreamTransportHandle::new(0));
    let th_charlie = Arc::new(StreamTransportHandle::new(0));
    for th in [&th_host, &th_bob, &th_charlie] {
        *th.wire_room.write().unwrap() = "o8c-p14c-room".to_string();
    }
    *th_host.local_ed25519_seed.write().unwrap() = Some(host_seed);
    th_host.set_sock_v4(Some(Arc::clone(&sock_host)));
    th_bob.set_sock_v4(Some(Arc::clone(&sock_bob)));
    th_charlie.set_sock_v4(Some(Arc::clone(&sock_charlie)));

    // Register bob first so AV1 SmartRemux activates cleanly.
    th_host.register_peer("bob", c_hb, None);
    th_host.set_peer_addr("bob", addr_bob);
    th_bob.register_peer("alice", c_bh, Some(host_pub));
    th_bob.set_peer_addr("alice", addr_host);

    let th_h_rx = Arc::clone(&th_host);
    let sock_h_rx = Arc::clone(&sock_host);
    let rx_h = tokio::spawn(async move {
        let t_rx = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_h_rx.recv_from(&mut buf).await {
            th_h_rx.dispatch_inbound(src, &buf[..n], t_rx.elapsed().as_millis() as u64);
        }
    });
    let th_b_rx = Arc::clone(&th_bob);
    let sock_b_rx = Arc::clone(&sock_bob);
    let rx_b = tokio::spawn(async move {
        let t_rx = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_b_rx.recv_from(&mut buf).await {
            th_b_rx.dispatch_inbound(src, &buf[..n], t_rx.elapsed().as_millis() as u64);
        }
    });

    let host = Arc::new(StreamHostController::new());
    let viewer1 = Arc::new(StreamViewerController::new());
    host.attach_transport(Arc::clone(&th_host));
    viewer1.attach_transport(Arc::clone(&th_bob));

    let (sid_tx, sid_rx) = tokio::sync::oneshot::channel::<String>();
    let host_c = Arc::clone(&host);
    let ff_c = ffmpeg.clone();
    let mp4_c = av1_mp4.clone();
    let host_task = tokio::spawn(async move {
        host_c
            .start_p2p_stream_with_sid_notify(ff_c, mp4_c, 750, 720, None, 0.0, None, sid_tx)
            .await
    });

    let sid = tokio::time::timeout(Duration::from_secs(5), sid_rx)
        .await
        .expect("early sid timeout")
        .expect("sid_tx dropped");
    let sid_bytes = parse_hex_sid_16(&sid);

    let (v_port, v_token, _v_url, _v_ep, _v_start) = viewer1
        .start_p2p_viewer(
            sid.clone(),
            "alice".to_string(),
            Some(6.0),
            Some(2_000),
            None,
            None,
        )
        .await
        .expect("viewer1 start failed");

    let (_ret_sid, mode, _dur, _seg_ms, _hdr, _ep, _hp, _hurl) = host_task
        .await
        .expect("host task panicked")
        .expect("host start failed");
    assert_eq!(mode, "remux");
    assert!(host.is_av1_active_for_test());

    // Wait for Viewer 1 to receive epoch-1 AV1 init.mp4 + >=1 segment.
    let v1_dl = tokio::time::Instant::now() + Duration::from_secs(15);
    while tokio::time::Instant::now() < v1_dl {
        if viewer1.has_init().await && viewer1.buffered_segment_count().await >= 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let (_, ep_before, _, _, _) = viewer1.session_snapshot().await.expect("v1 snapshot");
    let init_before = http_get_viewer_bytes(v_port, &format!("/{ep_before}/init.mp4"), &v_token)
        .await
        .expect("fetch epoch-1 init.mp4 failed");
    assert!(
        init_before.windows(4).any(|w| w == b"av01")
            && init_before.windows(4).any(|w| w == b"av1C"),
        "epoch {ep_before} init.mp4 must be AV1 before charlie joins"
    );

    // Attach charlie (non-AV1 peer) and inspect every raw encrypted packet sent to charlie.
    let (ch_tx, mut ch_rx) = mpsc::channel::<(std::net::SocketAddr, Vec<u8>)>(512);
    th_charlie.set_inbound_tx(ch_tx);
    th_charlie.register_peer("alice", c_ch, Some(host_pub));
    th_charlie.set_peer_addr("alice", addr_host);
    th_host.register_peer("charlie", c_hc, None);
    th_host.set_peer_addr("charlie", addr_charlie);

    let th_c_rx = Arc::clone(&th_charlie);
    let sock_c_rx = Arc::clone(&sock_charlie);
    let rx_c = tokio::spawn(async move {
        let t_rx = std::time::Instant::now();
        let mut buf = [0u8; 2048];
        while let Ok((n, src)) = sock_c_rx.recv_from(&mut buf).await {
            th_c_rx.dispatch_inbound(src, &buf[..n], t_rx.elapsed().as_millis() as u64);
        }
    });

    let th_c_cap = Arc::clone(&th_charlie);
    let cap_task = tokio::spawn(async move {
        let pkt = StreamPacket::PeerCaps {
            session_id: sid_bytes,
            caps_version: epilod_core::p2p_stream::PEER_CAPS_VERSION_V1,
            cap_bits: epilod_core::p2p_stream::CAP_VIEWER_DYNAMIC_DURATIONS, // NO CAP_VIEWER_AV1!
            state_bits: 0,
        };
        for _ in 0..10 {
            let _ = th_c_cap.send_packet("alice", &pkt).await;
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    });

    let mut charlie_ep1_blocks = 0usize;
    let mut charlie_ep1_metas = 0usize;
    let mut charlie_av1_init_chunks = 0usize;
    let mut charlie_av1_adverts = 0usize;
    let mut charlie_new_ep_inits = 0usize;
    let mut charlie_new_ep_metas = 0usize;
    let mut fallback_done = false;

    let fb_dl = tokio::time::Instant::now() + Duration::from_secs(12);
    while tokio::time::Instant::now() < fb_dl {
        if let Ok(Some((src, raw))) =
            tokio::time::timeout(Duration::from_millis(100), ch_rx.recv()).await
        {
            if let Some((_peer, pkt)) = th_charlie.open_from_addr(src, &raw) {
                match pkt {
                    StreamPacket::InitChunk { data, .. } => {
                        if data.windows(4).any(|w| w == b"av01" || w == b"av1C") {
                            charlie_av1_init_chunks += 1;
                        } else if !host.is_av1_active_for_test() {
                            charlie_new_ep_inits += 1;
                        }
                    }
                    StreamPacket::SwarmAdvert { epoch, .. } => {
                        if epoch <= ep_before as u32 && host.is_av1_active_for_test() {
                            charlie_av1_adverts += 1;
                        }
                    }
                    StreamPacket::SegmentMeta { epoch, .. } => {
                        if epoch <= ep_before as u32 {
                            charlie_ep1_metas += 1;
                        } else {
                            charlie_new_ep_metas += 1;
                        }
                    }
                    StreamPacket::Block { epoch, .. } if epoch <= ep_before as u32 => {
                        charlie_ep1_blocks += 1;
                    }
                    _ => {}
                }
            }
        }
        if !host.is_av1_active_for_test() {
            if let Some((_, ep_now, _, _, _)) = viewer1.session_snapshot().await {
                if ep_now > ep_before {
                    fallback_done = true;
                    break;
                }
            }
        }
    }
    cap_task.abort();

    let (_, ep_after, _, _, _) = viewer1.session_snapshot().await.expect("v1 snapshot after");
    eprintln!(
        "[O8C-P1.4C] ep_before={ep_before} ep_after={ep_after} is_av1_active_after={} fallback_done={fallback_done} charlie_av1_init_chunks={charlie_av1_init_chunks} charlie_av1_adverts={charlie_av1_adverts} charlie_ep1_metas={charlie_ep1_metas} charlie_ep1_blocks={charlie_ep1_blocks} charlie_new_ep_inits={charlie_new_ep_inits} charlie_new_ep_metas={charlie_new_ep_metas}",
        host.is_av1_active_for_test()
    );
    assert!(
        fallback_done && !host.is_av1_active_for_test(),
        "host did not fall back from AV1 to HEVC/H264 after non-AV1 peer joined"
    );
    assert!(
        ep_after > ep_before,
        "expected fresh epoch > {ep_before} after fallback, got {ep_after}"
    );
    assert_eq!(
        charlie_av1_init_chunks, 0,
        "non-AV1 charlie must never receive AV1 init chunks"
    );
    assert_eq!(
        charlie_av1_adverts, 0,
        "non-AV1 charlie must never receive epoch-1 AV1 SwarmAdvert packets"
    );
    assert_eq!(
        charlie_ep1_metas, 0,
        "non-AV1 charlie must never receive epoch-1 AV1 SegmentMeta"
    );
    assert_eq!(
        charlie_ep1_blocks, 0,
        "non-AV1 charlie must never receive epoch-1 AV1 SegmentBlock"
    );
    assert!(
        charlie_new_ep_inits > 0,
        "non-AV1 charlie must receive fresh non-AV1 InitChunk packets after fallback"
    );
    assert!(
        charlie_new_ep_metas > 0,
        "non-AV1 charlie must receive fresh non-AV1 SegmentMeta packets after fallback"
    );

    // Wait briefly for Viewer 1 to receive the fresh non-AV1 init.mp4.
    let v1_init_dl = tokio::time::Instant::now() + Duration::from_secs(5);
    let mut init_after = Vec::new();
    while tokio::time::Instant::now() < v1_init_dl {
        if let Ok(bytes) =
            http_get_viewer_bytes(v_port, &format!("/{ep_after}/init.mp4"), &v_token).await
        {
            if !bytes.is_empty() {
                init_after = bytes;
                break;
            }
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let after_av01 = init_after.windows(4).any(|w| w == b"av01");
    let after_av1c = init_after.windows(4).any(|w| w == b"av1C");
    let after_hevc = init_after
        .windows(4)
        .any(|w| w == b"hvc1" || w == b"hev1" || w == b"hvcC");
    let after_h264 = init_after.windows(4).any(|w| w == b"avc1" || w == b"avcC");
    eprintln!(
        "[O8C-P1.4C INIT-AFTER] epoch={ep_after} bytes={} av01={after_av01} av1C={after_av1c} hevc={after_hevc} h264={after_h264}",
        init_after.len()
    );
    assert!(
        !init_after.is_empty(),
        "missing fresh init.mp4 for epoch {ep_after}"
    );
    assert!(
        !after_av01 && !after_av1c,
        "fallback init.mp4 must not contain av01/av1C"
    );
    assert!(
        after_hevc || after_h264,
        "fallback init.mp4 must carry HEVC or H.264 sample entry"
    );
    // Wait for compatible Viewer 1 to buffer at least 1 segment in the fresh epoch.
    let v1_seg_dl = tokio::time::Instant::now() + Duration::from_secs(5);
    while tokio::time::Instant::now() < v1_seg_dl {
        if viewer1.has_init().await && viewer1.buffered_segment_count().await >= 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(
        viewer1.has_init().await && viewer1.buffered_segment_count().await >= 1,
        "compatible Viewer 1 must remain healthy with buffered media in epoch {ep_after}"
    );

    host.stop().await;
    viewer1.stop().await;
    rx_h.abort();
    rx_b.abort();
    rx_c.abort();
    let _ = fs::remove_dir_all(&tmp_dir);
}

/// O15 Phase 3.1: Drives the real `StreamHostController::start_local_loopback` through a
/// temporary `%TEMP%\epilod-o15-p31\ff_wrap.exe` wrapper (never modifying bundled `ffmpeg.exe`)
/// to validate production CUDA fallback on:
/// - `cuda_init`, `scale_cuda`, `nvenc_ctx`, `early_exit`
/// - Preserved `-b:v 750k`, resolution, and `-hwaccel d3d11va` fallback (no retry loop)
/// - Clean new-session reset (`cuda_disabled` resets to `false` on the next session).
#[tokio::test]
async fn o15_phase3_1_cuda_runtime_failure_injection_and_session_reset() {
    let _e2e_guard = LIVE_E2E_SERIAL.lock().await;
    let tmp = std::env::temp_dir().join("epilod-o15-p31");
    let wrap_exe = tmp.join("ff_wrap.exe");
    let in_clip = tmp.join("in_1080p_sdr.mp4");
    if !wrap_exe.is_file() || !in_clip.is_file() {
        eprintln!(
            "Skipping O15 Phase 3.1 test: temp wrapper/clip missing at {}",
            tmp.display()
        );
        return;
    }
    let log_path = tmp.join("calls.log");
    let mode_path = tmp.join("fail_mode.txt");

    let host = Arc::new(StreamHostController::new());
    let viewer = Arc::new(StreamViewerController::new());

    for mode in ["cuda_init", "scale_cuda", "nvenc_ctx", "early_exit"] {
        let _ = fs::remove_file(&log_path);
        fs::write(&mode_path, mode).expect("write fail_mode.txt");

        let (_sid, _ep, _port, _url) = host
            .start_local_loopback(
                wrap_exe.clone(),
                in_clip.clone(),
                750,
                720,
                None,
                Arc::clone(&viewer),
            )
            .await
            .unwrap_or_else(|e| panic!("start_local_loopback failed for {mode}: {e}"));

        let dl = tokio::time::Instant::now() + Duration::from_secs(15);
        while tokio::time::Instant::now() < dl {
            if viewer.has_init().await && viewer.buffered_segment_count().await >= 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let segs = viewer.buffered_segment_count().await;
        let log = fs::read_to_string(&log_path).unwrap_or_default();
        let lines: Vec<&str> = log.lines().filter(|l| l.contains("-c:v")).collect();
        eprintln!("[O15-P3.1 mode={mode}] calls={} segs={segs}", lines.len());
        for (i, l) in lines.iter().enumerate() {
            eprintln!("  call[{i}]: {}", l.chars().take(180).collect::<String>());
        }
        assert!(
            viewer.has_init().await && segs >= 2,
            "{mode}: expected init + >=2 segs, got {segs}"
        );
        assert_eq!(
            lines.len(),
            2,
            "{mode}: expected exactly 1 CUDA attempt + 1 D3D11VA fallback, got {}",
            lines.len()
        );
        assert!(
            lines[0].contains("-hwaccel cuda") && lines[0].contains("scale_cuda"),
            "{mode}: call 0 must attempt CUDA"
        );
        assert!(
            lines[0].contains("-b:v 750k"),
            "{mode}: call 0 must keep 750k"
        );
        assert!(
            !lines[1].contains("-hwaccel cuda")
                && !lines[1].contains("scale_cuda")
                && lines[1].contains("scale="),
            "{mode}: call 1 must fall back to non-CUDA CPU scale pipeline (got: {})",
            lines[1]
        );
        assert!(
            lines[1].contains("-b:v 750k"),
            "{mode}: call 1 must preserve 750k"
        );
        host.stop().await;
        viewer.stop().await;
    }

    // Session reset check: clear fail_mode.txt and confirm the next session tries CUDA again and succeeds.
    let _ = fs::remove_file(&mode_path);
    let _ = fs::remove_file(&log_path);
    let (_sid, _ep, _port, _url) = host
        .start_local_loopback(
            wrap_exe.clone(),
            in_clip.clone(),
            750,
            720,
            None,
            Arc::clone(&viewer),
        )
        .await
        .expect("start_local_loopback reset session failed");
    let dl = tokio::time::Instant::now() + Duration::from_secs(15);
    while tokio::time::Instant::now() < dl {
        if viewer.has_init().await && viewer.buffered_segment_count().await >= 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let segs = viewer.buffered_segment_count().await;
    let log = fs::read_to_string(&log_path).unwrap_or_default();
    let lines: Vec<&str> = log.lines().filter(|l| l.contains("-c:v")).collect();
    eprintln!("[O15-P3.1 session_reset] calls={} segs={segs}", lines.len());
    assert!(
        viewer.has_init().await && segs >= 2,
        "reset session expected init + >=2 segs, got {segs}"
    );
    assert_eq!(
        lines.len(),
        1,
        "reset session expected 1 clean CUDA call with zero fallback, got {}",
        lines.len()
    );
    assert!(
        lines[0].contains("-hwaccel cuda") && lines[0].contains("scale_cuda"),
        "reset session must attempt CUDA again"
    );
    host.stop().await;
    viewer.stop().await;
}
