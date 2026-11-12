---
name: testflight
description: Make a new AnYclean iPhone build and put it on TestFlight (checks, EAS build, upload to App Store Connect). Use when asked for a new TestFlight build, to "release to testers", or to upload a build.
---

1. If the commit also changes `server/`, deploy the server first (deploy/DEPLOY.md, section 5): the TestFlight app talks to the live server.
2. Run `bash scripts/testflight.sh` in the background (`run_in_background`, takes 20-30 min). It refuses uncommitted code changes; commit them first (one commit per item). Add `--skip-checks` only if the checks already passed on this commit.
3. When it ends, read the output: the build number and the submission line ("successfully uploaded to App Store Connect").
4. If it stops at an Apple login (expired session), open `gnome-terminal` with the command logged via `script -f`, so the user types only the Apple password and 2FA code.
5. Report: build number, commit, and that the build shows on https://appstoreconnect.apple.com/apps/6833611428/testflight/ios after Apple's 5-15 min processing.
