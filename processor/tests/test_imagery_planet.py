"""The planet imagery build splits the world into 1-degree cells; a tile in no cell is a hole in the map,
a tile in two is cut twice (and the second, from a cell without its data, can overwrite the first)."""
from collections import Counter

from geoimport.imagery_pack import cell_of, cell_tiles, tile_bounds, tiles_in


def test_every_tile_belongs_to_exactly_one_cell():
    z, box = 13, (6, 45, 9, 48)
    counts = Counter(t for lon in range(6, 9) for lat in range(45, 48) for t in cell_tiles(z, lon, lat))
    # Tiles whose centre is inside the box: each must be claimed by exactly one cell.
    inside = [t for t in tiles_in(z, *box)
              if box[0] <= sum(tile_bounds(z, *t)[0::2]) / 2 < box[2] and box[1] <= sum(tile_bounds(z, *t)[1::2]) / 2 < box[3]]
    assert inside and all(counts[t] == 1 for t in inside)
    assert set(counts) == set(inside)


def test_file_names_give_the_south_west_corner_in_every_hemisphere():
    assert cell_of("ESA_WorldCover_10m_2021_v200_N46E007_S2RGBNIR.tif") == (7, 46)
    assert cell_of("ESA_WorldCover_10m_2021_v200_S35W071_S2RGBNIR.tif") == (-71, -35)
    assert cell_of("listing.json") is None
