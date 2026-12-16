/**
 * vr-shaders.ts — GLSL shader source for VR/360° → 2D reprojection.
 *
 * Vertex shader:  fullscreen triangle (no geometry buffer needed).
 * Fragment shader: converts camera ray → equirect/SBS/TB/EAC UV lookup.
 */

/** Fullscreen triangle — covers [-1,1] NDC with a single oversized triangle. */
export const VERTEX_SRC = /* glsl */ `#version 300 es
precision highp float;

out vec2 vUV;

void main() {
    // Emit 3 vertices that cover the full clip space as one large triangle.
    // gl_VertexID: 0 → (-1,-1), 1 → (3,-1), 2 → (-1,3)
    float x = float((gl_VertexID & 1) << 2) - 1.0;
    float y = float((gl_VertexID & 2) << 1) - 1.0;
    vUV = vec2(x, y) * 0.5 + 0.5;
    gl_Position = vec4(x, y, 0.0, 1.0);
}
`;

/**
 * Fragment shader.
 *
 * Projection modes (uProjection uniform):
 *   0 = Equirectangular 360°
 *   1 = Equirectangular 180°
 *   2 = Side-by-Side 3D (left/right halves)
 *   3 = Top-Bottom 3D (top/bottom halves)
 *   4 = Equi-Angular Cubemap (YouTube EAC)
 *   5 = Standard Cubemap (3×2 layout)
 *
 * uEye: 0 = left/mono, 1 = right
 */
export const FRAGMENT_SRC = /* glsl */ `#version 300 es
precision highp float;

uniform sampler2D uVideo;
uniform mat4 uInvView;        // inverse view rotation matrix
uniform float uFov;           // field of view in radians
uniform vec2 uResolution;     // canvas width, height in pixels
uniform int uProjection;      // projection type enum
uniform int uEye;             // stereo eye: 0=left/mono, 1=right

in vec2 vUV;
out vec4 fragColor;

const float PI  = 3.14159265359;
const float TAU = 6.28318530718;

// ── Equirectangular UV from a 3D direction ─────────────────────────
vec2 equirectUV(vec3 dir) {
    float lon = atan(dir.z, dir.x);            // -π … π
    float lat = asin(clamp(dir.y, -1.0, 1.0)); // -π/2 … π/2
    return vec2(lon / TAU + 0.5, 0.5 - lat / PI);
}

// ── EAC face UV (equi-angular cubemap) ─────────────────────────────
// YouTube's EAC maps cube-face UVs through atan for angular uniformity.
vec2 eacFaceUV(vec2 uv) {
    return vec2(
        (2.0 / PI) * atan(2.0 * uv.x - 1.0) + 0.5,
        (2.0 / PI) * atan(2.0 * uv.y - 1.0) + 0.5
    );
}

// ── Standard cubemap direction → face + UV ─────────────────────────
// Returns (faceIndex, u, v) where faceIndex = 0..5 in +X,-X,+Y,-Y,+Z,-Z order.
// Layout assumed: 3 columns × 2 rows  (row0: +X,+Y,+Z  row1: -X,-Y,-Z)
vec2 cubemapUV(vec3 dir, int projection) {
    vec3 a = abs(dir);
    float ma;
    vec2 uv;
    int face;

    if (a.x >= a.y && a.x >= a.z) {
        ma = a.x;
        if (dir.x > 0.0) { face = 0; uv = vec2(-dir.z, -dir.y); }
        else              { face = 1; uv = vec2( dir.z, -dir.y); }
    } else if (a.y >= a.x && a.y >= a.z) {
        ma = a.y;
        if (dir.y > 0.0) { face = 2; uv = vec2( dir.x,  dir.z); }
        else              { face = 3; uv = vec2( dir.x, -dir.z); }
    } else {
        ma = a.z;
        if (dir.z > 0.0) { face = 4; uv = vec2( dir.x, -dir.y); }
        else              { face = 5; uv = vec2(-dir.x, -dir.y); }
    }

    uv = uv / (2.0 * ma) + 0.5;

    // Apply EAC warp if needed
    if (projection == 4) {
        uv = eacFaceUV(uv);
    }

    // Map to 3×2 atlas: row = face / 3,  col = face % 3
    int col = face - (face / 3) * 3; // face % 3
    int row = face / 3;
    vec2 atlasUV = vec2(
        (float(col) + uv.x) / 3.0,
        (float(row) + uv.y) / 2.0
    );

    return atlasUV;
}

void main() {
    // Map pixel coordinate to NDC, correcting for aspect ratio
    float aspect = uResolution.x / uResolution.y;
    vec2 ndc = vUV * 2.0 - 1.0;
    ndc.x *= aspect;

    // Construct view-space ray direction from FOV
    float halfTan = tan(uFov * 0.5);
    vec3 rayDir = normalize(vec3(ndc.x * halfTan, ndc.y * halfTan, -1.0));

    // Rotate ray by the inverse view matrix (camera orientation)
    vec3 dir = normalize((uInvView * vec4(rayDir, 0.0)).xyz);

    vec2 uv;

    if (uProjection <= 1) {
        // ── Equirectangular 360° / 180° ────────────────────────────
        uv = equirectUV(dir);
        if (uProjection == 1) {
            // 180°: clamp to front hemisphere
            uv.x = uv.x * 0.5 + 0.25;
        }
    } else if (uProjection == 2) {
        // ── Side-by-Side 3D ────────────────────────────────────────
        uv = equirectUV(dir);
        uv.x = uv.x * 0.5 + float(uEye) * 0.5;
    } else if (uProjection == 3) {
        // ── Top-Bottom 3D ──────────────────────────────────────────
        uv = equirectUV(dir);
        uv.y = uv.y * 0.5 + float(1 - uEye) * 0.5;
    } else {
        // ── Cubemap / EAC (4, 5) ───────────────────────────────────
        uv = cubemapUV(dir, uProjection);
    }

    fragColor = texture(uVideo, uv);
}
`;
