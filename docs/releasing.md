# Releasing

The Python package (PyPI) and the TypeScript package (npm) are both called `foxtrail-agent-trail` and share one version number. Release them together, even when only one changed, so a version means the same thing in both.

Publishing is done by the owner of the PyPI project and the npm package. Nothing in this repository publishes on its own.

## 1. Prepare

1. Pick the version, for example `0.2.0`. Use a minor version for anything new, a patch version for fixes only.
2. Set it in both places:
   - `python/src/foxtrail_trail/_version.py`: `__version__ = "0.2.0"`
   - `typescript/package.json`: `"version": "0.2.0"` (then run `npm install` in `typescript/` to update `package-lock.json`)
3. If the attribute allowlist or the `foxtrail.refs` record changed, check that `docs/what-is-sent.md` says the same, and that Foxtrail's intake reads it (the contract lives in Foxtrail's AG-4 plan).
4. Commit: `Release 0.2.0`.

## 2. Test

Python (any Python 3.9 or later):

```
cd python
python -m venv .venv && . .venv/bin/activate
pip install -e ".[test]"
pytest
```

The integration tests under `tests/integration` run the real agent frameworks. They are skipped unless the framework virtualenvs exist (see the module's docstring); run them before a release when you can.

TypeScript (Node 18 or later):

```
cd typescript
npm ci
npm run typecheck
npm test
npm run build
```

## 3. Publish to PyPI

You need maintainer rights on the `foxtrail-agent-trail` project on PyPI and an API token (or a trusted publisher set up for this repository).

```
cd python
rm -rf dist
python -m pip install --upgrade build twine
python -m build
python -m twine check dist/*
python -m twine upload dist/*
```

Check the result in a clean environment:

```
python -m venv /tmp/check && /tmp/check/bin/pip install foxtrail-agent-trail==0.2.0
/tmp/check/bin/foxtrail-trail --version
```

## 4. Publish to npm

You need publish rights on the `foxtrail-agent-trail` package on npm (`npm login` first, with two-factor authentication).

```
cd typescript
npm ci
npm publish --access public
```

`npm publish` builds first (`prepack`). Check the result:

```
npx -y -p foxtrail-agent-trail@0.2.0 foxtrail-trail --help
```

## 5. Tag

```
git tag -a v0.2.0 -m "foxtrail-agent-trail 0.2.0"
git push origin main v0.2.0
```

Then write the release notes on the repository's releases page: what changed, and anything that changes what is sent.

## If something goes wrong

- PyPI never lets a version number be reused. If an upload is broken, yank it on PyPI and release the next patch version.
- On npm, `npm deprecate foxtrail-agent-trail@0.2.0 "use 0.2.1"` and release the next patch version. Unpublishing is only possible within 72 hours and breaks anyone who installed it.
