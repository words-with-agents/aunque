# Releasing Aunque

Before merging the first generated `release/v*` PR, an npm maintainer must:

1. Publish a one-time `aunque@0.0.0` placeholder to npm from an authorized account, using a separate bootstrap dist-tag rather than `latest`. npm requires an existing package to set up a trusted publisher. Leave `0.0.1` available for the first automated release.
2. In the npm package settings, add a GitHub Actions trusted publisher for owner `words-with-agents`, repository `aunque`, workflow `release.yaml`, and environment `npm`. Allow `npm publish` for this publisher.

The release workflow checks that the package exists before creating a tag, but that public lookup cannot verify the trusted publisher settings. Confirm them in npm before merging. The automated publish uses OIDC and provenance; do not add an npm token to GitHub. If the release job stopped at the bootstrap check, rerun it after completing both steps.
