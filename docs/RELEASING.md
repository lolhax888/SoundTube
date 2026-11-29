# Publishing an update

The in-app updater installs **published GitHub releases**, not arbitrary commits on `main`. Keep the release process deliberate:

1. Change `version` in `package.json` and `package-lock.json` together (for example, `npm version 0.2.1 --no-git-tag-version`).
2. Review and build the intended release commit.
3. Create a tag named `v` plus that version on that exact commit, such as `v0.2.1`.
4. Publish a GitHub Release for the tag, with a short description of user-visible changes and any migration notes.

The updater checks GitHub's latest published release, validates that the archive's package version matches its tag, installs it in a separate folder, and switches the launcher only after the build succeeds. Drafts and prereleases are not selected by GitHub's latest-release endpoint. Avoid moving an already published release tag to a different commit.

The original installation folder remains the stable location for `.env`, local server data, and the launch script. An update cannot change an already installed launcher; treat changes to `scripts/run-lan.sh` as a manual migration and call them out in the release notes.
