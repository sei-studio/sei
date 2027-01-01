# A signed test build with the island (T904)

A normal beta or stable has no island: `release.yml` sets `VITE_SEI_ISLAND` only for a tag `vX.Y.Z-island.N`. Such a tag makes the same signed and notarized Mac and Windows installers as a release, in a draft release that is never published (the same way as the minigame builds `v0.7.1-beta.6.mg.N`).

## To make one

On a branch of its own, from the commit to be tested:

```
git switch -c release/island-test
npm pkg set version=0.7.7-island.1 && npm install --package-lock-only --ignore-scripts
git commit -am "chore(release): v0.7.7-island.1 (island test build, not for publish)"
git tag v0.7.7-island.1
git push origin release/island-test v0.7.7-island.1
```

Do not merge the version commit into `dev`. The number before `-island` is the next one after the newest beta. The build takes as long as a beta; then the draft `v0.7.7-island.1` has `Sei-mac-arm64.dmg`, `Sei-mac-x64.dmg` and `Sei-win-x64.exe`. Only people with access to the repo see a draft: `gh release download v0.7.7-island.1 -p '*.dmg'`. Do not publish it, and delete the draft and the tag when the test is over.

## Why it reaches nobody else

- The draft has no update feed (`*.yml`, `*.blockmap` are taken out) and no Velopack files.
- `mirror-release.yml` skips every `-island.` tag, so even a draft published by mistake does not come to dl.sei.gg.
- electron-updater on the beta channel passes over a pre-release named `island`; the draft also carries the pre-release flag, so it is never "latest".
- The build fails when tag and version disagree, when the island is missing in a test build, or when it is in any other build.

## What whoever tries it should know

- It replaces the installed Sei and uses the same data. The home view starts as it was; the island is chosen in Settings.
- It looks for no updates (`src/main/testBuild.ts`), or the next beta would take the island away again. To go back, install a normal version by hand.
- It sends no analytics (no release channel is baked in).
- Game packs come from the newest published version, because those of a draft cannot be downloaded.
