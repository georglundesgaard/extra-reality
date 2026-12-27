extends SceneTree
## Compares two sets of scenario frames, pixel by pixel (exit criterion 5: how stable are the
## frames run to run and machine to machine).
##
##   godot --headless --path spike/godot -s res://tools/compare_frames.gd -- <dir a> <dir b> [out.json]
##
## Per frame present in both sets: identical or not, the share of pixels that differ at all,
## by more than 8 and by more than 32 (largest channel difference, 0-255), the mean absolute
## channel difference, and the largest difference. Prints one line per frame and a summary.

func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	if args.size() < 2:
		printerr("usage: compare_frames.gd -- <dir a> <dir b> [out.json]")
		quit(2)
		return
	var a_dir: String = args[0]
	var b_dir: String = args[1]
	var frames := []
	var names := Array(DirAccess.get_files_at(a_dir)).filter(func(n: String) -> bool: return n.ends_with(".png"))
	names.sort()
	var identical := 0
	var compared := 0
	var worst_over_8 := 0.0
	for name: String in names:
		if not FileAccess.file_exists(b_dir.path_join(name)):
			continue
		var a := Image.load_from_file(a_dir.path_join(name))
		var b := Image.load_from_file(b_dir.path_join(name))
		var row := {"file": name, "sizeA": [a.get_width(), a.get_height()], "sizeB": [b.get_width(), b.get_height()]}
		if a.get_size() != b.get_size():
			row["comparable"] = false
			frames.append(row)
			print("%-34s sizes differ: %s vs %s" % [name, a.get_size(), b.get_size()])
			continue
		a.convert(Image.FORMAT_RGB8)
		b.convert(Image.FORMAT_RGB8)
		var da := a.get_data()
		var db := b.get_data()
		var pixels := a.get_width() * a.get_height()
		var any := 0
		var over8 := 0
		var over32 := 0
		var total := 0
		var largest := 0
		if da != db:
			for i in pixels:
				var o := i * 3
				var d0 := absi(da[o] - db[o])
				var d1 := absi(da[o + 1] - db[o + 1])
				var d2 := absi(da[o + 2] - db[o + 2])
				var m := maxi(d0, maxi(d1, d2))
				if m > 0:
					any += 1
					total += d0 + d1 + d2
					if m > 8:
						over8 += 1
						if m > 32:
							over32 += 1
					if m > largest:
						largest = m
		compared += 1
		if any == 0:
			identical += 1
		row["comparable"] = true
		row["identical"] = any == 0
		row["differingShare"] = float(any) / pixels
		row["over8Share"] = float(over8) / pixels
		row["over32Share"] = float(over32) / pixels
		row["meanAbsDiff"] = float(total) / (pixels * 3.0)
		row["maxDiff"] = largest
		worst_over_8 = maxf(worst_over_8, row["over8Share"])
		frames.append(row)
		print("%-34s %s  differ %.3f%%  >8 %.3f%%  >32 %.3f%%  mean %.3f  max %d" % [
			name, "identical" if any == 0 else "differs  ", 100.0 * row["differingShare"],
			100.0 * row["over8Share"], 100.0 * row["over32Share"], row["meanAbsDiff"], largest])
	# Directory names only: where the sets lay on the machine that compared them is nobody's business.
	var summary := {"a": a_dir.trim_suffix("/").get_file(), "b": b_dir.trim_suffix("/").get_file(), "compared": compared, "identical": identical, "worstOver8Share": worst_over_8, "frames": frames}
	print("SUMMARY %d compared, %d identical, worst share of pixels off by more than 8: %.3f%%" % [compared, identical, 100.0 * worst_over_8])
	if args.size() > 2:
		var f := FileAccess.open(args[2], FileAccess.WRITE)
		f.store_string(JSON.stringify(summary, " "))
		f.close()
	quit(0)
