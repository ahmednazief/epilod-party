import os
import struct
import lzma
import numpy as np
import onnx
import onnxruntime as ort
from onnx import numpy_helper, TensorProto

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
WEIGHTS_DIR = os.path.join(REPO_ROOT, "crates", "epilod-core", "weights")
MODELS = [
    ("dpdfnet8_48khz_hr.onnx", 6),
    ("dpdfnet2_48khz_hr.onnx", 6),
    ("dec_icassp2022.onnx", 6),
    ("silero_vad.onnx", 6),
    ("gtcrn_dereverb.onnx", 7),  # tiny 417 KB model -> keep full BF16 (7-bit mantissa)!
]

MAGIC = b"EPCW0001"


def normalize_and_quantize_onnx(onnx_path: str, m_bits: int) -> tuple[bytes, list[tuple[int, int]]]:
    """
    Returns (quantized_onnx_bytes, spans) where each span is (byte_offset, num_floats)
    of contiguous little-endian IEEE-754 float32 raw_data inside quantized_onnx_bytes
    whose bottom (23 - m_bits) mantissa bits have been rounded & zeroed.
    """
    shift = 23 - m_bits
    half_ulp = 1 << (shift - 1)
    mask = ~((1 << shift) - 1) & 0xFFFFFFFF

    model = onnx.load(onnx_path)
    marker_tensors: list[tuple[bytes, int]] = []

    def process_tensor(tp: TensorProto, idx_counter: list[int]):
        if tp.data_type != TensorProto.FLOAT:
            return
        arr = numpy_helper.to_array(tp).astype(np.float32)
        if arr.size < 256:
            return
        u32 = arr.reshape(-1).view(np.uint32).copy()
        # Preserve exact zeros/subnormals cleanly, round normal numbers to m_bits mantissa
        non_zero = (u32 & 0x7F800000) != 0
        u32[non_zero] = (u32[non_zero] + half_ulp) & mask
        u32[~non_zero] = 0

        # Put a unique 16-byte marker at the start of u32 bytes so we can locate its exact offset
        # in the serialized protobuf without needing a protobuf parser in Rust!
        deq_bytes = u32.view(np.float32).tobytes()
        tag_id = idx_counter[0]
        idx_counter[0] += 1
        # Temporary unique marker bytes of exact same byte length (arr.size * 4)
        marker = struct.pack("<4sIII", b"EPCM", tag_id, arr.size, 0xA55AA55A) + deq_bytes[16:]
        tp.ClearField("float_data")
        tp.ClearField("int32_data")
        tp.raw_data = marker
        marker_tensors.append((deq_bytes, arr.size))

    counter = [0]

    def walk_graph(g):
        for init in g.initializer:
            process_tensor(init, counter)
        for node in g.node:
            for attr in node.attribute:
                if attr.type == onnx.AttributeProto.TENSOR:
                    process_tensor(attr.t, counter)
                elif attr.type == onnx.AttributeProto.GRAPH:
                    walk_graph(attr.g)
                elif attr.type == onnx.AttributeProto.GRAPHS:
                    for sg in attr.graphs:
                        walk_graph(sg)

    walk_graph(model.graph)
    serialized = bytearray(model.SerializeToString())

    spans: list[tuple[int, int]] = []
    search_from = 0
    for tag_id, (real_bytes, n_floats) in enumerate(marker_tensors):
        needle = struct.pack("<4sIII", b"EPCM", tag_id, n_floats, 0xA55AA55A)
        pos = serialized.find(needle, search_from)
        if pos < 0:
            pos = serialized.find(needle)
        assert pos >= 0, f"Marker {tag_id} not found!"
        assert serialized.find(needle, pos + 1) < 0, f"Duplicate marker {tag_id}!"
        serialized[pos : pos + len(real_bytes)] = real_bytes
        spans.append((pos, n_floats))
        search_from = pos + len(real_bytes)

    spans.sort(key=lambda x: x[0])
    # Verify non-overlapping spans
    for i in range(len(spans) - 1):
        assert spans[i][0] + spans[i][1] * 4 <= spans[i + 1][0]

    return bytes(serialized), spans


