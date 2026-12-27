shader_type spatial;
render_mode cull_back, diffuse_lambert, specular_disabled;

// Scenery from the CC0 kit (trees): the kit's own atlas, plus `grow`, which
// scales every instance about its own foot so trees rise out of the canopy
// mass as the view crosses from L1 to L2.

uniform sampler2D atlas : source_color, filter_nearest;
uniform float grow = 1.0;

void vertex() {
	VERTEX *= grow;
}

void fragment() {
	ALBEDO = texture(atlas, UV).rgb;
	ROUGHNESS = 1.0;
}
