---
name: vendhub-creatives
description: Where to save VendHub social creatives (ads, member posts, explainers, feature graphics) made with Claude or Codex so they land in Studio > Social creatives for team review. Use whenever you make or export a VendHub creative image.
---

# VendHub creatives: save into ~/Creatives

Every image saved under `~/Creatives` (png, jpg, webp) syncs to VendHub Studio > Media library >
Social creatives as "In review" within about a minute (launchd `com.adamwolfe.vendhub-creatives-sync`
watches the folder). The team votes there; 2 approvals and no hold unlock Schedule.

1. Save the finished image to `~/Creatives/<product>/<set>/<short-name>.png`.
   - product: vendscout, vendlytics, vendmedia, pantry, equipment, vendlead, routes (omit = VendHub platform)
   - set: member-posts, ad-library, explainer, branded (omit = feature)
   - size is read from the pixels: square = 1x1, portrait = 4x5, wide = 16x9
2. Optional caption: `<short-name>.txt` next to it (the post body when scheduled).
3. Sync now instead of waiting: `vendhub-creatives-sync` (add `--dry-run` to preview tags). Check the
   last line says `N added`; errors go to `~/Library/Logs/vendhub-creatives-sync.log`.

Rules the tags enforce (do not work around them):
- `win` in the name = member win: verbatim, first names only, held until the member OKs it.
- `vendlytics` = held until Shahzad gives the open date.
- Never member prices; every graphic carries a real screen or chart, no dead middle space.
- Same file name = replaces the Studio copy. Do not save drafts here, only finished creatives.
