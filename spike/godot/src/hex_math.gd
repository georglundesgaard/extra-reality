class_name HexMath
extends RefCounted
## Hex geometry shared by everything in the client. Mirrors the sim's
## `Hexes.kt`: pointy-top hexes, odd-r offset rows, row 0 in the north.
##
## World units: neighbouring hex centres are exactly 1.0 apart. A map point is
## a Vector2 (x east, y south); the scene puts it on the ground plane as
## (x, height, y).

const SQRT3 := 1.7320508075688772
## Centre to corner.
const RADIUS := 1.0 / SQRT3
## Distance between rows of centres.
const ROW := 1.5 * RADIUS

# W, E, NW, NE, SW, SE — the sim's direction order.
const EVEN_DX: Array[int] = [-1, 1, -1, 0, -1, 0]
const ODD_DX: Array[int] = [-1, 1, 0, 1, 0, 1]
const DY: Array[int] = [0, 0, -1, -1, 1, 1]


static func center(col: int, row: int) -> Vector2:
	return Vector2(col + 0.5 * (row & 1), row * ROW)


static func hex_at(p: Vector2) -> Vector2i:
	# Fractional axial coordinates, cube rounding, then axial -> odd-r.
	var qf := (SQRT3 / 3.0 * p.x - 1.0 / 3.0 * p.y) / RADIUS
	var rf := (2.0 / 3.0 * p.y) / RADIUS
	var sf := -qf - rf
	var q := roundi(qf)
	var r := roundi(rf)
	var s := roundi(sf)
	var dq := absf(q - qf)
	var dr := absf(r - rf)
	var ds := absf(s - sf)
	if dq > dr and dq > ds:
		q = -r - s
	elif dr > ds:
		r = -q - s
	return Vector2i(q + (r - (r & 1)) / 2, r)


static func neighbour(col: int, row: int, dir: int) -> Vector2i:
	var dx: int = (ODD_DX if (row & 1) == 1 else EVEN_DX)[dir]
	return Vector2i(col + dx, row + DY[dir])


static func id(col: int, row: int, width: int) -> int:
	return row * width + col


static func from_id(hex: int, width: int) -> Vector2i:
	return Vector2i(hex % width, hex / width)
