# Versioning Pi extensions

Version each extension independently. Use `MAJOR.MINOR.PATCH` in `package.json` and `vMAJOR.MINOR.PATCH` for the Git tag on the same release commit. Never move or reuse a published tag.

## Choose the next version

Compare the candidate with the last released tag, not just the last commit. Use the highest applicable change:

| Change visible to users | Version |
| --- | --- |
| Compatible fix, including a security fix | Patch |
| Compatible new capability, command or option | Minor; reset patch to zero |
| Incompatible change to a command, configuration, supported runtime or documented behavior | Major; reset minor and patch to zero |
| Internal tests or maintainer docs only | No release required |

While an extension is `0.x`, use a minor bump for incompatible changes and call them out explicitly with migration steps. Move to `1.0.0` when ready to maintain a stable public contract; age and test count are not release criteria. For an opt-in preview use, for example, `0.2.0-rc.1` in the manifest and `v0.2.0-rc.1` as its tag.

## Keep both READMEs current

Update `README.md` and `README.es.md` in the same change whenever users need new instructions (features, commands, requirements, configuration, upgrades or changed behavior). Keep examples and prerequisites equivalent in both languages. Internal-only changes do not require README edits.

## Before tagging a stable release

1. Review everything since the previous tag. Write release notes covering user-visible changes, upgrade steps and known limitations.
2. Run the repository's documented tests and exercise the main changed workflow in the supported host. If the feature depends on an external service, test the integration there; report simulated coverage separately.
3. Confirm the installable artifact includes its entrypoint and runtime files. Check that its manifest version matches the intended tag.
4. Tag the reviewed release commit only after the release is approved. A version recommendation or passing tests alone does not publish anything.

For this extension's shared-canvas change, the host check is: open two projects in separate GSH sessions, view each link from a second tailnet device, close the first session and refresh the second link. Close the last session and verify its link no longer serves a canvas. No separate Serve mapping is needed per project.
