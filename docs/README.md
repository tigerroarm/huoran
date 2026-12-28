# Documentation

## User guides

- [上手](getting-started.md)介绍如何体验示范课、按资料学习、重做错题和交换反馈。
- [个人部署](deploy.md)、[学习组隔离部署](classroom.md)和[备份与迁移](huoran-backup.md)说明数据放在哪里，怎样换机和恢复。
- [学习 API](learning-api.md)介绍课程包、证据和个性化排课。
- [教学评测](teaching-evaluation.md)记录 14 个场景的复测步骤、真实模型表现和失误。
- [Keyboard shortcuts](keyboard.md) — defaults, rebinding, and navigation.
- [Claude Code](claude-code.md) — use an installed CLI and troubleshoot its connection.
- [Custom and local models](custom-providers.md) — configure an OpenAI-compatible endpoint.
- [Context, caching, and costs](compaction-accounting.md) — understand the session meters and advanced cache preferences.
- [Learning-data skill](../skills/learnharness/SKILL.md) — a read-only guide and standalone readers for local learning records.

## Development and maintenance

- [Development](development.md) — setup, configuration, safe local work, debugging, and checks.
- [Architecture](architecture.md) — runtime flows, storage, and integration boundaries.
- [Prompt composition](../src/agent/prompts/README.md) — source fragments and user overrides.
- [Tool-content recovery](tool-content-recovery.md) — display-only recovery of model-authored escaping defects.
- [Desktop builds and releases](desktop-release.md) — packaging, release gates, and updates.

## Teaching method

[The theory of learning and teaching](teaching-methodology.md) is the owner's theory underlying the teaching method. It is not a runtime specification or evidence of measured learning outcomes.

## History

[Archived design documents](archive/README.md) preserve earlier plans and decisions. They are not current specifications or instructions for development.

## About these docs

These guides follow the repository source. For a particular installed release, use the documentation at its Git tag and its release notes. Archived plans are historical; unmerged proposals are not documented as available features.
