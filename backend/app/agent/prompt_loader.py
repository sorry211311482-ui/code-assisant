"""Load the project's versioned Markdown prompts, independent of the server cwd."""

import re
from dataclasses import dataclass
from pathlib import Path

PROMPTS = Path(__file__).resolve().parents[3] / "prompts"


@dataclass(frozen=True)
class Prompt:
    version: str
    model_default: str
    content: str


class PromptLoader:
    def __init__(self, directory: Path | str = PROMPTS):
        self.directory = Path(directory)

    def load(self, version: str = "code_guide_v1") -> Prompt:
        match = re.fullmatch(r"([a-z][a-z0-9_]*)_v[1-9][0-9]*", version)
        if not match:
            raise ValueError("Invalid prompt name or version")
        path = self.directory / f"{version}.md"
        if path.is_symlink():
            raise ValueError("Prompt must be a local file")
        text = path.read_text(encoding="utf-8")
        # Repository front matter consists of flat, unquoted key: value pairs.
        header, _, body = text.removeprefix("---\n").partition("\n---\n")
        fields = {}
        for line in header.splitlines():
            key, sep, value = line.partition(":")
            if not sep or key in fields:
                raise ValueError("Invalid prompt metadata")
            fields[key] = value.strip()
        if (
            not text.startswith("---\n")
            or fields.get("id") != match[1]
            or fields.get("version") != version
            or not fields.get("model_default")
            or not fields.get("owner_scope")
            or not body.strip()
        ):
            raise ValueError("Incomplete or mismatched prompt metadata")
        return Prompt(version, fields["model_default"], body.strip())
