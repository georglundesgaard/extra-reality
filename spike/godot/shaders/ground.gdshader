shader_type spatial;
render_mode cull_back, diffuse_lambert, specular_disabled;

// The campaign map. One material draws every band: the fragment stage works
// out which hex a point of the ground belongs to and reads that hex's texel
// from `world_data`, which holds the backend's chunk payloads unchanged
// (R terrain, G owner, B control, A edges — chunk wire version 2).
//
// Rule 1 of the rendering design: territory DARKENS terrain, identity lives
// in the BORDER INK. Nothing here tints land with an empire's colour.
//
// Relief is a stand-in computed from terrain class (the real layer is
// Phase 2's): the vertex stage lifts each hex centre by a height that depends
// on terrain and a per-hex hash of the public visual seed.

uniform sampler2D world_data : filter_nearest, repeat_disable;
uniform sampler2D palette : filter_nearest, repeat_disable;
uniform ivec2 world_size = ivec2(64, 64);   // hexes
uniform float px_per_hex = 8.0;
uniform float relief = 0.0;                  // 0 flat (L0) .. 1 full
uniform float canopy = 1.0;                  // 1 forest drawn as canopy mass (L1) .. 0 trees stand (L2)
uniform float grid = 0.0;                    // hex outline strength (L2+)
uniform ivec2 selected = ivec2(-9999, -9999);
uniform int visual_seed = 20261227;

const float ROW = 0.8660254037844386;
const float RAD = 0.5773502691896258;

const ivec2 EVEN[6] = ivec2[6](ivec2(-1, 0), ivec2(1, 0), ivec2(-1, -1), ivec2(0, -1), ivec2(-1, 1), ivec2(0, 1));
const ivec2 ODD[6] = ivec2[6](ivec2(-1, 0), ivec2(1, 0), ivec2(0, -1), ivec2(1, -1), ivec2(0, 1), ivec2(1, 1));
// Outward edge normals, in the sim's direction order W, E, NW, NE, SW, SE (y points south).
const vec2 NRM[6] = vec2[6](vec2(-1.0, 0.0), vec2(1.0, 0.0), vec2(-0.5, -0.8660254), vec2(0.5, -0.8660254), vec2(-0.5, 0.8660254), vec2(0.5, 0.8660254));
// A hex owns its E, SW and SE edges (two bits each); the other three are the neighbour's.
const int SHIFT_SELF[6] = int[6](-1, 0, -1, -1, 2, 4);
const int SHIFT_NB[6] = int[6](0, -1, 4, 2, -1, -1);

varying vec2 v_map;
varying float v_height;

ivec2 hex_at(vec2 p) {
	float qf = (0.5773502691896258 * p.x - p.y / 3.0) / RAD;
	float rf = (2.0 / 3.0 * p.y) / RAD;
	float sf = -qf - rf;
	float q = round(qf);
	float r = round(rf);
	float s = round(sf);
	float dq = abs(q - qf);
	float dr = abs(r - rf);
	float ds = abs(s - sf);
	if (dq > dr && dq > ds) {
		q = -r - s;
	} else if (dr > ds) {
		r = -q - s;
	}
	int ri = int(r);
	int qi = int(q);
	return ivec2(qi + (ri - (ri & 1)) / 2, ri);
}

vec2 hex_center(ivec2 h) {
	return vec2(float(h.x) + 0.5 * float(h.y & 1), float(h.y) * ROW);
}

// Texel of a hex as integers 0..255; outside the world is open water.
ivec4 hex_data(ivec2 h) {
	if (h.x < 0 || h.y < 0 || h.x >= world_size.x || h.y >= world_size.y) {
		return ivec4(0);
	}
	return ivec4(texelFetch(world_data, h, 0) * 255.0 + 0.5);
}

// The same hash as HexMath-side code in world_view.gd (`hex_rand`).
float hex_rand(ivec2 h) {
	uint x = (uint(h.x) * 0x9E3779B1u) ^ (uint(h.y) * 0x85EBCA77u) ^ (uint(visual_seed) * 0xC2B2AE3Du);
	x ^= x >> 15u;
	x *= 0x2C1B3C6Du;
	x ^= x >> 12u;
	x *= 0x297A2D39u;
	x ^= x >> 15u;
	return float(x & 0xFFFFu) / 65535.0;
}

