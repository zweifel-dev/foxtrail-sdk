# Security

The Foxtrail SDK runs inside your agents, so we treat any way it could send more than [What is sent](docs/what-is-sent.md) lists, send it somewhere other than your Foxtrail address, or stop or slow down an agent as a security problem.

## Report a problem

Use GitHub's private vulnerability reporting on this repository (**Security > Report a vulnerability**) with what you found and how to reproduce it. Please don't open a public issue for a security problem.

We answer within 3 working days, tell you what we will do, and credit you in the release notes unless you'd rather we didn't.

## Supported versions

Fixes go into the latest release of each package (Python on PyPI, TypeScript on npm). Upgrade to get them.

## What the package does on your machine

- It reads the git folder of your working copy (files only; it doesn't run `git`) and your CI system's variables, to find the repository, branch and commit.
- It sends spans over HTTPS to `FOXTRAIL_URL` with your token, and to nowhere else. It never reads the `OTEL_EXPORTER_OTLP_*` settings meant for your other backends.
- For Claude Code, it sets the environment variables that switch on Claude Code's telemetry (only those you haven't set), and points them at Foxtrail.
- It never reads prompts, outputs, files or environment variables other than its own settings, the CI variables above and the OpenTelemetry settings it needs to stay out of your way.
