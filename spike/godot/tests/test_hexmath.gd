extends RefCounted
## Pins the client's hex geometry to the sim's (sim/src/main/kotlin/er/sim/Hexes.kt):
## pointy-top hexes, odd-r offset rows, neighbour order W, E, NW, NE, SW, SE.

var t


func test_centres_follow_odd_r_layout() -> void:
	t.eq(HexMath.center(0, 0), Vector2(0, 0), "origin")
	t.eq(HexMath.center(1, 0), Vector2(1, 0), "one step east is one world unit")
	t.near(HexMath.center(0, 1).x, 0.5, "odd rows are shifted half a hex east")
	t.near(HexMath.center(0, 1).y, sqrt(3.0) / 2.0, "row spacing is 1.5 radii")
	t.near(HexMath.center(0, 2).x, 0.0, "even rows are not shifted")


func test_world_point_round_trips_to_its_hex() -> void:
	for row in range(-3, 9):
		for col in range(-3, 9):
			var c := HexMath.center(col, row)
			t.eq(HexMath.hex_at(c), Vector2i(col, row), "centre of %d,%d" % [col, row])
			# A point most of the way to a corner still belongs to the hex.
			for k in 6:
				var a := PI / 6.0 + k * PI / 3.0
				var p := c + Vector2(cos(a), sin(a)) * HexMath.RADIUS * 0.9
				t.eq(HexMath.hex_at(p), Vector2i(col, row), "near corner %d of %d,%d" % [k, col, row])


func test_neighbours_match_the_sim() -> void:
	# Even row: W, E, NW, NE, SW, SE.
	t.eq(HexMath.neighbour(4, 2, 0), Vector2i(3, 2), "even W")
	t.eq(HexMath.neighbour(4, 2, 1), Vector2i(5, 2), "even E")
	t.eq(HexMath.neighbour(4, 2, 2), Vector2i(3, 1), "even NW")
	t.eq(HexMath.neighbour(4, 2, 3), Vector2i(4, 1), "even NE")
	t.eq(HexMath.neighbour(4, 2, 4), Vector2i(3, 3), "even SW")
	t.eq(HexMath.neighbour(4, 2, 5), Vector2i(4, 3), "even SE")
	# Odd row.
	t.eq(HexMath.neighbour(4, 3, 2), Vector2i(4, 2), "odd NW")
	t.eq(HexMath.neighbour(4, 3, 3), Vector2i(5, 2), "odd NE")
	t.eq(HexMath.neighbour(4, 3, 4), Vector2i(4, 4), "odd SW")
	t.eq(HexMath.neighbour(4, 3, 5), Vector2i(5, 4), "odd SE")
	# Every neighbour's centre is exactly one world unit away.
	for d in 6:
		var n := HexMath.neighbour(4, 3, d)
		t.near(HexMath.center(n.x, n.y).distance_to(HexMath.center(4, 3)), 1.0, "distance dir %d" % d)


func test_hex_id_matches_the_sim() -> void:
	t.eq(HexMath.id(3, 2, 500), 1003, "id is y * width + x")
	t.eq(HexMath.from_id(1003, 500), Vector2i(3, 2), "and back")
