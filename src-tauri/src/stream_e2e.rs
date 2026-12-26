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
                    } else if v.get("event").is_some()
                        || v.get("request_id").and_then(|x| x.as_u64()) == Some(25)
                    {
                        if back_events.len() < 20 {
                            back_events.push(trimmed.to_string());
                        }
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
    eprintln!("[E2E Complete] ALL Stages A–I PASSED!");
}

#[tokio::test]
async fn regression_host_no_loopback_mid_movie_start_and_seek_if_needed() {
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
    assert_eq!(mode, "transcode", "ABR seamless test requires transcode mode");
    assert_eq!(ep, 1);

    let (_vp, v_token, v_url, _vep, _vstart) = viewer_ctrl
        .start_p2p_viewer(sid.clone(), "alice".into(), dur_secs, Some(seg_ms), None, None)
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
    assert!(viewer_ctrl.has_init().await, "viewer never received init.mp4");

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
    assert_eq!(file_loaded_count, 1, "mpv must NOT reload across seamless ABR switch");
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
    assert!(hi_segs.len() >= 1 && lo_segs.len() >= 2, "expected hi>=1, lo>=2 segs");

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