// Stand-in relief from terrain class. Each hex has a level (what its corners share with
// their neighbours) and a peak (how far its centre rises above that level).
float hex_level(ivec2 h) {
	int terrain = hex_data(h).r;
	if (terrain == 0) { return -0.12; }
	if (terrain == 1) { return 0.02; }
	if (terrain == 2) { return 0.04 + 0.12 * canopy; }
	if (terrain == 3) { return 0.16; }
	if (terrain == 4) { return 0.42; }
	return 0.0;
}

float hex_peak(ivec2 h) {
	int terrain = hex_data(h).r;
	float r = hex_rand(h);
	if (terrain == 1) { return 0.03 * r; }
	if (terrain == 2) { return 0.02 + 0.05 * r + 0.08 * canopy; }
	if (terrain == 3) { return 0.12 + 0.20 * r; }
	if (terrain == 4) { return 0.50 + 0.70 * r; }
	return 0.0;
}

void vertex() {
	vec3 wp = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
	v_map = wp.xz;
	float h = 0.0;
	if (relief > 0.0) {
		// UV.x says what the vertex is: 0 a hex centre, 1 a hex's north corner, 2 its south
		// corner. A corner sits at the mean level of the three hexes that meet there.
		int kind = int(UV.x + 0.5);
		if (kind == 0) {
			ivec2 hex = hex_at(wp.xz);
			h = hex_level(hex) + hex_peak(hex);
		} else {
			ivec2 hex = hex_at(wp.xz + vec2(0.0, kind == 1 ? RAD : -RAD));
			bool odd = (hex.y & 1) == 1;
			ivec2 a = hex + (kind == 1 ? (odd ? ODD[2] : EVEN[2]) : (odd ? ODD[4] : EVEN[4]));
			ivec2 b = hex + (kind == 1 ? (odd ? ODD[3] : EVEN[3]) : (odd ? ODD[5] : EVEN[5]));
			h = (hex_level(hex) + hex_level(a) + hex_level(b)) / 3.0;
		}
	}
	v_height = h;
	VERTEX.y += h * relief;
}

vec3 terrain_color(int terrain) {
	// The legacy client's table (client/src/colors.ts), sRGB.
	if (terrain == 0) { return vec3(0.055, 0.118, 0.243); }
	if (terrain == 1) { return vec3(0.498, 0.659, 0.373); }
	if (terrain == 2) { return vec3(0.247, 0.431, 0.227); }
	if (terrain == 3) { return vec3(0.627, 0.561, 0.400); }
	if (terrain == 4) { return vec3(0.553, 0.553, 0.600); }
	return vec3(0.10, 0.10, 0.12);  // not loaded yet
}

