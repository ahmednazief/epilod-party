// Epilod Anime4K Lite — Clean-room lightweight line enhancement shader for mpv.
// Inspired by bloc97 / Anime4K (MIT License).
//!DESC Epilod Anime4K Lite
//!HOOK MAIN
//!BIND HOOKED

float ep_luma(vec3 rgb) {
    return dot(rgb, vec3(0.299, 0.587, 0.114));
}

vec4 hook() {
    vec4 center = HOOKED_texOff(vec2(0.0, 0.0));
    float tl = ep_luma(HOOKED_texOff(vec2(-1.0, -1.0)).rgb);
    float tc = ep_luma(HOOKED_texOff(vec2( 0.0, -1.0)).rgb);
    float tr = ep_luma(HOOKED_texOff(vec2( 1.0, -1.0)).rgb);
    float ml = ep_luma(HOOKED_texOff(vec2(-1.0,  0.0)).rgb);
    float mc = ep_luma(center.rgb);
    float mr = ep_luma(HOOKED_texOff(vec2( 1.0,  0.0)).rgb);
    float bl = ep_luma(HOOKED_texOff(vec2(-1.0,  1.0)).rgb);
    float bc = ep_luma(HOOKED_texOff(vec2( 0.0,  1.0)).rgb);
    float br = ep_luma(HOOKED_texOff(vec2( 1.0,  1.0)).rgb);

    // Lightweight Sobel gradient magnitude for crisp animated line detection.
    float gx = -tl - 2.0 * ml - bl + tr + 2.0 * mr + br;
    float gy = -tl - 2.0 * tc - tr + bl + 2.0 * bc + br;
    float grad = clamp(sqrt(gx * gx + gy * gy), 0.0, 1.0);

    // Subtle unsharp boost along detected edges + gentle line darkening.
    float blur = (tl + tc + tr + ml + mr + bl + bc + br) * 0.125;
    float edge_diff = mc - blur;
    float delta = clamp(edge_diff * grad * 0.45 - grad * 0.035 * (1.0 - mc), -0.18, 0.18);

    vec3 out_rgb = clamp(center.rgb + vec3(delta), 0.0, 1.0);
    return vec4(out_rgb, center.a);
}
