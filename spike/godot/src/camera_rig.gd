class_name CameraRig
extends Camera3D
## The fixed-angle camera: orthographic, pitched down at a constant angle,
## looking north. Zoom changes the camera's size and nothing else, so the
## perspective never changes (section 6, "Projection"). A yaw in 60° steps
## would be a rotation of this rig about the target; nothing here rules it out.

const PITCH_DEG := 52.0
const DISTANCE := 600.0
const MAX_PX_PER_HEX := 640.0

var target := Vector2.ZERO          # map point at the centre of the screen
var px_per_hex := 8.0
var min_px_per_hex := 0.5

var _pitch := deg_to_rad(PITCH_DEG)


func _ready() -> void:
	projection = Camera3D.PROJECTION_ORTHOGONAL
	keep_aspect = Camera3D.KEEP_HEIGHT
	near = 1.0
	far = DISTANCE * 3.0
	rotation = Vector3(-_pitch, 0.0, 0.0)
	apply()


func viewport_px() -> Vector2:
	return Vector2(get_viewport().get_visible_rect().size)


## Zoom at which the whole of `bounds` (map units) is on screen.
func fit(bounds: Rect2) -> void:
	var vp := viewport_px()
	var by_width := vp.x / bounds.size.x
	var by_height := vp.y / (bounds.size.y * sin(_pitch) + 2.0)
	min_px_per_hex = minf(by_width, by_height) * 0.97
	px_per_hex = min_px_per_hex
	target = bounds.get_center()
	apply()


func apply() -> void:
	px_per_hex = clampf(px_per_hex, min_px_per_hex, MAX_PX_PER_HEX)
	size = viewport_px().y / px_per_hex
	var forward := Vector3(0.0, -sin(_pitch), -cos(_pitch))
	position = Vector3(target.x, 0.0, target.y) - forward * DISTANCE


## Where a screen pixel's ray meets the plane y = 0, as a map point.
func ground_at(screen: Vector2) -> Vector2:
	var o := project_ray_origin(screen)
	var d := project_ray_normal(screen)
	var t := -o.y / d.y
	return Vector2(o.x + d.x * t, o.z + d.z * t)


## The rectangle of ground (map units) that is on screen.
func ground_rect() -> Rect2:
	var vp := viewport_px()
	var a := ground_at(Vector2.ZERO)
	var b := ground_at(vp)
	return Rect2(a, b - a).abs()


## Zoom by `factor`, keeping the ground under `screen` where it is.
func zoom_at(screen: Vector2, factor: float) -> void:
	var before := ground_at(screen)
	px_per_hex *= factor
	apply()
	target += before - ground_at(screen)
	apply()


func pan_px(delta: Vector2) -> void:
	target -= Vector2(delta.x, delta.y / sin(_pitch)) / px_per_hex
	apply()


func look_at_map(p: Vector2, p_px_per_hex: float) -> void:
	target = p
	px_per_hex = p_px_per_hex
	apply()