def encode_epcw(onnx_bytes: bytes, spans: list[tuple[int, int]], m_bits: int) -> bytes:
    """
    Uncompressed inner payload (then compressed with pure LZMA2 container):
      [u8 m_bits]
      [u8 reserved = 0]
      [u16 reserved = 0]
      [u32 total_onnx_bytes]
      [u32 num_segments]
      [u32 total_Literals_len]
      [u32 total_quant_floats]
      segments: num_segments * (u32 lit_len, u32 quant_floats)  (+ trailing literal after last span has quant_floats=0)
      [literal_bytes...]
      [exp_plane: total_quant_floats bytes]
      [sign_mant_plane: total_quant_floats bytes]
    Outer file:
      b"EPCW0001" + [u32 uncompressed_inner_len] + XZ/LZMA2 stream (dict_size = 8 MB)
    """
    shift = 23 - m_bits
    mant_mask = (1 << m_bits) - 1

    segments: list[tuple[int, int]] = []
    literals = bytearray()
    exp_plane = bytearray()
    sm_plane = bytearray()

    cursor = 0
    total_q = 0
    for off, n_floats in spans:
        lit_len = off - cursor
        literals.extend(onnx_bytes[cursor:off])
        segments.append((lit_len, n_floats))

        raw_span = onnx_bytes[off : off + n_floats * 4]
        u32 = np.frombuffer(raw_span, dtype=np.uint32)
        exp_u8 = ((u32 >> 23) & 0xFF).astype(np.uint8)
        sm_u8 = (((u32 >> 24) & 0x80) | ((u32 >> shift) & mant_mask)).astype(np.uint8)
        exp_plane.extend(exp_u8.tobytes())
        sm_plane.extend(sm_u8.tobytes())

        cursor = off + n_floats * 4
        total_q += n_floats

    if cursor < len(onnx_bytes):
        literals.extend(onnx_bytes[cursor:])
        segments.append((len(onnx_bytes) - cursor, 0))

    inner = bytearray()
    inner.extend(struct.pack("<BBHIIII", m_bits, 0, 0, len(onnx_bytes), len(segments), len(literals), total_q))
    for lit_len, n_floats in segments:
        inner.extend(struct.pack("<II", lit_len, n_floats))
    inner.extend(literals)
    inner.extend(exp_plane)
    inner.extend(sm_plane)

    # Compress with raw LZMA2 stream (dict=16MB, nice_len=273) read natively by lzma_rust2::Lzma2Reader!
    dict_size = 16 * 1024 * 1024
    filters = [{"id": lzma.FILTER_LZMA2, "preset": 9 | lzma.PRESET_EXTREME, "dict_size": dict_size, "nice_len": 273}]
    comp = lzma.compress(bytes(inner), format=lzma.FORMAT_RAW, filters=filters)
    return MAGIC + struct.pack("<II", len(inner), dict_size) + comp


def decode_epcw_verify(epcw_bytes: bytes) -> bytes:
    assert epcw_bytes[:8] == MAGIC
    inner_len, dict_size = struct.unpack_from("<II", epcw_bytes, 8)
    inner = lzma.decompress(epcw_bytes[16:], format=lzma.FORMAT_RAW, filters=[{"id": lzma.FILTER_LZMA2, "dict_size": dict_size}])
    assert len(inner) == inner_len

    m_bits, _, _, total_onnx_bytes, num_segments, total_lit_len, total_q = struct.unpack_from("<BBHIIII", inner, 0)
    shift = 23 - m_bits
    mant_mask = (1 << m_bits) - 1

    seg_off = 20
    segments = [struct.unpack_from("<II", inner, seg_off + i * 8) for i in range(num_segments)]
    lit_off = seg_off + num_segments * 8
    exp_off = lit_off + total_lit_len
    sm_off = exp_off + total_q
    assert sm_off + total_q == len(inner)

    out = bytearray()
    lit_cur = lit_off
    q_cur = 0
    exp_arr = np.frombuffer(inner, dtype=np.uint8, count=total_q, offset=exp_off).astype(np.uint32)
    sm_arr = np.frombuffer(inner, dtype=np.uint8, count=total_q, offset=sm_off).astype(np.uint32)
    u32_all = ((sm_arr & 0x80) << 24) | (exp_arr << 23) | ((sm_arr & mant_mask) << shift)
    # Exact zero when exp == 0 and mant == 0
    f_bytes_all = u32_all.astype("<u4").tobytes()

    for lit_len, n_floats in segments:
        if lit_len:
            out.extend(inner[lit_cur : lit_cur + lit_len])
            lit_cur += lit_len
        if n_floats:
            out.extend(f_bytes_all[q_cur * 4 : (q_cur + n_floats) * 4])
            q_cur += n_floats

    assert len(out) == total_onnx_bytes
    return bytes(out)


def main():
    total_orig = 0
    total_epcw = 0
    for fname, m_bits in MODELS:
        src = os.path.join(WEIGHTS_DIR, fname)
        orig_sz = os.path.getsize(src)
        q_onnx, spans = normalize_and_quantize_onnx(src, m_bits)
        epcw = encode_epcw(q_onnx, spans, m_bits)
        roundtrip = decode_epcw_verify(epcw)
        assert roundtrip == q_onnx, f"Bitwise roundtrip mismatch for {fname}!"
        # Verify ORT loads unpacked bytes cleanly
        _ = ort.InferenceSession(roundtrip, providers=["CPUExecutionProvider"])

        dst_name = fname.replace(".onnx", ".epcw")
        dst = os.path.join(WEIGHTS_DIR, dst_name)
        with open(dst, "wb") as f:
            f.write(epcw)

        total_orig += orig_sz
        total_epcw += len(epcw)
        print(f"{fname:26s} (m={m_bits}): {orig_sz/1048576:6.2f} MB -> {dst_name:26s}: {len(epcw)/1048576:5.2f} MB ({100*len(epcw)/orig_sz:4.1f}%)")

    print(f"TOTAL 5 ONNX: {total_orig/1048576:.2f} MB -> {total_epcw/1048576:.2f} MB (SAVED {(total_orig - total_epcw)/1048576:.2f} MB raw!)")


if __name__ == "__main__":
    main()
