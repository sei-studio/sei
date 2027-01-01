/**
 * A test build of the island home (T904): version X.Y.Z-island.N, built by release.yml from a tag of that name and never published
 * (docs/agents/island-test-build.md). It looks for no updates and does not move to Velopack: the next release would take the island away
 * from whoever is trying it, and nothing of it may end up in an update feed.
 */
export const isTestBuild = (version: string): boolean => /^\d+\.\d+\.\d+-island\.\d+$/.test(version);
