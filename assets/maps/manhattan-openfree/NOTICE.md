# Manhattan offline test package

This directory contains a deliberately small, local snapshot of OpenFreeMap
vector tiles for the Manhattan test map.

- Coverage: lower and central Manhattan, zoom levels 10–14.
- Tile count: 81 local map tiles.
- Runtime: all map tiles, the style, and MapLibre are served from this
  repository. Playing the test does not call tiles.openfreemap.org.
- Attribution: **OpenFreeMap © OpenMapTiles Data from OpenStreetMap**.

The package is a snapshot, not a live map feed. It is intended as the clean
starting point for the replacement Manhattan gameplay map. See the OpenFreeMap
terms before refreshing or expanding this bundled area.
