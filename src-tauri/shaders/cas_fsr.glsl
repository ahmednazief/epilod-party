// Epilod CAS/FSR — Clean-room contrast-adaptive sharpening shader for mpv.
// Inspired by AMD FidelityFX CAS (MIT License, Advanced Micro Devices, Inc.).
//!DESC Epilod CAS/FSR Sharpen
//!HOOK MAIN
//!BIND HOOKED

vec4 hook() {
    vec4 center = HOOKED_texOff(vec2(0.0, 0.0));
    vec3 n = HOOKED_texOff(vec2(0.0, -1.0)).rgb;
    vec3 s = HOOKED_texOff(vec2(0.0,  1.0)).rgb;
    vec3 w = HOOKED_texOff(vec2(-1.0, 0.0)).rgb;
    vec3 e = HOOKED_texOff(vec2( 1.0, 0.0)).rgb;

    vec3 c = center.rgb;
    vec3 min_rgb = min(c, min(min(n, s), min(w, e)));
    vec3 max_rgb = max(c, max(max(n, s), max(w, e)));

    // Compute per-channel soft contrast headroom to prevent haloing/ringing.
    vec3 headroom = clamp(min(min_rgb, 1.0 - max_rgb) / max(max_rgb, vec3(1e-4)), 0.0, 1.0);
    vec3 weight = -sqrt(headroom) * 0.14;

    vec3 sum = c + (n + s + w + e) * weight;
    vec3 norm = 1.0 + 4.0 * weight;
    vec3 out_rgb = clamp(sum / max(norm, vec3(1e-4)), 0.0, 1.0);
    return vec4(out_rgb, center.a);
}
