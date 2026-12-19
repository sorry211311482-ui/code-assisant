"""Source-level facts before resolving references against the mounted file index."""

from dataclasses import dataclass, field


@dataclass
class Symbol:
    name: str
    line: int
    kind: str
    references: set[str] = field(default_factory=set)
    calls: set[str] = field(default_factory=set)


@dataclass
class Module:
    symbols: dict[str, Symbol] = field(default_factory=dict)
    # Local binding -> (module specifier, member). An empty member is a namespace.
    imports: dict[str, tuple[str, str]] = field(default_factory=dict)
    exports: dict[str, str] = field(default_factory=dict)
    star_exports: list[str] = field(default_factory=list)
    decorators: list[tuple[str, str]] = field(default_factory=list)
    glue: bool = False
