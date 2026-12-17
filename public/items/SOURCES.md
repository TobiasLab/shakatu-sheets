# Item icon sources

The Black Desert Online item icons in `garmoth/` were retrieved from the Garmoth asset server using the drop paths
returned by its grind-tracker API. `scripts/sync-grind-spots.mjs` adds icons for newly imported spots and never removes
existing ones:

- https://api.garmoth.com/api/external/grind-tracker
- https://assets.garmoth.com/

The icons for the hand-written grind spot profiles were retrieved on 2026-08-30 for Garmoth grind spots 194, 200, 201,
213, 214, and 215. `4918.webp` (Magical Shard), which the grind-tracker API does not list, was retrieved on 2026-10-28
from `https://assets.garmoth.com/img/new_icon/03_etc/07_productmaterial/00004918.webp`. The Condensed Twilight Echo
icons (`890106.webp`, `890107.webp`, and `890108.webp`), also not listed there, were retrieved on 2026-12-17 from
`https://assets.garmoth.com/img/new_icon/03_etc/000<item id>_1.webp`. `artifact.png`, used for artifact drops and for
shared event items without a bundled icon, was added in commit b4dffba without a recorded source.

The artwork belongs to Pearl Abyss Corp. and is not covered by the project license. See `THIRD_PARTY_NOTICES.md`.
