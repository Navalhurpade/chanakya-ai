# Built-in skill packages

Place read-only built-in skill packages in this directory, one package per
directory. Each package must contain a `SKILL.md` file with `name` and
`description` YAML frontmatter. Optional `scripts/`, `references/`, and
`assets/` directories are preserved as package data.

The application reads this directory from `resources/skills` in packaged
builds and from the project root during development.
