extends SceneTree
## Puts the same frame from two frame sets side by side, cropped to one rectangle:
##   godot --headless --path spike/godot -s res://tools/side_by_side.gd -- <left dir> <right dir> <out dir> <x,y,w,h> <file>...
## Left is the first set, right the second, with a white rule between them.
func _init() -> void:
	var a := OS.get_cmdline_user_args()
	var rect_parts := a[3].split(",")
	var rect := Rect2i(int(rect_parts[0]), int(rect_parts[1]), int(rect_parts[2]), int(rect_parts[3]))
	DirAccess.make_dir_recursive_absolute(a[2])
	for i in range(4, a.size()):
		var left := Image.load_from_file(a[0].path_join(a[i]))
		var right := Image.load_from_file(a[1].path_join(a[i]))
		var out := Image.create_empty(rect.size.x * 2 + 6, rect.size.y, false, left.get_format())
		out.fill(Color.WHITE)
		out.blit_rect(left, rect, Vector2i.ZERO)
		right.convert(left.get_format())
		out.blit_rect(right, rect, Vector2i(rect.size.x + 6, 0))
		out.save_png(a[2].path_join(a[i]))
		print(a[2].path_join(a[i]))
	quit()