vec3 shade(vec2 p, float height) {
	ivec2 h = hex_at(p);
	vec2 l = p - hex_center(h);
	ivec4 d = hex_data(h);
	int terrain = d.r;
	int owner = d.g;
	float control = float(d.b);
	float rnd = hex_rand(h);
	float aa = 0.75 / px_per_hex;

	// Widths in world units, never thinner than about a pixel and a half on screen: at the
	// far end the ink fills the border hex, which is what keeps the blanket readable there.
	float ink_w = max(0.13, 1.7 / px_per_hex);
	float river_w = max(0.06, 0.9 / px_per_hex);
	float coast_w = max(0.035, 0.5 / px_per_hex);

	float ink = 0.0;
	float river = 0.0;
	float bridge = 0.0;
	float coast = 0.0;
	float edge_min = 1.0;
	int water_nb = 0;
	for (int k = 0; k < 6; k++) {
		ivec4 nd = hex_data(h + ((h.y & 1) == 1 ? ODD[k] : EVEN[k]));
		float dist = 0.5 - dot(l, NRM[k]);
		edge_min = min(edge_min, dist);
		if (owner != 0 && nd.g != owner) {
			ink = max(ink, 1.0 - smoothstep(ink_w - aa, ink_w + aa, dist));
		}
		int state = SHIFT_SELF[k] >= 0 ? (d.a >> SHIFT_SELF[k]) & 3 : (nd.a >> SHIFT_NB[k]) & 3;
		if (state == 1) {
			river = max(river, 1.0 - smoothstep(river_w - aa, river_w + aa, dist));
		} else if (state == 2) {
			river = max(river, 1.0 - smoothstep(river_w - aa, river_w + aa, dist));
			// A bridge is a plank across the middle third of the edge.
			float along = abs(dot(l, vec2(-NRM[k].y, NRM[k].x)));
			bridge = max(bridge, (1.0 - smoothstep(river_w * 1.6 - aa, river_w * 1.6 + aa, dist)) * (1.0 - smoothstep(0.10, 0.10 + aa, along)));
		}
		if (nd.r == 0) {
			water_nb++;
			if (terrain != 0) {
				coast = max(coast, 1.0 - smoothstep(coast_w - aa, coast_w + aa, dist));
			}
		}
	}

	vec3 col = terrain_color(terrain);
	if (terrain == 0) {
		// Depth: open water is darker than water that touches land.
		col = mix(vec3(0.118, 0.243, 0.420), col, float(water_nb) / 6.0);
	} else {
		col *= 0.93 + 0.14 * rnd;
		if (terrain == 4) {
			col = mix(col, vec3(0.93, 0.94, 0.97), smoothstep(1.05, 1.30, height) * relief);
		}
		if (terrain == 2) {
			// Under standing trees the forest floor is lighter than the canopy mass.
			col = mix(vec3(0.33, 0.50, 0.27) * (0.93 + 0.14 * rnd), col * mix(1.0, 0.88, relief), canopy);
		}
	}
	if (owner != 0) {
		col *= mix(0.85, 0.55, clamp((control - 1.0) / 254.0, 0.0, 1.0));
	}
	col = mix(col, vec3(0.20, 0.17, 0.12), coast * 0.8);
	col = mix(col, vec3(0.255, 0.510, 0.780), river);
	col = mix(col, vec3(0.42, 0.29, 0.16), bridge);
	col *= 1.0 - grid * 0.28 * (1.0 - smoothstep(0.004, 0.012 + aa, edge_min));
	if (owner != 0) {
		vec3 empire = texelFetch(palette, ivec2(owner, 0), 0).rgb;
		col = mix(col, empire * 0.65, ink);
	}
	if (h == selected) {
		float ring = (1.0 - smoothstep(0.07, 0.07 + aa, edge_min));
		col = mix(col, vec3(1.0, 0.97, 0.75), ring);
	}
	return col;
}

vec3 srgb_to_linear(vec3 c) {
	// The same piecewise curve the engine uses, so both renderers decode alike.
	return mix(pow((c + vec3(0.055)) * (1.0 / 1.055), vec3(2.4)), c * (1.0 / 12.92), lessThan(c, vec3(0.04045)));
}

void fragment() {
	vec3 col;
	if (px_per_hex < 3.5) {
		// Under about three pixels a hex, one sample per pixel flickers; take four.
		vec2 dx = dFdx(v_map) * 0.25;
		vec2 dy = dFdy(v_map) * 0.25;
		col = shade(v_map + dx + dy * 0.5, v_height) + shade(v_map - dx - dy * 0.5, v_height)
			+ shade(v_map + dx * 0.5 - dy, v_height) + shade(v_map - dx * 0.5 + dy, v_height);
		col *= 0.25;
	} else {
		col = shade(v_map, v_height);
	}
	// The colours above are authored as sRGB. Forward+ and Mobile expect ALBEDO in linear space;
	// the Compatibility renderer expects sRGB and converts after this function has run
	// (OUTPUT_IS_SRGB says which). Without the distinction the ground comes out far too dark in
	// one of the two.
	ALBEDO = OUTPUT_IS_SRGB ? col : srgb_to_linear(col);
	ROUGHNESS = 1.0;
	// Flat facets: the low-poly look of the kit's models, and no per-vertex normals to derive.
	if (relief > 0.0) {
		// Flat facets from screen-space derivatives. Which way the cross product points depends
		// on the graphics API's framebuffer orientation (Metal/Vulkan and OpenGL disagree about
		// dFdy), so the normal is turned to face the viewer instead of trusting a fixed sign.
		vec3 facet = normalize(cross(dFdx(VERTEX), dFdy(VERTEX)));
		NORMAL = facet.z < 0.0 ? -facet : facet;
	}
}
